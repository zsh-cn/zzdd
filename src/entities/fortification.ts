import * as THREE from 'three';
import type { CollisionWorld, BoxCollider } from '../world/collision';
import { getBoxMaterial } from '../world/textures';
import { RNG } from '../core/math';

export interface SandbagFort {
  id: number;
  team: 0 | 1;
  ownerId: number;
  pos: THREE.Vector3;
  yaw: number;
  mesh: THREE.Group;
  collider: BoxCollider;
  life: number;
}

export interface SupplyCrate {
  pos: THREE.Vector3;
  team: number; // 0, 1 for team-specific crates; -1 for neutral map crates
  ownerId: number;
  life: number; // remaining seconds (Infinity for map static)
  mesh: THREE.Group;
  beacon: THREE.Mesh;
  tickTimer: number;
  ammoTimer: number;
}

export interface ATMine {
  id: number;
  pos: THREE.Vector3;
  team: 0 | 1;
  ownerId: number;
  mesh: THREE.Mesh;
  armedTimer: number;
  damageScale?: number;
}

export class FortificationManager {
  group = new THREE.Group();
  forts: SandbagFort[] = [];
  crates: SupplyCrate[] = [];
  mines: ATMine[] = [];
  private nextId = 1;
  private bagGeo = new THREE.BoxGeometry(0.78, 0.28, 0.48);
  private bagMat = getBoxMaterial('sandbag', 0xffffff, 0.95);
  private crateGeo = new THREE.BoxGeometry(1.2, 0.62, 0.8);
  private crateMat = getBoxMaterial('wood', 0xd2c39c, 0.85);
  private crossGeoH = new THREE.BoxGeometry(0.42, 0.02, 0.12);
  private crossGeoV = new THREE.BoxGeometry(0.12, 0.02, 0.42);
  private ringGeo = (() => { const g = new THREE.RingGeometry(6.4, 6.8, 40); g.rotateX(-Math.PI / 2); return g; })();
  private mineTopGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.03, 10);
  private crossMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x0a3b1c, roughness: 0.5 });
  private beaconMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
  private mineGeo = new THREE.CylinderGeometry(0.32, 0.36, 0.12, 12);
  private mineMat = new THREE.MeshStandardMaterial({ color: 0x4b5240, roughness: 0.7, metalness: 0.4 });
  private mineTopMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.5 });
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    scene.add(this.group);
  }

  clear(): void {
    for (const f of this.forts) {
      f.collider.enabled = false;
      f.mesh.visible = false;
      this.group.remove(f.mesh);
    }
    this.forts.length = 0;
    for (const c of this.crates) {
      this.group.remove(c.mesh);
    }
    this.crates.length = 0;
    for (const m of this.mines) {
      this.group.remove(m.mesh);
    }
    this.mines.length = 0;
    // Disable old colliders
    // (collision world is rebuilt per match anyway, but cleanup is clean)
    this.idCounterReset();
  }

  private idCounterReset(): void {
    this.nextId = 1;
  }

  private makeSandbagMesh(): THREE.Group {
    const g = new THREE.Group();
    const rng = new RNG(17);
    for (let layer = 0; layer < 4; layer++) {
      for (let i = 0; i < 5; i++) {
        const bag = new THREE.Mesh(this.bagGeo, this.bagMat);
        const offset = layer % 2 === 0 ? 0 : 0.12;
        bag.position.set(-1.45 + i * 0.72 + offset - 0.06, 0.14 + layer * 0.27, (rng.next() - 0.5) * 0.05);
        bag.rotation.y = (rng.next() - 0.5) * 0.08;
        bag.castShadow = true;
        bag.receiveShadow = true;
        g.add(bag);
      }
    }
    return g;
  }

  buildSandbag(x: number, z: number, yaw: number, groundY: number, team: 0 | 1, ownerId: number): SandbagFort | null {
    // Check placement spot is clear of other structures (player position is clear, check 2.2m ahead)
    const mesh = this.makeSandbagMesh();
    mesh.position.set(x, groundY, z);
    // Local forward is -Z rotated by yaw -> forward = (-sin(yaw), -cos(yaw))
    mesh.rotation.y = yaw;
    this.group.add(mesh);

    // World AABB from rotated dimensions w=3.5, d=0.8
    const w = 3.5, d = 0.8;
    const cos = Math.abs(Math.cos(yaw)), sin = Math.abs(Math.sin(yaw));
    const ew = w * cos + d * sin;
    const ed = w * sin + d * cos;
    const col = CollisionWorldRef.addBox(x, groundY, z, ew, 1.15, ed, {
      material: 'sandbag', penetrable: 0.45, hp: 380, blocksMove: true, blocksSight: true,
    });

    const fort: SandbagFort = {
      id: this.nextId++, team, ownerId, pos: new THREE.Vector3(x, groundY, z), yaw, mesh, collider: col, life: 120,
    };
    col.onDestroy = () => {
      mesh.visible = false;
      this.group.remove(mesh);
      const idx = this.forts.indexOf(fort);
      if (idx >= 0) this.forts.splice(idx, 1);
    };
    // Cap per team (oldest replaced)
    const teamForts = this.forts.filter((f) => f.team === team);
    if (teamForts.length >= 24) {
      const oldest = teamForts[0];
      oldest.collider.enabled = false;
      oldest.mesh.visible = false;
      this.group.remove(oldest.mesh);
      this.forts = this.forts.filter((f) => f !== oldest);
    }
    this.forts.push(fort);
    return fort;
  }

  createSupplyCrateMesh(): { group: THREE.Group; beacon: THREE.Mesh } {
    const g = new THREE.Group();
    const box = new THREE.Mesh(this.crateGeo, this.crateMat);
    box.position.y = 0.31;
    box.castShadow = true;
    g.add(box);
    // Medical cross on top (shared geometries)
    const c1 = new THREE.Mesh(this.crossGeoH, this.crossMat);
    c1.position.y = 0.63;
    g.add(c1);
    const c2 = new THREE.Mesh(this.crossGeoV, this.crossMat);
    c2.position.y = 0.63;
    g.add(c2);

    const beacon = new THREE.Mesh(this.ringGeo, this.beaconMat);
    beacon.position.y = 0.08;
    g.add(beacon);
    return { group: g, beacon };
  }

  addSupplyCrate(x: number, z: number, groundY: number, team: number, ownerId: number, life = Infinity): SupplyCrate {
    const { group, beacon } = this.createSupplyCrateMesh();
    group.position.set(x, groundY, z);
    this.group.add(group);
    const c: SupplyCrate = {
      pos: new THREE.Vector3(x, groundY, z), team, ownerId, life, mesh: group, beacon, tickTimer: 0, ammoTimer: 0,
    };
    this.crates.push(c);
    return c;
  }

  placeMine(x: number, z: number, groundY: number, yaw: number, team: 0 | 1, ownerId: number, damageScale = 1): ATMine {
    const mesh = new THREE.Mesh(this.mineGeo, this.mineMat);
    mesh.position.set(x, groundY + 0.06, z);
    const top = new THREE.Mesh(this.mineTopGeo, this.mineTopMat);
    top.position.y = 0.065;
    mesh.add(top);
    mesh.castShadow = true;
    this.group.add(mesh);
    const m: ATMine = { id: this.nextId++, pos: new THREE.Vector3(x, groundY, z), team, ownerId, mesh, armedTimer: 1.2, damageScale };
    this.mines.push(m);
    return m;
  }

  removeMine(m: ATMine): void {
    const idx = this.mines.indexOf(m);
    if (idx >= 0) this.mines.splice(idx, 1);
    this.group.remove(m.mesh);
  }

  updateVisuals(dt: number, time: number): void {
    for (let i = this.forts.length - 1; i >= 0; i--) {
      const f = this.forts[i];
      f.life -= dt;
      if (f.life <= 0) {
        f.collider.enabled = false;
        f.mesh.visible = false;
        this.group.remove(f.mesh);
        this.forts.splice(i, 1);
      }
    }
    for (let i = this.crates.length - 1; i >= 0; i--) {
      const c = this.crates[i];
      if (c.life !== Infinity) {
        c.life -= dt;
        if (c.life <= 0) {
          this.group.remove(c.mesh);
          this.crates.splice(i, 1);
          continue;
        }
      }
      c.beacon.rotation.y = time * 0.8;
      c.beacon.visible = true; // show aura ring on map static crates too so C-point boxes are easy to find
    }
    for (const m of this.mines) {
      if (m.armedTimer > 0) m.armedTimer -= dt;
    }
  }
}

// Injected reference to active CollisionWorld so fortifications register into it cleanly
export let CollisionWorldRef: CollisionWorld;
export function setFortificationCollisionWorld(world: CollisionWorld): void {
  CollisionWorldRef = world;
}
