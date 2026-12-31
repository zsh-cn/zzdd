import * as THREE from 'three';
import type { CollisionWorld } from '../world/collision';

export type ProjectileKind = 'frag' | 'smoke' | 'gl' | 'rocket' | 'shell_he' | 'shell_ap' | 'ifv30' | 'aa25' | 'flak' | 'heli30' | 'hydra' | 'sam';

export interface ProjectileSpec {
  gravity: number;
  fuse: number; // seconds (for grenades/smoke)
  explodeOnImpact: boolean;
  bounce: number; // restitution
  radius: number; // explosion radius
  maxDamage: number; // infantry damage at center
  vehicleDamage: number; // direct vehicle damage
  impactDamage?: number; // direct infantry hit bonus before splash
  impactVehicleDamage?: number; // direct armor hit bonus on impact
  proxRadius?: number; // proximity airburst fuse trigger distance against enemy aircraft
  airburstDamage?: number; // bonus armor damage to the aircraft triggering the proximity fuse
}

export const PROJECTILE_SPECS: Record<ProjectileKind, ProjectileSpec> = {
  frag: { gravity: 19, fuse: 2.5, explodeOnImpact: false, bounce: 0.35, radius: 10.5, maxDamage: 135, vehicleDamage: 35 },
  smoke: { gravity: 18, fuse: 1.4, explodeOnImpact: false, bounce: 0.25, radius: 0, maxDamage: 0, vehicleDamage: 0 },
  gl: { gravity: 12, fuse: 4.0, explodeOnImpact: true, bounce: 0, radius: 8.5, maxDamage: 125, vehicleDamage: 85 },
  rocket: { gravity: 3.2, fuse: 5.0, explodeOnImpact: true, bounce: 0, radius: 9.5, maxDamage: 140, vehicleDamage: 460 },
  shell_he: { gravity: 6.0, fuse: 6.0, explodeOnImpact: true, bounce: 0, radius: 12.5, maxDamage: 185, vehicleDamage: 340 },
  shell_ap: { gravity: 3.0, fuse: 6.0, explodeOnImpact: true, bounce: 0, radius: 4.5, maxDamage: 65, vehicleDamage: 560, impactDamage: 110, impactVehicleDamage: 140 },
  ifv30: { gravity: 7.5, fuse: 4.0, explodeOnImpact: true, bounce: 0, radius: 4.8, maxDamage: 62, vehicleDamage: 42, impactDamage: 48, impactVehicleDamage: 16 },
  aa25: { gravity: 3.5, fuse: 2.8, explodeOnImpact: true, bounce: 0, radius: 5.8, maxDamage: 46, vehicleDamage: 22, impactVehicleDamage: 10, proxRadius: 7.5, airburstDamage: 32 },
  flak: { gravity: 2.6, fuse: 3.0, explodeOnImpact: true, bounce: 0, radius: 8.2, maxDamage: 76, vehicleDamage: 26, impactVehicleDamage: 14, proxRadius: 11, airburstDamage: 52 },
  heli30: { gravity: 6.0, fuse: 4.0, explodeOnImpact: true, bounce: 0, radius: 6.4, maxDamage: 78, vehicleDamage: 36, impactDamage: 36, impactVehicleDamage: 24 },
  hydra: { gravity: 4.5, fuse: 4.5, explodeOnImpact: true, bounce: 0, radius: 10.8, maxDamage: 135, vehicleDamage: 172, impactVehicleDamage: 65 },
  sam: { gravity: 0, fuse: 6.5, explodeOnImpact: true, bounce: 0, radius: 10.5, maxDamage: 105, vehicleDamage: 235, impactVehicleDamage: 45, proxRadius: 7.5, airburstDamage: 40 },
};

export interface Projectile {
  active: boolean;
  kind: ProjectileKind;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  team: 0 | 1;
  attackerId: number;
  attackerName: string;
  mesh: THREE.Mesh;
  trailAcc: number;
  restTime: number;
  smokeDeployed: boolean;
  directInfantryId: number; // enemy soldier id hit directly before detonation (-1 if none)
  directVehicleId: number; // enemy vehicle id hit directly before detonation (-1 if none)
  proxTargetId: number; // enemy aircraft id that triggered proximity fuse (-1 if none)
  homingTargetId: number; // vehicle id this SAM is steering toward (-1 if unguided)
  vehicleDamageScale: number; // per-projectile armor damage multiplier (AI AT rockets tuned below player)
}

export interface ProjectileSoldierTarget {
  id: number;
  alive: boolean;
  vehicle?: unknown;
  team: number;
  pos: { x: number; y: number; z: number };
  bodyHeight(): number;
}

export interface VehicleBoundsBox {
  cx: number; cyMin: number; cyMax: number; cz: number; hx: number; hz: number;
}

export interface ProjectileVehicleTarget {
  id: number;
  alive: boolean;
  isAircraft?: boolean;
  flareTimer?: number;
  pos: { x: number; y: number; z: number };
  yaw: number;
  team: number;
  getAABB?: () => VehicleBoundsBox;
}

function getVehicleBox(v: ProjectileVehicleTarget): VehicleBoundsBox {
  if (v.getAABB) return v.getAABB();
  const hx = Math.max(2.0, Math.abs(Math.cos(v.yaw)) * 1.8 + Math.abs(Math.sin(v.yaw)) * 3.7) + 0.15;
  const hz = Math.max(2.0, Math.abs(Math.sin(v.yaw)) * 1.8 + Math.abs(Math.cos(v.yaw)) * 3.7) + 0.15;
  return { cx: v.pos.x, cyMin: v.pos.y, cyMax: v.pos.y + 2.95, cz: v.pos.z, hx, hz };
}

// Ray vs vertical cylinder along normalized direction, returns closest hit distance in meters <= maxDist
function rayCylinderDist(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, cx: number, cz: number, r: number, yMin: number, yMax: number, maxDist: number): number | null {
  const fx = ox - cx, fz = oz - cz;
  const a = dx * dx + dz * dz;
  if (a < 1e-8) return null;
  const b = 2 * (fx * dx + fz * dz);
  const c = fx * fx + fz * fz - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t1 = (-b - sq) / (2 * a), t2 = (-b + sq) / (2 * a);
  for (const t of (t1 < t2 ? [t1, t2] : [t2, t1])) {
    if (t < 0 || t > maxDist) continue;
    const y = oy + dy * t;
    if (y >= yMin && y <= yMax) return t;
  }
  // Started inside cylinder volume
  if (c < 0 && oy >= yMin && oy <= yMax) return 0;
  return null;
}

// Closest distance from point P to segment AB (returns fraction u in [0,1] via outU and squared distance)
function segmentClosestDistSq(ax: number, ay: number, az: number, bx: number, by: number, bz: number, px: number, py: number, pz: number, outU: { u: number }): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const lenSq = abx * abx + aby * aby + abz * abz;
  let u = lenSq > 1e-8 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq : 0;
  u = Math.max(0, Math.min(1, u));
  outU.u = u;
  const cx = ax + abx * u - px, cy = ay + aby * u - py, cz = az + abz * u - pz;
  return cx * cx + cy * cy + cz * cz;
}

export class ProjectileManager {
  active: Projectile[] = [];
  private pool: Projectile[] = [];
  private group = new THREE.Group();
  private geoSphere = new THREE.SphereGeometry(0.09, 8, 6);
  private geoRocket = new THREE.CylinderGeometry(0.08, 0.08, 0.65, 8);
  private mats: Record<string, THREE.MeshBasicMaterial>;
  private scene: THREE.Scene;
  private upAxis = new THREE.Vector3(0, 1, 0);
  private dirTmp = new THREE.Vector3();
  private homingDes = new THREE.Vector3();

  onExplode?: (p: Projectile) => void;
  onSmoke?: (p: Projectile) => void;
  onTrail?: (x: number, y: number, z: number, kind: ProjectileKind) => void;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    scene.add(this.group);
    this.mats = {
      frag: new THREE.MeshBasicMaterial({ color: 0x3c4a32 }),
      smoke: new THREE.MeshBasicMaterial({ color: 0x8899aa }),
      gl: new THREE.MeshBasicMaterial({ color: 0xd4a443 }),
      rocket: new THREE.MeshBasicMaterial({ color: 0x7d8a6c }),
      shell: new THREE.MeshBasicMaterial({ color: 0xffcf6a }),
      missile: new THREE.MeshBasicMaterial({ color: 0xd7dce2 }),
    };
  }

  clear(): void {
    for (const p of this.pool) {
      p.active = false;
      p.mesh.visible = false;
    }
    this.active.length = 0;
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
    this.geoSphere.dispose();
    this.geoRocket.dispose();
    for (const m of Object.values(this.mats)) m.dispose();
  }

  spawn(kind: ProjectileKind, ox: number, oy: number, oz: number, vx: number, vy: number, vz: number, team: 0 | 1, attackerId: number, attackerName: string, vehicleDamageScale = 1, homingTargetId = -1): Projectile {
    let p = this.pool.find((it) => !it.active);
    if (!p) {
      const mesh = new THREE.Mesh(this.geoSphere, this.mats.shell);
      mesh.visible = false;
      this.group.add(mesh);
      p = {
        active: false, kind, pos: new THREE.Vector3(), vel: new THREE.Vector3(), age: 0, life: 5,
        team, attackerId, attackerName, mesh, trailAcc: 0, restTime: 0, smokeDeployed: false,
        directInfantryId: -1, directVehicleId: -1, proxTargetId: -1, homingTargetId: -1, vehicleDamageScale: 1,
      };
      this.pool.push(p);
    }
    p.active = true;
    p.kind = kind;
    p.pos.set(ox, oy, oz);
    p.vel.set(vx, vy, vz);
    p.age = 0;
    p.life = PROJECTILE_SPECS[kind].fuse;
    p.team = team;
    p.attackerId = attackerId;
    p.attackerName = attackerName;
    p.trailAcc = 0;
    p.restTime = 0;
    p.smokeDeployed = false;
    p.directInfantryId = -1;
    p.directVehicleId = -1;
    p.proxTargetId = -1;
    p.homingTargetId = homingTargetId;
    p.vehicleDamageScale = vehicleDamageScale;
    p.mesh.visible = true;
    const isMissileBody = kind === 'rocket' || kind === 'hydra' || kind === 'sam';
    p.mesh.geometry = isMissileBody ? this.geoRocket : this.geoSphere;
    p.mesh.material = kind === 'sam' ? this.mats.missile
      : kind === 'rocket' || kind === 'hydra' ? (this.mats[kind] ?? this.mats.shell)
      : kind.startsWith('shell') || kind === 'ifv30' || kind === 'aa25' || kind === 'flak' || kind === 'heli30' ? this.mats.shell
      : (this.mats[kind] ?? this.mats.shell);
    const s = kind === 'frag' || kind === 'smoke' ? 1.25 : kind === 'flak' ? 1.85 : kind === 'aa25' ? 1.55 : kind.startsWith('shell') || kind === 'ifv30' || kind === 'heli30' ? 1.45 : 1.2;
    p.mesh.scale.setScalar(s);
    p.mesh.position.copy(p.pos);
    p.mesh.rotation.set(0, 0, 0);
    this.group.add(p.mesh);
    this.active.push(p);
    return p;
  }

  /**
   * Segment vs vehicle hull AABB helper for direct ballistic impact on armor.
   */
  private rayHitsVehicle(p: Projectile, nx: number, ny: number, nz: number, vehicles: ProjectileVehicleTarget[], maxDist: number): { t: number; id: number } | null {
    const segLen = Math.hypot(nx - p.pos.x, ny - p.pos.y, nz - p.pos.z) || 1;
    const dx = (nx - p.pos.x) / segLen, dy = (ny - p.pos.y) / segLen, dz = (nz - p.pos.z) / segLen;
    const inv = (v: number) => (Math.abs(v) < 1e-9 ? 1e9 : 1 / v);
    const ix = inv(dx), iy = inv(dy), iz = inv(dz);
    let bestT: number | null = null;
    let bestId = -1;

    for (const v of vehicles) {
      if (!v.alive || v.team === p.team) continue;
      const b = getVehicleBox(v);
      const minX = b.cx - b.hx, maxX = b.cx + b.hx;
      const minY = b.cyMin, maxY = b.cyMax;
      const minZ = b.cz - b.hz, maxZ = b.cz + b.hz;

      let tmin = 0, tmax = maxDist;
      let t1 = (minX - p.pos.x) * ix, t2 = (maxX - p.pos.x) * ix;
      tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
      t1 = (minY - p.pos.y) * iy; t2 = (maxY - p.pos.y) * iy;
      tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
      t1 = (minZ - p.pos.z) * iz; t2 = (maxZ - p.pos.z) * iz;
      tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
      if (tmin <= tmax && tmin <= maxDist) {
        if (bestT === null || tmin < bestT) { bestT = tmin; bestId = v.id; }
      }
    }
    return bestT !== null ? { t: bestT, id: bestId } : null;
  }

  update(dt: number, collision: CollisionWorld, vehicles?: ProjectileVehicleTarget[], soldiers?: ProjectileSoldierTarget[]): void {
    const uTmp = { u: 0 };
    for (let i = this.active.length - 1; i >= 0; i--) {
      const p = this.active[i];
      if (!p.active) { this.active.splice(i, 1); continue; }
      p.age += dt;
      const spec = PROJECTILE_SPECS[p.kind];

      // SAM proportional homing guidance: turn velocity vector smoothly toward locked target aircraft
      if (p.kind === 'sam' && vehicles) {
        let target: ProjectileVehicleTarget | undefined = p.homingTargetId >= 0
          ? vehicles.find((v) => v.id === p.homingTargetId && v.alive && v.team !== p.team)
          : undefined;
        // Hot flares break existing missile lock and prevent re-acquisition while burning
        if (target && (target.flareTimer ?? 0) > 0) {
          target = undefined;
          p.homingTargetId = -2;
        }
        // If fired dumb without a pre-lock, acquire an enemy aircraft near the flight direction
        if (!target && p.homingTargetId !== -2 && p.age > 0.12) {
          const spd = p.vel.length() || 1;
          const dirX = p.vel.x / spd, dirY = p.vel.y / spd, dirZ = p.vel.z / spd;
          let bestScore = Infinity;
          for (const v of vehicles) {
            if (!v.alive || v.team === p.team || !v.isAircraft || (v.flareTimer ?? 0) > 0) continue;
            const b = getVehicleBox(v);
            const dx = b.cx - p.pos.x, dy = (b.cyMin + b.cyMax) * 0.5 - p.pos.y, dz = b.cz - p.pos.z;
            const d = Math.hypot(dx, dy, dz) || 1;
            if (d > 480) continue;
            const cosA = (dx * dirX + dy * dirY + dz * dirZ) / d;
            if (cosA < 0.78) continue; // ~38° acquisition cone
            const score = d * (2 - cosA);
            if (score < bestScore && collision.hasLineOfSight(p.pos.x, p.pos.y, p.pos.z, b.cx, (b.cyMin + b.cyMax) * 0.5, b.cz)) {
              bestScore = score; target = v;
            }
          }
          if (target) p.homingTargetId = target.id;
        }
        if (target) {
          const b = getVehicleBox(target);
          const tx = b.cx, ty = (b.cyMin + b.cyMax) * 0.5, tz = b.cz;
          this.homingDes.set(tx - p.pos.x, ty - p.pos.y, tz - p.pos.z).normalize();
          const spd = Math.min(210, Math.max(120, p.vel.length()) + 160 * dt);
          this.dirTmp.copy(p.vel).normalize();
          const ang = this.dirTmp.angleTo(this.homingDes);
          const maxTurn = 3.1 * dt;
          if (ang > 1e-4) this.dirTmp.lerp(this.homingDes, Math.min(1, maxTurn / ang)).normalize();
          p.vel.copy(this.dirTmp).multiplyScalar(spd);
        } else {
          p.vel.y -= (p.homingTargetId === -2 ? 6.5 : 4.5) * dt; // ballistic fall when target lost / flared
        }
      } else {
        p.vel.y -= spec.gravity * dt;
      }

      const nx = p.pos.x + p.vel.x * dt;
      const ny = p.pos.y + p.vel.y * dt;
      const nz = p.pos.z + p.vel.z * dt;
      const stepX = nx - p.pos.x, stepY = ny - p.pos.y, stepZ = nz - p.pos.z;
      const stepLen = Math.hypot(stepX, stepY, stepZ);

      let impacted = false;
      if (stepLen > 1e-4) {
        const dirX = stepX / stepLen, dirY = stepY / stepLen, dirZ = stepZ / stepLen;
        const hit = collision.raycast(p.pos.x, p.pos.y, p.pos.z, dirX, dirY, dirZ, stepLen + 0.05);
        const hasWallHit = !!(hit && hit.dist <= stepLen);
        const wallDist = hasWallHit ? hit!.dist : stepLen;
        const armed = !(p.kind === 'gl' && p.age < 0.28);
        let vehDist = stepLen;
        let vehImpacted = false;
        p.directVehicleId = -1;

        // Direct armor collision check for explosive projectiles (rockets, shells, GL, autocannon, AA, SAM)
        if (vehicles && spec.explodeOnImpact && armed) {
          const vehHit = this.rayHitsVehicle(p, nx, ny, nz, vehicles, wallDist);
          if (vehHit && vehHit.t <= wallDist) {
            vehDist = vehHit.t;
            vehImpacted = true;
            p.directVehicleId = vehHit.id;
          }
        }

        // Proximity airburst fuse vs enemy aircraft (segment-based so fast shells never tunnel past)
        let proxU: number | null = null;
        let proxId = -1;
        if (vehicles && spec.proxRadius && armed && !vehImpacted) {
          const rSq = spec.proxRadius * spec.proxRadius;
          let bestU = Infinity;
          for (const v of vehicles) {
            if (!v.alive || v.team === p.team || !v.isAircraft) continue;
            const b = getVehicleBox(v);
            const cy = (b.cyMin + b.cyMax) * 0.5;
            const dSq = segmentClosestDistSq(p.pos.x, p.pos.y, p.pos.z, nx, ny, nz, b.cx, cy, b.cz, uTmp);
            const uDist = uTmp.u * stepLen;
            if (dSq <= rSq && uDist <= wallDist && uTmp.u < bestU) {
              bestU = uTmp.u; proxU = uTmp.u; proxId = v.id;
            }
          }
        }

        // Direct infantry hit check for exploding projectiles so 30mm shells etc. don't pass through bodies
        let soldierDist = Infinity;
        let soldierHitId = -1;
        if (soldiers && spec.explodeOnImpact && armed) {
          const limit = Math.min(wallDist, vehImpacted ? vehDist : proxU !== null ? proxU * stepLen : stepLen);
          for (const s of soldiers) {
            if (!s.alive || s.vehicle || s.team === p.team) continue;
            const t = rayCylinderDist(p.pos.x, p.pos.y, p.pos.z, dirX, dirY, dirZ, s.pos.x, s.pos.z, 0.36, s.pos.y, s.pos.y + s.bodyHeight(), limit);
            if (t !== null && t < soldierDist) { soldierDist = t; soldierHitId = s.id; }
          }
        }

        if (soldierHitId >= 0 && soldierDist <= (vehImpacted ? vehDist : Infinity) && soldierDist <= wallDist) {
          p.pos.set(p.pos.x + dirX * soldierDist, p.pos.y + dirY * soldierDist, p.pos.z + dirZ * soldierDist);
          p.directInfantryId = soldierHitId;
          impacted = true;
        } else if (vehImpacted) {
          p.pos.set(p.pos.x + dirX * vehDist, p.pos.y + dirY * vehDist, p.pos.z + dirZ * vehDist);
          impacted = true;
        } else if (proxU !== null) {
          p.pos.set(p.pos.x + dirX * (proxU * stepLen), p.pos.y + dirY * (proxU * stepLen), p.pos.z + dirZ * (proxU * stepLen));
          p.proxTargetId = proxId;
          impacted = true;
        } else if (hasWallHit && hit) {
          p.pos.set(hit.x + hit.nx * 0.12, hit.y + hit.ny * 0.12, hit.z + hit.nz * 0.12);
          impacted = true;
          if (p.kind === 'frag' || p.kind === 'smoke') {
            // Reflect velocity across hit normal
            const dot = p.vel.x * hit.nx + p.vel.y * hit.ny + p.vel.z * hit.nz;
            p.vel.x = (p.vel.x - 2 * dot * hit.nx) * spec.bounce;
            p.vel.y = (p.vel.y - 2 * dot * hit.ny) * spec.bounce;
            p.vel.z = (p.vel.z - 2 * dot * hit.nz) * spec.bounce;
            if (Math.hypot(p.vel.x, p.vel.z) < 1.2 && Math.abs(hit.ny) > 0.6) p.restTime += dt + 0.05;
          } else if (p.kind === 'gl' && p.age < 0.28) {
            // GL arming delay: bounces harmlessly first 0.28s
            const dot = p.vel.x * hit.nx + p.vel.y * hit.ny + p.vel.z * hit.nz;
            p.vel.x = (p.vel.x - 2 * dot * hit.nx) * 0.3;
            p.vel.y = Math.abs((p.vel.y - 2 * dot * hit.ny) * 0.3);
            p.vel.z = (p.vel.z - 2 * dot * hit.nz) * 0.3;
            impacted = false;
          }
        } else if (!impacted) {
          p.pos.set(nx, ny, nz);
        }
      }

      // Keep above terrain even on bounces
      const groundY = collision.terrainHeight(p.pos.x, p.pos.z);
      if (p.pos.y < groundY + 0.12) {
        p.pos.y = groundY + 0.12;
        if (p.kind === 'frag' || p.kind === 'smoke') {
          p.vel.y = Math.abs(p.vel.y) * spec.bounce;
          p.vel.x *= 0.7; p.vel.z *= 0.7;
          if (Math.abs(p.vel.y) < 0.5) p.vel.y = 0;
        }
      }

      // Trails for rockets/missiles/shells/GL
      if (p.kind === 'rocket' || p.kind === 'hydra' || p.kind === 'sam' || p.kind === 'shell_he' || p.kind === 'shell_ap' || p.kind === 'gl') {
        p.trailAcc += dt;
        if (p.trailAcc >= 0.035) {
          p.trailAcc = 0;
          if (this.onTrail) this.onTrail(p.pos.x, p.pos.y, p.pos.z, p.kind);
        }
      }
      p.mesh.position.copy(p.pos);
      if ((p.kind === 'rocket' || p.kind === 'hydra' || p.kind === 'sam') && p.vel.lengthSq() > 0.1) {
        // Cylinder local +Y axis aligned to flight velocity (no tumbling)
        this.upAxis.set(0, 1, 0);
        this.dirTmp.copy(p.vel).normalize();
        p.mesh.quaternion.setFromUnitVectors(this.upAxis, this.dirTmp);
      } else {
        p.mesh.rotation.x += dt * 4;
      }

      const shouldExplode = (spec.explodeOnImpact && impacted) || p.age >= p.life;
      if (shouldExplode) {
        if (p.kind === 'smoke') {
          if (this.onSmoke) this.onSmoke(p);
        } else {
          if (this.onExplode) this.onExplode(p);
        }
        p.active = false;
        p.mesh.visible = false;
        this.active.splice(i, 1);
      }
    }
  }
}
