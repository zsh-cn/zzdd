import * as THREE from 'three';
import type { TeamId } from '../config/balance';
import type { ClassId } from '../core/settings';
import { CLASSES } from '../config/balance';
import type { WeaponBuild, ComputedStats } from '../combat/types';
import { computeStats } from '../combat/gunsmith/pipeline';
import type { CollisionWorld } from '../world/collision';
import { SoldierMesh } from './soldierMesh';
import { clamp, lerp, wrapAngle } from '../core/math';

export type Stance = 'stand' | 'crouch' | 'prone';

export interface BotStateData {
  path: { x: number; y: number; z: number }[];
  pathIndex: number;
  repathTimer: number;
  decisionTimer: number;
  perceptionTimer: number;
  targetEnemyId: number;
  targetVehicleId: number;
  lastSeenTargetId: number; // tracks re-peek gap so AI cannot snap-shoot players on 0.2s peeks
  lastSeenTargetTime: number;
  lastKnownEnemyPos: THREE.Vector3;
  lastKnownVehiclePos: THREE.Vector3;
  investigateTimer: number;
  grenadeCooldown: number;
  smokeCooldown: number;
  mineCooldown: number;
  avoidTimer: number;
  avoidDir: number;
  reactionTimer: number;
  burstLeft: number;
  burstCooldown: number;
  aimJitterX: number;
  aimJitterY: number;
  aimJitterTimer: number;
  state: 'move' | 'capture' | 'engage' | 'cover' | 'investigate';
  stateTimer: number;
  stuckTimer: number;
  lastCheckPos: THREE.Vector3;
  objectivePointId: string;
  goalPos: THREE.Vector3;
  /** Stable 4-man fireteam identity, refreshed from the team roster. */
  squadKey: string;
  squadGroup: number;
  squadGroupCount: number;
  squadMemberIndex: number;
  coverTimer: number;
  strafeDir: number;
  strafeTimer: number;
  alertTimer: number; // from hearing gunshots
}

export class Soldier {
  id: number;
  name: string;
  isPlayer: boolean;
  team: TeamId;
  classId: ClassId;

  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  yaw = 0; // 0 = -Z forward
  pitch = 0; // >0 = look up
  lean = 0; // Q/E lean offset

  stance: Stance = 'stand';
  grounded = true;
  hp = 100;
  maxHp = 100;
  alive = true;
  deathTime = 0; // elapsed since death
  respawnCooldown = 0;
  lastDamageTime = -100;
  lastAiBulletHitTime = -100;
  lastDamagers = new Map<number, { dmg: number; time: number }>();
  lastKillerId = -1;
  lastKillerWeapon = '';

  primaryBuild: WeaponBuild;
  secondaryBuild: WeaponBuild;
  primaryStats: ComputedStats;
  secondaryStats: ComputedStats;

  slotIndex = 0; // 0 primary, 1 secondary, 2 special (GL / RPG)
  primaryMag: number;
  primaryReserve: number;
  secondaryMag: number;
  secondaryReserve: number;
  specialMag = 4; // grenades loaded in GL or 1 in RPG? use pool model
  specialAmmoPool = 8; // GL rounds (assault) or rockets (engineer: 5 rockets)
  specialLoaded = 4;

  reloading = false;
  reloadTimer = 0;
  reloadDuration = 0;

  fireCooldown = 0;
  switchCooldown = 0;
  adsAmount = 0;
  isADS = false;
  isSprinting = false;
  adsZoomIdx = 0;

  medkitCharges = 2;
  maxMedkits = 2;
  medkitCooldown = 0;
  medkitHealPool = 0; // remaining gradual heal from active medkit use
  hpRegenActive = false;
  hpRegenRate = 0;
  fragCount = 3;
  maxFrags = 3;
  tacCount = 2; // smoke or AT mine
  maxTac = 2;
  buildPoints = 100;
  maxBuildPoints = 100;
  abilityCooldown = 0;
  suppression = 0; // near-miss suppression 0..1

  vehicle: any = null; // Vehicle reference when mounted

  // Score & stats
  score = 0;
  kills = 0;
  deaths = 0;
  assists = 0;
  captures = 0;
  headshots = 0;
  vehicleKills = 0;
  resupplies = 0;
  buildCount = 0;
  longestKillDist = 0;
  streak = 0;
  rankName = '列兵';

  scanRevealUntil = 0;
  deployProtectUntil = 0;

  mesh: SoldierMesh | null = null;
  bot?: BotStateData;
  aiDriverVehicle: any = null; // vehicle driven by this bot

  // Per-frame physics scratch
  wishDir = new THREE.Vector3();
  wantsJump = false;
  footstepTimer = 0;

  constructor(id: number, name: string, team: TeamId, classId: ClassId, isPlayer: boolean, primary: WeaponBuild, secondary: WeaponBuild) {
    this.id = id;
    this.name = name;
    this.team = team;
    this.classId = classId;
    this.isPlayer = isPlayer;
    this.primaryBuild = { ...primary, attachments: { ...primary.attachments } };
    this.secondaryBuild = { ...secondary, attachments: { ...secondary.attachments } };
    this.primaryStats = computeStats(this.primaryBuild, classId);
    this.secondaryStats = computeStats(this.secondaryBuild, classId);
    this.primaryMag = this.primaryStats.magSize;
    this.primaryReserve = this.primaryStats.reserveAmmo;
    this.secondaryMag = this.secondaryStats.magSize;
    this.secondaryReserve = this.secondaryStats.reserveAmmo;
    this.configureSpecialAmmo();
  }

  configureSpecialAmmo(): void {
    if (this.classId === 'engineer') {
      this.specialMag = 1;
      this.specialAmmoPool = 5; // reserve rockets (total 6 with loaded round)
    } else {
      this.specialMag = 4;
      this.specialAmmoPool = this.primaryStats.glTube ? 11 : 8; // GP-25 grants +3 reserve GL rounds
    }
  }

  initBotData(): void {
    this.bot = {
      path: [], pathIndex: 0, repathTimer: Math.random() * 2, decisionTimer: Math.random() * 0.5,
      perceptionTimer: Math.random() * 0.3, targetEnemyId: -1, targetVehicleId: -1, lastSeenTargetId: -1, lastSeenTargetTime: -100,
      lastKnownEnemyPos: new THREE.Vector3(), lastKnownVehiclePos: new THREE.Vector3(),
      investigateTimer: 0, grenadeCooldown: 4 + Math.random() * 5, smokeCooldown: Math.random() * 6, mineCooldown: 4,
      avoidTimer: 0, avoidDir: Math.random() < 0.5 ? -1 : 1,
      reactionTimer: 0, burstLeft: 4, burstCooldown: 0, aimJitterX: 0, aimJitterY: 0, aimJitterTimer: 0,
      state: 'move', stateTimer: 0, stuckTimer: 0, lastCheckPos: this.pos.clone(),
      objectivePointId: '', goalPos: this.pos.clone(),
      squadKey: `${this.team}:${Math.floor(this.id / 4)}`, squadGroup: Math.floor(this.id / 4), squadGroupCount: 4, squadMemberIndex: this.id % 4,
      coverTimer: 0, strafeDir: 1, strafeTimer: 1, alertTimer: 0,
    };
  }

  createMesh(scene: THREE.Scene): void {
    if (!this.mesh) {
      this.mesh = new SoldierMesh(this.team, this.name, this.primaryBuild);
      scene.add(this.mesh.root);
    }
    this.mesh.root.visible = !this.isPlayer && !this.vehicle;
    this.mesh.root.position.copy(this.pos);
  }

  refreshBuilds(): void {
    this.primaryStats = computeStats(this.primaryBuild, this.classId);
    this.secondaryStats = computeStats(this.secondaryBuild, this.classId);
    this.primaryMag = Math.min(this.primaryMag, this.primaryStats.magSize);
    this.secondaryMag = Math.min(this.secondaryMag, this.secondaryStats.magSize);
    if (this.mesh) this.mesh.setWeapon(this.slotIndex === 1 ? this.secondaryBuild : this.primaryBuild);
  }

  currentStats(): ComputedStats {
    if (this.slotIndex === 1) return this.secondaryStats;
    return this.primaryStats;
  }

  currentMag(): number {
    if (this.slotIndex === 1) return this.secondaryMag;
    return this.primaryMag;
  }

  setCurrentMag(v: number): void {
    if (this.slotIndex === 1) this.secondaryMag = v;
    else this.primaryMag = v;
  }

  currentReserve(): number {
    if (this.slotIndex === 1) return this.secondaryReserve;
    return this.primaryReserve;
  }

  setCurrentReserve(v: number): void {
    if (this.slotIndex === 1) this.secondaryReserve = v;
    else this.primaryReserve = v;
  }

  eyeHeight(): number {
    if (this.stance === 'prone') return 0.46;
    if (this.stance === 'crouch') return 1.06;
    return 1.62;
  }

  bodyHeight(): number {
    if (this.stance === 'prone') return 0.62;
    if (this.stance === 'crouch') return 1.22;
    return 1.78;
  }

  eyePosition(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.pos.x, this.pos.y + this.eyeHeight(), this.pos.z);
  }

  forwardDir(out: THREE.Vector3): THREE.Vector3 {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp).normalize();
  }

  horizontalForward(out: THREE.Vector3): THREE.Vector3 {
    return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).normalize();
  }

  spawnAt(x: number, y: number, z: number, yaw = 0, now = 0): void {
    // A fresh foot spawn must never keep a stale mounted-vehicle reference.
    if (this.vehicle) {
      if (this.vehicle.driver === this) this.vehicle.driver = null;
      this.vehicle = null;
      this.aiDriverVehicle = null;
      if (this.mesh) this.mesh.root.visible = !this.isPlayer;
    }
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = 0;
    this.hp = this.maxHp;
    this.alive = true;
    this.deathTime = 0;
    this.stance = 'stand';
    this.reloading = false;
    this.reloadTimer = 0;
    this.adsAmount = 0;
    this.isADS = false;
    this.adsZoomIdx = 0;
    (this as any).altZoom = undefined;
    (this as any).bloomHeat = 0;
    this.fireCooldown = 0.2;
    this.switchCooldown = 0;
    this.slotIndex = 0;
    this.abilityCooldown = 0;
    this.suppression = 0;
    this.streak = 0;
    this.lastDamagers.clear();
    this.lastDamageTime = now;
    this.lastAiBulletHitTime = -100;
    this.lastKillerId = -1;
    this.deployProtectUntil = now + 2.5;
    this.refreshBuilds();
    this.primaryMag = this.primaryStats.magSize;
    this.primaryReserve = this.primaryStats.reserveAmmo;
    this.secondaryMag = this.secondaryStats.magSize;
    this.secondaryReserve = this.secondaryStats.reserveAmmo;
    this.configureSpecialAmmo();
    if (this.classId === 'engineer') this.specialLoaded = 1;
    else this.specialLoaded = 4;
    this.fragCount = this.maxFrags;
    this.tacCount = this.maxTac;
    this.medkitCharges = this.maxMedkits;
    this.medkitCooldown = 0;
    this.medkitHealPool = 0;
    this.hpRegenActive = false;
    this.hpRegenRate = 0;
    this.buildPoints = this.maxBuildPoints;
    if (this.mesh) {
      this.mesh.root.position.copy(this.pos);
      this.mesh.body.rotation.set(0, 0, 0);
      this.mesh.body.position.y = 0;
      this.mesh.root.visible = !this.isPlayer && !this.vehicle;
      this.mesh.setWeapon(this.primaryBuild);
    }
    if (this.bot) {
      this.bot.path = [];
      this.bot.pathIndex = 0;
      this.bot.targetEnemyId = -1;
      this.bot.targetVehicleId = -1;
      this.bot.lastSeenTargetId = -1;
      this.bot.lastSeenTargetTime = -100;
      this.bot.repathTimer = 0;
      this.bot.state = 'move';
      this.bot.stateTimer = 0;
      this.bot.objectivePointId = '';
      this.bot.decisionTimer = Math.random() * 0.2;
      this.bot.perceptionTimer = Math.random() * 0.15;
      this.bot.goalPos.set(x, y, z);
      this.bot.alertTimer = 0;
      this.bot.investigateTimer = 0;
      this.bot.coverTimer = 0;
      this.bot.avoidTimer = 0;
      this.bot.lastCheckPos.set(x, y, z);
      this.bot.stuckTimer = 0;
    }
  }

  getForwardAngleTo(tx: number, tz: number): number {
    // Desired yaw such that forward (-sin(yaw), -cos(yaw)) points toward (tx - x, tz - z)
    return Math.atan2(-(tx - this.pos.x), -(tz - this.pos.z));
  }

  simulateLocomotion(dt: number, collision: CollisionWorld, moveX: number, moveZ: number, sprint: boolean, jump: boolean): void {
    const stats = this.currentStats();
    let maxSpeed = 6.1 * stats.moveMult;
    if (this.isSprinting && !this.isADS && this.reloading === false) {
      maxSpeed *= 1.45;
    }
    if (this.isADS) maxSpeed *= stats.adsMoveMult;
    if (this.stance === 'crouch') maxSpeed *= 0.5;
    else if (this.stance === 'prone') maxSpeed *= 0.28;

    // moveX, moveZ expected in local frame: moveX strafe right (+1 right), moveZ forward (+1 forward)
    const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
    const wx = -sinY * moveZ + cosY * moveX;
    const wz = -cosY * moveZ - sinY * moveX;
    const wLen = Math.hypot(wx, wz);
    const normX = wLen > 1 ? wx / wLen : wx;
    const normZ = wLen > 1 ? wz / wLen : wz;

    const accel = this.grounded ? 14 : 3.5;
    const targetVx = normX * maxSpeed;
    const targetVz = normZ * maxSpeed;
    this.vel.x = lerp(this.vel.x, targetVx, clamp(accel * dt, 0, 1));
    this.vel.z = lerp(this.vel.z, targetVz, clamp(accel * dt, 0, 1));

    if (jump && this.grounded && this.stance !== 'prone') {
      this.vel.y = 7.2;
      this.grounded = false;
      if (this.stance === 'crouch') this.stance = 'stand';
    }
    this.vel.y -= 21 * dt;

    const res = collision.moveCharacter(this.pos, this.vel, 0.38, this.bodyHeight(), dt);
    this.grounded = res.grounded;
  }

  tickTimers(dt: number, now: number): void {
    if (this.fireCooldown > 0) this.fireCooldown -= dt;
    if (this.switchCooldown > 0) this.switchCooldown -= dt;
    if (this.abilityCooldown > 0) this.abilityCooldown = Math.max(0, this.abilityCooldown - dt);
    if (this.medkitCooldown > 0) this.medkitCooldown = Math.max(0, this.medkitCooldown - dt);
    if (this.suppression > 0) this.suppression = Math.max(0, this.suppression - dt * 0.55);

    // Active medkit gradual heal (persists briefly even if moving; capped at max HP)
    if (this.alive && this.medkitHealPool > 0) {
      if (this.hp >= this.maxHp) this.medkitHealPool = 0;
      else {
        const add = Math.min(this.medkitHealPool, 24 * dt, this.maxHp - this.hp);
        this.hp += add;
        this.medkitHealPool -= add;
      }
    }

    if (!this.alive) {
      this.deathTime += dt;
      this.respawnCooldown = Math.max(0, this.respawnCooldown - dt);
      return;
    }

    // HP regeneration after out-of-combat delay (player gets clearer/faster regen; stance speeds recovery)
    const cls = CLASSES[this.classId];
    const delay = this.isPlayer ? Math.max(3.8, cls.hpRegenDelay) : cls.hpRegenDelay;
    if (this.hp < this.maxHp && now - this.lastDamageTime > delay) {
      const baseRate = this.isPlayer ? (this.stance === 'crouch' || this.stance === 'prone' ? 30 : 25) : 18;
      const speed = Math.hypot(this.vel.x, this.vel.z);
      const rate = this.isPlayer && speed < 1.5 ? baseRate * 1.15 : baseRate;
      this.hp = Math.min(this.maxHp, this.hp + rate * dt);
      this.hpRegenActive = true;
      this.hpRegenRate = rate;
    } else {
      this.hpRegenActive = false;
      this.hpRegenRate = 0;
    }

    // Build points regen
    if (this.buildPoints < this.maxBuildPoints) {
      this.buildPoints = Math.min(this.maxBuildPoints, this.buildPoints + 5.5 * dt);
    }

    // Reload progress
    if (this.reloading) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) this.finishReload();
    }
  }

  startReload(isPlayer: boolean): boolean {
    if (this.reloading || !this.alive || this.vehicle) return false;
    if (this.slotIndex === 2) {
      // Special weapon reload
      if (this.specialLoaded >= this.specialMag || this.specialAmmoPool <= 0) return false;
      const dur = this.classId === 'engineer' ? 3.4 : 2.8;
      this.reloading = true;
      this.reloadDuration = dur;
      this.reloadTimer = dur;
      return true;
    }
    const stats = this.currentStats();
    if (this.currentMag() >= stats.magSize || this.currentReserve() <= 0) return false;
    this.reloading = true;
    this.reloadDuration = stats.reloadTime;
    this.reloadTimer = stats.reloadTime;
    if (isPlayer) {
      // audio handled by caller
    }
    return true;
  }

  cancelReload(): void {
    this.reloading = false;
    this.reloadTimer = 0;
  }

  finishReload(): void {
    this.reloading = false;
    this.reloadTimer = 0;
    if (this.slotIndex === 2) {
      const needed = this.specialMag - this.specialLoaded;
      const take = Math.min(needed, this.specialAmmoPool);
      this.specialLoaded += take;
      this.specialAmmoPool -= take;
      return;
    }
    const stats = this.currentStats();
    const needed = stats.magSize - this.currentMag();
    const take = Math.min(needed, this.currentReserve());
    this.setCurrentMag(this.currentMag() + take);
    this.setCurrentReserve(this.currentReserve() - take);
  }

  switchSlot(slot: number, now: number): boolean {
    if (!this.alive || this.vehicle) return false;
    if (slot === this.slotIndex) return false;
    if (slot === 2 && this.classId !== 'assault' && this.classId !== 'engineer') return false;
    this.slotIndex = slot;
    this.cancelReload();
    this.switchCooldown = this.currentStats().switchTime;
    if (this.mesh) {
      const b = slot === 1 ? this.secondaryBuild : this.primaryBuild;
      this.mesh.setWeapon(b);
    }
    void now;
    return true;
  }

  maxSpecialPool(): number {
    return this.classId === 'engineer' ? 5 : this.primaryStats.glTube ? 11 : 8;
  }

  needsAmmo(): boolean {
    return this.primaryMag < this.primaryStats.magSize
      || this.primaryReserve < this.primaryStats.reserveAmmo
      || this.secondaryMag < this.secondaryStats.magSize
      || this.secondaryReserve < this.secondaryStats.reserveAmmo
      || this.specialAmmoPool < this.maxSpecialPool()
      || this.specialLoaded < this.specialMag
      || this.fragCount < this.maxFrags
      || this.tacCount < this.maxTac;
  }

  /** Instantly tops up magazines, reserve ammo, special weapon ammo and grenades to spawn maximums (no HP heal). */
  refillAmmoFull(): boolean {
    const changed = this.needsAmmo();
    this.primaryMag = this.primaryStats.magSize;
    this.primaryReserve = this.primaryStats.reserveAmmo;
    this.secondaryMag = this.secondaryStats.magSize;
    this.secondaryReserve = this.secondaryStats.reserveAmmo;
    this.specialAmmoPool = this.maxSpecialPool();
    this.specialLoaded = this.specialMag;
    this.fragCount = this.maxFrags;
    this.tacCount = this.maxTac;
    if (this.reloading) this.cancelReload();
    return changed;
  }

  /**
   * Ammunition-only resupply (does not heal HP): adds reserve mags to primary/secondary,
   * special weapon rounds (rockets / GL) and frag grenades up to spawn caps.
   */
  resupplyAmmo(primaryMags = 2): boolean {
    let changed = false;
    if (this.primaryReserve < this.primaryStats.reserveAmmo) {
      const add = Math.min(this.primaryStats.reserveAmmo - this.primaryReserve, this.primaryStats.magSize * primaryMags);
      this.primaryReserve += add;
      changed = true;
    }
    if (this.secondaryReserve < this.secondaryStats.reserveAmmo) {
      const add = Math.min(this.secondaryStats.reserveAmmo - this.secondaryReserve, this.secondaryStats.magSize);
      this.secondaryReserve += add;
      changed = true;
    }
    const maxPool = this.maxSpecialPool();
    if (this.specialAmmoPool < maxPool) {
      const add = this.classId === 'engineer' ? 2 : 3;
      this.specialAmmoPool = Math.min(maxPool, this.specialAmmoPool + add);
      changed = true;
    }
    if (this.fragCount < this.maxFrags) { this.fragCount = Math.min(this.maxFrags, this.fragCount + 1); changed = true; }
    return changed;
  }

  healBy(amount: number): number {
    if (!this.alive || amount <= 0 || this.hp >= this.maxHp) return 0;
    const add = Math.min(amount, this.maxHp - this.hp);
    this.hp += add;
    return add;
  }

  refillMedkits(): boolean {
    if (this.medkitCharges >= this.maxMedkits && this.medkitCooldown <= 0) return false;
    this.medkitCharges = this.maxMedkits;
    this.medkitCooldown = 0;
    return true;
  }

  useMedkit(): boolean {
    if (!this.alive || this.vehicle || this.medkitCharges <= 0 || this.medkitCooldown > 0 || this.hp >= this.maxHp) return false;
    this.medkitCharges--;
    this.medkitCooldown = 10;
    this.healBy(35); // immediate field dressing burst
    this.medkitHealPool += Math.min(30, Math.max(0, this.maxHp - this.hp)); // + up to 30 gradual over ~1.25s
    return true;
  }

  resupplyFull(): boolean {
    this.refillMedkits();
    let changed = false;
    if (this.primaryReserve < this.primaryStats.reserveAmmo) {
      this.primaryReserve = this.primaryStats.reserveAmmo; changed = true;
    }
    if (this.secondaryReserve < this.secondaryStats.reserveAmmo) {
      this.secondaryReserve = this.secondaryStats.reserveAmmo; changed = true;
    }
    const maxPool = this.maxSpecialPool();
    if (this.specialAmmoPool < maxPool) { this.specialAmmoPool = maxPool; changed = true; }
    if (this.fragCount < this.maxFrags) { this.fragCount = this.maxFrags; changed = true; }
    if (this.tacCount < this.maxTac) { this.tacCount = this.maxTac; changed = true; }
    if (this.hp < this.maxHp) { this.hp = this.maxHp; changed = true; }
    return changed;
  }

  updateMeshTransform(dt: number, time: number): void {
    if (!this.mesh) return;
    if (this.vehicle) {
      this.mesh.root.visible = false;
      return;
    }
    this.mesh.root.visible = !this.isPlayer;
    if (this.isPlayer) return;
    this.mesh.root.position.copy(this.pos);
    this.mesh.root.rotation.y = this.yaw;
    const speed2D = Math.hypot(this.vel.x, this.vel.z);
    this.mesh.updateAnim(dt, speed2D, this.stance, this.pitch, this.alive, this.deathTime, time, this.isSprinting);
  }
}

export function angleDiff(from: number, to: number): number {
  return wrapAngle(to - from);
}
