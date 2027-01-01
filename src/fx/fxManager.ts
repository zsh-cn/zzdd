import * as THREE from 'three';
import { segmentIntersectsSphere } from '../core/math';

interface SoftParticle {
  active: boolean;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; maxLife: number;
  s0: number; s1: number;
  r0: number; g0: number; b0: number;
  r1: number; g1: number; b1: number;
  grav: number; drag: number;
  alphaTestFade: boolean;
}

interface HardParticle {
  active: boolean;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; maxLife: number;
  size: number;
  r: number; g: number; b: number;
  grav: number;
  bounce: boolean;
}

interface Tracer {
  active: boolean;
  mesh: THREE.Mesh;
  sx: number; sy: number; sz: number;
  ex: number; ey: number; ez: number;
  dist: number;
  traveled: number;
  speed: number;
}

interface SmokeZone {
  x: number; y: number; z: number;
  radius: number;
  life: number;
  emitAcc: number;
  team: number; // owner team (-1 untagged), used for AI smoke quota accounting
  tactical: boolean; // true = thrown smoke grenade, false = vehicle defensive smoke screen
}

interface SmokeColumn {
  x: number; y: number; z: number;
  fire: boolean;
  acc: number;
  life?: number; // undefined = infinite
}

function makeSmokeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    const r = i === 0 ? 0 : 22 + Math.sin(i * 7.3) * 10;
    const x = 64 + Math.cos(a) * r;
    const y = 64 + Math.sin(a) * r;
    const rad = 26 + (i % 5) * 4;
    const grad = ctx.createRadialGradient(x, y, 2, x, y, rad);
    grad.addColorStop(0, 'rgba(255,255,255,0.32)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  return tex;
}

export class FXManager {
  group = new THREE.Group();
  private scene: THREE.Scene;
  fogColor = new THREE.Color(0x8c969e);
  particleScale = 1;
  getGroundY: (x: number, z: number) => number = () => 0;

  private softMesh: THREE.InstancedMesh;
  private softPool: SoftParticle[] = [];
  private softCursor = 0;
  private readonly SOFT_MAX = 1500;

  private hardMesh: THREE.InstancedMesh;
  private hardPool: HardParticle[] = [];
  private hardCursor = 0;
  private readonly HARD_MAX = 900;

  private tracers: Tracer[] = [];
  private trCursor = 0;

  smokeZones: SmokeZone[] = [];
  private columns: SmokeColumn[] = [];
  private craters: THREE.Mesh[] = [];
  private craterCursor = 0;

  private flashLight: THREE.PointLight;
  private flashTimer = 0;
  private expLight: THREE.PointLight;
  private expTimer = 0;

  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private camQuat = new THREE.Quaternion();
  private camPos = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.scene.add(this.group);

    // Soft smoke/fire billboards (soft alpha blend, no hard white cutout discs)
    const smokeMat = new THREE.MeshBasicMaterial({
      map: makeSmokeTexture(),
      transparent: true,
      alphaTest: 0.0,
      opacity: 0.58,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.softMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), smokeMat, this.SOFT_MAX);
    this.softMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.softMesh.frustumCulled = false;
    this.softMesh.renderOrder = 5;
    this.softMesh.count = 0;
    this.group.add(this.softMesh);

    for (let i = 0; i < this.SOFT_MAX; i++) {
      this.softPool.push({
        active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, s0: 1, s1: 2,
        r0: 1, g0: 1, b0: 1, r1: 1, g1: 1, b1: 1, grav: 0, drag: 0, alphaTestFade: true,
      });
    }

    const hardMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.hardMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), hardMat, this.HARD_MAX);
    this.hardMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.hardMesh.frustumCulled = false;
    this.hardMesh.count = 0;
    this.group.add(this.hardMesh);
    for (let i = 0; i < this.HARD_MAX; i++) {
      this.hardPool.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, size: 0.05, r: 1, g: 1, b: 1, grav: 9.8, bounce: false });
    }
    this.softMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.SOFT_MAX * 3), 3);
    this.hardMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.HARD_MAX * 3), 3);

    // Tracer pool
    const tracerGeo = new THREE.BoxGeometry(1, 1, 1);
    tracerGeo.translate(0, 0, -0.5); // extends from origin to -Z
    for (let i = 0; i < 100; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0xffd26a : 0xffab4a, transparent: true, opacity: 0.85 });
      const m = new THREE.Mesh(tracerGeo, mat);
      m.visible = false;
      m.frustumCulled = false;
      this.group.add(m);
      this.tracers.push({ active: false, mesh: m, sx: 0, sy: 0, sz: 0, ex: 0, ey: 0, ez: 0, dist: 0, traveled: 0, speed: 450 });
    }

    // Crater / scorch decal pool
    const craterGeo = new THREE.CircleGeometry(1, 14);
    craterGeo.rotateX(-Math.PI / 2);
    const craterMat = new THREE.MeshBasicMaterial({ color: 0x161412, transparent: true, opacity: 0.72, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    for (let i = 0; i < 50; i++) {
      const m = new THREE.Mesh(craterGeo, craterMat);
      m.visible = false;
      m.renderOrder = 1;
      this.group.add(m);
      this.craters.push(m);
    }

    this.flashLight = new THREE.PointLight(0xffb347, 0, 16, 2);
    this.group.add(this.flashLight);
    this.expLight = new THREE.PointLight(0xff7a26, 0, 60, 1.8);
    this.group.add(this.expLight);
  }

  setParticleScale(s: number): void {
    this.particleScale = s;
  }

  setFogColor(c: number | THREE.Color): void {
    this.fogColor.set(c);
  }

  clear(): void {
    for (const p of this.softPool) p.active = false;
    for (const p of this.hardPool) p.active = false;
    for (const t of this.tracers) { t.active = false; t.mesh.visible = false; }
    this.smokeZones.length = 0;
    this.columns.length = 0;
    for (const c of this.craters) c.visible = false;
  }

  private bulletHoles: THREE.Mesh[] = [];
  private holeCursor = 0;

  addSmokeColumn(x: number, y: number, z: number, fire = true, life?: number): void {
    this.columns.push({ x, y, z, fire, acc: Math.random() * 0.2, life });
  }

  initBulletHolePool(): void {
    if (this.bulletHoles.length > 0) return;
    const geo = new THREE.CircleGeometry(0.05, 8);
    const mat = new THREE.MeshBasicMaterial({ color: 0x151312, transparent: true, opacity: 0.82, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
    for (let i = 0; i < 180; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      m.renderOrder = 2;
      this.group.add(m);
      this.bulletHoles.push(m);
    }
  }

  private holeNormal = new THREE.Vector3();
  private holeFwd = new THREE.Vector3(0, 0, 1);

  addBulletHole(x: number, y: number, z: number, nx: number, ny: number, nz: number, sizeScale = 1): void {
    this.initBulletHolePool();
    const m = this.bulletHoles[this.holeCursor];
    this.holeCursor = (this.holeCursor + 1) % this.bulletHoles.length;
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-6) { nx = 0; ny = 1; nz = 0; } else { nx /= nl; ny /= nl; nz /= nl; }
    m.position.set(x + nx * 0.015, y + ny * 0.015, z + nz * 0.015);
    this.holeNormal.set(nx, ny, nz);
    m.quaternion.setFromUnitVectors(this.holeFwd, this.holeNormal);
    m.scale.setScalar(sizeScale);
    m.visible = true;
  }

  private spawnSoft(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, r0: number, g0: number, b0: number, r1: number, g1: number, b1: number, grav = 0, drag = 1.2): void {
    const p = this.softPool[this.softCursor];
    this.softCursor = (this.softCursor + 1) % this.SOFT_MAX;
    p.active = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = life; p.maxLife = life;
    p.s0 = s0; p.s1 = s1;
    p.r0 = r0; p.g0 = g0; p.b0 = b0;
    p.r1 = r1; p.g1 = g1; p.b1 = b1;
    p.grav = grav; p.drag = drag;
  }

  private spawnHard(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, r: number, g: number, b: number, grav = 9.8, bounce = false): void {
    const p = this.hardPool[this.hardCursor];
    this.hardCursor = (this.hardCursor + 1) % this.HARD_MAX;
    p.active = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = life; p.maxLife = life; p.size = size;
    p.r = r; p.g = g; p.b = b; p.grav = grav; p.bounce = bounce;
  }

  muzzleFlash(pos: THREE.Vector3, dir: THREE.Vector3, big = false, spawnWorldSmoke = true): void {
    this.flashLight.position.copy(pos);
    this.flashLight.intensity = big ? 12 : 7;
    this.flashTimer = 0.045;
    const n = Math.max(2, Math.round(4 * this.particleScale));
    for (let i = 0; i < n; i++) {
      this.spawnHard(
        pos.x, pos.y, pos.z,
        dir.x * 22 + (Math.random() - 0.5) * 7, dir.y * 22 + (Math.random() - 0.5) * 7, dir.z * 22 + (Math.random() - 0.5) * 7,
        0.07, big ? 0.12 : 0.065, 1.0, 0.75, 0.25, 0
      );
    }
    // Small smoke wisp (only for world/bot guns, not right in front of first-person camera)
    if (spawnWorldSmoke && Math.random() < 0.5 * this.particleScale) {
      this.spawnSoft(pos.x, pos.y, pos.z, dir.x * 3, 0.6, dir.z * 3, 0.65, 0.2, 0.75, 0.34, 0.34, 0.33, this.fogColor.r * 0.7, this.fogColor.g * 0.7, this.fogColor.b * 0.7, 0, 2);
    }
  }

  impactSparks(x: number, y: number, z: number, nx: number, ny: number, nz: number, kind = 'concrete'): void {
    const n = Math.max(2, Math.round(7 * this.particleScale));
    for (let i = 0; i < n; i++) {
      const isSpark = kind === 'metal' || Math.random() < 0.3;
      this.spawnHard(
        x, y, z,
        nx * 5 + (Math.random() - 0.5) * 9, ny * 5 + Math.random() * 6, nz * 5 + (Math.random() - 0.5) * 9,
        isSpark ? 0.22 : 0.5, isSpark ? 0.035 : 0.06,
        isSpark ? 1.0 : 0.55, isSpark ? 0.8 : 0.5, isSpark ? 0.3 : 0.42, 12
      );
    }
    this.spawnSoft(x + nx * 0.15, y + ny * 0.15, z + nz * 0.15, nx * 1.4, 0.8, nz * 1.4, 1.0, 0.26, 1.2, 0.36, 0.35, 0.32, this.fogColor.r * 0.75, this.fogColor.g * 0.75, this.fogColor.b * 0.75, -0.2, 2.5);
  }

  bloodHit(x: number, y: number, z: number): void {
    // Non-gory low-poly dust/impact puff (plan compliance: avoid excessive gore)
    const n = Math.max(2, Math.round(5 * this.particleScale));
    for (let i = 0; i < n; i++) {
      this.spawnHard(x, y, z, (Math.random() - 0.5) * 4, Math.random() * 3, (Math.random() - 0.5) * 4, 0.35, 0.06, 0.62, 0.2, 0.16, 9);
    }
    this.spawnSoft(x, y, z, (Math.random() - 0.5), 0.4, (Math.random() - 0.5), 0.5, 0.22, 0.65, 0.5, 0.32, 0.3, 0.5, 0.32, 0.3, 0, 3);
  }

  shellEject(pos: THREE.Vector3, rightDir: THREE.Vector3): void {
    this.spawnHard(
      pos.x, pos.y, pos.z,
      rightDir.x * (2.2 + Math.random()) + (Math.random() - 0.5), 2.2 + Math.random() * 1.2, rightDir.z * (2.2 + Math.random()) + (Math.random() - 0.5),
      1.6, 0.022, 0.86, 0.68, 0.25, 14, true
    );
  }

  tracer(sx: number, sy: number, sz: number, ex: number, ey: number, ez: number, speed = 480): void {
    const t = this.tracers[this.trCursor];
    this.trCursor = (this.trCursor + 1) % this.tracers.length;
    t.active = true;
    t.sx = sx; t.sy = sy; t.sz = sz;
    t.ex = ex; t.ey = ey; t.ez = ez;
    t.dist = Math.hypot(ex - sx, ey - sy, ez - sz);
    t.traveled = 0;
    t.speed = speed;
    t.mesh.visible = t.dist > 2;
    t.mesh.position.set(sx, sy, sz);
    t.mesh.lookAt(ex, ey, ez);
  }

  explosion(x: number, y: number, z: number, radius = 7, scorch = true): void {
    const s = this.particleScale;
    // Fireball
    const nFire = Math.round(22 * s * Math.min(1.6, radius / 7));
    for (let i = 0; i < nFire; i++) {
      const ox = (Math.random() - 0.5) * radius * 0.8;
      const oz = (Math.random() - 0.5) * radius * 0.8;
      this.spawnSoft(x + ox, y + Math.random() * 2, z + oz, ox * 1.5, 4 + Math.random() * 10, oz * 1.5, 0.45 + Math.random() * 0.35, radius * 0.35, radius * 0.85, 1.0, 0.58, 0.16, 0.45, 0.16, 0.08, -3, 3);
    }
    // Thick rising black/grey smoke
    const nSmoke = Math.round(28 * s * Math.min(1.6, radius / 7));
    for (let i = 0; i < nSmoke; i++) {
      const ox = (Math.random() - 0.5) * radius * 0.9;
      const oz = (Math.random() - 0.5) * radius * 0.9;
      this.spawnSoft(x + ox, y + 1 + Math.random() * 3, z + oz, ox * 0.8 + 1.2, 3.5 + Math.random() * 6, oz * 0.8, 3.2 + Math.random() * 2.8, radius * 0.4, radius * 1.35, 0.22, 0.2, 0.19, this.fogColor.r * 0.9, this.fogColor.g * 0.9, this.fogColor.b * 0.9, -0.4, 1.6);
    }
    // Sparks & debris
    const nDeb = Math.round(26 * s);
    for (let i = 0; i < nDeb; i++) {
      this.spawnHard(x, y + 0.5, z, (Math.random() - 0.5) * 30, Math.random() * 22, (Math.random() - 0.5) * 30, 1.4 + Math.random(), 0.12 + Math.random() * 0.12, 0.32, 0.28, 0.24, 16, true);
    }
    this.expLight.position.set(x, y + 3, z);
    this.expLight.intensity = 80 * Math.min(1.6, radius / 7);
    this.expTimer = 0.22;

    if (scorch) {
      const c = this.craters[this.craterCursor];
      this.craterCursor = (this.craterCursor + 1) % this.craters.length;
      c.position.set(x, this.getGroundY(x, z) + 0.07, z);
      c.scale.setScalar(radius * 0.42);
      c.visible = true;
    }
  }

  spawnSmokeCloud(x: number, y: number, z: number, radius = 8.5, duration = 17, team = -1, tactical = true): void {
    this.smokeZones.push({ x, y, z, radius, life: duration, emitAcc: 0, team, tactical });
  }

  isSmokeBlockingLOS(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    for (let i = 0; i < this.smokeZones.length; i++) {
      const s = this.smokeZones[i];
      // Smoke body center ~1.6m above ground, dense core radius covers standing/crouching sightlines
      if (segmentIntersectsSphere(ax, ay, az, bx, by, bz, s.x, s.y + 1.6, s.z, s.radius * 0.88)) return true;
    }
    return false;
  }

  dispose(): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (obj.geometry && !geos.has(obj.geometry)) { geos.add(obj.geometry); obj.geometry.dispose(); }
        const ms = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of ms) {
          if (m && !mats.has(m)) { mats.add(m); m.dispose(); }
        }
      }
    });
    for (const m of mats) {
      const map = (m as THREE.MeshBasicMaterial).map;
      if (map) map.dispose();
    }
    this.bulletHoles.length = 0;
    this.tracers.length = 0;
    this.craters.length = 0;
    this.group.removeFromParent();
  }

  update(dt: number, camera: THREE.Camera): void {
    camera.getWorldQuaternion(this.camQuat);
    camera.getWorldPosition(this.camPos);

    // Flash lights decay
    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      if (this.flashTimer <= 0) this.flashLight.intensity = 0;
    }
    if (this.expTimer > 0) {
      this.expTimer -= dt;
      this.expLight.intensity *= Math.pow(0.02, dt * 4);
      if (this.expTimer <= 0) this.expLight.intensity = 0;
    }

    // Active smoke grenade clouds emit dense light-grey smoke (linear color values ~0.42 -> sRGB ~0.68, not blown-out pure white)
    for (let i = this.smokeZones.length - 1; i >= 0; i--) {
      const s = this.smokeZones[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.smokeZones.splice(i, 1);
        continue;
      }
      s.emitAcc += dt * 22 * this.particleScale;
      while (s.emitAcc >= 1) {
        s.emitAcc -= 1;
        const a = Math.random() * Math.PI * 2;
        const rr = Math.sqrt(Math.random()) * s.radius * 0.75;
        const px = s.x + Math.cos(a) * rr;
        const pz = s.z + Math.sin(a) * rr;
        this.spawnSoft(px, this.getGroundY(px, pz) + 0.4 + Math.random() * 2.2, pz, (Math.random() - 0.5) * 0.5, 0.35 + Math.random() * 0.4, (Math.random() - 0.5) * 0.5, 4.0, 4.0, 7.0, 0.42, 0.44, 0.46, 0.3, 0.31, 0.33, -0.05, 1.5);
      }
    }

    // Persistent battlefield black smoke columns
    for (let ci = this.columns.length - 1; ci >= 0; ci--) {
      const c = this.columns[ci];
      if (c.life !== undefined) {
        c.life -= dt;
        if (c.life <= 0) {
          this.columns.splice(ci, 1);
          continue;
        }
      }
      c.acc += dt * 5.5 * this.particleScale;
      while (c.acc >= 1) {
        c.acc -= 1;
        this.spawnSoft(c.x + (Math.random() - 0.5) * 2.4, c.y + 1, c.z + (Math.random() - 0.5) * 2.4, 1.4 + (Math.random() - 0.5) * 1.5, 5.5 + Math.random() * 4, (Math.random() - 0.5) * 1.5, 8.5, 3.5, 17, 0.12, 0.11, 0.11, this.fogColor.r * 0.95, this.fogColor.g * 0.95, this.fogColor.b * 0.95, -0.25, 0.35);
        if (c.fire && Math.random() < 0.55) {
          this.spawnSoft(c.x + (Math.random() - 0.5) * 2, c.y + 0.8, c.z + (Math.random() - 0.5) * 2, 0, 2.5, 0, 0.6, 2.4, 1.2, 1.0, 0.52, 0.12, 0.7, 0.2, 0.05, 0, 1);
        }
      }
    }

    // Update soft particles -> instanced matrices
    let sCount = 0;
    for (let i = 0; i < this.SOFT_MAX; i++) {
      const p = this.softPool[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) { p.active = false; continue; }
      const t = 1 - p.life / p.maxLife;
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp; p.vz *= damp;
      p.vy = p.vy * damp - p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;

      const size = p.s0 + (p.s1 - p.s0) * t;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.quaternion.copy(this.camQuat);
      // Slight variation from position hash so smoke isn't all identical angle
      this.dummy.rotateZ(p.x * 1.7 + t * 0.8);
      this.dummy.scale.setScalar(size);
      this.dummy.updateMatrix();
      this.softMesh.setMatrixAt(sCount, this.dummy.matrix);

      // Fade color into fog at end of life so alphaTest cutout dissolves naturally
      const fogFade = t > 0.55 ? (t - 0.55) / 0.45 : 0;
      const r = (p.r0 + (p.r1 - p.r0) * t) * (1 - fogFade) + this.fogColor.r * fogFade;
      const g = (p.g0 + (p.g1 - p.g0) * t) * (1 - fogFade) + this.fogColor.g * fogFade;
      const b = (p.b0 + (p.b1 - p.b0) * t) * (1 - fogFade) + this.fogColor.b * fogFade;
      this.softMesh.setColorAt(sCount, this.tmpColor.setRGB(r, g, b));
      sCount++;
    }
    this.softMesh.count = sCount;
    this.softMesh.instanceMatrix.needsUpdate = true;
    if (this.softMesh.instanceColor) this.softMesh.instanceColor.needsUpdate = true;

    // Update hard particles
    let hCount = 0;
    for (let i = 0; i < this.HARD_MAX; i++) {
      const p = this.hardPool[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) { p.active = false; continue; }
      p.vy -= p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.bounce) {
        const gy = this.getGroundY(p.x, p.z) + p.size * 0.5;
        if (p.y < gy) {
          p.y = gy;
          p.vy = Math.abs(p.vy) * 0.3;
          p.vx *= 0.6; p.vz *= 0.6;
        }
      }
      const sc = p.size * (p.bounce ? 1 : Math.max(0.25, p.life / p.maxLife));
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.life * 9, p.life * 6, p.life * 4);
      this.dummy.scale.set(sc, sc * (p.bounce ? 2.6 : 1), sc);
      this.dummy.updateMatrix();
      this.hardMesh.setMatrixAt(hCount, this.dummy.matrix);
      this.hardMesh.setColorAt(hCount, this.tmpColor.setRGB(p.r, p.g, p.b));
      hCount++;
    }
    this.hardMesh.count = hCount;
    this.hardMesh.instanceMatrix.needsUpdate = true;
    if (this.hardMesh.instanceColor) this.hardMesh.instanceColor.needsUpdate = true;

    // Tracers
    for (const t of this.tracers) {
      if (!t.active) continue;
      t.traveled += t.speed * dt;
      if (t.traveled > t.dist) {
        t.active = false;
        t.mesh.visible = false;
        continue;
      }
      const f = t.traveled / t.dist;
      t.mesh.position.set(t.sx + (t.ex - t.sx) * f, t.sy + (t.ey - t.sy) * f, t.sz + (t.ez - t.sz) * f);
      const segLen = Math.min(9, t.dist * 0.16);
      t.mesh.scale.set(0.055, 0.055, Math.min(segLen, Math.max(1, t.dist - t.traveled)));
    }
  }
}
