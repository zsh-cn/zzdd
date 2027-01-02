import * as THREE from 'three';
import type { CollisionWorld } from '../world/collision';
import type { VehiclePad } from '../world/maps';
import type { TeamId } from '../config/balance';
import { VehicleMesh } from './vehicleMesh';
import type { VehicleType } from './vehicleMesh';
import type { Soldier } from '../entities/soldier';
import { clamp, lerp, wrapAngle, angleDiffHelper } from './vehicleMathHelper';

export type { VehicleType } from './vehicleMesh';

export interface VehicleAABB {
  cx: number;
  cyMin: number;
  cyMax: number;
  cz: number;
  hx: number;
  hz: number;
}

export class Vehicle {
  id: number;
  type: VehicleType;
  team: TeamId;
  pad: VehiclePad;
  mesh: VehicleMesh;
  inScene = false;

  pos = new THREE.Vector3();
  yaw = 0;
  slopePitch = 0;
  bankAngle = 0;
  speed = 0; // signed forward speed (m/s) for HUD/AI ground lead
  velAir = new THREE.Vector3(); // helicopter 3D airspeed
  vel3D = new THREE.Vector3(); // world velocity vector for ballistic lead prediction
  turretYaw = 0; // world angle
  turretPitch = 0;
  zoomWide = false; // N key toggles wide/low-zoom vehicle optic mode

  hp: number;
  maxHp: number;
  alive = true;
  wreckTimer = 0;
  respawnTimer = 0;
  wreckFallAcc = 0; // time spent falling as airborne wreck
  wreckLandedExploded = false;
  flareTimer = 0; // active infrared countermeasure window (spoofs incoming SAMs)
  damageSmokeAcc = 0;
  lastDamageTime = -100; // game time when last hit, used for out-of-combat repair lockouts
  repairRate = 0; // current hull HP/s being restored (for HUD & diagnostics)
  lastWeaponFireTime = -100; // game time of last offensive weapon shot (pauses home airspace protection)
  lastInHomeAirspaceTime = -100; // last game time the aircraft was inside protected home airspace (IFF delay for AI AA)
  aaThreatUntil = 0; // HUD warning window while an enemy AI AA gunner is tracking this aircraft
  aaThreatDist = 0; // distance to the AA threat for HUD display
  aiDmgWindowStart = -10; // rolling 2s window for attenuating saturated AI crossfire on player helicopter
  aiDmgWindowAccum = 0;

  driver: Soldier | null = null; // soldier sitting in driver seat (player or bot)
  playerControlled = false;
  aiPatrol = false; // marked AI-patrol armor: keeps/replaces an AI crew driver on spawn & respawn
  aiCrewCheckTimer = 2;
  aiOrbitPhase = 0; // orbit angle offset for AI helicopters
  aiBurstLeft = 0; // AI AA burst counter
  aiBurstPause = 0;

  weaponMode = 0; // 0 = main cannon/autocannon/flak, 1 = coax MG / rocket pod / SAM
  heMode = true; // MBT: true HE, false AP
  mainCooldown = 0;
  mainReload = 0;
  mainReloadDuration: number;
  baseReloadDuration: number;
  reloadWeaponMode = 0; // which weapon slot the active mainReload timer refills
  beltAmmo = 60; // main gun ready magazine/belt
  beltMax = 60;
  coaxMag = 150; // secondary magazine (coax rounds, heli rockets or SAM count)
  coaxMagMax = 150;
  shotSide = false; // alternates twin barrels / left-right pods
  lockedTargetId: number | null = null; // SAM target currently tracked by player

  smokeCharges = 2;
  smokeCooldown = 0;

  // AI navigation
  aiGoal = new THREE.Vector3();
  aiGoalKey = '';
  aiGoalReevalTimer = 0;
  aiHoldTimer = 0;
  aiPath: { x: number; z: number }[] = [];
  aiPathIndex = 0;
  aiTargetVehId = -1;
  aiRamCooldown = 0;
  aiRepathTimer = 0;
  aiStuckTimer = 0;
  aiReverseTimer = 0;
  aiDetourTimer = 0;
  aiDetourDir = 1;
  aiStuckTimeNoProgress = 0;
  aiEscapeSteer = 1;
  aiPivotTimer = 0;
  aiGoalAge = 0;
  aiProgressTimer = 0;
  aiProgressAnchorX = 0;
  aiProgressAnchorZ = 0;
  aiRecoveryCount = 0;
  aiLastRecoveryTime = -100;
  aiGoalCheckTimer = 0;
  aiGoalStartDist = 0;
  aiNoGoalCycles = 0;
  aiEnteredCombatZone = false;
  aiFireCooldown = 1;
  aiMissileCooldown = 4;
  lastDriveCollided = false;
  lastDriveBlocked = false;

  get isAircraft(): boolean {
    return this.type === 'heli';
  }

  get isStatic(): boolean {
    return this.type === 'aa_gun';
  }

  get maxSpeed(): number {
    switch (this.type) {
      case 'mbt': return 17;
      case 'ifv': return 24;
      case 'aa': return 25;
      case 'heli': return 46;
      case 'aa_gun': return 0;
    }
  }

  get minPitch(): number {
    if (this.type === 'aa' || this.type === 'aa_gun') return -0.08;
    if (this.type === 'heli') return -0.95;
    return -0.22;
  }

  get maxPitch(): number {
    if (this.type === 'aa' || this.type === 'aa_gun') return 1.40; // ~80° elevation
    if (this.type === 'heli') return 0.8;
    return 0.42;
  }

  get opticZoom(): number {
    if (this.zoomWide) return 1.35;
    switch (this.type) {
      case 'heli': return 2.4;
      case 'aa': return 1.8;
      case 'aa_gun': return 2.0;
      default: return 2.8;
    }
  }

  get armorName(): string {
    switch (this.type) {
      case 'mbt': return '主战坦克 MBT';
      case 'ifv': return '步兵战车 IFV';
      case 'aa': return 'PGZ-09 自行高射炮';
      case 'heli': return 'WZ-19 武装直升机';
      case 'aa_gun': return '双联57mm高射炮';
    }
  }

  constructor(id: number, type: VehicleType, team: TeamId, pad: VehiclePad, scene: THREE.Scene) {
    this.id = id;
    this.type = type;
    this.team = team;
    this.pad = { ...pad };
    // Reinforced armor package: higher base hull HP across all vehicles (better survivability under fire).
    switch (type) {
      case 'mbt':
        this.maxHp = 1680; this.baseReloadDuration = 3.4; this.beltMax = 1; this.coaxMagMax = 150; break;
      case 'ifv':
        this.maxHp = 980; this.baseReloadDuration = 4.5; this.beltMax = 60; this.coaxMagMax = 150; break;
      case 'heli':
        this.maxHp = 1200; this.baseReloadDuration = 4.0; this.beltMax = 45; this.coaxMagMax = 16; break;
      case 'aa':
        this.maxHp = 920; this.baseReloadDuration = 4.2; this.beltMax = 80; this.coaxMagMax = 4; break;
      case 'aa_gun':
        this.maxHp = 960; this.baseReloadDuration = 4.4; this.beltMax = 40; this.coaxMagMax = 4; break;
    }
    this.hp = this.maxHp;
    this.mainReloadDuration = this.baseReloadDuration;
    this.beltAmmo = this.beltMax;
    this.coaxMag = this.coaxMagMax;
    this.mesh = new VehicleMesh(type, team);
    this.mesh.root.visible = false;
    scene.add(this.mesh.root);
    this.scene = scene;
    this.resetAtPad();
  }

  private scene: THREE.Scene;

  resetAtPad(): void {
    this.team = this.pad.team; // restored to pad/neutral spawn identity on fresh respawn
    this.pos.set(this.pad.x, 0, this.pad.z);
    this.yaw = this.pad.yaw;
    this.turretYaw = this.pad.yaw;
    this.turretPitch = 0;
    this.slopePitch = 0;
    this.bankAngle = 0;
    this.velAir.set(0, 0, 0);
    this.vel3D.set(0, 0, 0);
    this.aiReverseTimer = 0;
    this.aiDetourTimer = 0;
    this.aiStuckTimer = 0;
    this.lastDriveCollided = false;
    this.lastDriveBlocked = false;
    this.aiFireCooldown = 1;
    this.aiMissileCooldown = 4 + (this.id % 5);
    this.aiBurstLeft = 0;
    this.aiBurstPause = 0;
    this.aiPath = [];
    this.aiPathIndex = 0;
    this.aiRepathTimer = 0;
    this.aiGoalKey = '';
    this.aiGoalReevalTimer = 0;
    this.aiHoldTimer = 0;
    this.aiRamCooldown = 0;
    this.aiStuckTimeNoProgress = 0;
    this.aiPivotTimer = 0;
    this.aiGoalAge = 0;
    this.aiProgressTimer = 0;
    this.aiProgressAnchorX = this.pos.x;
    this.aiProgressAnchorZ = this.pos.z;
    this.aiRecoveryCount = 0;
    this.aiLastRecoveryTime = -100;
    this.aiGoalCheckTimer = 0;
    this.aiGoalStartDist = 0;
    this.aiNoGoalCycles = 0;
    this.aiEnteredCombatZone = false;
    this.wreckFallAcc = 0;
    this.wreckLandedExploded = false;
    this.flareTimer = 0;
    this.speed = 0;
    this.hp = this.maxHp;
    this.alive = true;
    this.lastDamageTime = -100;
    this.repairRate = 0;
    this.lastWeaponFireTime = -100;
    this.lastInHomeAirspaceTime = -100;
    this.aaThreatUntil = 0;
    this.aaThreatDist = 0;
    this.aiDmgWindowStart = -10;
    this.aiDmgWindowAccum = 0;
    this.wreckTimer = 0;
    this.respawnTimer = 0;
    this.driver = null;
    this.playerControlled = false;
    this.reloadWeaponMode = 0;
    this.mainReloadDuration = this.baseReloadDuration;
    this.beltAmmo = this.beltMax;
    this.coaxMag = this.coaxMagMax;
    this.mainReload = 0;
    this.mainCooldown = 0;
    this.smokeCharges = 2;
    this.smokeCooldown = 0;
    this.weaponMode = 0;
    this.zoomWide = false;
    this.lockedTargetId = null;
    this.shotSide = false;
    this.mesh.muzzleFlash.visible = false;
    this.mesh.turretGroup.rotation.set(0, 0, 0);
    this.mesh.barrelGroup.rotation.set(0, 0, 0);
  }

  spawnGrounded(groundY: number): void {
    this.pos.y = groundY;
    this.mesh.root.visible = true;
    this.mesh.root.position.copy(this.pos);
    this.inScene = true;
  }

  forwardDir(out: THREE.Vector3): THREE.Vector3 {
    return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  turretForwardDir(out: THREE.Vector3): THREE.Vector3 {
    const cp = Math.cos(this.turretPitch);
    return out.set(-Math.sin(this.turretYaw) * cp, Math.sin(this.turretPitch), -Math.cos(this.turretYaw) * cp).normalize();
  }

  getTurretWorldPos(out: THREE.Vector3): THREE.Vector3 {
    this.mesh.root.updateMatrixWorld(true);
    return this.mesh.turretGroup.getWorldPosition(out);
  }

  getMuzzleWorldPos(out: THREE.Vector3, alternate = false): THREE.Vector3 {
    this.mesh.root.updateMatrixWorld(true);
    if (alternate) {
      this.shotSide = !this.shotSide;
      return (this.shotSide ? this.mesh.barrelTipRight : this.mesh.barrelTipLeft).getWorldPosition(out);
    }
    return this.mesh.barrelTip.getWorldPosition(out);
  }

  getPodWorldPos(out: THREE.Vector3, alternate = true): THREE.Vector3 {
    this.mesh.root.updateMatrixWorld(true);
    if (this.mesh.podTipLeft && this.mesh.podTipRight) {
      if (alternate) this.shotSide = !this.shotSide;
      return (this.shotSide ? this.mesh.podTipRight : this.mesh.podTipLeft).getWorldPosition(out);
    }
    return this.mesh.coaxTip.getWorldPosition(out);
  }

  getCoaxWorldPos(out: THREE.Vector3): THREE.Vector3 {
    this.mesh.root.updateMatrixWorld(true);
    return this.mesh.coaxTip.getWorldPosition(out);
  }

  /** World-space axis-aligned bounding box for hitscan / ballistic hull collision. */
  getAABB(out?: VehicleAABB): VehicleAABB {
    const res = out ?? { cx: 0, cyMin: 0, cyMax: 0, cz: 0, hx: 0, hz: 0 };
    let hw = 1.8, hl = 3.7, czLocal = 0, yOff = 0, h = 2.9;
    switch (this.type) {
      case 'mbt': hw = 1.85; hl = 3.7; h = 2.95; break;
      case 'ifv': hw = 1.7; hl = 3.45; h = 2.95; break;
      case 'aa': hw = 1.85; hl = 3.45; h = 3.3; break;
      case 'aa_gun': hw = 1.35; hl = 1.35; h = 2.8; break;
      case 'heli': hw = 2.5; hl = 4.8; czLocal = 0.8; yOff = 0.25; h = 3.5; break;
    }
    const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
    res.cx = this.pos.x + sinY * czLocal;
    res.cz = this.pos.z + cosY * czLocal;
    res.hx = Math.max(1.0, hw * Math.abs(cosY) + hl * Math.abs(sinY));
    res.hz = Math.max(1.0, hw * Math.abs(sinY) + hl * Math.abs(cosY));
    res.cyMin = this.pos.y + yOff;
    res.cyMax = this.pos.y + yOff + h;
    return res;
  }

  /**
   * Integrates vehicle motion with throttle (-1..1), steer (-1 left.. +1 right -> we pass left positive below).
   * steerLeft positive means turning left (yaw increases).
   */
  integrateDrive(dt: number, collision: CollisionWorld, throttle: number, steerLeft: number): void {
    if (!this.alive || this.isStatic) {
      this.speed = 0;
      if (this.isStatic) this.vel3D.set(0, 0, 0);
      return;
    }
    const maxSpd = this.maxSpeed * (throttle < 0 ? 0.5 : 1);
    const targetSpeed = throttle * maxSpd;
    const accel = this.type === 'mbt' ? 8.5 : 13;
    if (Math.abs(throttle) < 0.05) {
      this.speed = lerp(this.speed, 0, clamp(dt * 3.2, 0, 1));
    } else {
      const diff = targetSpeed - this.speed;
      this.speed += Math.sign(diff) * Math.min(Math.abs(diff), accel * dt);
    }

    // Turning rate slows slightly at high speed but allows stationary pivot
    const spdFactor = 0.55 + Math.min(1, Math.abs(this.speed) / 10) * 0.5;
    const turnRate = this.type === 'mbt' ? 0.72 : this.type === 'aa' ? 1.12 : 1.05;
    this.yaw += steerLeft * turnRate * spdFactor * dt;

    // Resolve hull rectangle using 3 circles along longitudinal axis
    const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
    const localPts = [2.3, 0, -2.3]; // local Z offsets (+2.3 is rear, -2.3 front)
    const prevX = this.pos.x, prevZ = this.pos.z;
    const proposedX = prevX + (-sinY) * this.speed * dt;
    const proposedZ = prevZ + (-cosY) * this.speed * dt;

    let anyHit = false;
    const r = 1.95;
    // Two relaxation passes push the 3-circle hull footprint fully out of walls/corners.
    let curX = proposedX, curZ = proposedZ;
    for (let pass = 0; pass < 2; pass++) {
      let cxSum = 0, czSum = 0;
      for (const lz of localPts) {
        const pt = { x: curX + lz * sinY, z: curZ + lz * cosY };
        const hit = collision.pushCircleOut(pt, this.pos.y, 2.4, r);
        if (hit) anyHit = true;
        cxSum += pt.x - lz * sinY;
        czSum += pt.z - lz * cosY;
      }
      curX = cxSum / 3;
      curZ = czSum / 3;
    }
    this.pos.x = curX;
    this.pos.z = curZ;
    this.lastDriveCollided = anyHit;

    const expectedDist = Math.abs(this.speed) * dt;
    const actualForward = (this.pos.x - prevX) * (-sinY) + (this.pos.z - prevZ) * (-cosY);
    const moveDir = this.speed >= 0 ? 1 : -1;
    this.lastDriveBlocked = anyHit && expectedDist > 1e-4 && (actualForward * moveDir) < expectedDist * 0.45;
    if (anyHit) {
      this.speed *= this.lastDriveBlocked ? 0.88 : 0.96;
    }

    const groundY = collision.terrainHeight(this.pos.x, this.pos.z);
    this.pos.y = lerp(this.pos.y, groundY, clamp(dt * 14, 0, 1));

    // Slope visual pitch
    const fx = this.pos.x - sinY * 2.8, fz = this.pos.z - cosY * 2.8;
    const bx = this.pos.x + sinY * 2.8, bz = this.pos.z + cosY * 2.8;
    const hFront = collision.terrainHeight(fx, fz);
    const hBack = collision.terrainHeight(bx, bz);
    this.slopePitch = lerp(this.slopePitch, Math.atan2(hFront - hBack, 5.6), clamp(dt * 8, 0, 1));
    this.bankAngle = lerp(this.bankAngle, 0, clamp(dt * 6, 0, 1));
    this.vel3D.set(-Math.sin(this.yaw) * this.speed, 0, -Math.cos(this.yaw) * this.speed);
  }

  /**
   * Arcade hover-assist helicopter flight model:
   * - fwdIn: +1 forward (along hull heading), -1 reverse/brake
   * - strafeRight: +1 right lateral thrust, -1 left
   * - vertIn: +1 climb, -1 descend, 0 altitude hold
   * - targetYaw: desired heading from mouse/camera yaw (hull turns smoothly toward it)
   */
  integrateFlight(dt: number, collision: CollisionWorld, fwdIn: number, strafeRight: number, vertIn: number, targetYaw: number): void {
    if (!this.alive) return;
    const prevX = this.pos.x, prevY = this.pos.y, prevZ = this.pos.z;
    const prevYaw = this.yaw;

    const dyaw = wrapAngle(targetYaw - this.yaw);
    this.yaw = wrapAngle(this.yaw + clamp(dyaw, -1.75 * dt, 1.75 * dt));
    const yawRate = wrapAngle(this.yaw - prevYaw) / Math.max(dt, 1e-4);

    const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
    // Forward = (-sinY, 0, -cosY); Right = (cosY, 0, -sinY)
    const fwdSpeedMax = fwdIn >= 0 ? 44 : 18;
    const desVX = -sinY * fwdIn * fwdSpeedMax + cosY * strafeRight * 20;
    const desVZ = -cosY * fwdIn * fwdSpeedMax - sinY * strafeRight * 20;
    const accelLerp = clamp(dt * 2.7, 0, 1);
    this.velAir.x = lerp(this.velAir.x, desVX, accelLerp);
    this.velAir.z = lerp(this.velAir.z, desVZ, accelLerp);
    this.velAir.y = lerp(this.velAir.y, vertIn * 14, clamp(dt * (vertIn === 0 ? 8.5 : 3.8), 0, 1));

    let nx = prevX + this.velAir.x * dt;
    let ny = prevY + this.velAir.y * dt;
    let nz = prevZ + this.velAir.z * dt;

    // Battlefield airspace boundary (soft wall pushback)
    const bound = 316;
    if (Math.abs(nx) > bound) { nx = Math.sign(nx) * bound; this.velAir.x = 0; }
    if (Math.abs(nz) > bound) { nz = Math.sign(nz) * bound; this.velAir.z = 0; }

    // Ground clearance over local terrain footprint
    const groundY = Math.max(
      collision.terrainHeight(nx, nz),
      collision.terrainHeight(nx + 1.8, nz),
      collision.terrainHeight(nx - 1.8, nz),
      collision.terrainHeight(nx, nz + 1.8),
      collision.terrainHeight(nx, nz - 1.8),
    );
    const minY = groundY + 0.1;
    const maxY = groundY + 78; // flight ceiling AGL
    if (ny < minY) { ny = minY; this.velAir.y = Math.max(0, this.velAir.y); }
    if (ny > maxY) { ny = maxY; this.velAir.y = Math.min(0, this.velAir.y); }

    // Fuselage volume vs walls / buildings (3-point hull footprint)
    const localPts = [-2.2, 0, 2.2];
    let hitWall = false;
    let curX = nx, curZ = nz;
    const r = 2.6, yBottom = ny + 0.4, hullH = 2.7;
    for (let pass = 0; pass < 2; pass++) {
      let cxSum = 0, czSum = 0;
      for (const lz of localPts) {
        const pt = { x: curX + lz * sinY, z: curZ + lz * cosY };
        if (collision.pushCircleOut(pt, yBottom, hullH, r)) hitWall = true;
        cxSum += pt.x - lz * sinY;
        czSum += pt.z - lz * cosY;
      }
      curX = cxSum / localPts.length;
      curZ = czSum / localPts.length;
    }
    nx = curX; nz = curZ;

    // Landing on solid rooftops / blocking descent into roofs, and ceiling above rotor mast
    if (ny < prevY && collision.isPointInsideSolid(nx, ny + 0.45, nz)) {
      ny = Math.max(minY, prevY);
      this.velAir.y = Math.max(0, this.velAir.y);
    }
    if (ny > prevY && collision.isPointInsideSolid(nx, ny + 4.1, nz)) {
      ny = prevY;
      this.velAir.y = 0;
    }
    if (collision.isPointInsideSolid(nx, ny + 1.9, nz)) {
      nx = prevX; nz = prevZ;
      this.velAir.x = 0; this.velAir.z = 0;
    }

    this.pos.set(nx, ny, nz);
    // Recompute realized velocity after collisions so lead prediction & HUD stay truthful
    this.velAir.set((nx - prevX) / dt, (ny - prevY) / dt, (nz - prevZ) / dt);
    this.vel3D.copy(this.velAir);
    this.speed = this.velAir.x * (-sinY) + this.velAir.z * (-cosY);

    // Visual attitude: nose dips with forward speed, banks into strafe/turn
    const fwdSpd = this.velAir.x * (-sinY) + this.velAir.z * (-cosY);
    const targetPitch = clamp(-fwdSpd * 0.0058, -0.26, 0.12);
    const targetBank = clamp(-strafeRight * 0.2 - yawRate * 0.07, -0.3, 0.3);
    this.slopePitch = lerp(this.slopePitch, targetPitch, clamp(dt * 4.5, 0, 1));
    this.bankAngle = lerp(this.bankAngle, targetBank, clamp(dt * 4.5, 0, 1));
    this.lastDriveCollided = hitWall;
  }

  tickTimers(dt: number): void {
    if (this.aiRamCooldown > 0) this.aiRamCooldown -= dt;
    if (this.mainCooldown > 0) this.mainCooldown -= dt;
    if (this.mainReload > 0) {
      this.mainReload -= dt;
      if (this.mainReload <= 0) {
        this.mainReload = 0;
        if (this.reloadWeaponMode === 0) this.beltAmmo = this.beltMax;
        else this.coaxMag = this.coaxMagMax;
      }
    }
    if (this.smokeCooldown > 0) this.smokeCooldown -= dt;
    if (this.flareTimer > 0) this.flareTimer -= dt;
    if (this.aiMissileCooldown > 0) this.aiMissileCooldown -= dt;
    this.aiFireCooldown = Math.max(0, this.aiFireCooldown - dt);
    this.aiBurstPause = Math.max(0, this.aiBurstPause - dt);

    // Damage smoke when below 40% HP or wrecked
    if (!this.alive || this.hp < this.maxHp * 0.35) {
      this.damageSmokeAcc += dt;
    } else {
      this.damageSmokeAcc = 0;
    }

    if (!this.alive) {
      this.wreckTimer -= dt;
      if (this.wreckTimer <= 0) {
        this.respawnTimer += dt;
      }
    }
  }

  consumeMainShot(): boolean {
    if (!this.alive || this.mainCooldown > 0 || this.mainReload > 0) return false;
    if (this.weaponMode !== 0) return false;
    if (this.type === 'mbt') {
      this.mainCooldown = 0.35;
      this.reloadWeaponMode = 0;
      this.mainReloadDuration = this.baseReloadDuration;
      this.mainReload = this.mainReloadDuration;
      return true;
    }
    if (this.type === 'ifv') {
      this.beltAmmo--;
      this.mainCooldown = 60 / 210; // 210 RPM
      if (this.beltAmmo <= 0) {
        this.reloadWeaponMode = 0;
        this.mainReloadDuration = this.baseReloadDuration;
        this.mainReload = this.mainReloadDuration;
        this.beltAmmo = 0;
      }
      return true;
    }
    // Helicopter 30mm chain gun (~270 RPM), SPAA twin 25mm (~600 RPM), fixed twin 57mm (~140 RPM)
    this.beltAmmo--;
    if (this.type === 'heli') this.mainCooldown = 60 / 270;
    else if (this.type === 'aa') this.mainCooldown = 60 / 560;
    else this.mainCooldown = 60 / 140;
    if (this.beltAmmo <= 0) {
      this.reloadWeaponMode = 0;
      this.mainReloadDuration = this.baseReloadDuration;
      this.mainReload = this.mainReloadDuration;
      this.beltAmmo = 0;
    }
    return true;
  }

  /** Secondary pod/missile weapon: heli 70mm rocket pods ('hydra') or SAM launchers ('sam'). */
  consumePodOrMissile(): 'hydra' | 'sam' | null {
    if (!this.alive || this.mainCooldown > 0 || this.mainReload > 0 || this.weaponMode !== 1) return null;
    if (this.coaxMag <= 0) {
      this.reloadSecondaryWeapon();
      return null;
    }
    this.coaxMag--;
    if (this.type === 'heli') {
      this.mainCooldown = 0.13; // ripple-fire rocket pod salvo
      if (this.coaxMag <= 0) this.reloadSecondaryWeapon();
      return 'hydra';
    }
    if (this.type === 'aa' || this.type === 'aa_gun') {
      this.mainCooldown = 0.6; // allow 2-missile ripple before pausing
      if (this.coaxMag <= 0) this.reloadSecondaryWeapon();
      return 'sam';
    }
    return null;
  }

  reloadSecondaryWeapon(): boolean {
    if (this.mainReload > 0 || this.coaxMag >= this.coaxMagMax) return false;
    this.reloadWeaponMode = 1;
    this.mainReloadDuration = this.type === 'heli' ? 6.5 : 6.0;
    this.mainReload = this.mainReloadDuration;
    return true;
  }

  reloadOrToggleAmmo(): string {
    if (this.type === 'mbt') {
      if (this.weaponMode === 1) {
        if (this.coaxMag < 150 && this.mainCooldown <= 0) {
          this.coaxMag = 150;
          this.mainCooldown = 2.6;
          return '同轴机枪换弹中...';
        }
        return '同轴机枪弹药就绪';
      }
      this.heMode = !this.heMode;
      return this.heMode ? '高爆弹 HE' : '尾翼稳定穿甲弹 APFSDS';
    }
    if (this.weaponMode === 1 && this.type !== 'ifv') {
      const label = this.type === 'heli' ? '航空火箭巢' : '防空导弹';
      if (this.reloadSecondaryWeapon()) return `装填${label}中...`;
      return this.mainReload > 0 && this.reloadWeaponMode === 1 ? `${label}装填中...` : `${label}弹药就绪`;
    }
    if (this.type === 'ifv' && this.weaponMode === 1) {
      if (this.coaxMag < this.coaxMagMax && this.mainCooldown <= 0) {
        this.coaxMag = this.coaxMagMax;
        this.mainCooldown = 2.2;
        return '同轴机枪换弹中...';
      }
      return '同轴机枪弹药就绪';
    }
    if (this.mainReload <= 0 && this.beltAmmo < this.beltMax) {
      this.reloadWeaponMode = 0;
      this.mainReloadDuration = this.baseReloadDuration;
      this.mainReload = this.mainReloadDuration;
    }
    const label = this.type === 'ifv' ? '30mm 弹链' : this.type === 'heli' ? '30mm 机炮弹链' : this.type === 'aa' ? '25mm 高炮弹链' : '57mm 高炮弹链';
    return `装填 ${label}`;
  }

  flashMuzzle(alternate = false): void {
    this.mesh.muzzleFlash.visible = true;
    this.mesh.muzzleFlash.rotation.z = Math.random() * Math.PI;
    const tip = alternate
      ? (this.shotSide ? this.mesh.barrelTipRight.position : this.mesh.barrelTipLeft.position)
      : this.mesh.barrelTip.position;
    this.mesh.muzzleFlash.position.copy(tip);
  }

  syncMesh(dt: number, time: number): void {
    this.mesh.root.position.copy(this.pos);
    this.mesh.root.rotation.y = this.yaw;
    this.mesh.root.rotation.x = this.slopePitch;
    this.mesh.root.rotation.z = this.bankAngle;
    this.mesh.turretGroup.rotation.y = wrapAngle(this.turretYaw - this.yaw);
    this.mesh.barrelGroup.rotation.x = this.turretPitch;
    if (this.mesh.rotorMain && this.alive) {
      this.mesh.rotorMain.rotation.y += dt * 34;
      if (this.mesh.rotorTail) this.mesh.rotorTail.rotation.x += dt * 58;
    }
    if (this.mesh.muzzleFlash.visible && Math.random() < 0.6) {
      this.mesh.muzzleFlash.visible = false;
    }
    this.mesh.wreckFireLight.intensity = !this.alive ? 18 + Math.sin(time * 13) * 6 : 0;
  }

  showWreckFire(): void {
    this.damageSmokeAcc = 0.1;
  }

  dispose(): void {
    const seenGeo = new Set<THREE.BufferGeometry>();
    const seenMat = new Set<THREE.Material>();
    this.mesh.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (!seenGeo.has(obj.geometry)) { seenGeo.add(obj.geometry); obj.geometry.dispose(); }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !m.userData.shared && !seenMat.has(m)) { seenMat.add(m); m.dispose(); }
        }
      }
    });
    this.mesh.root.removeFromParent();
  }
}
