import * as THREE from 'three';
import type { Soldier } from '../entities/soldier';
import type { DifficultyPreset } from '../config/balance';
import { wrapAngle, lerp, clamp, DEG2RAD, RNG } from '../core/math';
import { fireHitscan } from '../combat/shooting';
import type { ShotGameContext } from '../combat/shooting';
import type { Vehicle } from '../vehicles/vehicle';
import { audio } from '../audio/audioEngine';
import { getSquadMembership, hash01 } from './squad';

export interface ObjectiveInfo {
  owner: number;
  contested: boolean;
  radius: number;
  locked: boolean;
}

export interface BotWorldContext extends ShotGameContext {
  map: { waypoints: any; collision: any };
  fx: any;
  settingsDifficulty: DifficultyPreset;
  time: number;
  getBotObjective: (bot: Soldier) => { x: number; z: number; pointId: string };
  getObjectiveInfo?: (pointId: string) => ObjectiveInfo | null;
  isObjectiveAttacker?: (bot: Soldier) => boolean;
  isPointNearAllyOwned?: (x: number, z: number, team: number) => boolean;
  throwGrenadeFromBot?: (bot: Soldier, kind: 'frag' | 'smoke', targetPos: THREE.Vector3) => boolean;
  fireBotLauncher?: (bot: Soldier, kind: 'rocket' | 'gl', dir: THREE.Vector3) => boolean;
  placeMineFromBot?: (bot: Soldier, x: number, z: number) => boolean;
  isBotVehicleTargetProtected?: (veh: Vehicle, bot: Soldier, dist: number) => boolean;
  deploySupplyCrateFromBot?: (bot: Soldier) => boolean;
  playWorldGunshot?: (bot: Soldier, category: any, suppressed: boolean) => void;
}

const MAX_VEHICLE_ENGAGERS = 2; // cap simultaneous AI anti-armor attackers per enemy vehicle
const MAX_INFANTRY_ENGAGERS = 2; // max bots deliberately shooting the same infantryman; extras pick another visible target or maneuver
const AI_GL_ARMOR_RANGE = 42;
const AI_M82_ARMOR_RANGE = 105;
const AI_AT_AIR_RANGE = 95; // unguided PF-98 effective max range against aircraft (3D distance)
const AI_AT_RIFLE_MIN_VEH_DMG = 25; // only true .50 anti-materiel rifles (Barrett 48), not AWM (14) / Mosin (12)
const COS_FOV_HALF = Math.cos(58 * DEG2RAD); // ~116° FOV cone
const COS_VEHICLE_FOV = Math.cos(78 * DEG2RAD); // vehicles are loud/large: wider awareness cone
const tmpDir = new THREE.Vector3();
const tmpEye = new THREE.Vector3();
const tmpTarget = new THREE.Vector3();
const tmpAimDir = new THREE.Vector3();
const tmpRight = new THREE.Vector3();
const tmpUp = new THREE.Vector3();
const tmpVec = new THREE.Vector3();
const WORLD_UP = new THREE.Vector3(0, 1, 0);

interface VehicleContact {
  vehicleId: number;
  x: number;
  y: number;
  z: number;
  time: number;
}

interface SteerResult {
  x: number;
  z: number;
  distToGoal: number;
  moving: boolean;
}

export class BotBrainSystem {
  private rng = new RNG(88123);
  private teamVehicleContacts = new Map<number, VehicleContact>();

  hearSound(bot: Soldier, pos: THREE.Vector3, radius: number, sourceTeam: number, _shooterId: number): void {
    if (!bot.alive || bot.isPlayer || bot.team === sourceTeam || !bot.bot || bot.vehicle) return;
    const b = bot.bot;
    const dist = Math.hypot(bot.pos.x - pos.x, bot.pos.z - pos.z);
    if (dist > radius) return;

    const uncertainty = Math.min(20, dist * 0.14);
    b.lastKnownEnemyPos.set(
      pos.x + (this.rng.next() - 0.5) * uncertainty * 2,
      pos.y,
      pos.z + (this.rng.next() - 0.5) * uncertainty * 2,
    );
    b.alertTimer = Math.max(b.alertTimer, dist < 55 ? 4 : 2.2);

    // Never pull bots off an active firefight, point capture or distant objective for every distant gunshot.
    if (b.targetEnemyId >= 0 || b.targetVehicleId >= 0 || b.state === 'cover' || b.state === 'capture') return;
    if (dist < 42 && this.rng.chance(0.28)) {
      b.state = 'investigate';
      b.investigateTimer = 2.0 + this.rng.next() * 1.2;
      b.stateTimer = 0;
      if (dist < 28) b.decisionTimer = Math.min(b.decisionTimer, 0.25);
    }
  }

  /** Share an enemy armor sighting with friendly bots (called by AI perception and game combat events). */
  reportVehicleThreat(veh: Vehicle, now: number): void {
    if (!veh.alive) return;
    const enemyTeam = veh.team === 0 ? 1 : 0;
    this.teamVehicleContacts.set(enemyTeam, { vehicleId: veh.id, x: veh.pos.x, y: veh.pos.y, z: veh.pos.z, time: now });
  }

  update(dt: number, ctx: BotWorldContext, bots: Soldier[], _frameIndex: number): void {
    const diff = ctx.settingsDifficulty;
    this.assignSquadData(ctx.soldiers, bots);

    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      // Vehicle crew are simulated by updateAIVehicle; never run infantry AI/shooting for mounted bots
      if (!bot.alive || bot.isPlayer || bot.vehicle) continue;
      const b = bot.bot!;

      b.decisionTimer -= dt;
      b.perceptionTimer -= dt;
      b.repathTimer -= dt;
      b.stateTimer += dt;
      b.reactionTimer = Math.max(0, b.reactionTimer - dt);
      b.burstCooldown = Math.max(0, b.burstCooldown - dt);
      b.aimJitterTimer -= dt;
      b.alertTimer = Math.max(0, b.alertTimer - dt);
      b.investigateTimer = Math.max(0, b.investigateTimer - dt);
      b.grenadeCooldown = Math.max(0, b.grenadeCooldown - dt);
      b.smokeCooldown = Math.max(0, b.smokeCooldown - dt);
      b.mineCooldown = Math.max(0, b.mineCooldown - dt);
      b.avoidTimer = Math.max(0, b.avoidTimer - dt);
      b.coverTimer = Math.max(0, b.coverTimer - dt);

      if (b.perceptionTimer <= 0) {
        b.perceptionTimer = 0.22 + this.rng.next() * 0.1;
        this.perceive(bot, ctx, diff, bots);
      }

      // Enforce global per-vehicle anti-armor engagement cap: closest MAX_VEHICLE_ENGAGERS bots keep the lock,
      // extra engagers drop back to infantry/objective tasks instead of dumping a 6-rocket alpha strike.
      if (b.targetVehicleId >= 0) {
        const v = ctx.vehicles.find((veh) => veh.id === b.targetVehicleId && veh.alive && veh.team !== bot.team);
        if (v) {
          const engagers = bots
            .filter((o) => o.alive && !o.vehicle && o.team === bot.team && o.bot && o.bot.targetVehicleId === v.id)
            .map((o) => ({ id: o.id, d: Math.hypot(o.pos.x - v.pos.x, o.pos.z - v.pos.z) }))
            .sort((a, b2) => (a.d - b2.d) || (a.id - b2.id));
          if (engagers.findIndex((e) => e.id === bot.id) >= MAX_VEHICLE_ENGAGERS) b.targetVehicleId = -1;
        } else {
          b.targetVehicleId = -1;
        }
      }

      let target = b.targetEnemyId >= 0
        ? ctx.soldiers.find((s) => s.id === b.targetEnemyId && s.alive && !s.vehicle && s.team !== bot.team)
        : undefined;

      // Smoke blocks sight IMMEDIATELY (every frame, not waiting for next 0.25s perception sweep).
      if (target) {
        const eyeY = bot.pos.y + bot.eyeHeight();
        const ty = target.pos.y + (target.stance === 'crouch' ? 0.85 : target.stance === 'prone' ? 0.38 : 1.25);
        if (ctx.fx.isSmokeBlockingLOS(bot.pos.x, eyeY, bot.pos.z, target.pos.x, ty, target.pos.z)) {
          b.targetEnemyId = -1;
          target = undefined;
        }
      }
      let vehTarget = b.targetVehicleId >= 0
        ? ctx.vehicles.find((v) => v.id === b.targetVehicleId && v.alive && v.team !== bot.team)
        : undefined;

      if (b.decisionTimer <= 0) {
        b.decisionTimer = 0.38 + this.rng.next() * 0.28;
        this.decide(bot, ctx, target ?? null, vehTarget ?? null, diff);
        if (bot.classId === 'support' && bot.abilityCooldown <= 0) this.considerBotMedic(bot, ctx);
      }

      // Re-fetch objective info (cheap lookup in game) for push/capture decisions.
      const objInfo = ctx.getObjectiveInfo?.(b.objectivePointId) ?? null;
      const objDist = Math.hypot(b.goalPos.x - bot.pos.x, b.goalPos.z - bot.pos.z);
      const objRadius = objInfo?.radius ?? 17;
      const objectiveSecure = objInfo ? (objInfo.owner === bot.team && !objInfo.contested) : false;
      const isAttacker = ctx.isObjectiveAttacker?.(bot) ?? false;

      // Choose between infantry and armor engagement. Point-blank infantry threats still take precedence over rockets.
      const distEnemy = target ? Math.hypot(target.pos.x - bot.pos.x, target.pos.z - bot.pos.z) : Infinity;
      const distVeh = vehTarget ? Math.hypot(vehTarget.pos.x - bot.pos.x, vehTarget.pos.z - bot.pos.z) : Infinity;
      const primaryVehDmg = bot.primaryStats.vehicleDamage;
      const rocketRange = this.rocketRangeFor(diff);
      const hasRocketAmmo = bot.classId === 'engineer' && (bot.specialLoaded > 0 || bot.specialAmmoPool > 0);
      const hasGlAmmo = bot.classId === 'assault' && (bot.specialLoaded > 0 || bot.specialAmmoPool > 0);
      const armorProtected = vehTarget ? (ctx.isBotVehicleTargetProtected?.(vehTarget, bot, distVeh) ?? false) : false;
      if (armorProtected && vehTarget) {
        b.targetVehicleId = -1;
        vehTarget = undefined;
      }
      // Aircraft range checks use 3D distance so a helicopter flying overhead is not treated as point-blank ground armor.
      const effDistVeh = vehTarget ? (vehTarget.isAircraft
        ? Math.hypot(vehTarget.pos.x - bot.pos.x, vehTarget.pos.y + 1.8 - bot.pos.y, vehTarget.pos.z - bot.pos.z)
        : Math.hypot(vehTarget.pos.x - bot.pos.x, vehTarget.pos.z - bot.pos.z)) : Infinity;
      const canRocket = hasRocketAmmo && effDistVeh <= (vehTarget?.isAircraft ? AI_AT_AIR_RANGE : rocketRange);
      const canGlArmor = hasGlAmmo && !!vehTarget && !vehTarget.isAircraft && effDistVeh < AI_GL_ARMOR_RANGE;
      const isSupportCat = bot.primaryStats.vehicleDamage < 12 && (bot.primaryStats.def.category === 'LMG' || bot.primaryStats.def.category === 'DMR');
      const smallArmsAirRange = vehTarget?.isAircraft && isSupportCat ? 82 : 28;
      const canSmallArmsArmor = primaryVehDmg >= AI_AT_RIFLE_MIN_VEH_DMG ? effDistVeh <= AI_M82_ARMOR_RANGE : effDistVeh < smallArmsAirRange;
      const vehiclePreferred = !!vehTarget && (canRocket || canGlArmor || canSmallArmsArmor)
        && !(target && (distEnemy < 13 || (distEnemy < 22 && !canRocket)));

      // Global infantry target cap (players and bots alike). Taking fire or being shot at never grants an exemption:
      // bots outside the cap drop this target and quickly look for another visible enemy or resume their squad task.
      if (target) {
        const limit = target.isPlayer ? diff.maxPlayerFocusers : MAX_INFANTRY_ENGAGERS;
        const focusers = bots
          .filter((o) => o.alive && !o.vehicle && o.team === bot.team && o.bot?.targetEnemyId === target!.id)
          .sort((a, b2) => {
            const da = Math.hypot(a.pos.x - target!.pos.x, a.pos.z - target!.pos.z);
            const db = Math.hypot(b2.pos.x - target!.pos.x, b2.pos.z - target!.pos.z);
            return (da - db) || (a.id - b2.id);
          });
        if (focusers.findIndex((f) => f.id === bot.id) >= limit) {
          b.targetEnemyId = -1;
          target = undefined;
          b.perceptionTimer = Math.min(b.perceptionTimer, 0.08);
        }
      }

      // Switch back to primary rifle once armor threat is gone or when falling back to small-arms suppression.
      if ((!vehiclePreferred || !(canRocket || canGlArmor)) && bot.slotIndex === 2 && !bot.reloading && bot.switchCooldown <= 0) {
        bot.switchSlot(0, ctx.time);
      }

      // Damaged friendly vehicle within local repair radius: engineers peel off to repair it when not in close infantry danger.
      let repairVeh: Vehicle | null = null;
      if (bot.classId === 'engineer' && !vehiclePreferred && !(target && (distEnemy < 26)) && bot.hp > 30) {
        let bestRepairScore = Infinity;
        for (const v of ctx.vehicles) {
          if (!v.alive || v.team !== bot.team || v.hp >= v.maxHp * 0.88) continue;
          const vd = Math.hypot(v.pos.x - bot.pos.x, v.pos.z - bot.pos.z);
          if (vd > 42 || (Math.abs(v.speed) > 9 && vd > 15)) continue;
          const sc = vd - (1 - v.hp / v.maxHp) * 30;
          if (sc < bestRepairScore) { bestRepairScore = sc; repairVeh = v; }
        }
      }

      // Compute movement intent first conceptually, refined by locomotion below.
      let worldMoveX = 0, worldMoveZ = 0;
      let localStrafe = 0;
      let wantSprint = false;
      let wantJump = false;
      let engagingNow = false;
      let moveFactor = 1;

      if (b.state === 'cover' && (b.coverTimer <= 0 || bot.hp > 74)) {
        b.state = target ? 'engage' : 'move';
        b.stateTimer = 0;
      }

      if (b.state === 'cover') {
        // Short tactical sidestep/cover movement (5-8m), NOT retreating 35% of enemy distance (old bug moved bots 40m backward).
        const awayX = target ? bot.pos.x - target.pos.x : -Math.sin(bot.yaw);
        const awayZ = target ? bot.pos.z - target.pos.z : -Math.cos(bot.yaw);
        const al = Math.hypot(awayX, awayZ) || 1;
        const side = b.strafeDir || (bot.id % 2 === 0 ? 1 : -1);
        worldMoveX = (awayX / al) * 0.45 + (-awayZ / al) * side * 0.85;
        worldMoveZ = (awayZ / al) * 0.45 + (awayX / al) * side * 0.85;
        bot.stance = b.coverTimer > 1.1 ? 'crouch' : 'stand';
        moveFactor = 0.85;
        if (target) {
          this.aimAndShootInfantry(bot, ctx, target, distEnemy, diff, dt, false);
          engagingNow = true;
        }
      } else if (vehiclePreferred && vehTarget) {
        // ── Anti-armor combat ──
        engagingNow = true;
        bot.stance = 'stand';
        const wantsLauncher = canRocket || canGlArmor;
        const kind: 'rocket' | 'gl' = bot.classId === 'engineer' ? 'rocket' : 'gl';

        if (wantsLauncher) {
          if (bot.slotIndex !== 2 && !bot.reloading && bot.switchCooldown <= 0) {
            bot.switchSlot(2, ctx.time);
          }
          if (bot.slotIndex === 2) {
            if (!bot.reloading && bot.specialLoaded <= 0 && bot.specialAmmoPool > 0) {
              bot.startReload(false);
            }
            this.aimAndShootLauncher(bot, ctx, vehTarget, kind, canRocket ? rocketRange : AI_GL_ARMOR_RANGE, diff, dt);
          }
        } else if (bot.slotIndex === 0) {
          // M82 .50 anti-materiel or close-range suppression fire on exposed hull (use 3D range for aircraft).
          this.aimAndShootInfantry(bot, ctx, null, effDistVeh, diff, dt, true, vehTarget);
        }

        // Standoff & evade movement: engineers hold 55-125m, assault GL holds 22-45m, never charge muzzle-first into a tank.
        const minStandoff = canRocket ? 38 : canGlArmor ? 18 : 14;
        const maxStandoff = canRocket ? rocketRange - 10 : canGlArmor ? 34 : 28;
        const awayX = (bot.pos.x - vehTarget.pos.x) / (distVeh || 1);
        const awayZ = (bot.pos.z - vehTarget.pos.z) / (distVeh || 1);
        const tanX = -awayZ * b.strafeDir, tanZ = awayX * b.strafeDir;

        b.strafeTimer -= dt;
        if (b.strafeTimer <= 0) {
          b.strafeTimer = 1.8 + this.rng.next() * 1.6;
          if (this.rng.chance(0.35)) b.strafeDir *= -1;
        }

        if (distVeh < minStandoff) {
          worldMoveX = awayX * 0.85 + tanX * 0.45;
          worldMoveZ = awayZ * 0.85 + tanZ * 0.45;
          moveFactor = 0.95;
        } else if (distVeh > maxStandoff && !target) {
          // Close distance toward standoff ring using direct steering or waypoint path to firing position.
          const ringX = vehTarget.pos.x + awayX * (canRocket ? rocketRange * 0.72 : 28);
          const ringZ = vehTarget.pos.z + awayZ * (canRocket ? rocketRange * 0.72 : 28);
          const st = this.steerToward(bot, ctx, bots, ringX, ringZ, 4, true);
          worldMoveX = st.x; worldMoveZ = st.z;
          moveFactor = 0.85;
          wantSprint = distVeh > maxStandoff + 35 && bot.suppression < 0.35;
        } else {
          worldMoveX = tanX * 0.42;
          worldMoveZ = tanZ * 0.42;
          moveFactor = 0.55;
        }

        // Emergency defensive smoke only when critically hurt and suppressed near armor (strict per-team quota in game).
        if (bot.hp < 45 && bot.suppression > 0.25 && bot.tacCount > 0 && b.smokeCooldown <= 0
          && (bot.classId === 'assault' || bot.classId === 'support') && bot.slotIndex !== 2) {
          const sx = bot.pos.x + awayX * 8, sz = bot.pos.z + awayZ * 8;
          if (ctx.throwGrenadeFromBot?.(bot, 'smoke', tmpVec.set(sx, this.mapY(ctx, sx, sz), sz))) {
            bot.tacCount--;
            b.smokeCooldown = 32;
          }
        }
        const velTowardMe = vehTarget
          ? ((-Math.sin(vehTarget.yaw) * vehTarget.speed) * (-awayX) + (-Math.cos(vehTarget.yaw) * vehTarget.speed) * (-awayZ))
          : 0;
        if (bot.classId === 'engineer' && bot.tacCount > 0 && b.mineCooldown <= 0 && distVeh < 22 && (velTowardMe > 2 || distVeh < 12)) {
          const mx = bot.pos.x - awayX * 3.2, mz = bot.pos.z - awayZ * 3.2;
          if (ctx.placeMineFromBot?.(bot, mx, mz)) {
            bot.tacCount--;
            b.mineCooldown = 24;
          }
        }
      } else if (repairVeh) {
        // ── Field vehicle repair: approach a damaged friendly vehicle and hold beside it ──
        bot.stance = 'stand';
        if (bot.slotIndex !== 0 && !bot.reloading && bot.switchCooldown <= 0) bot.switchSlot(0, ctx.time);
        const vx = repairVeh.pos.x - bot.pos.x, vz = repairVeh.pos.z - bot.pos.z;
        const dv = Math.hypot(vx, vz) || 1;
        const tx = repairVeh.pos.x - (vx / dv) * 4.6, tz = repairVeh.pos.z - (vz / dv) * 4.6;
        const st = this.steerToward(bot, ctx, bots, tx, tz, 1.5, dv > 11);
        if (st.moving) { worldMoveX = st.x; worldMoveZ = st.z; }
        moveFactor = st.moving ? 0.92 : 0;
        wantSprint = st.moving && dv > 20;
        if (target) {
          this.aimAndShootInfantry(bot, ctx, target, distEnemy, diff, dt, true);
        } else {
          bot.adsAmount = clamp(bot.adsAmount - dt * 4, 0, 1);
          bot.isADS = false;
          bot.pitch = lerp(bot.pitch, 0, clamp(dt * 4, 0, 1));
          if (!bot.reloading && bot.currentMag() < bot.currentStats().magSize * 0.5 && bot.currentReserve() > 0) bot.startReload(false);
          const faceX = st.moving ? worldMoveX : vx, faceZ = st.moving ? worldMoveZ : vz;
          if (Math.hypot(faceX, faceZ) > 0.05) {
            const dyaw = Math.atan2(-faceX, -faceZ) - bot.yaw;
            bot.yaw = wrapAngle(bot.yaw + clamp(wrapAngle(dyaw), -3.6 * dt, 3.6 * dt));
          }
        }
      } else if (target) {
        // ── Infantry firefight ──
        if (bot.slotIndex !== 0 && !bot.reloading && bot.switchCooldown <= 0) bot.switchSlot(0, ctx.time);
        engagingNow = true;

        const mustPushPoint = !objectiveSecure && b.objectivePointId !== 'none' && !b.objectivePointId.startsWith('tdm');
        const closeThreat = distEnemy < 10;

        // Attackers/cappers keep moving into the capture zone while engaging distant defenders instead of standing at 100m.
        if (mustPushPoint && objDist > objRadius * 0.78 && !closeThreat) {
          const slot = this.getFormationSlot(bot, b.goalPos.x, b.goalPos.z, objRadius, false);
          const st = this.steerToward(bot, ctx, bots, slot.x, slot.z, 1.8, true);
          worldMoveX = st.x; worldMoveZ = st.z;
          moveFactor = 0.82;
          wantSprint = st.distToGoal > 32 && distEnemy > 70 && bot.suppression < 0.35;
        } else if (mustPushPoint && objDist < objRadius + 3 && !objectiveSecure) {
          // Inside capture circle: occupy inner slots, keep pressure, never chase out of the point.
          const slot = this.getFormationSlot(bot, b.goalPos.x, b.goalPos.z, objRadius, false);
          const st = this.steerToward(bot, ctx, bots, slot.x, slot.z, 1.7, false);
          if (st.moving) { worldMoveX = st.x; worldMoveZ = st.z; }
          localStrafe = b.strafeDir * 0.25;
          moveFactor = 0.65;
        } else {
          // Free fight (point already secured, TDM, or immediate threat): use sensible weapon standoff.
          const cat = bot.primaryStats.def.category;
          const roleRangeBias = b.squadMemberIndex === 2 ? 7 : b.squadMemberIndex === 1 ? -2 : 0;
          const baseIdeal = cat === 'SR' ? 75 : cat === 'DMR' ? 52 : cat === 'LMG' ? 40 : cat === 'SMG' ? 18 : cat === 'SG' ? 13 : 28;
          const idealRange = baseIdeal + roleRangeBias;
          const fwdX = (target.pos.x - bot.pos.x) / (distEnemy || 1);
          const fwdZ = (target.pos.z - bot.pos.z) / (distEnemy || 1);
          b.strafeTimer -= dt;
          if (b.strafeTimer <= 0) {
            b.strafeTimer = 1.1 + this.rng.next() * 1.5;
            if (this.rng.chance(0.45)) b.strafeDir *= -1;
          }
          // Positional firefights instead of relentless pursuit: bots only close long gaps modestly, and never run a player down.
          const shouldCloseGap = !target.isPlayer && distEnemy > idealRange + 14;
          if (shouldCloseGap) {
            const directClear = this.clearWalkLine(ctx, bot, target.pos.x, target.pos.z);
            const st = this.steerToward(bot, ctx, bots, target.pos.x, target.pos.z, idealRange, directClear);
            worldMoveX = st.x; worldMoveZ = st.z;
            moveFactor = 0.64;
          } else if (distEnemy < 9 && cat !== 'SG') {
            worldMoveX = -fwdX * 0.5 - fwdZ * b.strafeDir * 0.6;
            worldMoveZ = -fwdZ * 0.5 + fwdX * b.strafeDir * 0.6;
            moveFactor = 0.7;
          } else {
            localStrafe = b.strafeDir * 0.38;
            moveFactor = 0.5;
          }
        }

        // Bounding overwatch: staggered short halt-and-shoot windows let squadmates fire accurately while others advance,
        // instead of every attacker moving nonstop with movement+bloom penalties against stationary LMG defenders.
        if (distEnemy > 9 && distEnemy < 88) {
          const phase = (ctx.time + (bot.id % 19) * 0.41) % 4.8;
          if (phase < 1.35) {
            worldMoveX *= 0.1; worldMoveZ *= 0.1;
            localStrafe *= 0.15;
            moveFactor = 0.12;
            wantSprint = false;
          }
        }

        bot.stance = 'stand';
        this.aimAndShootInfantry(bot, ctx, target, distEnemy, diff, dt, true);

        // Frag grenades against mid-range infantry/cover, cooldown-driven rather than frame-chance spam.
        if (bot.fragCount > 0 && b.grenadeCooldown <= 0 && distEnemy > 14 && distEnemy < 46) {
          const eyeY = bot.pos.y + 1.3;
          const dx = (target.pos.x - bot.pos.x) / (distEnemy || 1), dz = (target.pos.z - bot.pos.z) / (distEnemy || 1);
          const wallClose = ctx.map.collision.raycast(bot.pos.x, eyeY, bot.pos.z, dx, 0.25, dz, 2.5);
          if (!wallClose) {
            bot.fragCount--;
            b.grenadeCooldown = 10 + this.rng.next() * 8;
            ctx.throwGrenadeFromBot?.(bot, 'frag', tmpTarget.set(target.pos.x, target.pos.y + 0.5, target.pos.z));
          }
        }
      } else {
        // ── No infantry target ──
        bot.adsAmount = clamp(bot.adsAmount - dt * 4, 0, 1);
        bot.isADS = false;
        bot.pitch = lerp(bot.pitch, 0, clamp(dt * 3.5, 0, 1));
        bot.stance = 'stand';

        if (!bot.reloading && bot.currentMag() < bot.currentStats().magSize * 0.45 && bot.currentReserve() > 0) {
          bot.startReload(false);
        }

        let navX = b.goalPos.x, navZ = b.goalPos.z;
        let stopDist = b.state === 'capture' ? 1.5 : 2.4;
        let usePath = true;

        // Brief close-range sound investigation only; always yields back to objective quickly.
        if (b.state === 'investigate' && (b.investigateTimer <= 0 || b.alertTimer <= 0 || Math.hypot(b.lastKnownEnemyPos.x - bot.pos.x, b.lastKnownEnemyPos.z - bot.pos.z) > 52)) {
          b.state = objDist < objRadius ? 'capture' : 'move';
          b.stateTimer = 0;
        }
        if (b.state === 'investigate') {
          navX = b.lastKnownEnemyPos.x; navZ = b.lastKnownEnemyPos.z;
          stopDist = 3.5;
        } else if (b.objectivePointId && !b.objectivePointId.startsWith('tdm')) {
          // Path directly toward this squad's own sector slot instead of funneling every squad through the flag center.
          const slot = this.getFormationSlot(bot, b.goalPos.x, b.goalPos.z, objRadius, objectiveSecure);
          navX = slot.x; navZ = slot.z;
          const closeAndClear = objDist < objRadius + 18 && this.clearWalkLine(ctx, bot, slot.x, slot.z);
          usePath = !closeAndClear;
          stopDist = closeAndClear ? 1.6 : 2.4;
        } else if (b.objectivePointId.startsWith('tdm')) {
          const slot = this.getFormationSlot(bot, b.goalPos.x, b.goalPos.z, 23, true);
          if (Math.hypot(slot.x - bot.pos.x, slot.z - bot.pos.z) > 1.8) {
            navX = slot.x; navZ = slot.z;
            stopDist = 1.8;
            usePath = !this.clearWalkLine(ctx, bot, navX, navZ);
          }
        }

        const st = this.steerToward(bot, ctx, bots, navX, navZ, stopDist, usePath);
        if (st.moving) {
          worldMoveX = st.x; worldMoveZ = st.z;
          wantSprint = objDist > objRadius + 20 && b.state === 'move' && bot.suppression < 0.35;
        } else if (b.state === 'move' && objDist < objRadius) {
          b.state = 'capture';
          b.stateTimer = 0;
        } else if (b.state === 'investigate') {
          b.alertTimer = Math.min(b.alertTimer, 0.8);
        }

        // Face movement direction and throw covering smoke for assault crossings on contested approaches.
        const wLen = Math.hypot(worldMoveX, worldMoveZ);
        if (wLen > 0.05) {
          const desiredYaw = Math.atan2(-worldMoveX, -worldMoveZ);
          bot.yaw = wrapAngle(bot.yaw + clamp(wrapAngle(desiredYaw - bot.yaw), -4.2 * dt, 4.2 * dt));
        } else {
          // Idle on point: face toward nearest enemy/front threat or scan slowly.
          const contact = this.teamVehicleContacts.get(bot.team);
          if (isAttacker && objInfo && !objectiveSecure) {
            // keep facing toward center/approach
          } else if (contact && ctx.time - contact.time < 6) {
            const desiredYaw = Math.atan2(-(contact.x - bot.pos.x), -(contact.z - bot.pos.z));
            bot.yaw = wrapAngle(bot.yaw + clamp(wrapAngle(desiredYaw - bot.yaw), -1.8 * dt, 1.8 * dt));
          } else {
            bot.yaw = wrapAngle(bot.yaw + Math.sin(ctx.time * 0.7 + bot.id) * 0.35 * dt);
          }
          if (b.state === 'capture' && bot.hp < 90) bot.stance = 'crouch';
        }

        // Tactical covering smoke: assault/support only, genuinely pinned/contested, low probability and long cooldown.
        if (isAttacker && !objectiveSecure && (bot.classId === 'assault' || bot.classId === 'support')
          && objDist > 28 && objDist < 65 && bot.tacCount > 0 && b.smokeCooldown <= 0) {
          const genuinelyPinned = bot.suppression > 0.32 || bot.hp < 55 || (objInfo?.contested && objDist < 48);
          if (genuinelyPinned && this.rng.chance(0.1)) {
            const dx = b.goalPos.x - bot.pos.x, dz = b.goalPos.z - bot.pos.z;
            const dl = Math.hypot(dx, dz) || 1;
            const throwDist = Math.min(28, Math.max(16, dl * 0.5));
            const sx = bot.pos.x + (dx / dl) * throwDist, sz = bot.pos.z + (dz / dl) * throwDist;
            if (ctx.throwGrenadeFromBot?.(bot, 'smoke', tmpVec.set(sx, this.mapY(ctx, sx, sz), sz))) {
              bot.tacCount--;
              b.smokeCooldown = 40 + this.rng.next() * 15;
            }
          }
        }

        // Engineer opportunistically advances toward a nearby reported armor contact when off the objective path.
        if (!st.moving && bot.classId === 'engineer' && hasRocketAmmo) {
          const contact = this.teamVehicleContacts.get(bot.team);
          const cv = contact ? ctx.vehicles.find((v) => v.id === contact.vehicleId && v.alive && v.team !== bot.team) : undefined;
          if (contact && cv && ctx.time - contact.time < 4) {
            const cd = Math.hypot(contact.x - bot.pos.x, contact.z - bot.pos.z);
            if (!ctx.isBotVehicleTargetProtected?.(cv, bot, cd) && cd > 55 && cd < 100) {
              const ax = (bot.pos.x - contact.x) / cd, az = (bot.pos.z - contact.z) / cd;
              const ringR = rocketRange * 0.7;
              const st2 = this.steerToward(bot, ctx, bots, contact.x + ax * ringR, contact.z + az * ringR, 8, true);
              worldMoveX = st2.x; worldMoveZ = st2.z;
              wantSprint = st2.moving;
              bot.yaw = wrapAngle(bot.yaw + clamp(wrapAngle(Math.atan2(-worldMoveX, -worldMoveZ) - bot.yaw), -3 * dt, 3 * dt));
            }
          }
        }
      }

      // Convert world-space desired movement into soldier local frame (forward = -sin/-cos, right = cos/-sin).
      const wLen = Math.hypot(worldMoveX, worldMoveZ);
      if (wLen > 1) { worldMoveX /= wLen; worldMoveZ /= wLen; }
      const sinY = Math.sin(bot.yaw), cosY = Math.cos(bot.yaw);
      let moveX = worldMoveX * cosY - worldMoveZ * sinY;
      let moveZ = -worldMoveX * sinY - worldMoveZ * cosY;
      if (localStrafe !== 0 && bot.stance === 'stand') moveX += localStrafe;

      // Personal-space push also applies during combat strafing (not only path steering), preventing stacked bots.
      let pushLocalX = 0, pushLocalZ = 0;
      for (const o of bots) {
        if (o === bot || !o.alive || o.vehicle) continue;
        const dx = bot.pos.x - o.pos.x, dz = bot.pos.z - o.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.001 && d2 < 7.29) {
          const d = Math.sqrt(d2);
          const w = (2.7 - d) / 2.7;
          const px = (dx / d) * w, pz = (dz / d) * w;
          pushLocalX += px * cosY - pz * sinY;
          pushLocalZ += -px * sinY - pz * cosY;
        }
      }
      moveX += pushLocalX * 1.1;
      moveZ += pushLocalZ * 1.1;

      // Side-step bias after getting stuck.
      if (b.avoidTimer > 0) {
        moveX += b.avoidDir * 0.75;
        moveZ *= 0.6;
      }

      bot.isSprinting = wantSprint && moveZ > 0.45 && !bot.isADS && bot.stance === 'stand';
      if (moveFactor !== 1 && !bot.isSprinting) { moveX *= moveFactor; moveZ *= moveFactor; }

      // Occasional low-vault if knee-height obstacle blocks and upper body is clear.
      if (bot.grounded && b.avoidTimer > 0 && this.rng.chance(dt * 1.5)) {
        const fx = -Math.sin(bot.yaw), fz = -Math.cos(bot.yaw);
        const lowHit = ctx.map.collision.raycast(bot.pos.x, bot.pos.y + 0.55, bot.pos.z, fx, 0, fz, 1.5);
        const highHit = ctx.map.collision.raycast(bot.pos.x, bot.pos.y + 1.65, bot.pos.z, fx, 0, fz, 1.5);
        if (lowHit && !highHit) wantJump = true;
      }

      void engagingNow;
      bot.simulateLocomotion(dt, ctx.map.collision, moveX, moveZ, bot.isSprinting, wantJump);

      // Stuck detection every 2.2s: repath + sidestep bias, no teleporting backward toward nearest node.
      b.stuckTimer += dt;
      if (b.stuckTimer >= 2.2) {
        const moved = Math.hypot(bot.pos.x - b.lastCheckPos.x, bot.pos.z - b.lastCheckPos.z);
        const wantsToMove = (moveX * moveX + moveZ * moveZ) > 0.04;
        if (wantsToMove && moved < 0.85) {
          b.path = [];
          b.repathTimer = 0;
          b.avoidTimer = 1.6;
          b.avoidDir = this.rng.chance(0.5) ? -1 : 1;
          b.strafeDir = b.avoidDir;
        }
        b.lastCheckPos.copy(bot.pos);
        b.stuckTimer = 0;
      }
    }
  }

  private mapY(ctx: BotWorldContext, x: number, z: number): number {
    return typeof (ctx.map as any).heightAt === 'function' ? (ctx.map as any).heightAt(x, z) : 0;
  }

  private clearWalkLine(ctx: BotWorldContext, bot: Soldier, x: number, z: number): boolean {
    const dx = x - bot.pos.x, dz = z - bot.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.5) return true;
    const y0 = bot.pos.y + 1.05;
    const gy = this.mapY(ctx, x, z) + 1.05;
    const dirX = dx / d, dirZ = dz / d;
    // Three parallel rays account for soldier body width so string-pulling does not clip corners into walls.
    const px = -dirZ * 0.48, pz = dirX * 0.48;
    if (ctx.map.collision.raycast(bot.pos.x, y0, bot.pos.z, dx, gy - y0, dz, d)) return false;
    if (ctx.map.collision.raycast(bot.pos.x + px, y0, bot.pos.z + pz, dx, gy - y0, dz, d)) return false;
    if (ctx.map.collision.raycast(bot.pos.x - px, y0, bot.pos.z - pz, dx, gy - y0, dz, d)) return false;
    return true;
  }

  private assignSquadData(soldiers: Soldier[], bots: Soldier[]): void {
    const groupsByTeam = new Map<number, Set<number>>();
    for (const bot of bots) {
      if (!bot.bot) continue;
      const squad = getSquadMembership(bot, soldiers);
      bot.bot.squadKey = squad.key;
      bot.bot.squadGroup = squad.group;
      bot.bot.squadMemberIndex = squad.memberIndex;
      let set = groupsByTeam.get(bot.team);
      if (!set) { set = new Set(); groupsByTeam.set(bot.team, set); }
      set.add(squad.group);
    }
    for (const bot of bots) {
      if (bot.bot) bot.bot.squadGroupCount = Math.max(1, groupsByTeam.get(bot.team)?.size ?? 4);
    }
  }

  /** Four-man wedge inside a wider squad sector on the objective perimeter, keeping fireteams distinct. */
  private getFormationSlot(bot: Soldier, objX: number, objZ: number, radius: number, secureHold: boolean): { x: number; z: number } {
    const b = bot.bot!;
    const groupAngle = (b.squadGroup / Math.max(1, b.squadGroupCount)) * Math.PI * 2 + (bot.team === 1 ? 0.38 : 0) + (secureHold ? 0.12 : 0);
    const radialX = Math.cos(groupAngle), radialZ = Math.sin(groupAngle);
    const tanX = -radialZ, tanZ = radialX;
    const squadRing = secureHold ? radius * 0.76 : radius * 0.68;
    const wedge: [number, number][] = [[1.5, 0], [-1.5, -3.6], [-1.0, 3.6], [-3.0, 0]];
    const [fwd, side] = wedge[b.squadMemberIndex % wedge.length];
    let x = objX + radialX * (squadRing + fwd) + tanX * side;
    let z = objZ + radialZ * (squadRing + fwd) + tanZ * side;
    const dx = x - objX, dz = z - objZ;
    const d = Math.hypot(dx, dz);
    const maxR = radius * 0.92;
    if (d > maxR && d > 0.001) { x = objX + (dx / d) * maxR; z = objZ + (dz / d) * maxR; }
    return { x, z };
  }

  /** World-space steering along A* path or direct LOS segment, with separation and whisker obstacle avoidance. */
  private steerToward(bot: Soldier, ctx: BotWorldContext, bots: Soldier[], goalX: number, goalZ: number, stopDist: number, usePath: boolean): SteerResult {
    const b = bot.bot!;
    const goalDx = goalX - bot.pos.x, goalDz = goalZ - bot.pos.z;
    const distGoal = Math.hypot(goalDx, goalDz);
    if (distGoal <= stopDist) return { x: 0, z: 0, distToGoal: distGoal, moving: false };

    let dirX = goalDx / distGoal, dirZ = goalDz / distGoal;

    if (usePath) {
      const directShort = distGoal < 20 && this.clearWalkLine(ctx, bot, goalX, goalZ);
      if (!directShort) {
        if (b.repathTimer <= 0 || b.path.length === 0 || b.pathIndex >= b.path.length) {
          b.path = ctx.map.waypoints.findPath(bot.pos.x, bot.pos.z, goalX, goalZ) as { x: number; y: number; z: number }[];
          b.pathIndex = 0;
          b.repathTimer = 4.4 + this.rng.next() * 2.4;
        }
        let node = b.path.length > 0 ? b.path[Math.min(b.pathIndex, b.path.length - 1)] : undefined;
        if (node) {
          while (b.pathIndex < b.path.length - 1 && Math.hypot(node.x - bot.pos.x, node.z - bot.pos.z) < 3.0) {
            b.pathIndex++;
            node = b.path[b.pathIndex];
          }
          // Short string-pull: pick a further path node with clear line so bots don't zigzag back through start nodes.
          const maxLook = Math.min(b.path.length - 1, b.pathIndex + 3);
          for (let k = maxLook; k > b.pathIndex; k--) {
            const cand = b.path[k];
            if (Math.hypot(cand.x - bot.pos.x, cand.z - bot.pos.z) < 5) continue;
            if (this.clearWalkLine(ctx, bot, cand.x, cand.z)) { node = cand; b.pathIndex = k; break; }
          }
          const nx = node.x - bot.pos.x, nz = node.z - bot.pos.z;
          const nd = Math.hypot(nx, nz);
          // Partial A* fallback (unreachable goal / disconnected pocket node): once at the partial end or with a tiny
          // useless path, steer toward the REAL goal instead of orbiting a node 0.5m away.
          const lastNode = b.path[b.path.length - 1];
          const partialEnd = lastNode && Math.hypot(lastNode.x - goalX, lastNode.z - goalZ) > 18;
          const reachedPartialEnd = partialEnd && Math.hypot(lastNode.x - bot.pos.x, lastNode.z - bot.pos.z) < 4.2;
          const tinyUselessPath = b.path.length <= 1 && nd < 4.0 && distGoal > stopDist + 8;
          if (reachedPartialEnd || tinyUselessPath || nd <= 0.2) {
            dirX = goalDx / distGoal; dirZ = goalDz / distGoal;
          } else {
            dirX = nx / nd; dirZ = nz / nd;
          }
        }
      }
    } else if (!this.clearWalkLine(ctx, bot, goalX, goalZ)) {
      // Direct slot became occluded: fall back to waypoint graph once.
      if (b.repathTimer <= 0 || b.path.length === 0) {
        b.path = ctx.map.waypoints.findPath(bot.pos.x, bot.pos.z, goalX, goalZ);
        b.pathIndex = 0;
        b.repathTimer = 3.5 + this.rng.next() * 2;
      }
      const node = b.path[Math.min(b.pathIndex, Math.max(0, b.path.length - 1))];
      if (node) {
        const nx = node.x - bot.pos.x, nz = node.z - bot.pos.z, nd = Math.hypot(nx, nz) || 1;
        if (nd < 2.6 && b.pathIndex < b.path.length - 1) b.pathIndex++;
        dirX = nx / nd; dirZ = nz / nd;
      }
    }

    // Friendly separation: close-knit inside a fireteam (~3m), wider spacing between separate squads so groups do not merge.
    let sepX = 0, sepZ = 0;
    for (let j = 0; j < bots.length; j++) {
      const o = bots[j];
      if (o === bot || !o.alive || o.vehicle) continue;
      const ox = bot.pos.x - o.pos.x, oz = bot.pos.z - o.pos.z;
      const od2 = ox * ox + oz * oz;
      const sameSquad = o.bot?.squadKey === b.squadKey;
      const personalSpace = sameSquad ? 3.1 : 6.8;
      if (od2 < personalSpace * personalSpace && od2 > 0.0001) {
        const od = Math.sqrt(od2);
        const push = (personalSpace - od) / personalSpace;
        sepX += (ox / od) * push * (sameSquad ? 1.0 : 1.35);
        sepZ += (oz / od) * push * (sameSquad ? 1.0 : 1.35);
      }
    }

    // Forward obstacle whisker at knee/waist height. On contact, score a multi-angle fan by clearance + progress.
    const px = bot.pos.x, py = bot.pos.y + 1.0, pz = bot.pos.z;
    const hitAhead = ctx.map.collision.raycast(px, py, pz, dirX, 0, dirZ, 3.2);
    if (hitAhead) {
      const baseAng = Math.atan2(dirZ, dirX);
      const offsets = [0.55, -0.55, 0.95, -0.95, 1.45, -1.45, 2.15, -2.15, Math.PI];
      let bestX = dirX, bestZ = dirZ, bestScore = -Infinity;
      for (const off of offsets) {
        const a = baseAng + off * (b.avoidTimer > 0 ? b.avoidDir : 1);
        const cx = Math.cos(a), cz = Math.sin(a);
        const h = ctx.map.collision.raycast(px, py, pz, cx, 0, cz, 5.2);
        const clearance = h ? Math.max(0, h.dist - 0.5) : 5.2;
        const progress = cx * dirX + cz * dirZ;
        const score = (clearance / 5.2) * 1.6 + progress * 1.1;
        if (score > bestScore) { bestScore = score; bestX = cx; bestZ = cz; }
      }
      dirX = bestX; dirZ = bestZ;
      b.avoidTimer = Math.max(b.avoidTimer, 0.7);
    }

    // Lateral wall repulsion so parallel movement does not grind along walls/containers.
    let wallPushX = 0, wallPushZ = 0;
    const perpX = -dirZ, perpZ = dirX;
    const leftWall = ctx.map.collision.raycast(px, py, pz, perpX, 0, perpZ, 1.45);
    const rightWall = ctx.map.collision.raycast(px, py, pz, -perpX, 0, -perpZ, 1.45);
    if (leftWall) { const f = (1.45 - leftWall.dist) * 0.7; wallPushX -= perpX * f; wallPushZ -= perpZ * f; }
    if (rightWall) { const f = (1.45 - rightWall.dist) * 0.7; wallPushX += perpX * f; wallPushZ += perpZ * f; }

    const totalX = dirX + sepX * 0.85 + wallPushX, totalZ = dirZ + sepZ * 0.85 + wallPushZ;
    const tl = Math.hypot(totalX, totalZ) || 1;
    return { x: totalX / tl, z: totalZ / tl, distToGoal: distGoal, moving: true };
  }

  private aimAndShootInfantry(
    bot: Soldier,
    ctx: BotWorldContext,
    target: Soldier | null,
    dist: number,
    diff: DifficultyPreset,
    dt: number,
    allowFire: boolean,
    vehicleTarget: Vehicle | null = null,
  ): void {
    if (bot.slotIndex === 2) return; // handled by launcher branch; never shoot primary from slot 2 stats
    const b = bot.bot!;
    const vT = vehicleTarget as (Vehicle & { vel3D?: { x: number; y: number; z: number } }) | null;
    const leadT = Math.min(0.55, dist / Math.max(100, bot.primaryStats.muzzleVelocity));
    const tx = target ? target.pos.x + target.vel.x * Math.min(0.35, dist / bot.primaryStats.muzzleVelocity) * 0.6 : vehicleTarget!.pos.x + (vT?.vel3D ? vT.vel3D.x * leadT * 0.7 : 0);
    const tz = target ? target.pos.z + target.vel.z * Math.min(0.35, dist / bot.primaryStats.muzzleVelocity) * 0.6 : vehicleTarget!.pos.z + (vT?.vel3D ? vT.vel3D.z * leadT * 0.7 : 0);
    const ty = target ? target.pos.y + (target.stance === 'crouch' ? 0.78 : target.stance === 'prone' ? 0.36 : 1.22) : vehicleTarget!.pos.y + (vehicleTarget!.isAircraft ? 2.2 : 1.35) + (vT?.vel3D && vehicleTarget!.isAircraft ? vT.vel3D.y * leadT * 0.6 : 0);

    tmpTarget.set(tx, ty, tz);
    const dx = tmpTarget.x - bot.pos.x, dz = tmpTarget.z - bot.pos.z;
    const dy = tmpTarget.y - (bot.pos.y + bot.eyeHeight());
    const desiredYaw = Math.atan2(-dx, -dz);
    const desiredPitch = Math.atan2(dy, Math.hypot(dx, dz));

    const turnRate = bot.stance === 'prone' ? 2.8 : target?.isPlayer ? 4.3 : 5.4;
    const dYaw = wrapAngle(desiredYaw - bot.yaw);
    const dPitch = desiredPitch - bot.pitch;
    bot.yaw = wrapAngle(bot.yaw + clamp(dYaw, -turnRate * dt, turnRate * dt));
    bot.pitch = lerp(bot.pitch, clamp(desiredPitch, -1.15, 1.15), clamp(dt * 8.5, 0, 1));

    if (!bot.reloading && bot.currentMag() === 0) bot.startReload(false);
    else if (!bot.reloading && bot.currentMag() < bot.currentStats().magSize * 0.2 && b.burstCooldown > 0.3) bot.startReload(false);

    bot.adsAmount = clamp(bot.adsAmount + dt * 5, 0, 1);
    const moveSpeed = Math.hypot(bot.vel.x, bot.vel.z);
    bot.isADS = dist > 12 && moveSpeed < 4.4;
    if (bot.stance !== 'stand') bot.stance = 'stand';

    const cat = bot.currentStats().def.category;
    const canEngageRange = cat === 'SG' && bot.currentStats().pellets > 1 ? 34 : Math.min(diff.sightRange + 15, 185);
    // Require barrel close to the real target line (old gate allowed firing 16° off target).
    const fireCone = clamp(Math.atan2(cat === 'SG' ? 3.4 : 2.2, Math.max(8, dist)), 0.028, 0.11);
    const yawAligned = Math.abs(wrapAngle(desiredYaw - bot.yaw)) < fireCone;
    const pitchAligned = Math.abs(desiredPitch - bot.pitch) < 0.09;

    if (allowFire && dist < canEngageRange && bReady(bot) && yawAligned && pitchAligned) {
      if (bot.fireCooldown <= 0 && bot.currentMag() > 0) {
        // Shooting a player-driven vehicle (e.g. helicopter) gets the same anti-snowball burst/spread fairness as shooting the player.
        const vsPlayer = target?.isPlayer === true || (!!vehicleTarget && (vehicleTarget.playerControlled || vehicleTarget.driver?.isPlayer === true));
        this.fireBotShot(bot, ctx, diff, dist, Math.hypot(bot.vel.x, bot.vel.z) > 1.5, vsPlayer);
        bot.bot!.burstLeft--;
        if (bot.bot!.burstLeft <= 0) {
          const isAuto = bot.currentStats().fireMode === 'auto';
          const isBolt = bot.currentStats().fireMode === 'bolt';
          if (vsPlayer) {
            // Shorter controlled bursts with real breathing-room pauses so player is not deleted in one laser stream.
            const elite = diff.label === '精锐', recruit = diff.label === '新兵';
            const lo = elite ? 4 : 3, hi = elite ? 6 : 5;
            bot.bot!.burstLeft = this.rng.int(lo, hi);
            bot.bot!.burstCooldown = isBolt ? 1.4 + this.rng.next() * 0.9
              : isAuto ? (recruit ? 0.95 + this.rng.next() * 0.45 : elite ? 0.42 + this.rng.next() * 0.3 : 0.68 + this.rng.next() * 0.42)
              : (recruit ? 0.65 : 0.45) + this.rng.next() * 0.35;
          } else {
            bot.bot!.burstLeft = this.rng.int(diff.burstLength[0], diff.burstLength[1]);
            bot.bot!.burstCooldown = isAuto ? 0.2 + this.rng.next() * 0.3 : (isBolt ? 1.3 + this.rng.next() * 1.0 : 0.36 + this.rng.next() * 0.42);
          }
          // Infantry small arms are suppression against aircraft, not sustained laser tracking: longer pauses.
          if (vehicleTarget?.isAircraft) bot.bot!.burstCooldown *= 1.65;
        }
      }
    }
  }

  private aimAndShootLauncher(bot: Soldier, ctx: BotWorldContext, veh: Vehicle, kind: 'rocket' | 'gl', maxRange: number, diff: DifficultyPreset, dt: number): void {
    const b = bot.bot!;
    const speed = kind === 'rocket' ? 165 : 58;
    const gravity = kind === 'rocket' ? 3.2 : 12;
    const dist = Math.hypot(veh.pos.x - bot.pos.x, veh.pos.z - bot.pos.z);

    // Velocity estimate from vehicle 3D velocity when available (supports flying helicopters), else chassis forward * speed.
    const vAny = veh as Vehicle & { vel3D?: { x: number; y: number; z: number } };
    const vx = vAny.vel3D ? vAny.vel3D.x : -Math.sin(veh.yaw) * veh.speed;
    const vy = vAny.vel3D ? vAny.vel3D.y : 0;
    const vz = vAny.vel3D ? vAny.vel3D.z : -Math.cos(veh.yaw) * veh.speed;
    const effSpeed = veh.isAircraft ? Math.hypot(vx, vz) : Math.abs(veh.speed);
    const tFlight = Math.min(1.6, Math.hypot(veh.pos.x - bot.pos.x, veh.pos.z - bot.pos.z, veh.pos.y - bot.pos.y) / speed);
    // Unguided AT rockets lead less perfectly on fast player-piloted vehicles; AI-piloted helis get tracked better by AI gunners.
    const targetIsPlayerVeh = !!(veh.playerControlled || veh.driver?.isPlayer);
    const leadFactor = veh.isAircraft ? (targetIsPlayerVeh ? 0.42 : 0.68) : (targetIsPlayerVeh ? 0.68 : 0.88);
    const predX = veh.pos.x + vx * tFlight * leadFactor;
    const predZ = veh.pos.z + vz * tFlight * leadFactor;
    void effSpeed;
    // Ballistic drop compensation (game launcher spawns along exact dir*speed with no hidden upward boost).
    const drop = 0.5 * gravity * tFlight * tFlight;
    const aimY = veh.pos.y + (veh.isAircraft ? 2.2 : 1.35) + vy * tFlight * (veh.isAircraft ? 0.3 : 0.6) + drop;

    bot.eyePosition(tmpEye);
    tmpAimDir.set(predX - tmpEye.x, aimY - tmpEye.y, predZ - tmpEye.z).normalize();
    const desiredYaw = Math.atan2(-tmpAimDir.x, -tmpAimDir.z);
    const desiredPitch = Math.atan2(tmpAimDir.y, Math.hypot(tmpAimDir.x, tmpAimDir.z));
    const dYaw = wrapAngle(desiredYaw - bot.yaw);

    bot.yaw = wrapAngle(bot.yaw + clamp(dYaw, -3.6 * dt, 3.6 * dt));
    bot.pitch = lerp(bot.pitch, clamp(desiredPitch, -1.0, 1.0), clamp(dt * 5.5, 0, 1));
    bot.adsAmount = clamp(bot.adsAmount + dt * 4, 0, 1);
    bot.isADS = false; // keep moving speed unpenalized while launcher aiming; aim uses explicit yaw/pitch

    if (bot.slotIndex !== 2 || bot.reloading || bot.specialLoaded <= 0 || bot.fireCooldown > 0 || bot.switchCooldown > 0) return;
    if (dist > maxRange || b.reactionTimer > 0) return;
    if (Math.abs(wrapAngle(desiredYaw - bot.yaw)) > 0.07 || Math.abs(desiredPitch - bot.pitch) > 0.07) return;

    // Human gunner dispersion: player-driven vehicles get extra dispersion so AI rockets don't form laser-sniper crossfires.
    const airSpreadMult = veh.isAircraft ? (targetIsPlayerVeh ? 2.7 : 1.85) : 1;
    const playerVehMult = targetIsPlayerVeh ? diff.playerSpreadMult * 1.2 : 1;
    const spreadRad = diff.aimErrorDeg * 0.46 * (1 + dist / 210) * DEG2RAD * airSpreadMult * playerVehMult;
    tmpRight.crossVectors(tmpAimDir, WORLD_UP).normalize();
    tmpUp.crossVectors(tmpRight, tmpAimDir).normalize();
    const shotDir = tmpDir.copy(tmpAimDir)
      .addScaledVector(tmpRight, (this.rng.next() + this.rng.next() - 1) * spreadRad)
      .addScaledVector(tmpUp, (this.rng.next() + this.rng.next() - 1) * spreadRad * 0.7)
      .normalize();

    // Do not fire a rocket into a wall 1m in front of our face.
    const wallHit = ctx.map.collision.raycast(tmpEye.x, tmpEye.y - 0.1, tmpEye.z, shotDir.x, shotDir.y, shotDir.z, 1.8);
    if (wallHit) {
      b.strafeDir = b.strafeDir >= 0 ? -1 : 1;
      return;
    }
    if (ctx.fireBotLauncher?.(bot, kind, shotDir)) {
      bot.specialLoaded--;
      bot.fireCooldown = kind === 'rocket' ? 1.5 : 1.8;
      if (bot.specialLoaded <= 0 && bot.specialAmmoPool > 0 && bot.startReload(false)) {
        bot.reloadDuration *= 1.3;
        bot.reloadTimer *= 1.3;
      }
    }
  }

  private fireBotShot(bot: Soldier, ctx: BotWorldContext, diff: DifficultyPreset, dist: number, moving: boolean, targetIsPlayer = false): void {
    const stats = bot.currentStats();
    if (bot.currentMag() <= 0) return;
    bot.setCurrentMag(bot.currentMag() - 1);
    bot.fireCooldown = 60 / stats.rpm;

    bot.eyePosition(tmpEye);
    bot.forwardDir(tmpDir);

    // Human-like shot dispersion + real continuous-fire bloom (previous rewrite never accumulated bloomHeat -> laser bursts).
    const rangeFactor = dist > 70 ? 1.18 : 1;
    const prevBloom = (bot as any).bloomHeat ?? 0;
    (bot as any).bloomHeat = Math.min(0.85, prevBloom + (targetIsPlayer ? 0.11 : 0.085));
    const playerSpread = targetIsPlayer ? diff.playerSpreadMult : 1;
    const errRad = diff.aimErrorDeg * DEG2RAD * 0.48 * rangeFactor
      * (moving ? 1.22 : 0.88)
      * (bot.suppression > 0.3 ? 1.45 : 1)
      * playerSpread
      * (1 + prevBloom * 0.85);
    tmpRight.crossVectors(tmpDir, WORLD_UP).normalize();
    tmpUp.crossVectors(tmpRight, tmpDir).normalize();
    tmpAimDir.copy(tmpDir)
      .addScaledVector(tmpRight, (this.rng.next() + this.rng.next() - 1) * errRad)
      .addScaledVector(tmpUp, (this.rng.next() + this.rng.next() - 1) * errRad)
      .normalize();

    fireHitscan(ctx, bot, tmpEye, tmpAimDir, stats, stats.def.name);
    ctx.fx.muzzleFlash?.(tmpVec.copy(tmpEye).addScaledVector(tmpDir, 0.9), tmpDir, stats.def.category === 'LMG' || stats.def.category === 'SR');
    bot.mesh?.flashMuzzle();
    audio.playGunshot(stats.def.category, stats.suppressed, tmpEye, false);
  }

  private rocketRangeFor(diff: DifficultyPreset): number {
    return clamp(diff.sightRange * 0.72, 95, 128);
  }

  private considerBotMedic(bot: Soldier, ctx: BotWorldContext): void {
    let injuredScore = 0;
    for (const s of ctx.soldiers) {
      if (!s.alive || s.vehicle || s.team !== bot.team) continue;
      if (Math.hypot(s.pos.x - bot.pos.x, s.pos.z - bot.pos.z) > 9) continue;
      if (s.hp < s.maxHp * 0.78) injuredScore += s.isPlayer ? 1.5 : (s === bot ? 1 : 0.8);
    }
    if (injuredScore >= 1.2 && this.rng.chance(0.85)) {
      ctx.deploySupplyCrateFromBot?.(bot);
    }
  }

  private perceive(bot: Soldier, ctx: BotWorldContext, diff: DifficultyPreset, bots: Soldier[]): void {
    const b = bot.bot!;
    const cosFov = COS_FOV_HALF;
    const sinY = Math.sin(bot.yaw), cosY = Math.cos(bot.yaw);
    const fwdX = -sinY, fwdZ = -cosY;

    let bestScore = Infinity;
    let bestId = -1;
    let bestIsPlayer = false;
    let bestPos: THREE.Vector3 | null = null;

    const eyeY = bot.pos.y + (bot.stance === 'crouch' ? 1.1 : 1.62);
    const maxSight = diff.sightRange;

    const timeSlice = Math.floor(ctx.time / 5);
    for (const other of ctx.soldiers) {
      if (!other.alive || other.team === bot.team || other.vehicle || other.id === bot.id) continue;
      const laserBonus = !other.isADS ? other.currentStats().laserVisibilityBonus ?? 0 : 0;
      const sightForTarget = maxSight * (1 + laserBonus);
      const dx = other.pos.x - bot.pos.x, dz = other.pos.z - bot.pos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > sightForTarget * sightForTarget) continue;
      const dist = Math.sqrt(dSq);
      if (dist < 0.5) continue;
      const dirX = dx / dist, dirZ = dz / dist;
      const dot = fwdX * dirX + fwdZ * dirZ;
      const isVeryClose = other.isPlayer ? dist < 6.5 : dist < 10;
      // Being shot from outside the field of view only raises alertness; it never grants 360-degree wall-penetrating sight
      // or a target-score bonus that makes the bot abandon enemies right in front of it to chase the player.
      if (dot < cosFov && !isVeryClose) continue;

      const limit = other.isPlayer ? diff.maxPlayerFocusers : MAX_INFANTRY_ENGAGERS;
      let othersTargeting = 0;
      for (const o of bots) {
        if (o !== bot && o.alive && !o.vehicle && o.team === bot.team && o.bot?.targetEnemyId === other.id) othersTargeting++;
      }
      // Hard cap for new claims; crowded candidates are also scored down so bots choose different opponents when available.
      if (b.targetEnemyId !== other.id && othersTargeting >= limit) continue;

      const targetY = other.pos.y + (other.stance === 'crouch' ? 0.85 : other.stance === 'prone' ? 0.38 : 1.3);
      if (!ctx.map.collision.hasLineOfSight(bot.pos.x, eyeY, bot.pos.z, other.pos.x, targetY, other.pos.z)) continue;
      if (ctx.fx.isSmokeBlockingLOS(bot.pos.x, eyeY, bot.pos.z, other.pos.x, targetY, other.pos.z)) continue;

      const cat = bot.primaryStats.def.category;
      const prefRange = cat === 'SR' ? 80 : cat === 'DMR' ? 55 : cat === 'LMG' ? 40 : cat === 'SMG' ? 18 : cat === 'SG' ? 13 : 30;
      const personalBias = 0.86 + hash01(bot.id, other.id, timeSlice) * 0.28;
      const angleFactor = 1 + (1 - Math.max(-1, dot)) * 0.2; // front targets are naturally favored over peripheral ones
      let score = dist * angleFactor * personalBias + othersTargeting * 22 + Math.abs(dist - prefRange) * 0.08;
      if (b.targetEnemyId === other.id) score *= 0.84; // hysteresis prevents aim thrashing between two similar targets
      if (other.isSprinting) score *= 0.92;
      if (score < bestScore) {
        bestScore = score;
        bestId = other.id;
        bestIsPlayer = other.isPlayer;
        if (!bestPos) bestPos = new THREE.Vector3();
        bestPos.copy(other.pos);
      }
    }

    // ── Vehicle perception: independent from infantry so engineers never ignore armor in front of them ──
    let bestVehId = -1;
    let bestVehScore = Infinity;
    let bestVeh: Vehicle | null = null;
    const rocketRange = this.rocketRangeFor(diff);
    const canRocket = bot.classId === 'engineer' && (bot.specialLoaded > 0 || bot.specialAmmoPool > 0);
    const hasGlAmmo = bot.classId === 'assault' && (bot.specialLoaded > 0 || bot.specialAmmoPool > 0);
    const vehSight = canRocket ? Math.max(rocketRange, AI_AT_AIR_RANGE) : bot.primaryStats.vehicleDamage >= AI_AT_RIFLE_MIN_VEH_DMG ? AI_M82_ARMOR_RANGE : hasGlAmmo ? AI_GL_ARMOR_RANGE + 12 : 85;

    for (const v of ctx.vehicles) {
      if (!v.alive || v.team === bot.team) continue;
      const dx = v.pos.x - bot.pos.x, dz = v.pos.z - bot.pos.z;
      const dyV = v.isAircraft ? (v.pos.y + 1.8 - (bot.pos.y + 1.6)) : 0;
      const dSq = dx * dx + dz * dz + dyV * dyV; // 3D distance for aircraft: high hover != point blank
      if (dSq > vehSight * vehSight) continue;
      const dist = Math.sqrt(dSq);
      // Capability & altitude gates for aircraft: AT launchers max 95m 3D; non-AMR small arms only within 28m 3D; GL not used vs air.
      if (v.isAircraft) {
        if (canRocket) {
          if (dist > AI_AT_AIR_RANGE) continue;
        } else if (bot.primaryStats.vehicleDamage >= AI_AT_RIFLE_MIN_VEH_DMG) {
          if (dist > AI_M82_ARMOR_RANGE) continue;
        } else if (bot.primaryStats.vehicleDamage < 12 && (bot.primaryStats.def.category === 'LMG' || bot.primaryStats.def.category === 'DMR')) {
          if (dist > 85) continue;
        } else if (dist > 28) {
          continue;
        }
      }
      // Spawn/base vehicle protection and per-vehicle anti-armor squad cap
      if (ctx.isBotVehicleTargetProtected?.(v, bot, dist)) continue;
      if (b.targetVehicleId !== v.id) {
        let alreadyEngaging = 0;
        for (const o of bots) {
          if (o !== bot && o.alive && !o.vehicle && o.team === bot.team && o.bot && o.bot.targetVehicleId === v.id) alreadyEngaging++;
        }
        if (alreadyEngaging >= MAX_VEHICLE_ENGAGERS) continue;
      }
      const dot = dist > 0.5 ? (fwdX * dx + fwdZ * dz) / dist : 1;
      const contact = this.teamVehicleContacts.get(bot.team);
      const sharedFresh = contact && contact.vehicleId === v.id && ctx.time - contact.time < 4;
      if (dot < COS_VEHICLE_FOV && dist > 38 && !sharedFresh) continue;

      const vAimY = v.pos.y + (v.isAircraft ? 2.1 : 1.55);
      if (!ctx.map.collision.hasLineOfSight(bot.pos.x, eyeY, bot.pos.z, v.pos.x, vAimY, v.pos.z)) continue;
      if (ctx.fx.isSmokeBlockingLOS(bot.pos.x, eyeY, bot.pos.z, v.pos.x, vAimY, v.pos.z)) continue;

      let vScore = v.isAircraft ? dist * 1.45 : dist;
      if (canRocket) vScore *= 0.78;
      else if (bot.primaryStats.vehicleDamage >= AI_AT_RIFLE_MIN_VEH_DMG) vScore *= 0.85;
      else if (hasGlAmmo && dist < AI_GL_ARMOR_RANGE) vScore *= 0.9;
      else vScore += 100;
      if (vScore < bestVehScore) {
        bestVehScore = vScore; bestVehId = v.id; bestVeh = v;
      }
    }

    if (bestVeh && bestVehId >= 0) {
      this.reportVehicleThreat(bestVeh, ctx.time);
      b.lastKnownVehiclePos.set(bestVeh.pos.x, bestVeh.pos.y, bestVeh.pos.z);
    }
    if (b.targetVehicleId !== bestVehId) {
      if (bestVehId >= 0) b.reactionTimer = Math.max(b.reactionTimer, 0.85 + this.rng.next() * 0.65);
      b.targetVehicleId = bestVehId;
    }

    if (bestId >= 0 && bestPos) {
      const gapSinceSeen = b.lastSeenTargetId === bestId ? ctx.time - b.lastSeenTargetTime : 999;
      b.lastSeenTargetId = bestId;
      b.lastSeenTargetTime = ctx.time;
      if (b.targetEnemyId !== bestId) {
        const baseReact = diff.reactionTime[0] + this.rng.next() * (diff.reactionTime[1] - diff.reactionTime[0]);
        if (bestIsPlayer) {
          // Full spotting reaction on first sight and on re-peek (no 0.15s snap-shot after ducking behind cover).
          const elite = diff.label === '精锐';
          const rePeekFloor = gapSinceSeen < 4 ? (elite ? diff.playerMinReaction : Math.max(0.55, diff.playerMinReaction)) : 0.35;
          b.reactionTimer = Math.max(b.reactionTimer, baseReact * diff.playerReactionMult, diff.playerMinReaction, rePeekFloor);
          b.burstLeft = elite ? this.rng.int(4, 6) : this.rng.int(3, 4);
        } else {
          b.reactionTimer = Math.max(b.reactionTimer, baseReact);
          b.burstLeft = this.rng.int(diff.burstLength[0], diff.burstLength[1]);
        }
        b.burstCooldown = 0.05;
      }
      b.targetEnemyId = bestId;
      b.lastKnownEnemyPos.copy(bestPos);
      b.alertTimer = 5;
      if (b.state === 'move' || b.state === 'capture' || b.state === 'investigate') {
        b.state = 'engage';
        b.stateTimer = 0;
      }
    } else {
      if (b.targetEnemyId >= 0) {
        const lostId = b.targetEnemyId;
        const playerId = ctx.soldiers.find((p) => p.isPlayer)?.id ?? -1;
        b.targetEnemyId = -1;
        b.reactionTimer = Math.max(b.reactionTimer, lostId === playerId ? 0.45 : 0.15);
      }
      if (b.state === 'engage') {
        b.state = 'move';
        b.stateTimer = 0;
        b.repathTimer = Math.min(b.repathTimer, 0.5);
      }
    }
  }

  private decide(bot: Soldier, ctx: BotWorldContext, target: Soldier | null, vehTarget: Vehicle | null, _diff: DifficultyPreset): void {
    const b = bot.bot!;

    // Low HP self-preservation only against nearby infantry; armor threat should be killed/smoked, not crouched at.
    if (bot.hp < 32 && target && b.state !== 'cover') {
      const td = Math.hypot(target.pos.x - bot.pos.x, target.pos.z - bot.pos.z);
      if (td < 60 && this.rng.chance(0.35)) {
        b.state = 'cover';
        b.coverTimer = 1.8 + this.rng.next() * 1.2;
        bot.stance = 'crouch';
        b.strafeDir = this.rng.chance(0.5) ? -1 : 1;
        b.repathTimer = 0;
        return;
      }
    }
    if (b.state === 'cover') return;

    const obj = ctx.getBotObjective(bot);
    const oldPointId = b.objectivePointId;
    const goalShifted = Math.hypot(b.goalPos.x - obj.x, b.goalPos.z - obj.z) > 24;
    b.objectivePointId = obj.pointId;
    b.goalPos.set(obj.x, this.mapY(ctx, obj.x, obj.z), obj.z);

    const objInfo = ctx.getObjectiveInfo?.(obj.pointId) ?? null;
    const objDist = Math.hypot(obj.x - bot.pos.x, obj.z - bot.pos.z);
    const radius = objInfo?.radius ?? 17;
    const secured = objInfo ? (objInfo.owner === bot.team && !objInfo.contested) : false;
    const isCaptureGoal = obj.pointId !== 'none' && !obj.pointId.startsWith('tdm');

    if (oldPointId !== obj.pointId || goalShifted) {
      b.path = [];
      b.repathTimer = 0;
    }

    if (target || (vehTarget && this.shouldTrackVehicleInMove(bot, vehTarget, bot.pos.distanceTo(vehTarget.pos)))) {
      const closeThreat = target && Math.hypot(target.pos.x - bot.pos.x, target.pos.z - bot.pos.z) < 10;
      if (isCaptureGoal && !secured && objDist > radius * 0.8 && !closeThreat) {
        // Combat while advancing: locomotion keeps following objective path under fire.
        if (b.state !== 'capture') { b.state = 'move'; b.stateTimer = 0; }
      } else if (isCaptureGoal && objDist < radius + 2 && !secured) {
        b.state = 'capture';
      } else if (b.state !== 'investigate' || b.investigateTimer <= 0) {
        b.state = 'engage';
      }
      return;
    }

    if (b.state === 'investigate' && b.investigateTimer > 0 && b.alertTimer > 0) {
      return;
    }

    if (isCaptureGoal && objDist < radius * 0.92) {
      if (b.state !== 'capture') { b.state = 'capture'; b.stateTimer = 0; }
    } else if (b.state !== 'move') {
      b.state = 'move';
      b.stateTimer = 0;
      b.repathTimer = Math.min(b.repathTimer, 0.5);
    } else if (b.stateTimer > 8) {
      b.repathTimer = 0;
      b.stateTimer = 0;
    }
  }

  private shouldTrackVehicleInMove(bot: Soldier, veh: Vehicle, dist: number): boolean {
    const isAir = veh.isAircraft;
    if (bot.classId === 'engineer' && (bot.specialLoaded > 0 || bot.specialAmmoPool > 0)) return dist < (isAir ? AI_AT_AIR_RANGE : 128);
    if (bot.primaryStats.vehicleDamage >= AI_AT_RIFLE_MIN_VEH_DMG) return dist < AI_M82_ARMOR_RANGE;
    if (isAir && bot.primaryStats.vehicleDamage < 12 && (bot.primaryStats.def.category === 'LMG' || bot.primaryStats.def.category === 'DMR')) return dist < 82;
    return dist < 28;
  }

  decayBloom(bots: Soldier[], dt: number): void {
    for (const bot of bots) {
      if ((bot as any).bloomHeat) {
        (bot as any).bloomHeat = Math.max(0, (bot as any).bloomHeat - dt * 3.2);
      }
    }
  }
}

function bReady(bot: Soldier): boolean {
  const b = bot.bot!;
  return b.reactionTimer <= 0 && b.burstCooldown <= 0 && !bot.reloading && bot.switchCooldown <= 0;
}

