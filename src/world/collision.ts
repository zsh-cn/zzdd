import * as THREE from 'three';

export type ColliderMaterial = 'concrete' | 'wood' | 'metal' | 'sandbag' | 'rock' | 'dirt' | 'vehicle';

export interface BoxCollider {
  id: number;
  kind: 'box' | 'cyl';
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
  material: ColliderMaterial;
  penetrable: number; // 0 = solid; >0 means bullet can penetrate with damage multiplier (thickness resistance)
  blocksMove: boolean;
  blocksSight: boolean;
  enabled: boolean;
  hp?: number;
  maxHp?: number;
  onDestroy?: (col: BoxCollider) => void;
  onDamage?: (col: BoxCollider, dmg: number) => void;
  mesh?: THREE.Object3D;
  tag?: string;
  _arrIndex: number;
}

export interface RaycastHit {
  dist: number;
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  collider: BoxCollider | null; // null = terrain hit
}

const CELL = 12;
const GRID_MIN = -420;
const GRID_DIM = 72; // covers -420..444

export class CollisionWorld {
  colliders: BoxCollider[] = [];
  private nextId = 1;
  private buckets: number[][] = new Array(GRID_DIM * GRID_DIM);
  private stamp: Uint32Array = new Uint32Array(0);
  private queryId = 1;
  private candidateBuf: number[] = [];

  terrainHeight: (x: number, z: number) => number = () => 0;
  boundsHalfSize = 350;

  constructor() {
    for (let i = 0; i < this.buckets.length; i++) this.buckets[i] = [];
  }

  private cellIndex(cx: number, cz: number): number {
    if (cx < 0 || cz < 0 || cx >= GRID_DIM || cz >= GRID_DIM) return -1;
    return cz * GRID_DIM + cx;
  }

  private worldToCell(v: number): number {
    return Math.floor((v - GRID_MIN) / CELL);
  }

  addBox(
    cx: number, cyBottom: number, cz: number,
    w: number, h: number, d: number,
    opts: Partial<BoxCollider> & { material?: ColliderMaterial } = {}
  ): BoxCollider {
    const col: BoxCollider = {
      id: this.nextId++,
      kind: 'box',
      minX: cx - w / 2, maxX: cx + w / 2,
      minY: cyBottom, maxY: cyBottom + h,
      minZ: cz - d / 2, maxZ: cz + d / 2,
      material: opts.material ?? 'concrete',
      penetrable: opts.penetrable ?? 0,
      blocksMove: opts.blocksMove ?? true,
      blocksSight: opts.blocksSight ?? true,
      enabled: true,
      hp: opts.hp,
      maxHp: opts.maxHp ?? opts.hp,
      onDestroy: opts.onDestroy,
      onDamage: opts.onDamage,
      mesh: opts.mesh,
      tag: opts.tag,
      _arrIndex: 0,
    };
    this.register(col);
    return col;
  }

  addCylinder(cx: number, cyBottom: number, cz: number, radius: number, h: number, opts: Partial<BoxCollider> = {}): BoxCollider {
    const col: BoxCollider = {
      id: this.nextId++,
      kind: 'cyl',
      minX: cx - radius, maxX: cx + radius,
      minY: cyBottom, maxY: cyBottom + h,
      minZ: cz - radius, maxZ: cz + radius,
      material: opts.material ?? 'metal',
      penetrable: opts.penetrable ?? 0,
      blocksMove: opts.blocksMove ?? true,
      blocksSight: opts.blocksSight ?? true,
      enabled: true,
      hp: opts.hp,
      maxHp: opts.maxHp ?? opts.hp,
      onDestroy: opts.onDestroy,
      onDamage: opts.onDamage,
      mesh: opts.mesh,
      tag: opts.tag,
      _arrIndex: 0,
    };
    (col as BoxCollider & { radius: number; cx: number; cz: number }).radius = radius;
    (col as BoxCollider & { cx: number }).cx = cx;
    (col as BoxCollider & { cz: number }).cz = cz;
    this.register(col);
    return col;
  }

  removeCollider(col: BoxCollider): void {
    col.enabled = false;
  }

  clear(): void {
    this.colliders.length = 0;
    this.colByIdMap.clear();
    this.buckets = new Array(GRID_DIM * GRID_DIM);
    for (let i = 0; i < this.buckets.length; i++) this.buckets[i] = [];
    this.stamp = new Uint32Array(0);
  }

  private register(col: BoxCollider): void {
    while (this.stamp.length < col.id + 1024) {
      const next = new Uint32Array(this.stamp.length * 2 + 1024);
      next.set(this.stamp);
      this.stamp = next;
    }
    col._arrIndex = this.colliders.length;
    this.colByIdMap.set(col.id, col);
    this.colliders.push(col);
    const x0 = Math.max(0, this.worldToCell(col.minX));
    const x1 = Math.min(GRID_DIM - 1, this.worldToCell(col.maxX));
    const z0 = Math.max(0, this.worldToCell(col.minZ));
    const z1 = Math.min(GRID_DIM - 1, this.worldToCell(col.maxZ));
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        this.buckets[cz * GRID_DIM + cx].push(col.id);
      }
    }
  }

  private gatherAlongRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): number {
    const qid = ++this.queryId;
    const count = Math.ceil(maxDist / (CELL * 0.6)) + 1;
    let outCount = 0;
    for (let i = 0; i <= count; i++) {
      const t = (i / count) * maxDist;
      const x = ox + dx * t;
      const z = oz + dz * t;
      const cx = this.worldToCell(x);
      const cz = this.worldToCell(z);
      // Check 3x3 cells around point to be safe with large colliders
      for (let dzc = -1; dzc <= 1; dzc++) {
        for (let dxc = -1; dxc <= 1; dxc++) {
          const ci = this.cellIndex(cx + dxc, cz + dzc);
          if (ci < 0) continue;
          const bucket = this.buckets[ci];
          for (let k = 0; k < bucket.length; k++) {
            const id = bucket[k];
            if (this.stamp[id] === qid) continue;
            this.stamp[id] = qid;
            this.candidateBuf[outCount++] = id;
          }
        }
      }
    }
    return outCount;
  }

  private rayBox(ox: number, oy: number, oz: number, invDx: number, invDy: number, invDz: number, dx: number, dy: number, dz: number, col: BoxCollider, maxT: number): { t: number; nx: number; ny: number; nz: number } | null {
    let tmin = 0;
    let tmax = maxT;
    let nx = 0, ny = 0, nz = 0;

    // X slab
    let t1 = (col.minX - ox) * invDx;
    let t2 = (col.maxX - ox) * invDx;
    let signX = -1;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; signX = 1; }
    if (t1 > tmin) { tmin = t1; nx = signX; ny = 0; nz = 0; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;

    // Y slab
    t1 = (col.minY - oy) * invDy;
    t2 = (col.maxY - oy) * invDy;
    let signY = -1;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; signY = 1; }
    if (t1 > tmin) { tmin = t1; nx = 0; ny = signY; nz = 0; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;

    // Z slab
    t1 = (col.minZ - oz) * invDz;
    t2 = (col.maxZ - oz) * invDz;
    let signZ = -1;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; signZ = 1; }
    if (t1 > tmin) { tmin = t1; nx = 0; ny = 0; nz = signZ; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;

    return { t: tmin, nx, ny, nz };
  }

  private rayCylinder(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, col: BoxCollider, maxT: number): { t: number; nx: number; ny: number; nz: number } | null {
    const c = col as BoxCollider & { cx: number; cz: number; radius: number };
    const fx = ox - c.cx;
    const fz = oz - c.cz;
    const a = dx * dx + dz * dz;
    const b = 2 * (fx * dx + fz * dz);
    const cc = fx * fx + fz * fz - c.radius * c.radius;
    let bestT: number | null = null;
    let bnx = 0, bny = 0, bnz = 0;
    if (a > 1e-8) {
      const disc = b * b - 4 * a * cc;
      if (disc >= 0) {
        const s = Math.sqrt(disc);
        // Prefer near intersection; if ray starts inside cylinder use far exit only when exiting cap fails
        const tNear = (-b - s) / (2 * a);
        const tFar = (-b + s) / (2 * a);
        const trySideT = (t: number) => {
          const y = oy + dy * t;
          if (t >= 0 && t <= maxT && y >= col.minY && y <= col.maxY) {
            bestT = t;
            const hx = ox + dx * t - c.cx;
            const hz = oz + dz * t - c.cz;
            bnx = hx / c.radius; bnz = hz / c.radius;
            return true;
          }
          return false;
        };
        if (!trySideT(tNear) && tNear < 0) trySideT(tFar);
      }
    }
    // Caps
    if (Math.abs(dy) > 1e-8) {
      for (const capY of [col.minY, col.maxY]) {
        const t = (capY - oy) / dy;
        if (t >= 0 && t <= maxT && (bestT === null || t < bestT)) {
          const hx = ox + dx * t - c.cx;
          const hz = oz + dz * t - c.cz;
          if (hx * hx + hz * hz <= c.radius * c.radius) {
            bestT = t;
            bnx = 0; bny = capY === col.minY ? -1 : 1; bnz = 0;
          }
        }
      }
    }
    return bestT !== null ? { t: bestT, nx: bnx, ny: bny, nz: bnz } : null;
  }

  private terrainRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): number | null {
    if (oy < this.terrainHeight(ox, oz)) return 0;
    const step = 1.6;
    let prevT = 0;
    for (let t = step; t <= maxDist; t += step) {
      const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
      const th = this.terrainHeight(x, z);
      if (y <= th) {
        let lo = prevT, hi = t;
        for (let i = 0; i < 6; i++) {
          const mid = (lo + hi) * 0.5;
          if (oy + dy * mid <= this.terrainHeight(ox + dx * mid, oz + dz * mid)) hi = mid;
          else lo = mid;
        }
        return hi;
      }
      prevT = t;
      // Early out if ray is heading high above max terrain (approx 30m)
      if (y > 60 && dy >= 0) break;
    }
    return null;
  }

  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number, ignoreColliderId = -1, sightOnly = false): RaycastHit | null {
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    const invDx = 1 / (Math.abs(dx) < 1e-8 ? 1e-8 : dx);
    const invDy = 1 / (Math.abs(dy) < 1e-8 ? 1e-8 : dy);
    const invDz = 1 / (Math.abs(dz) < 1e-8 ? 1e-8 : dz);

    let bestT = maxDist;
    let bestCol: BoxCollider | null = null;
    let bnx = 0, bny = 0, bnz = 0;

    const nCand = this.gatherAlongRay(ox, oy, oz, dx, dy, dz, maxDist);
    for (let i = 0; i < nCand; i++) {
      const col = this.colByIdMap.get(this.candidateBuf[i]);
      if (!col || !col.enabled || col.id === ignoreColliderId) continue;
      if (sightOnly && !col.blocksSight) continue;
      if (!col.blocksSight && !sightOnly && col.penetrable === 0) continue;
      // Quick segment AABB reject
      if (Math.max(ox, ox + dx * maxDist) < col.minX || Math.min(ox, ox + dx * maxDist) > col.maxX) continue;
      if (Math.max(oy, oy + dy * maxDist) < col.minY || Math.min(oy, oy + dy * maxDist) > col.maxY) continue;
      if (Math.max(oz, oz + dz * maxDist) < col.minZ || Math.min(oz, oz + dz * maxDist) > col.maxZ) continue;

      const res = col.kind === 'box'
        ? this.rayBox(ox, oy, oz, invDx, invDy, invDz, dx, dy, dz, col, bestT)
        : this.rayCylinder(ox, oy, oz, dx, dy, dz, col, bestT);
      if (res && res.t <= bestT) {
        bestT = res.t;
        bestCol = col;
        bnx = res.nx; bny = res.ny; bnz = res.nz;
      }
    }

    const tTerr = this.terrainRay(ox, oy, oz, dx, dy, dz, Math.min(maxDist, bestT + 0.05));
    if (tTerr !== null && tTerr < bestT) {
      bestT = tTerr;
      bestCol = null;
      bnx = 0; bny = 1; bnz = 0;
    }

    if (bestT >= maxDist && bestCol === null) return null;
    return {
      dist: bestT,
      x: ox + dx * bestT,
      y: oy + dy * bestT,
      z: oz + dz * bestT,
      nx: bnx, ny: bny, nz: bnz,
      collider: bestCol,
    };
  }

  private colByIdMap = new Map<number, BoxCollider>();
  private indexOfId(id: number): number {
    // Direct lookup array maintained lazily via map is O(1)
    const col = this.colByIdMap.get(id);
    if (!col) return -1;
    return this.colliders.indexOf(col) === -1 ? -1 : col._arrIndex;
  }

  hasLineOfSight(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.2) return true;
    const hit = this.raycast(ax, ay, az, dx, dy, dz, dist - 0.25, -1, true);
    return hit === null;
  }

  /**
   * Move a character cylinder (feet at pos) through world with AABB push-out, step-up and ceiling clamp.
   * Modifies pos in place and returns grounded flag.
   */
  moveCharacter(pos: THREE.Vector3, vel: THREE.Vector3, radius: number, height: number, dt: number, stepHeight = 0.55): { grounded: boolean; hitWall: boolean } {
    const oldX = pos.x, oldZ = pos.z;
    pos.x += vel.x * dt;
    pos.z += vel.z * dt;
    let hitWall = false;

    // Query nearby colliders using 3x3 buckets around character
    const cx = this.worldToCell(pos.x);
    const cz = this.worldToCell(pos.z);
    const qid = ++this.queryId;
    for (let pass = 0; pass < 2; pass++) {
      for (let dzc = -1; dzc <= 1; dzc++) {
        for (let dxc = -1; dxc <= 1; dxc++) {
          const ci = this.cellIndex(cx + dxc, cz + dzc);
          if (ci < 0) continue;
          const bucket = this.buckets[ci];
          for (let k = 0; k < bucket.length; k++) {
            const col = this.colByIdMap.get(bucket[k]);
            if (!col || !col.enabled || !col.blocksMove) continue;
            // Vertical overlap check (allow stepping onto low obstacles)
            if (col.maxY <= pos.y + stepHeight || col.minY >= pos.y + height) continue;

            if (col.kind === 'box') {
              const nearX = Math.max(col.minX, Math.min(pos.x, col.maxX));
              const nearZ = Math.max(col.minZ, Math.min(pos.z, col.maxZ));
              const dx = pos.x - nearX;
              const dz = pos.z - nearZ;
              const dSq = dx * dx + dz * dz;
              if (dSq < radius * radius) {
                hitWall = true;
                if (dSq > 1e-8) {
                  const d = Math.sqrt(dSq);
                  const push = radius - d + 0.001;
                  pos.x += (dx / d) * push;
                  pos.z += (dz / d) * push;
                } else {
                  // Center inside box: push out along shallowest axis
                  const penLeft = pos.x - col.minX + radius;
                  const penRight = col.maxX - pos.x + radius;
                  const penFront = pos.z - col.minZ + radius;
                  const penBack = col.maxZ - pos.z + radius;
                  const m = Math.min(penLeft, penRight, penFront, penBack);
                  if (m === penLeft) pos.x = col.minX - radius - 0.001;
                  else if (m === penRight) pos.x = col.maxX + radius + 0.001;
                  else if (m === penFront) pos.z = col.minZ - radius - 0.001;
                  else pos.z = col.maxZ + radius + 0.001;
                }
              }
            } else {
              const c = col as BoxCollider & { cx: number; cz: number; radius: number };
              const dx = pos.x - c.cx, dz = pos.z - c.cz;
              const d = Math.hypot(dx, dz);
              const minD = radius + c.radius;
              if (d < minD) {
                hitWall = true;
                if (d > 1e-5) {
                  pos.x = c.cx + (dx / d) * (minD + 0.001);
                  pos.z = c.cz + (dz / d) * (minD + 0.001);
                } else {
                  pos.x += minD;
                }
              }
            }
          }
        }
      }
    }

    void qid;
    // Keep inside world bounds
    const lim = this.boundsHalfSize - 3;
    pos.x = Math.max(-lim, Math.min(lim, pos.x));
    pos.z = Math.max(-lim, Math.min(lim, pos.z));

    // Ground height (terrain or top of low obstacle)
    let groundY = this.terrainHeight(pos.x, pos.z);
    for (let dzc = -1; dzc <= 1; dzc++) {
      for (let dxc = -1; dxc <= 1; dxc++) {
        const ci = this.cellIndex(cx + dxc, cz + dzc);
        if (ci < 0) continue;
        const bucket = this.buckets[ci];
        for (let k = 0; k < bucket.length; k++) {
          const col = this.colByIdMap.get(bucket[k]);
          if (!col || !col.enabled || !col.blocksMove) continue;
          if (col.maxY <= pos.y + stepHeight && col.maxY > groundY) {
            let overlap = false;
            if (col.kind === 'box') {
              const nx = Math.max(col.minX, Math.min(pos.x, col.maxX));
              const nz = Math.max(col.minZ, Math.min(pos.z, col.maxZ));
              overlap = (pos.x - nx) ** 2 + (pos.z - nz) ** 2 < radius * radius * 0.85;
            } else {
              const c = col as BoxCollider & { cx: number; cz: number; radius: number };
              overlap = (pos.x - c.cx) ** 2 + (pos.z - c.cz) ** 2 < (c.radius + radius * 0.7) ** 2;
            }
            if (overlap) groundY = col.maxY;
          }
        }
      }
    }

    pos.y += vel.y * dt;
    let grounded = false;
    if (pos.y <= groundY) {
      pos.y = groundY;
      vel.y = 0;
      grounded = true;
    } else if (pos.y - groundY < 0.2 && vel.y <= 0) {
      // Stick to ground on small downhill steps instead of micro-hopping airborne
      pos.y = groundY;
      vel.y = 0;
      grounded = true;
    }

    // Ceiling clamp (never push feet below ground surface)
    for (let dzc = -1; dzc <= 1; dzc++) {
      for (let dxc = -1; dxc <= 1; dxc++) {
        const ci = this.cellIndex(cx + dxc, cz + dzc);
        if (ci < 0) continue;
        const bucket = this.buckets[ci];
        for (let k = 0; k < bucket.length; k++) {
          const col = this.colByIdMap.get(bucket[k]);
          if (!col || !col.enabled || !col.blocksMove) continue;
          if (col.minY >= pos.y + 0.2 && col.minY < pos.y + height && col.maxY > pos.y + height) {
            if (pos.x > col.minX - radius * 0.5 && pos.x < col.maxX + radius * 0.5 && pos.z > col.minZ - radius * 0.5 && pos.z < col.maxZ + radius * 0.5) {
              const clampedY = col.minY - height;
              if (clampedY >= groundY) {
                pos.y = clampedY;
                if (vel.y > 0) vel.y = 0;
              }
            }
          }
        }
      }
    }

    if (Math.hypot(pos.x - oldX, pos.z - oldZ) > Math.hypot(vel.x, vel.z) * dt * 1.5 + 0.05) {
      hitWall = true;
    }
    return { grounded, hitWall };
  }

  /**
   * Push a 2D circle (for vehicle hulls / props) out of blocking AABBs and cylinders.
   * Mutates outXZ {x, z} and returns true if a collision occurred.
   */
  pushCircleOut(outXZ: { x: number; z: number }, yBottom: number, height: number, radius: number): boolean {
    let collided = false;
    const cx = this.worldToCell(outXZ.x);
    const cz = this.worldToCell(outXZ.z);
    for (let pass = 0; pass < 2; pass++) {
      for (let dzc = -1; dzc <= 1; dzc++) {
        for (let dxc = -1; dxc <= 1; dxc++) {
          const ci = this.cellIndex(cx + dxc, cz + dzc);
          if (ci < 0) continue;
          const bucket = this.buckets[ci];
          for (let k = 0; k < bucket.length; k++) {
            const col = this.colByIdMap.get(bucket[k]);
            if (!col || !col.enabled || !col.blocksMove) continue;
            if (col.maxY <= yBottom + 0.5 || col.minY >= yBottom + height) continue;
            if (col.kind === 'box') {
              const nx = Math.max(col.minX, Math.min(outXZ.x, col.maxX));
              const nz = Math.max(col.minZ, Math.min(outXZ.z, col.maxZ));
              const dx = outXZ.x - nx, dz = outXZ.z - nz;
              const dSq = dx * dx + dz * dz;
              if (dSq < radius * radius) {
                collided = true;
                if (dSq > 1e-8) {
                  const d = Math.sqrt(dSq);
                  const push = radius - d + 0.01;
                  outXZ.x += (dx / d) * push;
                  outXZ.z += (dz / d) * push;
                } else {
                  const pl = outXZ.x - col.minX + radius, pr = col.maxX - outXZ.x + radius;
                  const pf = outXZ.z - col.minZ + radius, pb = col.maxZ - outXZ.z + radius;
                  const m = Math.min(pl, pr, pf, pb);
                  if (m === pl) outXZ.x = col.minX - radius - 0.01;
                  else if (m === pr) outXZ.x = col.maxX + radius + 0.01;
                  else if (m === pf) outXZ.z = col.minZ - radius - 0.01;
                  else outXZ.z = col.maxZ + radius + 0.01;
                }
              }
            } else {
              const c = col as BoxCollider & { cx: number; cz: number; radius: number };
              const dx = outXZ.x - c.cx, dz = outXZ.z - c.cz;
              const d = Math.hypot(dx, dz);
              const minD = radius + c.radius;
              if (d < minD && d > 1e-5) {
                collided = true;
                outXZ.x = c.cx + (dx / d) * (minD + 0.01);
                outXZ.z = c.cz + (dz / d) * (minD + 0.01);
              }
            }
          }
        }
      }
    }
    const lim = this.boundsHalfSize - 6;
    outXZ.x = Math.max(-lim, Math.min(lim, outXZ.x));
    outXZ.z = Math.max(-lim, Math.min(lim, outXZ.z));
    return collided;
  }

  damageCollider(col: BoxCollider, dmg: number): void {
    if (!col.enabled || col.hp === undefined) return;
    col.hp -= dmg;
    if (col.onDamage) col.onDamage(col, dmg);
    if (col.hp <= 0 && col.enabled) {
      col.enabled = false;
      if (col.onDestroy) col.onDestroy(col);
    }
  }

  isPointInsideSolid(x: number, y: number, z: number): boolean {
    const cx = this.worldToCell(x), cz = this.worldToCell(z);
    const ci = this.cellIndex(cx, cz);
    if (ci < 0) return true;
    const bucket = this.buckets[ci];
    for (let k = 0; k < bucket.length; k++) {
      const col = this.colByIdMap.get(bucket[k]);
      if (!col || !col.enabled || !col.blocksMove) continue;
      if (x > col.minX && x < col.maxX && z > col.minZ && z < col.maxZ && y + 0.5 > col.minY && y < col.maxY - 0.1) {
        if (col.kind === 'cyl') {
          const c = col as BoxCollider & { cx: number; cz: number; radius: number };
          if ((x - c.cx) ** 2 + (z - c.cz) ** 2 > c.radius ** 2) continue;
        }
        return true;
      }
    }
    return false;
  }

  finalizeIndex(): void {
    for (let i = 0; i < this.colliders.length; i++) {
      this.colByIdMap.set(this.colliders[i].id, this.colliders[i]);
    }
  }
}
