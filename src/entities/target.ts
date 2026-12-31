import * as THREE from 'three';
import type { RangeTargetSpot } from '../world/maps';
import { getSurfaceTexture } from '../world/textures';

function makeBullseyeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 384;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f3efe4';
  ctx.fillRect(0, 0, 256, 384);
  // Silhouette head & shoulders outline + rings
  ctx.fillStyle = '#2b2f33';
  ctx.beginPath(); ctx.arc(128, 108, 42, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.roundRect(52, 152, 152, 220, 26); ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.5;
  for (const r of [14, 26, 38]) {
    ctx.beginPath(); ctx.arc(128, 108, r, 0, Math.PI * 2); ctx.stroke();
  }
  for (const r of [28, 52, 78, 104]) {
    ctx.beginPath(); ctx.arc(128, 236, r * 0.75, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.fillStyle = '#ef4444';
  ctx.beginPath(); ctx.arc(128, 108, 7, 0, Math.PI * 2); ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface TargetHitInfo {
  target: RangeTarget;
  dist: number;
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  part: 'head' | 'body' | 'limb';
}

export class RangeTarget {
  spot: RangeTargetSpot;
  kind: RangeTargetSpot['kind'];
  group = new THREE.Group();
  boardGroup = new THREE.Group();
  pos = new THREE.Vector3(); // ground base pos (for moving target, moves in X)
  baseX: number;
  baseZ: number;
  hp: number;
  maxHp: number;
  alive = true;
  respawnTimer = 0;
  firstHitTime = -1;
  holeCount = 0;
  holes: THREE.Mesh[] = [];
  label: string;

  constructor(spot: RangeTargetSpot, scene: THREE.Scene, bullseyeTex: THREE.Texture, woodMat: THREE.Material, metalMat: THREE.Material, holeMat: THREE.Material, armorMat: THREE.Material) {
    this.spot = spot;
    this.kind = spot.kind;
    this.label = spot.label ?? '靶标';
    this.baseX = spot.x;
    this.baseZ = spot.z;
    this.pos.set(spot.x, 0, spot.z);
    this.group.position.copy(this.pos);
    this.hp = this.kind === 'dummy' ? 150 : this.kind === 'barrel' ? 60 : this.kind === 'moving' ? 100 : 99999;
    this.maxHp = this.hp;

    if (this.kind === 'paper' || this.kind === 'moving') {
      const paperMat = new THREE.MeshStandardMaterial({ map: bullseyeTex, roughness: 0.9 });
      // Stand legs
      const l1 = new THREE.Mesh(new THREE.BoxGeometry(0.07, 1.2, 0.07), woodMat);
      l1.position.set(-0.52, 0.6, -0.04);
      const l2 = l1.clone(); l2.position.x = 0.52;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.07, 0.07), woodMat);
      bar.position.set(0, 1.12, -0.04);
      const legFoot1 = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.7), woodMat);
      legFoot1.position.set(-0.52, 0.04, 0);
      const legFoot2 = legFoot1.clone(); legFoot2.position.x = 0.52;
      this.group.add(l1, l2, bar, legFoot1, legFoot2);

      // Board centered at y=1.48 (bottom 0.58, top 2.38) or head center y=1.98? Let's use board center y=1.55, bullseye head circle at y=1.98
      this.boardGroup.position.set(0, 0, 0);
      const board = new THREE.Mesh(new THREE.BoxGeometry(1.16, 1.74, 0.05), [
        woodMat, woodMat, woodMat, woodMat, paperMat, woodMat,
      ]);
      board.position.set(0, 1.55, 0);
      board.castShadow = true;
      this.boardGroup.add(board);
      this.group.add(this.boardGroup);

      if (this.kind === 'moving') {
        // Rail carriage & overhead rail drawn by manager, carriage block here
        const carriage = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.2, 0.5), metalMat);
        carriage.position.set(0, 3.55, 0);
        this.group.add(carriage);
        const hanger = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.25, 0.05), metalMat);
        hanger.position.set(0, 2.95, 0);
        this.group.add(hanger);
      }
    } else if (this.kind === 'dummy') {
      // Armored humanoid dummy
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.78, 0.3), armorMat);
      m.position.set(0, 1.06, 0);
      m.castShadow = true;
      const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.28), woodMat);
      pelvis.position.set(0, 0.54, 0);
      const legL = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.44, 0.22), woodMat);
      legL.position.set(-0.13, 0.22, 0);
      const legR = legL.clone(); legR.position.x = 0.13;
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.34, 0.3), woodMat);
      head.position.set(0, 1.62, 0);
      head.castShadow = true;
      const helmet = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.14, 0.35), armorMat);
      helmet.position.set(0, 1.75, 0);
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.08, 0.9), metalMat);
      base.position.set(0, 0.04, 0);
      this.group.add(m, pelvis, legL, legR, head, helmet, base);
    } else if (this.kind === 'barrel') {
      const barrelMat = new THREE.MeshStandardMaterial({ color: 0xb82e24, roughness: 0.6, metalness: 0.35 });
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.16, 14), barrelMat);
      b.position.y = 0.58;
      b.castShadow = true;
      const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.425, 0.425, 0.16, 14), new THREE.MeshBasicMaterial({ color: 0xfacc15 }));
      stripe.position.y = 0.66;
      this.group.add(b, stripe);
    }

    // Pre-allocate bullet hole pool on board (local coordinates relative to target root)
    if (this.kind === 'paper' || this.kind === 'moving') {
      const holeGeo = new THREE.CircleGeometry(0.032, 8);
      for (let i = 0; i < 60; i++) {
        const h = new THREE.Mesh(holeGeo, holeMat);
        h.visible = false;
        h.position.set(0, 0, 0.03);
        h.renderOrder = 4;
        this.boardGroup.add(h);
        this.holes.push(h);
      }
    }

    scene.add(this.group);
  }

  clearHoles(): void {
    for (const h of this.holes) h.visible = false;
    this.holeCount = 0;
  }

  addHole(lx: number, ly: number): void {
    if (this.holes.length === 0) return;
    const h = this.holes[this.holeCount % this.holes.length];
    this.holeCount++;
    h.position.set(lx, ly, 0.032);
    h.scale.setScalar(1);
    h.visible = true;
  }

  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): TargetHitInfo | null {
    if (!this.alive) return null;
    const lx = ox - this.pos.x, ly = oy - this.pos.y, lz = oz - this.pos.z;

    const hitBox = (minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number, part: 'head' | 'body' | 'limb'): TargetHitInfo | null => {
      const idx = Math.abs(dx) < 1e-9 ? 1e9 : 1 / dx;
      const idy = Math.abs(dy) < 1e-9 ? 1e9 : 1 / dy;
      const idz = Math.abs(dz) < 1e-9 ? 1e9 : 1 / dz;
      let t1 = (minX - lx) * idx, t2 = (maxX - lx) * idx;
      let tmin = Math.min(t1, t2), tmax = Math.max(t1, t2);
      let nx = t1 < t2 ? -1 : 1, ny = 0, nz = 0;
      if (Math.abs(dx) < 1e-9 && (lx < minX || lx > maxX)) return null;

      t1 = (minY - ly) * idy; t2 = (maxY - ly) * idy;
      const ty1 = Math.min(t1, t2), ty2 = Math.max(t1, t2);
      if (ty1 > tmin) { tmin = ty1; nx = 0; ny = t1 < t2 ? -1 : 1; nz = 0; }
      tmax = Math.min(tmax, ty2);
      if (tmin > tmax) return null;

      t1 = (minZ - lz) * idz; t2 = (maxZ - lz) * idz;
      const tz1 = Math.min(t1, t2), tz2 = Math.max(t1, t2);
      if (tz1 > tmin) { tmin = tz1; nx = 0; ny = 0; nz = t1 < t2 ? -1 : 1; }
      tmax = Math.min(tmax, tz2);
      if (tmin > tmax) return null;
      if (tmin < 0 || tmin > maxDist) return null;
      return {
        target: this, dist: tmin,
        x: ox + dx * tmin, y: oy + dy * tmin, z: oz + dz * tmin,
        nx, ny, nz, part,
      };
    };

    if (this.kind === 'paper' || this.kind === 'moving') {
      // Board y: 0.68..2.42. Bullseye head center is y=1.98 (108/384 of board from top -> top 2.42 - 0.49 = 1.93)
      const hit = hitBox(-0.58, 0.58, 0.68, 2.42, -0.04, 0.04, 'body');
      if (!hit) return null;
      const localY = hit.y - this.pos.y;
      const dxl = hit.x - this.pos.x;
      if ((dxl * dxl + (localY - 1.93) * (localY - 1.93)) <= 0.21 * 0.21) hit.part = 'head';
      return hit;
    } else if (this.kind === 'dummy') {
      const head = hitBox(-0.18, 0.18, 1.44, 1.82, -0.18, 0.18, 'head');
      if (head) return head;
      const torso = hitBox(-0.28, 0.28, 0.68, 1.44, -0.16, 0.16, 'body');
      if (torso) return torso;
      return hitBox(-0.28, 0.28, 0, 0.68, -0.16, 0.16, 'limb');
    } else {
      return hitBox(-0.42, 0.42, 0, 1.18, -0.42, 0.42, 'body');
    }
  }

  update(dt: number, elapsed: number): void {
    if (this.kind === 'moving' && this.alive) {
      const range = this.spot.moveRange ?? 10;
      const speed = this.spot.moveSpeed ?? 3;
      const omega = speed / range;
      this.pos.x = this.baseX + Math.sin(elapsed * omega) * range;
      this.group.position.x = this.pos.x;
    }

    if (!this.alive) {
      this.respawnTimer -= dt;
      if (this.kind === 'dummy' || this.kind === 'moving') {
        // Knockdown fall animation
        this.group.rotation.x = Math.max(-Math.PI / 2, this.group.rotation.x - dt * 6);
      } else {
        this.group.visible = false;
      }
      if (this.respawnTimer <= 0) {
        this.resetTarget();
      }
    } else {
      this.group.rotation.x = 0;
    }
  }

  knockDown(respawnSec: number): void {
    this.alive = false;
    this.respawnTimer = respawnSec;
    this.hp = this.maxHp;
    this.firstHitTime = -1;
    this.clearHoles();
  }

  resetTarget(): void {
    this.alive = true;
    this.hp = this.maxHp;
    this.respawnTimer = 0;
    this.firstHitTime = -1;
    this.group.visible = true;
    this.group.rotation.x = 0;
  }
}

export class TargetManager {
  targets: RangeTarget[] = [];
  group = new THREE.Group();
  private scene: THREE.Scene;
  private bullseyeTex: THREE.CanvasTexture;
  private woodMat = new THREE.MeshStandardMaterial({ color: 0x8a6b43, roughness: 0.9 });
  private metalMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.5, metalness: 0.6 });
  private armorMat = new THREE.MeshStandardMaterial({ color: 0x3e4c59, roughness: 0.5, metalness: 0.5 });
  private holeMat = new THREE.MeshBasicMaterial({ color: 0x0c0a09 });
  private elapsed = 0;

  constructor(scene: THREE.Scene, spots: RangeTargetSpot[]) {
    this.scene = scene;
    this.scene.add(this.group);
    this.bullseyeTex = makeBullseyeTexture();

    // Overhead moving rails visual
    for (const s of spots) {
      if (s.kind !== 'moving') continue;
      const range = s.moveRange ?? 10;
      const rail = new THREE.Mesh(new THREE.BoxGeometry(range * 2 + 1.4, 0.14, 0.14), this.metalMat);
      rail.position.set(s.x, 3.62, s.z);
      this.group.add(rail);
      for (const side of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 3.65, 0.12), this.metalMat);
        post.position.set(s.x + side * (range + 0.6), 1.82, s.z);
        this.group.add(post);
      }
    }

    for (const s of spots) {
      const t = new RangeTarget(s, scene, this.bullseyeTex, this.woodMat, this.metalMat, this.holeMat, this.armorMat);
      this.targets.push(t);
    }
  }

  raycastAll(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): TargetHitInfo | null {
    let best: TargetHitInfo | null = null;
    for (const t of this.targets) {
      // Quick distance cull
      if (Math.hypot(t.pos.x - ox, t.pos.z - oz) > maxDist + 3) continue;
      const h = t.raycast(ox, oy, oz, dx, dy, dz, best ? best.dist : maxDist);
      if (h && (!best || h.dist < best.dist)) best = h;
    }
    return best;
  }

  resetAll(): void {
    for (const t of this.targets) t.resetTarget();
    for (const t of this.targets) t.clearHoles();
  }

  update(dt: number): void {
    this.elapsed += dt;
    for (const t of this.targets) t.update(dt, this.elapsed);
  }

  dispose(): void {
    const seenGeo = new Set<THREE.BufferGeometry>();
    const seenMat = new Set<THREE.Material>();
    const sharedMats = new Set<THREE.Material>([this.woodMat, this.metalMat, this.holeMat, this.armorMat]);
    for (const t of this.targets) {
      this.scene.remove(t.group);
      t.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (!seenGeo.has(obj.geometry)) { seenGeo.add(obj.geometry); obj.geometry.dispose(); }
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (!sharedMats.has(m) && !seenMat.has(m)) { seenMat.add(m); m.dispose(); }
          }
        }
      });
    }
    for (const child of Array.from(this.group.children)) {
      this.scene.remove(child);
      if (child instanceof THREE.Mesh) child.geometry.dispose();
    }
    this.group.removeFromParent();
    this.targets.length = 0;
    this.bullseyeTex.dispose();
    this.woodMat.dispose(); this.metalMat.dispose(); this.holeMat.dispose(); this.armorMat.dispose();
  }
}
