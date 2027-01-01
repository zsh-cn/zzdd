import * as THREE from 'three';
import type { ComputedStats } from './types';
import { damageAtDistance } from './gunsmith/pipeline';
import type { Soldier } from '../entities/soldier';
import type { Vehicle } from '../vehicles/vehicle';
import type { RaycastHit } from '../world/collision';
import { DEG2RAD, clamp } from '../core/math';
import { audio } from '../audio/audioEngine';

export interface ShotGameContext {
  now: number;
  soldiers: Soldier[];
  vehicles: Vehicle[];
  collision: { raycast: (...args: any[]) => RaycastHit | null; damageCollider?: (col: any, dmg: number) => void };
  fx: {
    tracer: (sx: number, sy: number, sz: number, ex: number, ey: number, ez: number, speed?: number) => void;
    impactSparks: (x: number, y: number, z: number, nx: number, ny: number, nz: number, kind?: string) => void;
    bloodHit: (x: number, y: number, z: number) => void;
    addBulletHole?: (x: number, y: number, z: number, nx: number, ny: number, nz: number, sizeScale?: number) => void;
    muzzleFlash?: (pos: THREE.Vector3, dir: THREE.Vector3, big?: boolean) => void;
  };
  emitNoise: (pos: THREE.Vector3, radius: number, team: number, shooterId: number) => void;
  damageSoldier: (target: Soldier, dmg: number, attacker: Soldier | null, weaponName: string, isHeadshot: boolean, dist: number, part: 'head' | 'body' | 'limb') => void;
  damageVehicle: (veh: Vehicle, dmg: number, attacker: Soldier | null, weaponName: string, hitPos: THREE.Vector3, isExplosive: boolean) => void;
  onLocalPlayerShotResult?: (hitEnemy: boolean, headshot: boolean, killed: boolean, points: number) => void;
  player?: Soldier; // local player reference for whiz-by audio (optional)
  rangeTargets?: any; // TargetManager when in gun range
  onRangeTargetHit?: (info: any, dmg: number, isHead: boolean, stats: ComputedStats) => void;
}

// Ray vs vertical cylinder (approximating soldier body) + sphere for head
function rayCylinderInfiniteY(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, cx: number, cz: number, r: number, yMin: number, yMax: number): { t: number; part: 'body' | 'limb' } | null {
  const fx = ox - cx, fz = oz - cz;
  const a = dx * dx + dz * dz;
  if (a < 1e-8) return null;
  const b = 2 * (fx * dx + fz * dz);
  const c = fx * fx + fz * fz - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  let t = (-b - sq) / (2 * a);
  if (t < 0) t = (-b + sq) / (2 * a);
  if (t < 0) return null;
  const y = oy + dy * t;
  if (y < yMin || y > yMax) return null;
  const hipY = yMin + (yMax - yMin) * 0.34;
  return { t, part: y >= hipY ? 'body' : 'limb' };
}

function raySphere(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, cx: number, cy: number, cz: number, r: number): number | null {
  const fx = ox - cx, fy = oy - cy, fz = oz - cz;
  const b = 2 * (fx * dx + fy * dy + fz * dz);
  const c = fx * fx + fy * fy + fz * fz - r * r;
  const disc = b * b - 4 * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) * 0.5;
  return t >= 0 ? t : null;
}

// Axis-aligned box approximation for vehicle hull ray hit
function rayBoxSimple(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, maxT: number): number | null {
  const inv = (v: number) => (Math.abs(v) < 1e-9 ? 1e9 : 1 / v);
  const ix = inv(dx), iy = inv(dy), iz = inv(dz);
  let tmin = 0, tmax = maxT;
  let t1 = (minX - ox) * ix, t2 = (maxX - ox) * ix;
  tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
  t1 = (minY - oy) * iy; t2 = (maxY - oy) * iy;
  tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
  t1 = (minZ - oz) * iz; t2 = (maxZ - oz) * iz;
  tmin = Math.max(tmin, Math.min(t1, t2)); tmax = Math.min(tmax, Math.max(t1, t2));
  return tmin <= tmax ? tmin : null;
}

function rayBoxExitDistance(col: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, fallback: number): number {
  let tmax = fallback;
  const axis = (o: number, d: number, lo: number, hi: number) => {
    if (Math.abs(d) < 1e-8) return;
    const t1 = (lo - o) / d, t2 = (hi - o) / d;
    tmax = Math.min(tmax, Math.max(t1, t2));
  };
  tmax = Infinity;
  axis(ox, dx, col.minX, col.maxX);
  axis(oy, dy, col.minY, col.maxY);
  axis(oz, dz, col.minZ, col.maxZ);
  return Number.isFinite(tmax) && tmax > 0 ? tmax : fallback;
}

export interface ShotStatsOut {
  pellets: number;
  hitSomething: boolean;
  enemyHit: boolean;
}

export function fireHitscan(
  game: ShotGameContext,
  shooter: Soldier,
  origin: THREE.Vector3,
  baseDir: THREE.Vector3,
  stats: ComputedStats,
  weaponName: string
): ShotStatsOut {
  const isADS = shooter.isADS && shooter.adsAmount > 0.7;
  let spreadDeg = isADS ? stats.spreadAds : stats.spreadHip;
  if (shooter.stance === 'crouch') spreadDeg *= 0.82;
  else if (shooter.stance === 'prone') spreadDeg *= 0.62;
  // Moving penalty
  const speed = Math.hypot(shooter.vel.x, shooter.vel.z);
  spreadDeg *= 1 + Math.min(0.8, speed * 0.06);
  // Continuous fire bloom (accumulated on soldier via suppression-independent counter)
  const bloom = (shooter as any).bloomHeat ?? 0;
  spreadDeg *= 1 + bloom * 0.75;

  game.emitNoise(origin, stats.noiseRadius, shooter.team, shooter.id);

  // Build orthonormal basis around baseDir
  const upRef = Math.abs(baseDir.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(baseDir, upRef).normalize();
  const up = new THREE.Vector3().crossVectors(right, baseDir).normalize();

  let enemyHit = false;
  let hitSomething = false;
  let localBestResult: { hit: boolean; head: boolean; killed: boolean } = { hit: false, head: false, killed: false };

  const pellets = Math.max(1, stats.pellets);
  const spreadRad = spreadDeg * DEG2RAD;

  for (let p = 0; p < pellets; p++) {
    let dx = baseDir.x, dy = baseDir.y, dz = baseDir.z;
    if (spreadDeg > 0.0005) {
      const r = Math.sqrt(Math.random()) * spreadRad;
      const theta = Math.random() * Math.PI * 2;
      const ox = Math.cos(theta) * Math.sin(r);
      const oy = Math.sin(theta) * Math.sin(r);
      const oz = Math.cos(r);
      const vx = right.x * ox + up.x * oy + baseDir.x * oz;
      const vy = right.y * ox + up.y * oy + baseDir.y * oz;
      const vz = right.z * ox + up.z * oy + baseDir.z * oz;
      const l = Math.hypot(vx, vy, vz) || 1;
      dx = vx / l; dy = vy / l; dz = vz / l;
    }

    // Ray march with up to 1 material penetration (wood / sandbags)
    let curOx = origin.x, curOy = origin.y, curOz = origin.z;
    let maxDist = Math.max(stats.rangeFar * 2.2, 360);
    let finalEndX = curOx + dx * maxDist, finalEndY = curOy + dy * maxDist, finalEndZ = curOz + dz * maxDist;
    let penetrationsLeft = stats.armorPen > 0.12 || stats.def.category === 'LMG' ? 1 : 0;
    let penDamageMult = 1;

    for (let seg = 0; seg < 2; seg++) {
      const worldHit = game.collision.raycast(curOx, curOy, curOz, dx, dy, dz, maxDist);
      const worldDist = worldHit ? worldHit.dist : maxDist;

      // Check vehicles first (armored hulls)
      let bestT = worldDist;
      let hitSoldier: Soldier | null = null;
      let hitPart: 'head' | 'body' | 'limb' = 'body';
      let hitVehicle: Vehicle | null = null;
      let targetInfo: any = null;

      for (const s of game.soldiers) {
        if (!s.alive || s.vehicle || s.id === shooter.id || s.team === shooter.team) continue;
        // Broad phase: skip if far from ray line
        const approxX = s.pos.x - curOx, approxZ = s.pos.z - curOz;
        if (Math.hypot(approxX, approxZ) > bestT + 2.5) continue;

        const headY = s.pos.y + (s.stance === 'prone' ? 0.42 : s.stance === 'crouch' ? 1.04 : 1.56);
        const tHead = raySphere(curOx, curOy, curOz, dx, dy, dz, s.pos.x, headY, s.pos.z, 0.21);
        if (tHead !== null && tHead < bestT) {
          bestT = tHead;
          hitSoldier = s; hitPart = 'head'; hitVehicle = null; targetInfo = null;
        }
        const bodyH = s.bodyHeight() * 0.9;
        const bc = rayCylinderInfiniteY(curOx, curOy, curOz, dx, dy, dz, s.pos.x, s.pos.z, 0.34, s.pos.y, s.pos.y + bodyH);
        if (bc && bc.t < bestT) {
          bestT = bc.t;
          hitSoldier = s; hitPart = bc.part; hitVehicle = null; targetInfo = null;
        }
      }

      // Supersonic bullet whiz-by audio when enemy shots pass near the player's head
      if (!shooter.isPlayer && game.player && game.player.alive && p < 2) {
        const pl = game.player as Soldier;
        const hx = pl.pos.x - curOx, hz = pl.pos.z - curOz, hy = pl.pos.y + 1.4 - curOy;
        const tClosest = hx * dx + hy * dy + hz * dz;
        const distSqOrigin = hx * hx + hz * hz;
        if (tClosest > 0.5 && tClosest < worldDist && distSqOrigin > 144) {
          const cx = curOx + dx * tClosest - pl.pos.x, cy = curOy + dy * tClosest - (pl.pos.y + 1.4), cz = curOz + dz * tClosest - pl.pos.z;
          if (cx * cx + cy * cy + cz * cz < 1.5 * 1.5) {
            const side = (cx * right.x + cz * right.z) > 0 ? 0.65 : -0.65;
            audio.playBulletWhiz(side);
          }
        }
      }

      for (const v of game.vehicles) {
        if (!v.alive || v.team === shooter.team || v === shooter.vehicle) continue;
        const vb = v.getAABB();
        // Aircraft use a tighter core fuselage box for hitscan so ground-aimed stray bullets don't farm rotor-box corners.
        const shrink = v.isAircraft ? 0.76 : 1;
        const yPad = v.isAircraft ? (vb.cyMax - vb.cyMin) * 0.12 : 0;
        const tVeh = rayBoxSimple(curOx, curOy, curOz, dx, dy, dz, vb.cx - vb.hx * shrink, vb.cyMin + yPad, vb.cz - vb.hz * shrink, vb.cx + vb.hx * shrink, vb.cyMax, vb.cz + vb.hz * shrink, bestT);
        if (tVeh !== null && tVeh < bestT) {
          bestT = tVeh;
          hitVehicle = v; hitSoldier = null; targetInfo = null;
        }
      }

      // Gun range targets
      if (game.rangeTargets) {
        const th = game.rangeTargets.raycastAll(curOx, curOy, curOz, dx, dy, dz, bestT);
        if (th && th.dist < bestT) {
          bestT = th.dist;
          targetInfo = th; hitSoldier = null; hitVehicle = null;
        }
      }

      const endX = curOx + dx * bestT, endY = curOy + dy * bestT, endZ = curOz + dz * bestT;
      finalEndX = endX; finalEndY = endY; finalEndZ = endZ;

      // Check world penetration case: worldHit closer than soldier/vehicle/target AND penetrable
      if (!hitSoldier && !hitVehicle && !targetInfo && worldHit && worldHit.collider) {
        const col = worldHit.collider;
        const penCap = col.penetrable; // 0 solid, 0.45 sandbag, 0.9 wood
        const penPower = clamp(stats.armorPen, 0, 1);
        if (penetrationsLeft > 0 && penCap > 0 && penPower >= (1 - penCap) * 0.45) {
          penetrationsLeft--;
          penDamageMult *= clamp(0.85 - penCap * 0.35 - (1 - penPower) * 0.3, 0.22, 0.85);
          // Advance past the far exit face of the penetrated box so thick walls aren't re-hit from inside
          const exitDist = rayBoxExitDistance(col, curOx, curOy, curOz, dx, dy, dz, worldHit.dist + 4);
          const advance = Math.max(worldHit.dist + 0.05, exitDist + 0.05);
          curOx = curOx + dx * advance;
          curOy = curOy + dy * advance;
          curOz = curOz + dz * advance;
          maxDist = Math.max(1, maxDist - advance);
          if (game.fx.impactSparks) game.fx.impactSparks(endX, endY, endZ, worldHit.nx, worldHit.ny, worldHit.nz, col.material);
          continue;
        }
      }

      // Resolve the hit we found on this segment
      if (targetInfo) {
        hitSomething = true;
        localBestResult.hit = true;
        const distFromShooter = Math.hypot(endX - origin.x, endY - origin.y, endZ - origin.z);
        const dmg = damageAtDistance(stats, distFromShooter, targetInfo.part === 'head', targetInfo.part === 'limb') * penDamageMult;
        game.onRangeTargetHit?.(targetInfo, Math.round(dmg), targetInfo.part === 'head', stats);
      } else if (hitSoldier) {
        hitSomething = true;
        enemyHit = true;
        const distFromShooter = Math.hypot(endX - origin.x, endY - origin.y, endZ - origin.z);
        const isHead = hitPart === 'head';
        const wasAlive = hitSoldier.alive;
        const dmg = damageAtDistance(stats, distFromShooter, isHead, hitPart === 'limb') * penDamageMult;
        game.damageSoldier(hitSoldier, dmg, shooter, weaponName, isHead, distFromShooter, hitPart);
        game.fx.bloodHit(endX, endY, endZ);
        localBestResult = { hit: true, head: isHead || localBestResult.head, killed: (wasAlive && !hitSoldier.alive) || localBestResult.killed };
      } else if (hitVehicle) {
        hitSomething = true;
        const isAT = stats.vehicleDamage >= 25;
        game.damageVehicle(hitVehicle, stats.vehicleDamage, shooter, weaponName, new THREE.Vector3(endX, endY, endZ), isAT);
        game.fx.impactSparks(endX, endY, endZ, dx * -1, 0.5, dz * -1, 'metal');
        audio.playArmorHit(new THREE.Vector3(endX, endY, endZ));
        localBestResult.hit = true; // hitmarker for armor hits too
      } else if (worldHit) {
        hitSomething = true;
        const mat = worldHit.collider ? worldHit.collider.material : 'dirt';
        game.fx.impactSparks(worldHit.x, worldHit.y, worldHit.z, worldHit.nx, worldHit.ny, worldHit.nz, mat);
        if (Math.random() < 0.14) audio.playRicochet(new THREE.Vector3(worldHit.x, worldHit.y, worldHit.z));
        if (game.fx.addBulletHole && (worldHit.dist < 90 || game.rangeTargets)) {
          game.fx.addBulletHole(worldHit.x, worldHit.y, worldHit.z, worldHit.nx, worldHit.ny, worldHit.nz, stats.def.category === 'SG' ? 1.5 : 1);
        }
        if (worldHit.collider && worldHit.collider.hp !== undefined) {
          game.collision.damageCollider?.(worldHit.collider, damageAtDistance(stats, worldHit.dist) * 0.8);
        }
      }
      break;
    }

    // Draw tracer (every pellet for shotgun? draw 2 representative tracers for SG to keep clean)
    if (stats.pellets <= 1 || p < 2) {
      game.fx.tracer(
        origin.x + dx * 1.1, origin.y - 0.06 + dy * 1.1, origin.z + dz * 1.1,
        finalEndX, finalEndY, finalEndZ,
        stats.muzzleVelocity * 0.85
      );
    }
  }

  if (shooter.isPlayer) {
    game.onLocalPlayerShotResult?.(localBestResult.hit, localBestResult.head, localBestResult.killed, 0);
  }

  return { pellets, hitSomething, enemyHit };
}
