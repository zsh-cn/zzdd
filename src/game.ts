import * as THREE from 'three';
import type { ModeId, MapId, TeamId, WeaponCategory } from './config/balance';
import { CLASSES, DIFFICULTY_PRESETS, QUALITY_PRESETS, SCORE_RULES, BOT_CALLSIGNS, getRankForScore, FACTIONS } from './config/balance';
import type { ClassId, GameSettings } from './core/settings';
import type { AllLoadouts } from './combat/gunsmith/presets';
import type { WeaponBuild, ComputedStats } from './combat/types';
import { buildMapById, attachFlagsToMap, updateFlagVisual } from './world/maps';
import type { WorldMapData, PointFlagVisual, VehiclePad } from './world/maps';
import { WeatherSystem } from './world/weather';
import { FXManager } from './fx/fxManager';
import { audio } from './audio/audioEngine';
import { Soldier } from './entities/soldier';
import { ProjectileManager, PROJECTILE_SPECS } from './entities/projectile';
import type { Projectile, ProjectileKind } from './entities/projectile';
import { FortificationManager, setFortificationCollisionWorld } from './entities/fortification';
import { AmmoSupplyManager } from './entities/ammoSupply';
import type { AmmoStation } from './entities/ammoSupply';
import type { ATMine } from './entities/fortification';
import { TargetManager } from './entities/target';
import type { RangeTarget } from './entities/target';
import { Vehicle } from './vehicles/vehicle';
import { VehicleNavGrid } from './vehicles/vehicleNav';
import { BotBrainSystem } from './ai/botBrain';
import type { BotWorldContext } from './ai/botBrain';
import { GameMode } from './modes/baseMode';
import { BreakthroughMode } from './modes/breakthrough';
import { ConquestMode } from './modes/conquest';
import { TDMMode } from './modes/tdm';
import { fireHitscan } from './combat/shooting';
import type { ShotGameContext } from './combat/shooting';
import { ViewModelController } from './weapons3d/viewModel';
import { RNG, clamp, lerp, DEG2RAD, wrapAngle } from './core/math';
import type { InputManager } from './core/input';

export type SessionState = 'deployScreen' | 'deploying' | 'playing' | 'dead' | 'menuPreview' | 'range' | 'ended';

export interface KillFeedEntry {
  killerName: string;
  killerTeam: number;
  victimName: string;
  victimTeam: number;
  weapon: string;
  headshot: boolean;
  time: number;
  isVehicleDestroy?: boolean;
}

export interface RangeStatsSnapshot {
  shotsFired: number;
  pelletsFired: number;
  pelletsHit: number;
  triggerHits: number;
  headshots: number;
  accuracy: number;
  headshotRate: number;
  dpsNow: number;
  peakDps: number;
  totalDamage: number;
  avgDamagePerHit: number;
  lastHitDist: number;
  lastTTKMs: number;
  lastKillInfo: string;
}

export interface SessionOptions {
  modeId: ModeId | 'range' | 'menuPreview';
  mapId: MapId;
  playerTeam: TeamId;
  attackerTeam?: TeamId;
  settings: GameSettings;
  loadouts: AllLoadouts;
  classId?: ClassId;
  aspect: number;
  isMenuPreview?: boolean;
  maxBotsOverride?: number;
}

export class BattleSession implements ShotGameContext, BotWorldContext {
  options: SessionOptions;
  settings: GameSettings;
  loadouts: AllLoadouts;
  settingsDifficulty = DIFFICULTY_PRESETS.standard;
  get collision() { return this.map.collision; }
  get time() { return this.now; }

  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  vm: ViewModelController;
  map: WorldMapData;
  weather: WeatherSystem;
  fx: FXManager;
  forts: FortificationManager;
  ammoSupply: AmmoSupplyManager;
  private lastPackToastTime = -10;
  private botDryTimers = new WeakMap<Soldier, number>();

  readonly AMMO_STATION_RADIUS = 4.5;
  readonly AMMO_STATION_COOLDOWN = 8;
  /** Home helipad airspace radius (m) where AI air-defense, AI helis and bots hold fire so players can take off safely. */
  readonly HELI_HOME_AIRSPACE_RADIUS = 135;
  /** Seconds after firing a weapon before home airspace protection returns (prevents protected spawn-sniping). */
  readonly HELI_HOME_FIRE_GRACE = 3;
  projectiles: ProjectileManager;
  targets: TargetManager | null = null;
  botBrain = new BotBrainSystem();

  soldiers: Soldier[] = [];
  bots: Soldier[] = [];
  player!: Soldier;
  playerTeam: TeamId;
  vehicles: Vehicle[] = [];
  mode: GameMode | null = null;
  flags: PointFlagVisual[] = [];

  now = 0;
  realElapsed = 0;
  frameIndex = 0;
  paused = false;
  state: SessionState = 'deployScreen';
  rangeMode = false;
  isMenuPreview = false;

  // Player view / camera state
  camYaw = 0;
  camPitch = 0;
  private recoilPitchKick = 0;
  private recoilYawKick = 0;
  private recoilAccumY = 0;
  private bloomHeat = 0;
  private shakeIntensity = 0;
  private deployStartPos = new THREE.Vector3();
  private deployTargetPos = new THREE.Vector3();
  private deployTimer = 0;
  private readonly DEPLOY_DURATION = 1.55;

  // Respawn / death info
  respawnDelay = 0;
  killerInfo: { name: string; weapon: string } = { name: '', weapon: '' };
  deathOverlayTimer = 0;

  // Gadget timers & prompts
  grenadeThrowCooldown = 0;
  buildCooldown = 0;
  meleeCooldown = 0;
  buildRingMesh: THREE.Mesh;
  repairingVehicle: Vehicle | null = null;
  playerRepairRate = 0;
  private repairKeyHeld = false;
  private repairSoundTimer = 0;
  private playerRepairHpAcc = 0;
  private crateInteractTimes = new WeakMap<object, number>();
  nearVehicle: Vehicle | null = null;
  capturePointNear: any = null;

  // Radar / noise
  gunshotBlips: { x: number; z: number; team: number; time: number }[] = [];
  private noiseEvents: { pos: THREE.Vector3; radius: number; team: number; shooterId: number }[] = [];
  suppressionVignette = 0;
  outOfBoundsTimer = 0;

  // Kill feed history
  killFeedLog: KillFeedEntry[] = [];

  // Range stats
  private rs = {
    shotsFired: 0, pelletsFired: 0, pelletsHit: 0, triggerHits: 0, headshots: 0,
    damageEvents: [] as { t: number; dmg: number }[], totalDamage: 0,
    lastHitDist: 0, lastTTKMs: 0, lastKillInfo: '', peakDps: 0,
  };

  // Callbacks to UI layer
  onKillFeed?: (entry: KillFeedEntry) => void;
  onRadio?: (text: string, friendly: boolean) => void;
  onHitmarker?: (headshot: boolean, killed: boolean) => void;
  onPlayerDamaged?: (damage: number, angleRad: number, hpLeft: number) => void;
  onScorePopup?: (points: number, label: string) => void;
  onMatchEnd?: (winner: number, reason: string) => void;
  onToast?: (text: string, kind?: 'info' | 'warn' | 'good') => void;
  onDamageNumber?: (x: number, y: number, z: number, text: string, kind: 'dmg' | 'head' | 'armor' | 'heal') => void;
  onSectorBanner?: (title: string, subtitle: string) => void;

  private rng = new RNG(Date.now() & 0xffff);
  private tmpV1 = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private tmpV3 = new THREE.Vector3();
  private laserV1 = new THREE.Vector3();
  private laserV2 = new THREE.Vector3();
  private laserV3 = new THREE.Vector3();
  private vehV1 = new THREE.Vector3();
  private vehV2 = new THREE.Vector3();
  private vehV3 = new THREE.Vector3();
  private vehV4 = new THREE.Vector3();
  private playerFlashlight: THREE.SpotLight | null = null;
  private playerFlashTarget: THREE.Object3D | null = null;
  private resupplyRewardTimes = new WeakMap<Soldier, number>();
  private tmpForward = new THREE.Vector3();
  private laserDotMesh: THREE.Mesh;
  private laserBeamMesh: THREE.Mesh;
  private playerShootCounter = 0;
  private captureTickSoundCd = 0;
  private ambientBattleSoundCd = 2;
  private menuCamAngle = 0;

  constructor(options: SessionOptions) {
    this.options = options;
    this.settings = options.settings;
    this.loadouts = options.loadouts;
    this.settingsDifficulty = DIFFICULTY_PRESETS[this.settings.difficulty];
    this.playerTeam = options.playerTeam;
    this.isMenuPreview = !!options.isMenuPreview;
    this.rangeMode = options.modeId === 'range';

    this.camera = new THREE.PerspectiveCamera(this.settings.fov, options.aspect, 0.08, 1100);
    this.scene.add(this.camera);
    this.camera.rotation.order = 'YXZ';
    this.vm = new ViewModelController(options.aspect);

    // Build map & world (gun range always uses dedicated range map)
    this.map = buildMapById(this.rangeMode ? 'range' : options.mapId);
    this.scene.add(this.map.group);
    setFortificationCollisionWorld(this.map.collision);
    this.fx = new FXManager(this.scene);
    this.fx.getGroundY = (x, z) => this.map.heightAt(x, z);
    const q = QUALITY_PRESETS[this.settings.quality];
    this.fx.setParticleScale(q.particleScale);

    this.weather = new WeatherSystem(this.scene);
    this.weather.apply(this.map.weatherKey, this.scene, q);
    const fogCol = (this.scene.fog as THREE.FogExp2).color;
    this.fx.setFogColor(fogCol);
    this.vm.setLighting(this.weather.hemi.color.getHex(), this.weather.hemi.groundColor.getHex(), this.weather.sun.color.getHex());

    // Ambient smoke columns from map landmarks
    for (const s of this.map.smokeColumns) {
      this.fx.addSmokeColumn(s.x, s.y, s.z, true);
    }

    this.forts = new FortificationManager(this.scene);
    this.ammoSupply = new AmmoSupplyManager(this.scene);
    this.projectiles = new ProjectileManager(this.scene);
    this.wireProjectiles();

    // Build player entity (create even in menu preview as invisible anchor)
    const cid: ClassId = options.classId ?? 'assault';
    this.player = this.createSoldierEntity(1, '你', this.playerTeam, cid, true, this.loadouts[cid].primary, this.loadouts[cid].secondary);
    this.player.createMesh(this.scene);

    // Range build flag ring mesh (helper for build placement preview)
    const ringGeo = new THREE.RingGeometry(2.6, 3.1, 32);
    ringGeo.rotateX(-Math.PI / 2);
    this.buildRingMesh = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.35, depthWrite: false }));
    this.buildRingMesh.visible = false;
    this.scene.add(this.buildRingMesh);

    // Laser dot & beam in main scene
    this.laserDotMesh = new THREE.Mesh(new THREE.CircleGeometry(0.045, 10), new THREE.MeshBasicMaterial({ color: 0xff2a2a, transparent: true, opacity: 0.85, depthWrite: false }));
    this.laserDotMesh.visible = false;
    this.laserDotMesh.renderOrder = 10;
    this.scene.add(this.laserDotMesh);
    this.laserBeamMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 1, 5), new THREE.MeshBasicMaterial({ color: 0xff2a2a, transparent: true, opacity: 0.22, depthWrite: false }));
    this.laserBeamMesh.visible = false;
    this.scene.add(this.laserBeamMesh);

    // Player tactical flashlight in world scene (enabled only when equipped with light attachment)
    const flash = new THREE.SpotLight(0xfff2d6, 32, 48, Math.PI / 6.5, 0.5, 1.4);
    flash.visible = false;
    this.playerFlashTarget = new THREE.Object3D();
    this.scene.add(this.playerFlashTarget);
    flash.target = this.playerFlashTarget;
    this.scene.add(flash);
    this.playerFlashlight = flash;

    if (this.rangeMode) {
      this.setupRange();
    } else {
      this.setupBattleEntities();
      this.setupMode();
    }

    audio.setWindIntensity(this.map.theme === 'snow' ? 1.0 : this.map.theme === 'desert' ? 0.65 : 0.3);
  }

  private createSoldierEntity(id: number, name: string, team: TeamId, classId: ClassId, isPlayer: boolean, pBuild: WeaponBuild, sBuild: WeaponBuild): Soldier {
    const s = new Soldier(id, name, team, classId, isPlayer, pBuild, sBuild);
    this.soldiers.push(s);
    if (!isPlayer) this.bots.push(s);
    return s;
  }

  private setupBattleEntities(): void {
    const squad = this.isMenuPreview ? 20 : this.settings.squadSize;
    const totalPerTeam = this.options.maxBotsOverride ? Math.floor(this.options.maxBotsOverride / 2) : squad;
    const classes: ClassId[] = ['assault', 'support', 'engineer', 'recon'];

    let idCounter = 10;
    let callIdx = 0;
    for (let team of [0, 1] as TeamId[]) {
      for (let i = 0; i < totalPerTeam; i++) {
        // Player fills one slot on their own team
        if (team === this.playerTeam && i === 0) continue;
        const classId = classes[(i + team) % 4];
        const callsign = BOT_CALLSIGNS[callIdx % BOT_CALLSIGNS.length];
        const name = `${callsign}-${String((callIdx % 89) + 10).slice(0, 2)}`;
        callIdx++;
        // Bot default loadouts vary by class & enemy flavor
        const pBuild = this.pickBotWeapon(classId, idCounter);
        const sBuild = this.loadouts[classId].secondary;
        const bot = this.createSoldierEntity(idCounter++, name, team, classId, false, pBuild, sBuild);
        bot.initBotData();
        bot.createMesh(this.scene);
      }
    }

    // Spawn initial vehicles on map pads (2 per pad cluster: parked player vehicles + AI patrol)
    this.spawnVehicles();

    // Permanent neutral resupply crates at map-designated supply spots (team -1 = neutral for both sides).
    // Resolve fixed offsets out of landmark plinths/walls/containers so C-point crates are never buried inside geometry.
    for (const sp of this.map.supplySpots) {
      const pos = this.findClearPropSpot(sp.x, sp.z, 6.5, 6);
      this.forts.addSupplyCrate(pos.x, pos.z, this.map.heightAt(pos.x, pos.z), -1, -1, Infinity);
    }
    this.placeAmmoStations();
  }

  /** Searches outward in rings for open ground not inside any solid collider or vehicle hull. */
  private findClearPropSpot(bx: number, bz: number, minCrateSep = 6, maxRadius = 24): { x: number; z: number } {
    const ok = (x: number, z: number) => {
      if (Math.abs(x) > 318 || Math.abs(z) > 318) return false;
      const y = this.map.heightAt(x, z);
      const yBase = this.map.heightAt(bx, bz);
      if (Math.abs(y - yBase) > 3) return false;
      if (this.map.collision.isPointInsideSolid(x, y + 0.35, z) || this.map.collision.isPointInsideSolid(x, y + 1.2, z)) return false;
      for (const c of this.forts.crates) {
        if (Math.hypot(c.pos.x - x, c.pos.z - z) < minCrateSep) return false;
      }
      for (const v of this.vehicles) {
        if (Math.hypot(v.pos.x - x, v.pos.z - z) < 6.5) return false;
      }
      return true;
    };
    if (ok(bx, bz)) return { x: bx, z: bz };
    for (const r of [4, 7.5, 11, 15, 19, maxRadius]) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2 + 0.2;
        const x = bx + Math.cos(a) * r, z = bz + Math.sin(a) * r;
        if (ok(x, z)) return { x, z };
      }
    }
    return { x: bx, z: bz };
  }

  private placeAmmoStations(): void {
    const candidates: { x: number; z: number; key: string }[] = [
      ...this.map.conquestPoints.map((p) => ({ x: p.x, z: p.z, key: p.label })),
      ...this.map.breakthroughPoints.map((p) => ({ x: p.x, z: p.z, key: p.label })),
      ...this.map.bases.map((b, i) => ({ x: b.x, z: b.z, key: `base${i}` })),
    ];
    // Build wide ring of candidate offsets (radii 8m..22m, 16 directions) so dense urban points like C
    // always find an open spot even when nearby landmarks/walls/sandbags occupy the immediate offsets.
    const offsets: [number, number][] = [];
    for (const r of [8.5, 12, 16, 20]) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2 + 0.18;
        offsets.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
    }
    for (let ci = 0; ci < candidates.length; ci++) {
      const c = candidates[ci];
      let placed = false;
      // Rotate starting offset per point for variety
      const startIdx = (ci * 11) % offsets.length;
      for (let oi = 0; oi < offsets.length; oi++) {
        const [ox, oz] = offsets[(startIdx + oi) % offsets.length];
        const x = c.x + ox, z = c.z + oz;
        // Keep minimum spacing from other ammo stations (continue searching other offsets instead of aborting!)
        if (this.ammoSupply.stations.some((st) => Math.hypot(st.pos.x - x, st.pos.z - z) < 22)) continue;
        const y = this.map.heightAt(x, z);
        if (Math.abs(y - this.map.heightAt(c.x, c.z)) > 2.5) continue;
        if (this.map.collision.isPointInsideSolid(x, y + 0.4, z) || this.map.collision.isPointInsideSolid(x, y + 1.2, z)) continue;
        // Also verify ammo cans on +X side and post on -X side are not buried in a wall
        if (this.map.collision.isPointInsideSolid(x + 0.75, y + 0.35, z) || this.map.collision.isPointInsideSolid(x - 0.7, y + 0.5, z)) continue;
        this.ammoSupply.addStation(x, z, y);
        placed = true;
        break;
      }
      if (!placed) {
        const pos = this.findClearPropSpot(c.x, c.z, 6.5, 24);
        const y = this.map.heightAt(pos.x, pos.z);
        if (!this.map.collision.isPointInsideSolid(pos.x, y + 0.5, pos.z)) {
          this.ammoSupply.addStation(pos.x, pos.z, y);
        }
      }
    }
  }

  private onAmmoPackPickup = (s: Soldier): boolean => {
    if (!s.alive || s.vehicle || !s.needsAmmo()) return false;
    if (!s.resupplyAmmo(2)) return false;
    if (s.isPlayer) {
      audio.playShellImpact();
      // Throttle toast so consecutive packs do not spam notifications
      if (this.now - this.lastPackToastTime > 1.8) {
        this.lastPackToastTime = this.now;
        this.onToast?.('已拾取弹药包：补充主副武器备弹与投掷物', 'good');
      }
    }
    return true;
  };

  private pickBotWeapon(classId: ClassId, seed: number): WeaponBuild {
    // Use class default but give variety across weapons in same allowed categories
    const base = this.loadouts[classId].primary;
    const poolByClass: Record<ClassId, string[]> = {
      assault: ['M4A1', 'AK12', 'HK416', 'AK47', 'QBZ191', 'M870', 'MP5A3'],
      support: ['M249', 'PKM', 'MG3', 'UMP45', 'P90'],
      engineer: ['HK416', 'SCARH', 'M110', 'S12K', 'QBZ191'],
      recon: ['M110', 'SVD', 'M82A1', 'SKS', 'AWM', 'Mosin', 'Vector'],
    };
    const list = poolByClass[classId];
    const chosen = list[seed % list.length];
    // Start from class primary build if same weapon else create default
    if (chosen === base.weaponId) return { ...base, attachments: { ...base.attachments } };
    // Import createDefaultBuild lazily via simple structure
    const attachments: any = {
      muzzle: seed % 5 === 0 ? 'muz_supp' : 'muz_std',
      barrel: 'bar_std', underbarrel: seed % 3 === 0 ? 'ub_vert' : 'ub_none',
      optic: chosen === 'AWM' ? 'optic_scope8' : chosen === 'SVD' ? 'optic_acog3' : 'optic_reddot',
      tactical: 'tac_none', magazine: 'mag_std', stock: 'stk_std', grip: 'grp_std', ammo: 'ammo_std',
    };
    return { weaponId: chosen, attachments, skin: 'tactical_black' };
  }

  private spawnVehicles(): void {
    // TDM (团竞/全面冲突) is pure infantry gunplay: no vehicles of any kind are spawned.
    if (this.rangeMode || this.options.modeId === 'tdm') return;
    let vid = 500;
    const isBreakthrough = this.options.modeId === 'breakthrough' && !this.isMenuPreview;
    const atk: TeamId = this.options.attackerTeam ?? 0;
    const def: TeamId = atk === 0 ? 1 : 0;

    // Map pads sit on north (z < 0) and south (z > 0) base sides. In Breakthrough the attacker
    // always advances from the north base, so bind pads to role teams instead of faction index.
    const resolveBasePad = (bp: VehiclePad): VehiclePad => {
      const northSide = bp.z < 0;
      return {
        ...bp,
        team: isBreakthrough ? (northSide ? atk : def) : bp.team,
        yaw: northSide ? Math.PI : 0, // always face battlefield center (north base faces +Z south, south base faces -Z north)
      };
    };
    const expanded: VehiclePad[] = this.map.vehiclePads.map(resolveBasePad);

    // Spawn ground vehicles first (MBT, IFV, then SPAA), then helicopters (so legacy "first uncrewed vehicle" lookups find MBT).
    const typeOrder = (t: string) => t === 'mbt' ? 0 : t === 'ifv' ? 1 : t === 'aa' ? 2 : 3;
    expanded.sort((a, b) => (typeOrder(a.type) - typeOrder(b.type)) || ((a.aiPatrol ? 0 : 1) - (b.aiPatrol ? 0 : 1)) || (a.team - b.team));

    for (let i = 0; i < expanded.length; i++) {
      const p = expanded[i];
      const veh = new Vehicle(++vid, p.type, p.team, p, this.scene);
      const gy = this.map.heightAt(p.x, p.z);
      veh.pos.y = gy;
      veh.yaw = p.yaw;
      veh.spawnGrounded(gy);
      veh.turretYaw = p.yaw;
      this.vehicles.push(veh);

      veh.aiPatrol = p.aiPatrol ?? false;
      veh.aiOrbitPhase = (i % 2) * Math.PI + (p.team === 0 ? 0 : 1.2);
      veh.aiCrewCheckTimer = 1 + (i % 5) * 0.5;
      if (veh.aiPatrol) {
        this.assignAIToVehicle(veh);
      }
    }

    // Fixed AA emplacements (双联57mm高射炮阵地): appended after pad vehicles, initially AI-gunned for air defense.
    // Player can press E next to one to take over immediately (ejects the AI gunner).
    let aaIdx = 0;
    for (const spot of this.map.aaSpots) {
      const northSide = spot.z < 0;
      const team: TeamId = isBreakthrough ? (northSide ? atk : def) : (northSide ? 0 : 1);
      const yaw = northSide ? Math.PI : 0;
      const clear = this.findClearEmplacementSpot(spot.x, spot.z, 12);
      const gy = this.map.heightAt(clear.x, clear.z);
      const pad: VehiclePad = { team, type: 'aa_gun', x: clear.x, z: clear.z, yaw, aiPatrol: false };
      const veh = new Vehicle(++vid, 'aa_gun', team, pad, this.scene);
      veh.yaw = yaw;
      veh.spawnGrounded(gy);
      veh.turretYaw = yaw;
      veh.aiPatrol = false;
      veh.aiCrewCheckTimer = 4 + aaIdx * 1.3;
      this.vehicles.push(veh);
      this.assignAIToVehicle(veh);
      aaIdx++;
    }
  }

  /** Searches a spiral around desired XZ for open ground clear of buildings and other vehicles. */
  private findClearEmplacementSpot(bx: number, bz: number, minVehSep: number): { x: number; z: number } {
    const isOk = (x: number, z: number) => {
      if (Math.abs(x) > 312 || Math.abs(z) > 312) return false;
      const gy = this.map.heightAt(x, z);
      if (this.map.collision.isPointInsideSolid(x, gy + 1.2, z) || this.map.collision.isPointInsideSolid(x, gy + 2.6, z)) return false;
      for (const v of this.vehicles) {
        if (Math.hypot(v.pos.x - x, v.pos.z - z) < minVehSep) return false;
      }
      return true;
    };
    if (isOk(bx, bz)) return { x: bx, z: bz };
    for (const r of [6, 11, 16, 22, 28]) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        const x = bx + Math.cos(a) * r, z = bz + Math.sin(a) * r;
        if (isOk(x, z)) return { x, z };
      }
    }
    return { x: bx, z: bz };
  }

  private assignAIToVehicle(veh: Vehicle): void {
    if (!veh.alive) return;
    // Find a free engineer/assault bot from same team near base to crew the vehicle
    const candidate = this.bots.find((b) => b.team === veh.team && b.alive && !b.vehicle && b.classId === 'engineer')
      ?? this.bots.find((b) => b.team === veh.team && b.alive && !b.vehicle);
    if (!candidate) return;
    candidate.vehicle = veh;
    candidate.aiDriverVehicle = veh;
    candidate.mesh!.root.visible = false;
    if (candidate.bot) { candidate.bot.targetEnemyId = -1; candidate.bot.targetVehicleId = -1; }
    veh.driver = candidate;
    veh.team = candidate.team;
    veh.playerControlled = false;
    veh.weaponMode = 0;
  }

  private setupMode(): void {
    const mId = this.options.modeId;
    const ctx = {
      map: this.map,
      soldiers: this.soldiers,
      player: this.player,
      playerTeam: this.playerTeam,
      now: this.now,
      radioMessage: (text: string, friendly = true, priority = false) => this.radioMessage(text, friendly, priority),
      onPointCapturedEvent: (ps: any, prevOwner: number, capturers: Soldier[]) => {
        for (const c of capturers) {
          this.addScore(c, SCORE_RULES.capture, `占领 ${ps.def.label}`);
          c.captures++;
        }
        const friendly = ps.owner === this.playerTeam;
        const isLoss = prevOwner === this.playerTeam && !friendly;
        audio.playCaptureComplete(friendly);
        const factionName = ps.owner === 0 ? FACTIONS[0].name : FACTIONS[1].name;
        if (isLoss) {
          this.radioMessage(`${factionName} 攻占了 ${ps.def.label}「${ps.def.name}」，据点失守！`, false, true);
        } else if (friendly) {
          this.radioMessage(`我方占领了 ${ps.def.label}「${ps.def.name}」！`, true);
        } else {
          // First capture of a neutral/blank flag is NOT a lost friendly point: show neutral info, no 失守 banner.
          this.radioMessage(`${factionName} 占领了中立据点 ${ps.def.label}「${ps.def.name}」`, true, false);
        }
        const bannerTitle = isLoss ? `${ps.def.label} 失守` : friendly ? `已占领 ${ps.def.label}` : `${ps.def.label} 被敌方占领`;
        this.onSectorBanner?.(bannerTitle, `${ps.def.name} · ${factionName}`);
        if (friendly && capturers.includes(this.player)) {
          this.onToast?.(`占领 ${ps.def.label} +${SCORE_RULES.capture}`, 'good');
        }
      },
      onPointNeutralizedEvent: (ps: any) => {
        this.radioMessage(`${ps.def.label} 据点已被中立化，正在争夺控制权！`, ps.owner === this.playerTeam);
      },
      onModeEnded: (winner: number, reason: string) => {
        if (this.isMenuPreview) {
          // Restart preview quietly
          this.mode?.constructor && this.restartPreviewMode();
          return;
        }
        this.state = 'ended';
        this.vm.scene.visible = false;
        audio.setEngineLoop(false);
        this.onMatchEnd?.(winner, reason);
      },
      onSectorChanged: (newSector: number) => {
        const sec = this.map.sectors[newSector];
        if (sec) this.onSectorBanner?.(`战线推进 · ${sec.label}`, '进攻方 +80 兵力票 · 新据点已开放争夺');
      },
      isPositionClear: (x: number, y: number, z: number) => !this.map.collision.isPointInsideSolid(x, y + 0.9, z),
    };

    if (mId === 'breakthrough') {
      const atk: TeamId = this.options.attackerTeam ?? 0;
      this.mode = new BreakthroughMode(ctx, atk);
      this.flags = attachFlagsToMap(this.map, this.map.breakthroughPoints);
    } else if (mId === 'conquest' || mId === 'menuPreview') {
      this.mode = new ConquestMode(ctx);
      this.flags = attachFlagsToMap(this.map, this.map.conquestPoints);
    } else {
      this.mode = new TDMMode(ctx);
      this.flags = [];
    }

    // Initial spawn of bots: DO NOT eject AI patrol vehicle crews assigned in spawnVehicles.
    for (const b of this.bots) {
      if (b.alive && b.aiDriverVehicle && b.vehicle === b.aiDriverVehicle && b.aiDriverVehicle.alive) {
        b.pos.copy(b.vehicle.pos);
        if (b.mesh) b.mesh.root.visible = false;
        continue;
      }
      this.spawnBotAtModeSpawn(b, true);
    }

    if (this.isMenuPreview) {
      this.state = 'menuPreview';
      this.player.alive = false;
      this.player.mesh!.root.visible = false;
    } else {
      this.state = 'deployScreen';
    }
  }

  private restartPreviewMode(): void {
    const ctx = {
      map: this.map, soldiers: this.soldiers, player: this.player, playerTeam: this.playerTeam, now: this.now,
      radioMessage: () => {}, onPointCapturedEvent: () => {}, onPointNeutralizedEvent: () => {}, onModeEnded: () => this.restartPreviewMode(),
      onSectorChanged: () => {}, isPositionClear: (x: number, y: number, z: number) => !this.map.collision.isPointInsideSolid(x, y + 0.9, z),
    };
    this.mode = new ConquestMode(ctx);
  }

  private setupRange(): void {
    this.targets = new TargetManager(this.scene, this.map.rangeTargets);
    // Ammo station right beside the firing line for convenient E-refill during gun tests
    this.ammoSupply.addStation(4.5, -4.5, this.map.heightAt(4.5, -4.5));
    this.player.spawnAt(0, 0, 0, 0, 0);
    this.camYaw = 0;
    this.camPitch = 0;
    this.state = 'range';
    this.vm.setWeapon(this.player.primaryBuild, this.player.classId, this.player.slotIndex);
    audio.setWindIntensity(0.15);
  }

  resetRangeStats(): void {
    this.rs = {
      shotsFired: 0, pelletsFired: 0, pelletsHit: 0, triggerHits: 0, headshots: 0,
      damageEvents: [], totalDamage: 0, lastHitDist: 0, lastTTKMs: 0, lastKillInfo: '', peakDps: 0,
    };
    this.targets?.resetAll();
    this.fx.clear();
    this.onToast?.('已重置所有靶位与射击统计', 'info');
  }

  applyClassToPlayer(classId: ClassId): void {
    this.player.classId = classId;
    this.player.primaryBuild = { ...this.loadouts[classId].primary, attachments: { ...this.loadouts[classId].primary.attachments } };
    this.player.secondaryBuild = { ...this.loadouts[classId].secondary, attachments: { ...this.loadouts[classId].secondary.attachments } };
    this.player.refreshBuilds();
    this.player.primaryMag = this.player.primaryStats.magSize;
    this.player.primaryReserve = this.player.primaryStats.reserveAmmo;
    this.player.secondaryMag = this.player.secondaryStats.magSize;
    this.player.secondaryReserve = this.player.secondaryStats.reserveAmmo;
    this.player.slotIndex = 0;
    this.player.cancelReload();
    this.player.configureSpecialAmmo();
    this.player.specialLoaded = this.player.classId === 'engineer' ? 1 : this.player.specialMag;
    this.vm.setWeapon(this.player.primaryBuild, this.player.classId, 0);
  }

  applyLiveBuildsToPlayer(primary: WeaponBuild, secondary: WeaponBuild, classId: ClassId): void {
    this.player.primaryBuild = { ...primary, attachments: { ...primary.attachments } };
    this.player.secondaryBuild = { ...secondary, attachments: { ...secondary.attachments } };
    this.player.classId = classId;
    this.player.refreshBuilds();
    this.player.primaryMag = this.player.primaryStats.magSize;
    this.player.primaryReserve = this.player.primaryStats.reserveAmmo;
    this.player.secondaryMag = this.player.secondaryStats.magSize;
    this.player.secondaryReserve = this.player.secondaryStats.reserveAmmo;
    if (this.player.slotIndex === 2) {
      this.vm.setWeapon(primary, classId, 2);
    } else {
      this.vm.setWeapon(this.player.slotIndex === 1 ? secondary : primary, classId, this.player.slotIndex);
    }
  }

  // ── Spawning & Deploying ────────────────────────────────────────────────

  deployPlayer(spawnOptionId?: string): void {
    const m = this.mode!;
    const p = this.player;
    // Leave any previous vehicle
    if (p.vehicle) this.exitVehicle();

    const sp = m.getSpawnPosition(spawnOptionId);
    const teamArg = p.team;
    void teamArg;
    p.spawnAt(sp.x, sp.y, sp.z, sp.yaw, this.now);
    this.outOfBoundsTimer = 0;
    // For Breakthrough when player is team 0 vs attacker side handled inside mode.getSpawnPosition
    p.alive = true;
    this.camYaw = p.yaw;
    this.camPitch = 0;
    this.state = 'deploying';
    this.deployTimer = 0;
    this.deployStartPos.set(sp.x, sp.y + 72, sp.z - Math.cos(sp.yaw) * 30);
    this.deployTargetPos.set(sp.x, sp.y, sp.z);
    p.pos.set(sp.x, sp.y, sp.z);
    this.vm.setWeapon(p.primaryBuild, p.classId, 0);
    this.resetPlayerAimAfterRespawn();
    audio.setEngineLoop(false);
    audio.init();
  }

  deployPlayerInRange(): void {
    this.player.spawnAt(0, 0, 0, 0, this.now);
    this.resetPlayerAimAfterRespawn();
    this.camYaw = 0; this.camPitch = 0;
    this.state = 'range';
    this.applyLiveBuildsToPlayer(this.loadouts[this.player.classId].primary, this.loadouts[this.player.classId].secondary, this.player.classId);
  }

  private spawnBotAtModeSpawn(bot: Soldier, initial = false): void {
    if (bot.vehicle && bot.aiDriverVehicle && bot.vehicle === bot.aiDriverVehicle && bot.alive) {
      bot.pos.copy(bot.vehicle.pos);
      return; // still an assigned vehicle crew member; never dismount on mode spawn setup
    }
    if (bot.vehicle) this.ejectBotFromVehicle(bot);
    if (!this.mode) return;
    let sp = this.mode.getBotSpawnPosition(bot.team, initial);
    if (initial && this.mode.modeId === 'conquest' && !this.mode.points.some((p) => p.owner === bot.team)) {
      // Opening rush only before either side owns a flag; later spawns strictly use ConquestMode's frontline point logic.
      const northSide = bot.team === 0 ? -1 : 1;
      for (let tries = 0; tries < 20; tries++) {
        const x = (Math.random() - 0.5) * 200;
        const z = northSide * (125 + Math.random() * 42);
        const y = this.map.heightAt(x, z);
        if (!this.map.collision.isPointInsideSolid(x, y + 1, z)) {
          const yaw = northSide < 0 ? Math.PI : 0;
          sp = { x, y, z, yaw };
          break;
        }
      }
    }
    sp = this.spreadBotSpawn(sp, bot.team);
    if (this.mode.modeId === 'tdm') {
      const b = this.map.tdmBounds;
      const inside = sp.x >= b.minX + 3 && sp.x <= b.maxX - 3 && sp.z >= b.minZ + 3 && sp.z <= b.maxZ - 3;
      const y = this.map.heightAt(sp.x, sp.z);
      const clear = !this.map.collision.isPointInsideSolid(sp.x, y + 0.9, sp.z) && !this.map.collision.isPointInsideSolid(sp.x, y + 1.8, sp.z);
      if (!inside || !clear) sp = this.mode.getBotSpawnPosition(bot.team, initial);
    }
    bot.spawnAt(sp.x, sp.y, sp.z, sp.yaw, this.now);
    if (!initial) bot.deployProtectUntil = this.now + 1.0;
    if (bot.mesh) {
      bot.mesh.root.visible = true;
      bot.mesh.root.position.copy(bot.pos);
    }
  }

  /** Nudge a bot's mode-chosen spawn a few meters away from teammates so waves land as small groups, not one stack. */
  private spreadBotSpawn(sp: { x: number; y: number; z: number; yaw: number }, team: number): { x: number; y: number; z: number; yaw: number } {
    let best = sp;
    let bestScore = Infinity;
    for (let i = 0; i < 36; i++) {
      const ring = i === 0 ? 0 : 4 + Math.floor((i - 1) / 12) * 7;
      const angle = (i % 12) * (Math.PI * 2 / 12) + ring * 0.17;
      const x = sp.x + Math.cos(angle) * ring;
      const z = sp.z + Math.sin(angle) * ring;
      if (this.mode?.modeId === 'tdm') {
        const b = this.map.tdmBounds;
        if (x < b.minX + 5 || x > b.maxX - 5 || z < b.minZ + 5 || z > b.maxZ - 5) continue;
      }
      const y = this.map.heightAt(x, z);
      if (this.map.collision.isPointInsideSolid(x, y + 0.9, z) || this.map.collision.isPointInsideSolid(x, y + 1.8, z)) continue;
      let nearestAlly = Infinity;
      for (const s of this.soldiers) {
        if (!s.alive || s.isPlayer || s.team !== team || s.vehicle) continue;
        const d = Math.hypot(s.pos.x - x, s.pos.z - z);
        if (d < nearestAlly) nearestAlly = d;
      }
      if (nearestAlly < 2.4) continue;
      const crowdPenalty = nearestAlly < 6 ? (6 - nearestAlly) * 9 : nearestAlly < 12 ? (12 - nearestAlly) * 1.4 : 0;
      const score = Math.hypot(x - sp.x, z - sp.z) * 1.8 + crowdPenalty;
      if (score < bestScore) { bestScore = score; best = { x, y, z, yaw: sp.yaw }; }
    }
    return best;
  }

  private ejectBotFromVehicle(bot: Soldier): void {
    const veh = bot.vehicle as Vehicle;
    if (veh && veh.driver === bot) {
      veh.driver = null;
      veh.playerControlled = false;
    }
    const offsetX = Math.cos(veh ? veh.yaw : 0) * 4.5;
    const offsetZ = -Math.sin(veh ? veh.yaw : 0) * 4.5;
    bot.pos.set(bot.pos.x + offsetX, this.map.heightAt(bot.pos.x + offsetX, bot.pos.z + offsetZ), bot.pos.z + offsetZ);
    bot.vehicle = null;
    bot.aiDriverVehicle = null;
    if (bot.mesh) bot.mesh.root.visible = true;
  }

  // ── Player Vehicle Enter / Exit ──────────────────────────────────────────

  tryInteractVehicle(): void {
    const p = this.player;
    if (!p.alive) return;
    if (p.vehicle) {
      this.exitVehicle();
      return;
    }
    // Check nearby vehicles
    let best: Vehicle | null = null;
    let bestD = 6.8;
    for (const v of this.vehicles) {
      if (!v.alive) continue;
      const d = Math.hypot(v.pos.x - p.pos.x, v.pos.z - p.pos.z);
      if (d < bestD) { bestD = d; best = v; }
    }
    if (!best) {
      // E near ammo station -> instant ammunition-only resupply (with per-soldier cooldown)
      const st: AmmoStation | null = this.ammoSupply.findNearbyStation(p.pos, this.AMMO_STATION_RADIUS);
      if (st) {
        const cd = this.ammoSupply.getStationCooldownLeft(st, p.id, this.now, this.AMMO_STATION_COOLDOWN);
        if (cd > 0) {
          this.onToast?.(`弹药补给箱冷却中（${cd.toFixed(1)}s）`, 'info');
          return;
        }
        if (p.refillAmmoFull()) {
          this.ammoSupply.markStationUsed(st, p.id, this.now, this.AMMO_STATION_COOLDOWN);
          audio.playReload(0.6);
          audio.playShellImpact();
          this.onToast?.('弹药已直接补满：弹匣、备弹、专属弹药与投掷物全部满额', 'good');
        } else {
          this.onToast?.('当前弹药已满，无需补给', 'info');
        }
        return;
      }
      // E near supply crate -> instant full ammo + medkit refill and modest heal burst (5s per-crate cooldown).
      // A nearby crate on cooldown must not block using another ready crate in range.
      let cooldownLeft = 0;
      for (const c of this.forts.crates) {
        if (Math.hypot(c.pos.x - p.pos.x, c.pos.z - p.pos.z) >= 6) continue;
        const lastUse = this.crateInteractTimes.get(c) ?? -99;
        if (this.now - lastUse < 5) {
          cooldownLeft = Math.max(cooldownLeft, 5 - (this.now - lastUse));
          continue;
        }
        this.crateInteractTimes.set(c, this.now);
        p.refillAmmoFull();
        p.refillMedkits();
        const healed = p.healBy(25);
        audio.playHitmarker(false, false);
        this.onToast?.(`弹药与急救包已直接补满${healed > 0 ? `，生命 +${Math.round(healed)}` : ''}（光环内持续回血）`, 'good');
        return;
      }
      if (cooldownLeft > 0) this.onToast?.(`补给箱使用冷却中（${Math.ceil(cooldownLeft)}s），站在光环内可持续回血补弹`, 'info');
      return;
    }
    // Vehicles are neutral for access: any faction can board & drive any vehicle. Taking the seat assigns
    // the hull to the driver's team for combat/friendly-fire identification (and it can be re-boarded by anyone).
    const wasForeign = best.team !== p.team;
    // Eject AI driver if present (or player from another vehicle already handled above)
    if (best.driver && best.driver !== p) {
      const drv = best.driver;
      if (!drv.isPlayer) this.ejectBotFromVehicle(drv);
      best.driver = null;
    }
    best.team = p.team;
    best.driver = p;
    best.playerControlled = true;
    best.weaponMode = 0;
    p.vehicle = best;
    p.reloading = false;
    p.cancelReload();
    p.adsAmount = 0;
    p.isADS = false;
    this.camYaw = best.turretYaw;
    this.camPitch = clamp(best.turretPitch, -0.2, 0.35);
    this.vehicleCamMode = 0; // 0 = third person chase, 1 = gunner sight
    this.vehicleAdsAmount = 0;
    audio.setEngineLoop(true, best.isAircraft ? 0.75 : 0.2, best.isAircraft);
    const prefix = wasForeign ? '已接管中立载具' : '已登上';
    if (best.type === 'heli') {
      this.onToast?.(`${prefix} ${best.armorName} · W/S前后 A/D平移 Space升/Ctrl降 · 按住右键开镜 · 1机炮/2火箭巢 · C热诱弹 · V视角 · E撤离`, 'info');
    } else if (best.type === 'aa') {
      this.onToast?.(`${prefix} ${best.armorName} · [1] 双联25mm / [2] 防空导弹 · 按住右键开镜 · R装填 · N变倍 · C烟幕 · E下车`, 'info');
    } else if (best.type === 'aa_gun') {
      this.onToast?.(`${prefix} ${best.armorName} · [1] 57mm近炸 / [2] 防空导弹 · 按住右键开镜 · N变倍 · V视角 · E离开`, 'info');
    } else {
      this.onToast?.(`${prefix} ${best.armorName} · 按住右键开镜 · 1主武器/2同轴机枪 · R切换弹种 · C烟幕 · V视角 · E下车`, 'info');
    }
  }

  vehicleCamMode = 0; // 0 chase, 1 scope sight
  vehicleAdsAmount = 0; // smooth right-mouse vehicle optic blend
  private ramHitTimes = new WeakMap<Soldier, number>();

  private exitVehicle(): void {
    const p = this.player;
    const veh = p.vehicle as Vehicle | null;
    if (!veh) return;
    // Find side position clear of walls
    const cosY = Math.cos(veh.yaw), sinY = Math.sin(veh.yaw);
    let placed = false;
    for (const side of [1, -1]) {
      const ox = veh.pos.x + cosY * 3.6 * side;
      const oz = veh.pos.z - sinY * 3.6 * side;
      const oy = this.map.heightAt(ox, oz);
      if (!this.map.collision.isPointInsideSolid(ox, oy + 1, oz)) {
        p.pos.set(ox, oy, oz);
        placed = true;
        break;
      }
    }
    if (!placed) {
      // Fallback to rear of vehicle; sample height at the actual placement XZ
      const rx = veh.pos.x + sinY * 5.2, rz = veh.pos.z + cosY * 5.2;
      p.pos.set(rx, this.map.heightAt(rx, rz), rz);
    }
    if (veh.driver === p) veh.driver = null;
    veh.playerControlled = false;
    veh.mesh.root.visible = true; // restore airframe after optic view if player exits in scope mode
    veh.speed = 0;
    p.vehicle = null;
    p.vel.set(0, 0, 0);
    p.isADS = false;
    p.adsAmount = 0;
    this.camYaw = veh.turretYaw;
    this.camPitch = 0;
    p.yaw = this.camYaw;
    p.pitch = 0;
    if (veh.isAircraft && veh.pos.y - this.map.heightAt(p.pos.x, p.pos.z) > 6) {
      p.deployProtectUntil = this.now + 2.5;
      this.onToast?.('已跳伞撤离至地面（2.5 秒落地保护）', 'info');
    }
    this.vehicleAdsAmount = 0;
    this.scopeOverlayActive = false;
    this.targetFov = this.settings.fov;
    audio.setEngineLoop(false);
  }

  toggleVehicleCamera(): void {
    if (!this.player.vehicle) return;
    this.vehicleCamMode = this.vehicleCamMode === 0 ? 1 : 0;
  }

  // ── Explosions & Damage ──────────────────────────────────────────────────

  emitNoise(pos: THREE.Vector3, radius: number, team: number, shooterId: number): void {
    this.noiseEvents.push({ pos: pos.clone(), radius, team, shooterId });
    // Unsuppressed fire reveals on nearby radar (minimap gunshot blips)
    if (radius > 90) {
      // Player sees enemy shots within 260m
      if (team !== this.playerTeam && pos.distanceTo(this.player.pos) < 260) {
        this.gunshotBlips.push({ x: pos.x, z: pos.z, team, time: this.now });
      }
      // Enemies hear player's unsuppressed shot within radius -> handled via bot hearing below
    }
    if (this.noiseEvents.length > 40) this.noiseEvents.splice(0, this.noiseEvents.length - 40);
  }

  firePlayerWeapon(): void {
    const p = this.player;
    if (!p.alive || this.state !== 'playing' && this.state !== 'range' && this.state !== 'deploying') return;
    if (p.vehicle) {
      this.fireVehicleWeapon();
      return;
    }

    // Special weapon slot (GL / RPG)
    if (p.slotIndex === 2) {
      this.fireSpecialLauncher();
      return;
    }

    const stats = p.currentStats();
    if (p.reloading || p.switchCooldown > 0 || p.fireCooldown > 0 || p.isSprinting) return;
    if (p.currentMag() <= 0) {
      // Auto reload on empty trigger pull
      this.playerStartReload();
      return;
    }

    p.setCurrentMag(p.currentMag() - 1);
    p.fireCooldown = 60 / stats.rpm;
    this.playerShootCounter++;
    this.bloomHeat = Math.min(1.6, this.bloomHeat + (stats.fireMode === 'auto' ? 0.13 : 0.22));

    // Weapon origin & direction from camera (so bullets go exactly where crosshair points)
    const origin = this.camera.getWorldPosition(new THREE.Vector3());
    const baseDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();

    const shotCtx: ShotGameContext & { rangeTargets?: TargetManager; onRangeTargetHit?: any } = {
      now: this.now,
      soldiers: this.soldiers,
      vehicles: this.vehicles,
      collision: this.map.collision,
      fx: this.fx,
      rangeTargets: this.targets ?? undefined,
      emitNoise: (pos, r, t, id) => this.emitNoise(pos, r, t, id),
      damageSoldier: (t, dmg, a, w, hs, d, part) => this.damageSoldier(t, dmg, a, w, hs, d, part),
      damageVehicle: (v, dmg, a, w, hp, exp) => this.damageVehicle(v, dmg, a, w, hp, exp),
      onLocalPlayerShotResult: (hit, head, killed) => {
        if (hit) {
          this.rs.triggerHits++;
          audio.playHitmarker(head, killed);
          this.onHitmarker?.(head, killed);
        }
      },
      onRangeTargetHit: (info, dmg, isHead) => {
        this.handleRangeTargetHit(info, dmg, isHead, stats);
      },
    };

    fireHitscan(shotCtx, p, origin, baseDir, stats, stats.def.name);

    if (this.rangeMode) {
      this.rs.shotsFired++;
      this.rs.pelletsFired += stats.pellets;
    }

    audio.playGunshot(stats.def.category, stats.suppressed, undefined, true);
    this.vm.onFired(p, stats);
    // Muzzle flash in main world (suppressed guns & flash hiders hide/reduce flash signature)
    if (!stats.suppressed && stats.muzzleStyle !== 'flash') {
      this.fx.muzzleFlash(this.vm.getMuzzleWorldOffsetInMainScene(this.camera), baseDir, stats.def.category === 'LMG' || stats.def.category === 'SR', false);
    }

    // Camera recoil kick (ADS reduces kick)
    const adsReduce = lerp(1.0, 0.66, p.adsAmount);
    const stanceReduce = p.stance === 'crouch' ? 0.82 : p.stance === 'prone' ? 0.62 : 1.0;
    let lmgReduce = 1.0;
    if (stats.def.category === 'LMG' && stats.bipod && (p.stance === 'crouch' || p.stance === 'prone')) lmgReduce = 0.58;
    const kick = stats.recoilV * adsReduce * stanceReduce * lmgReduce * DEG2RAD;
    this.recoilPitchKick += kick * 0.85;
    this.recoilYawKick += (Math.random() - 0.5) * 2 * stats.recoilH * adsReduce * stanceReduce * DEG2RAD * 0.8;
    this.recoilAccumY += kick;
    this.camPitch = clamp(this.camPitch + kick * 0.62, -1.48, 1.48);
    this.camYaw = wrapAngle(this.camYaw + (Math.random() - 0.5) * stats.recoilH * adsReduce * 0.4 * DEG2RAD);
    p.yaw = this.camYaw;

    // Shell casing ejection in world
    const camPos = this.camera.getWorldPosition(new THREE.Vector3());
    const rightDir = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const ejectPos = camPos.addScaledVector(rightDir, 0.26).addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion), -0.12);
    this.fx.shellEject(ejectPos, rightDir);

    if (stats.fireMode === 'bolt') audio.playBoltCycle();

    if (p.currentMag() <= 0 && p.currentReserve() > 0) {
      // Auto-reload after last round fired (slight delay via fireCooldown)
      this.playerStartReload();
    }
  }

  private playerStartReload(): void {
    const p = this.player;
    if (p.startReload(true)) {
      const dur = p.reloadDuration;
      audio.playReload(dur);
    }
  }

  private fireSpecialLauncher(): void {
    const p = this.player;
    if (p.reloading || p.switchCooldown > 0 || p.fireCooldown > 0) return;
    if (p.specialLoaded <= 0) {
      if (p.specialAmmoPool > 0) {
        p.startReload(true);
        audio.playReload(p.reloadDuration);
      } else {
        this.onToast?.('特殊装备弹药耗尽，寻找补给箱补给！', 'warn');
      }
      return;
    }

    const origin = this.camera.getWorldPosition(new THREE.Vector3());
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    p.specialLoaded--;
    if (p.classId === 'engineer') {
      // PF-98 rocket launcher: 155 m/s rocket + slight initial boost
      this.projectiles.spawn('rocket', origin.x + dir.x * 0.9, origin.y - 0.12 + dir.y * 0.9, origin.z + dir.z * 0.9, dir.x * 165, dir.y * 165 + 2, dir.z * 165, p.team, p.id, p.name);
      audio.playRocketLaunch();
      this.shakeIntensity = Math.max(this.shakeIntensity, 0.35);
      p.fireCooldown = 0.7;
      // Backblast smoke at rear
      this.fx.muzzleFlash(origin, dir, true);
    } else {
      // Grenade launcher: ballistic grenade ~52 m/s, slight upward compensation
      const vx = dir.x * 58, vy = dir.y * 58 + 3.4, vz = dir.z * 58;
      this.projectiles.spawn('gl', origin.x + dir.x * 0.8, origin.y + dir.y * 0.8, origin.z + dir.z * 0.8, vx, vy, vz, p.team, p.id, p.name);
      audio.playGunshot('SG', true, undefined, true);
      this.shakeIntensity = Math.max(this.shakeIntensity, 0.18);
      p.fireCooldown = 0.58;
    }
    this.vm.onFired(p, null);
    if (p.specialLoaded === 0 && p.specialAmmoPool > 0) {
      p.startReload(true);
      audio.playReload(p.reloadDuration);
    }
  }

  throwFragGrenade(): void {
    const p = this.player;
    if (!p.alive || p.vehicle || this.grenadeThrowCooldown > 0) return;
    if (p.fragCount <= 0) { this.onToast?.('破片手雷已用完，寻找补给箱补给', 'warn'); return; }
    p.fragCount--;
    this.grenadeThrowCooldown = 0.85;
    const origin = this.camera.getWorldPosition(new THREE.Vector3());
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    const speed = 19;
    this.projectiles.spawn('frag', origin.x + dir.x * 0.6, origin.y + dir.y * 0.6 - 0.1, origin.z + dir.z * 0.6, dir.x * speed + p.vel.x * 0.4, dir.y * speed + 4.8, dir.z * speed + p.vel.z * 0.4, p.team, p.id, p.name);
    audio.playFootstep('concrete');
  }

  throwTactical(): void {
    const p = this.player;
    if (!p.alive || p.vehicle || this.grenadeThrowCooldown > 0) return;
    if (p.classId === 'engineer') {
      // Deploy AT mine 2.4m ahead
      if (p.tacCount <= 0) { this.onToast?.('反坦克地雷已用完，寻找补给箱补给', 'warn'); return; }
      const dir = new THREE.Vector3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
      const mx = p.pos.x + dir.x * 2.4, mz = p.pos.z + dir.z * 2.4;
      const my = this.map.heightAt(mx, mz);
      if (this.map.collision.isPointInsideSolid(mx, my + 0.3, mz)) {
        this.onToast?.('前方空间不足，无法布设地雷', 'warn'); return;
      }
      p.tacCount--;
      this.forts.placeMine(mx, mz, my, p.yaw, p.team, p.id);
      this.grenadeThrowCooldown = 0.9;
      audio.playReload(0.5);
      this.onToast?.('已布设反坦克地雷（车辆碾压或射击可引爆）', 'good');
      return;
    }
    this.throwSmoke(p);
  }

  private throwSmoke(p: Soldier): void {
    if (p.tacCount <= 0) { this.onToast?.('烟雾弹已用完', 'warn'); return; }
    p.tacCount--;
    this.grenadeThrowCooldown = 0.8;
    const origin = p.eyePosition(new THREE.Vector3());
    const dir = p.isPlayer ? new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion) : p.forwardDir(new THREE.Vector3());
    this.projectiles.spawn('smoke', origin.x + dir.x * 0.6, origin.y + dir.y * 0.6, origin.z + dir.z * 0.6, dir.x * 19 + p.vel.x * 0.3, dir.y * 19 + 5, dir.z * 19 + p.vel.z * 0.3, p.team, p.id, p.name);
  }

  buildSandbag(): void {
    const p = this.player;
    if (!p.alive || p.vehicle || this.buildCooldown > 0 || this.rangeMode) return;
    const cost = 35;
    if (p.buildPoints < cost) {
      this.onToast?.('建造点数不足（按时间自动回复）', 'warn');
      return;
    }
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    const dist = 3.0;
    const bx = p.pos.x + fx * dist, bz = p.pos.z + fz * dist;
    const by = this.map.heightAt(bx, bz);

    // Check wall line clearance (sample 3 points along the 3.5m width)
    const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
    let clear = true;
    for (const off of [-1.2, 0, 1.2]) {
      if (this.map.collision.isPointInsideSolid(bx + rx * off, by + 0.6, bz + rz * off)) { clear = false; break; }
    }
    if (!clear) {
      this.onToast?.('此处空间受阻，无法建造沙袋（请移至开阔处）', 'warn');
      return;
    }
    p.buildPoints -= cost;
    this.buildCooldown = 1.1;
    this.forts.buildSandbag(bx, bz, p.yaw, by, p.team, p.id);
    p.buildCount++;
    audio.playReload(0.7);
    this.addScore(p, 25, '构筑防御工事');
    this.onToast?.('沙袋工事已建造（-35 建造点，可被炮火摧毁）', 'good');
  }

  useSpecialAbility(): void {
    const p = this.player;
    if (!p.alive || p.vehicle) return;
    const cid = p.classId;
    if (cid === 'assault' || cid === 'engineer') {
      // Toggle special weapon slot
      if (p.slotIndex === 2) {
        p.switchSlot(0, this.now);
        this.vm.setWeapon(p.primaryBuild, p.classId, 0);
      } else {
        if (p.specialAmmoPool <= 0 && p.specialLoaded <= 0) {
          this.onToast?.('专属武器弹药不足，请寻找补给', 'warn');
          return;
        }
        if (cid === 'engineer') {
          p.specialMag = 1;
          if (p.specialLoaded > 1) { p.specialAmmoPool += (p.specialLoaded - 1); p.specialLoaded = 1; }
        } else {
          p.specialMag = 4;
        }
        p.switchSlot(2, this.now);
        this.vm.setWeapon(p.primaryBuild, p.classId, 2);
        this.onToast?.(cid === 'engineer' ? '已切换 PF-98 火箭筒（左键发射，右键开镜）' : '已切换榴弹发射器（左键发射抛物线榴弹）', 'info');
      }
    } else if (cid === 'support') {
      if (p.abilityCooldown > 0) {
        this.onToast?.(`补给箱冷却中：${p.abilityCooldown.toFixed(1)}s`, 'warn');
        return;
      }
      const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
      const cx = p.pos.x + fx * 2.0, cz = p.pos.z + fz * 2.0;
      const cy = this.map.heightAt(cx, cz);
      this.forts.addSupplyCrate(cx, cz, cy, p.team, p.id, 35);
      p.refillAmmoFull();
      p.refillMedkits();
      const healed = p.healBy(65);
      p.abilityCooldown = CLASSES.support.specialCooldown;
      audio.playCaptureComplete(true);
      this.addScore(p, 25, '部署补给箱');
      this.onToast?.(`已部署医疗补给箱：生命 +${Math.round(healed)}、急救包已补满，周围 7.5m 友军持续回血补弹`, 'good');
    } else if (cid === 'recon') {
      if (p.abilityCooldown > 0) {
        this.onToast?.(`侦察脉冲冷却中：${p.abilityCooldown.toFixed(1)}s`, 'warn');
        return;
      }
      p.abilityCooldown = CLASSES.recon.specialCooldown;
      let count = 0;
      for (const s of this.soldiers) {
        if (!s.alive || s.team === p.team || s.vehicle) continue;
        const dx = s.pos.x - p.pos.x, dz = s.pos.z - p.pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 95) continue;
        const yawTo = Math.atan2(-dx, -dz);
        const angDiff = Math.abs(wrapAngle(yawTo - this.camYaw));
        if (angDiff < 1.25 || dist < 38) {
          s.scanRevealUntil = this.now + 8;
          count++;
        }
      }
      // Also scan enemy vehicles within range
      for (const v of this.vehicles) {
        if (!v.alive || v.team === p.team) continue;
        const d = Math.hypot(v.pos.x - p.pos.x, v.pos.z - p.pos.z);
        if (d < 110) {
          (v as any).scanUntil = this.now + 8;
        }
      }
      audio.playRadio();
      this.addScore(p, count * 15, '侦察标记');
      this.onToast?.(`侦察脉冲已释放：标记 ${count} 名敌人（小地图与红色标记持续 8 秒）`, 'good');
    }
  }

  meleeAttack(): void {
    const p = this.player;
    if (!p.alive || p.vehicle || this.meleeCooldown > 0) return;
    this.meleeCooldown = 0.65;
    const dir = p.forwardDir(new THREE.Vector3());
    const eye = p.eyePosition(new THREE.Vector3());
    const hit = this.map.collision.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, 2.4);
    if (hit) this.fx.impactSparks(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz);
    this.vm.onFired(p, null);
    for (const s of this.soldiers) {
      if (!s.alive || s.team === p.team || s.id === p.id) continue;
      const d = Math.hypot(s.pos.x - p.pos.x, s.pos.z - p.pos.z);
      if (d < 2.6 && Math.abs(s.pos.y - p.pos.y) < 2) {
        // Cannot stab through solid walls
        if (!this.map.collision.hasLineOfSight(eye.x, eye.y, eye.z, s.pos.x, s.pos.y + 1.2, s.pos.z)) continue;
        const toE = new THREE.Vector3(s.pos.x - p.pos.x, 0, s.pos.z - p.pos.z).normalize();
        if (toE.dot(new THREE.Vector3(dir.x, 0, dir.z).normalize()) > 0.35) {
          this.damageSoldier(s, 62, p, '近战军刀', false, d, 'body');
          audio.playHitmarker(false, !s.alive);
          this.onHitmarker?.(false, !s.alive);
          break;
        }
      }
    }
  }

  private fireVehicleWeapon(): void {
    const p = this.player;
    const veh = p.vehicle as Vehicle | null;
    if (!veh || !veh.alive) return;

    // Ensure vehicle mesh/turret/barrel matrices match current transform before sampling muzzle world positions
    this.syncVehicleAimTransforms(veh);

    if (veh.weaponMode === 1) {
      // Secondary slot: coax MG (MBT/IFV), 70mm rocket pod (heli) or homing SAM (SPAA / fixed AA)
      if (veh.type === 'heli') {
        const fired = veh.consumePodOrMissile();
        if (fired !== 'hydra') return;
        veh.lastWeaponFireTime = this.now;
        const muzzle = veh.getPodWorldPos(new THREE.Vector3(), true); // alternates L/R pods and advances parity
        const aimPoint = this.getVehicleCrosshairPoint(veh, 900);
        const speed = 190;
        const vel = this.computeBallisticVelocity(muzzle, aimPoint, speed, PROJECTILE_SPECS.hydra.gravity, new THREE.Vector3());
        // Unguided rocket pod dispersion (~2.2°) so salvos blanket a target area
        const dir = vel.normalize();
        const spread = 0.038;
        dir.x += (Math.random() - 0.5) * spread;
        dir.y += (Math.random() - 0.5) * spread;
        dir.z += (Math.random() - 0.5) * spread;
        dir.normalize();
        this.projectiles.spawn('hydra', muzzle.x, muzzle.y, muzzle.z, dir.x * speed, dir.y * speed, dir.z * speed, veh.team, p.id, p.name);
        this.emitNoise(muzzle, 320, veh.team, p.id);
        audio.playRocketLaunch(muzzle);
        this.fx.muzzleFlash(muzzle, dir, true);
        this.shakeIntensity = Math.max(this.shakeIntensity, 0.3);
        return;
      }
      if (veh.type === 'aa' || veh.type === 'aa_gun') {
        const fired = veh.consumePodOrMissile();
        if (fired !== 'sam') return;
        const muzzle = veh.getPodWorldPos(new THREE.Vector3(), true);
        const lockId = veh.lockedTargetId;
        const target = lockId !== null ? this.vehicles.find((v) => v.id === lockId && v.alive && v.team !== veh.team) : undefined;
        const speed = 135;
        let vx: number, vy: number, vz: number;
        if (target) {
          const vb = target.getAABB();
          const aim = new THREE.Vector3(vb.cx, (vb.cyMin + vb.cyMax) * 0.5, vb.cz).addScaledVector(target.vel3D, 0.35);
          const dir = aim.sub(muzzle).normalize();
          vx = dir.x * speed; vy = dir.y * speed; vz = dir.z * speed;
        } else {
          const aimPoint = this.getVehicleCrosshairPoint(veh, 900);
          const vel = this.computeBallisticVelocity(muzzle, aimPoint, speed, 0, new THREE.Vector3());
          vx = vel.x; vy = vel.y; vz = vel.z;
        }
        this.projectiles.spawn('sam', muzzle.x, muzzle.y, muzzle.z, vx, vy, vz, veh.team, p.id, p.name, 1, target ? target.id : -1);
        this.emitNoise(muzzle, 300, veh.team, p.id);
        audio.playRocketLaunch(muzzle);
        this.fx.muzzleFlash(muzzle, new THREE.Vector3(vx, vy, vz).normalize(), true);
        this.shakeIntensity = Math.max(this.shakeIntensity, 0.24);
        this.onToast?.(target ? '防空导弹已发射（锁定追踪中）' : '防空导弹直射发射（未锁定目标，靠近日标将自动寻的）', 'info');
        return;
      }

      // Coaxial MG (hitscan, high fire rate, ammo 150)
      if (veh.coaxMag <= 0) {
        veh.coaxMag = veh.coaxMagMax;
        veh.mainCooldown = 2.6;
        this.onToast?.('同轴机枪换弹中...', 'info');
        return;
      }
      if (veh.mainCooldown > 0) return;
      veh.coaxMag--;
      veh.mainCooldown = 0.085;
      const origin = veh.getCoaxWorldPos(new THREE.Vector3());
      // Converge coax ray from muzzle onto exact crosshair target point (no 50% turret lerp deviation)
      const aimPoint = this.getVehicleCrosshairPoint(veh, 420);
      const dir = aimPoint.sub(origin).normalize();
      // dmg 22, vehicleDamage 8 (coax MG is not anti-tank), noise radius 150m
      this.fireVehicleHitscan(origin, dir, origin, 22, 8, 150, veh);
      audio.playGunshot('LMG', false, origin, false);
      veh.flashMuzzle();
      return;
    }

    // Main cannon / autocannon / AA guns
    if (!veh.consumeMainShot()) return;
    veh.lastWeaponFireTime = this.now;
    const twin = veh.type === 'aa' || veh.type === 'aa_gun';
    const muzzle = veh.getMuzzleWorldPos(new THREE.Vector3(), twin);

    if (veh.type === 'mbt' || veh.type === 'ifv') {
      const aimPoint = this.getVehicleCrosshairPoint(veh, 700);
      const kind: ProjectileKind = veh.type === 'mbt' ? (veh.heMode ? 'shell_he' : 'shell_ap') : 'ifv30';
      const spd = veh.type === 'mbt' ? (veh.heMode ? 240 : 340) : 360;
      const vel = this.computeBallisticVelocity(muzzle, aimPoint, spd, PROJECTILE_SPECS[kind].gravity, new THREE.Vector3());
      this.projectiles.spawn(kind, muzzle.x, muzzle.y, muzzle.z, vel.x, vel.y, vel.z, veh.team, p.id, p.name);
      if (veh.type === 'mbt') {
        audio.playCannonFire(muzzle, true);
        this.shakeIntensity = Math.max(this.shakeIntensity, 0.65);
      } else {
        audio.playGunshot('LMG', false, muzzle, false);
        this.shakeIntensity = Math.max(this.shakeIntensity, 0.2);
      }
      this.fx.muzzleFlash(muzzle, vel.normalize(), true);
      veh.flashMuzzle();
      return;
    }

    if (veh.type === 'heli') {
      const aimPoint = this.getVehicleCrosshairPoint(veh, 800);
      const spd = 390;
      const vel = this.computeBallisticVelocity(muzzle, aimPoint, spd, PROJECTILE_SPECS.heli30.gravity, new THREE.Vector3());
      this.projectiles.spawn('heli30', muzzle.x, muzzle.y, muzzle.z, vel.x, vel.y, vel.z, veh.team, p.id, p.name);
      this.emitNoise(muzzle, 260, veh.team, p.id);
      audio.playGunshot('LMG', false, muzzle, false);
      this.fx.muzzleFlash(muzzle, vel.clone().normalize(), true);
      this.fx.tracer(muzzle.x, muzzle.y, muzzle.z, muzzle.x + vel.x * 0.65, muzzle.y + vel.y * 0.65, muzzle.z + vel.z * 0.65, 420);
      this.shakeIntensity = Math.max(this.shakeIntensity, 0.12);
      veh.flashMuzzle();
      return;
    }

    // SPAA twin 25mm / fixed twin 57mm AA flak (fast flat trajectory + proximity airburst, slight dispersion)
    const kind: ProjectileKind = veh.type === 'aa' ? 'aa25' : 'flak';
    const spd = kind === 'aa25' ? 430 : 370;
    const aimPoint = this.getVehicleCrosshairPoint(veh, 950);
    const vel = this.computeBallisticVelocity(muzzle, aimPoint, spd, PROJECTILE_SPECS[kind].gravity, new THREE.Vector3());
    const dir = vel.normalize();
    const spread = kind === 'aa25' ? 0.0095 : 0.0085;
    dir.x += (Math.random() - 0.5) * spread;
    dir.y += (Math.random() - 0.5) * spread;
    dir.z += (Math.random() - 0.5) * spread;
    dir.normalize();
    this.projectiles.spawn(kind, muzzle.x, muzzle.y, muzzle.z, dir.x * spd, dir.y * spd, dir.z * spd, veh.team, p.id, p.name);
    this.emitNoise(muzzle, kind === 'aa25' ? 240 : 380, veh.team, p.id);
    if (kind === 'flak') {
      audio.playCannonFire(muzzle, true);
      this.shakeIntensity = Math.max(this.shakeIntensity, 0.2);
    } else {
      audio.playGunshot('LMG', false, muzzle, false);
      this.shakeIntensity = Math.max(this.shakeIntensity, 0.07);
    }
    this.fx.muzzleFlash(muzzle, dir, true);
    this.fx.tracer(muzzle.x, muzzle.y, muzzle.z, muzzle.x + dir.x * 320, muzzle.y + dir.y * 320, muzzle.z + dir.z * 320, spd);
    veh.flashMuzzle(true);
  }

  private syncVehicleAimTransforms(veh: Vehicle): void {
    veh.mesh.root.position.copy(veh.pos);
    veh.mesh.root.rotation.y = veh.yaw;
    veh.mesh.root.rotation.x = veh.slopePitch;
    veh.mesh.turretGroup.rotation.y = wrapAngle(veh.turretYaw - veh.yaw);
    veh.mesh.barrelGroup.rotation.x = veh.turretPitch;
    veh.mesh.root.updateMatrixWorld(true);
  }

  /**
   * Finds the exact 3D point under the screen-center crosshair (tests walls, terrain, enemy vehicles AND enemy infantry),
   * avoiding parallax misses from aiming only at distant background geometry.
   */
  private getVehicleCrosshairPoint(veh: Vehicle, maxDist: number): THREE.Vector3 {
    const camPos = this.camera.getWorldPosition(new THREE.Vector3());
    const camDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    const camHit = this.map.collision.raycast(camPos.x, camPos.y, camPos.z, camDir.x, camDir.y, camDir.z, maxDist);
    let bestDist = camHit ? camHit.dist : maxDist;

    // Enemy infantry on crosshair ray (ray-cylinder quadratic: origin - center offset)
    for (const s of this.soldiers) {
      if (!s.alive || s.vehicle || s.team === veh.team || s.id === this.player.id) continue;
      const fx = camPos.x - s.pos.x, fz = camPos.z - s.pos.z;
      const a = camDir.x * camDir.x + camDir.z * camDir.z;
      if (a < 1e-6) continue;
      const b = 2 * (fx * camDir.x + fz * camDir.z);
      const c = fx * fx + fz * fz - 0.38 * 0.38;
      const disc = b * b - 4 * a * c;
      if (disc < 0) continue;
      const sq = Math.sqrt(disc);
      for (const t of [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
        if (t <= 0 || t >= bestDist) continue;
        const y = camPos.y + camDir.y * t;
        if (y >= s.pos.y && y <= s.pos.y + s.bodyHeight()) { bestDist = t; break; }
      }
    }

    // Enemy vehicles on crosshair ray (ray-AABB)
    const invX = Math.abs(camDir.x) < 1e-9 ? 1e9 : 1 / camDir.x;
    const invY = Math.abs(camDir.y) < 1e-9 ? 1e9 : 1 / camDir.y;
    const invZ = Math.abs(camDir.z) < 1e-9 ? 1e9 : 1 / camDir.z;
    for (const v of this.vehicles) {
      if (!v.alive || v.team === veh.team || v === veh) continue;
      const vb = v.getAABB();
      const tx1 = (vb.cx - vb.hx - camPos.x) * invX, tx2 = (vb.cx + vb.hx - camPos.x) * invX;
      const ty1 = (vb.cyMin - camPos.y) * invY, ty2 = (vb.cyMax - camPos.y) * invY;
      const tz1 = (vb.cz - vb.hz - camPos.z) * invZ, tz2 = (vb.cz + vb.hz - camPos.z) * invZ;
      const tmin = Math.max(0, Math.min(tx1, tx2), Math.min(ty1, ty2), Math.min(tz1, tz2));
      const tmax = Math.min(Math.max(tx1, tx2), Math.max(ty1, ty2), Math.max(tz1, tz2), bestDist);
      if (tmin <= tmax && tmin < bestDist) bestDist = tmin;
    }

    return camPos.addScaledVector(camDir, bestDist);
  }

  /**
   * Computes launch velocity so an un-dragged projectile with vertical gravity g passes through target at flight time t.
   */
  private computeBallisticVelocity(origin: THREE.Vector3, target: THREE.Vector3, speed: number, gravity: number, out: THREE.Vector3): THREE.Vector3 {
    const dx = target.x - origin.x, dy = target.y - origin.y, dz = target.z - origin.z;
    const d = Math.hypot(dx, dz);
    const dist = Math.hypot(d, dy);
    let t = dist / speed;
    if (d < 0.05) {
      // Nearly straight above/below muzzle: fallback to direct line speed vector
      return out.set(dx, dy, dz).normalize().multiplyScalar(speed);
    }
    // Fixed-point refinement of flight time with exact constant horizontal velocity & vertical ballistic formula
    for (let i = 0; i < 5; i++) {
      const vy = dy / t + 0.5 * gravity * t;
      const vh = Math.sqrt(Math.max(1, speed * speed - vy * vy));
      t = d / vh;
    }
    return out.set(dx / t, dy / t + 0.5 * gravity * t, dz / t);
  }

  private fireVehicleHitscan(origin: THREE.Vector3, dir: THREE.Vector3, _aimOrigin: THREE.Vector3, dmg: number, vehDmg: number, noise: number, veh: Vehicle): void {
    const tmpSoldier = this.player; // shooter context is player
    // Small realistic spread for coax (kept tight so crosshair hits reliably)
    dir.x += (Math.random() - 0.5) * 0.007;
    dir.y += (Math.random() - 0.5) * 0.007;
    dir.normalize();
    this.emitNoise(origin, noise, veh.team, veh.id);

    const maxDist = 420;
    const worldHit = this.map.collision.raycast(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, maxDist);
    let bestT = worldHit ? worldHit.dist : maxDist;
    let hitS: Soldier | null = null;
    let hitV: Vehicle | null = null;

    // Soldier cylinder intersection along full 3D ray
    for (const s of this.soldiers) {
      if (!s.alive || s.vehicle || s.team === veh.team) continue;
      const cy = s.pos.y + s.bodyHeight() * 0.5;
      const ox = s.pos.x - origin.x, oy = cy - origin.y, oz = s.pos.z - origin.z;
      const t = ox * dir.x + oy * dir.y + oz * dir.z;
      if (t <= 0 || t >= bestT) continue;
      const hx = origin.x + dir.x * t - s.pos.x;
      const hz = origin.z + dir.z * t - s.pos.z;
      const hy = origin.y + dir.y * t;
      if (hx * hx + hz * hz < 0.42 * 0.42 && hy >= s.pos.y && hy <= s.pos.y + s.bodyHeight()) {
        bestT = t;
        hitS = s;
        hitV = null;
      }
    }

    // Proper ray-AABB check for enemy vehicles along ray up to bestT (no end-point proximity false hits)
    const invX = Math.abs(dir.x) < 1e-9 ? 1e9 : 1 / dir.x;
    const invY = Math.abs(dir.y) < 1e-9 ? 1e9 : 1 / dir.y;
    const invZ = Math.abs(dir.z) < 1e-9 ? 1e9 : 1 / dir.z;
    for (const v of this.vehicles) {
      if (!v.alive || v.team === veh.team || v === veh) continue;
      const vb = v.getAABB();
      const tx1 = (vb.cx - vb.hx - origin.x) * invX, tx2 = (vb.cx + vb.hx - origin.x) * invX;
      const ty1 = (vb.cyMin - origin.y) * invY, ty2 = (vb.cyMax - origin.y) * invY;
      const tz1 = (vb.cz - vb.hz - origin.z) * invZ, tz2 = (vb.cz + vb.hz - origin.z) * invZ;
      const tmin = Math.max(0, Math.min(tx1, tx2), Math.min(ty1, ty2), Math.min(tz1, tz2));
      const tmax = Math.min(Math.max(tx1, tx2), Math.max(ty1, ty2), Math.max(tz1, tz2), bestT);
      if (tmin <= tmax && tmin < bestT) {
        bestT = tmin;
        hitV = v;
        hitS = null;
      }
    }

    const endX = origin.x + dir.x * bestT, endY = origin.y + dir.y * bestT, endZ = origin.z + dir.z * bestT;
    if (hitS) {
      const dist = Math.hypot(hitS.pos.x - origin.x, hitS.pos.z - origin.z);
      this.damageSoldier(hitS, dmg, tmpSoldier, '车载机枪', false, dist, 'body');
      this.fx.bloodHit(endX, endY, endZ);
      audio.playHitmarker(false, !hitS.alive);
      this.onHitmarker?.(false, !hitS.alive);
    } else if (hitV) {
      this.damageVehicle(hitV, vehDmg, tmpSoldier, '车载机枪', this.vehV1.set(endX, endY, endZ), false);
      this.fx.impactSparks(endX, endY, endZ, -dir.x, 0.6, -dir.z, 'metal');
    } else if (worldHit) {
      this.fx.impactSparks(worldHit.x, worldHit.y, worldHit.z, worldHit.nx, worldHit.ny, worldHit.nz);
    }
    this.fx.tracer(origin.x, origin.y, origin.z, endX, endY, endZ, 500);
  }

  private deployVehicleSmoke(veh: Vehicle, announce = true): void {
    if (veh.isAircraft) {
      // Helicopter IR flares + smoke screen: breaks SAM locks and blocks AI line of sight
      if (veh.smokeCooldown > 0) return;
      veh.smokeCooldown = 9;
      veh.flareTimer = 4.5;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const sx = veh.pos.x + Math.cos(a) * (5 + Math.random() * 4);
        const sy = veh.pos.y + 0.5 + Math.random() * 2;
        const sz = veh.pos.z + Math.sin(a) * (5 + Math.random() * 4);
        this.fx.muzzleFlash(new THREE.Vector3(sx, sy, sz), new THREE.Vector3(0, -1, 0), true);
        this.fx.impactSparks(sx, sy, sz, Math.cos(a), -0.3, Math.sin(a), 'metal');
      }
      for (let i = 0; i < 3; i++) {
        const sx = veh.pos.x + (Math.random() - 0.5) * 14;
        const sz = veh.pos.z + (Math.random() - 0.5) * 14;
        this.fx.spawnSmokeCloud(sx, veh.pos.y - 3, sz, 10, 8, veh.team, false);
      }
      audio.playRocketLaunch(veh.pos);
      if (announce) this.onToast?.('已投放热诱弹与干扰烟幕！防空导弹将失去锁定', 'good');
      return;
    }
    if (veh.smokeCooldown > 0 || veh.smokeCharges <= 0) return;
    veh.smokeCharges--;
    veh.smokeCooldown = 12;
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const r = 9 + Math.random() * 5;
      const sx = veh.pos.x + Math.cos(a) * r;
      const sz = veh.pos.z + Math.sin(a) * r;
      this.fx.spawnSmokeCloud(sx, this.map.heightAt(sx, sz), sz, 9, 14, veh.team, false);
    }
    audio.playGunshot('SMG', true, veh.pos, false);
    if (announce) this.onToast?.('已释放车载烟幕！掩护撤退或抢修', 'info');
  }

  damageVehicle(veh: Vehicle, dmg: number, attacker: Soldier | null, weaponName: string, hitPos: THREE.Vector3, isExplosive: boolean): void {
    if (!veh.alive) return;
    // Protected home airspace: player aircraft inside it are immune to AI damage (including stray flak/rocket splash aimed at nearby targets)
    if (veh.isAircraft && veh.playerControlled && veh.driver?.isPlayer && (!attacker || !attacker.isPlayer) && this.isAircraftInHomeAirspace(veh)) return;
    veh.lastDamageTime = this.now;
    veh.repairRate = 0;
    // Directional armor: front hits on MBT take less damage from non-AT weapons
    // Vector from vehicle center to impact point; aligned with forward => front hit
    const dx = hitPos.x - veh.pos.x, dz = hitPos.z - veh.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    const toFromX = dx / d, toFromZ = dz / d;
    const fwdX = -Math.sin(veh.yaw), fwdZ = -Math.cos(veh.yaw);
    const frontDot = fwdX * toFromX + fwdZ * toFromZ; // >0 when hit comes from front
    let mult = 1.0;
    if (!isExplosive || weaponName.includes('穿甲') || weaponName.includes('高爆')) {
      if (frontDot > 0.55) mult = 0.64; // stronger frontal composite armor
      else if (frontDot < -0.5) mult = 1.18; // rear ammo rack weak point
    }
    let finalDmg = Math.max(1, dmg * mult);
    // AI-vs-AI aircraft: full-ish damage so AA guns & AT rockets can actually shoot AI helicopters down
    // (previously 0.22x + self-repair made them effectively immortal). AI-vs-AI ground armor after opening window gets modest pacing bonus.
    if (!veh.playerControlled && (!attacker || !attacker.isPlayer)) {
      if (this.now < 30) finalDmg *= 0.28; // opening staging window: AI-vs-AI attrition ramps up after 30s
      else finalDmg *= veh.isAircraft ? 0.92 : 1.3;
    }
    // Player-driven vehicle survivability vs AI crossfire (applies to ground armor AND helicopters):
    // damage multiplier + per-hit cap + rolling 2s damage budget so high-accuracy sustained focus fire cannot melt the hull instantly.
    if (veh.playerControlled && veh.driver?.isPlayer && (!attacker || !attacker.isPlayer)) {
      finalDmg *= veh.isAircraft ? 0.5 : 0.66;
      if (this.now - veh.aiDmgWindowStart > 2.0) { veh.aiDmgWindowStart = this.now; veh.aiDmgWindowAccum = 0; }
      const perHitCap = veh.isAircraft ? 65 : veh.maxHp * 0.08;
      const budget = veh.isAircraft ? 110 : veh.maxHp * 0.16;
      finalDmg = Math.min(finalDmg, perHitCap);
      if (veh.aiDmgWindowAccum >= budget) finalDmg *= veh.isAircraft ? 0.15 : 0.07;
      veh.aiDmgWindowAccum += finalDmg;
    }
    veh.hp -= finalDmg;
    if ((attacker?.isPlayer || veh.driver?.isPlayer) && isExplosive) audio.playArmorHit(hitPos);

    if (attacker && attacker.isPlayer) {
      const isKill = veh.hp <= 0;
      this.onDamageNumber?.(hitPos.x, hitPos.y + 0.6, hitPos.z, `${Math.round(finalDmg)}`, isKill ? 'head' : 'armor');
      if (isKill) { audio.playHitmarker(true, true); this.onHitmarker?.(true, true); }
    }

    if (veh.hp <= 0) {
      this.destroyVehicle(veh, attacker, weaponName);
    }
  }

  private destroyVehicle(veh: Vehicle, attacker: Soldier | null, weaponName: string): void {
    if (!veh.alive) return;
    veh.alive = false;
    veh.mesh.root.visible = true; // ensure optic-mode self-hide never hides a crashing wreck
    veh.hp = 0;
    veh.wreckTimer = 22;
    veh.respawnTimer = 0;
    veh.speed = 0;
    veh.playerControlled = false;
    const pos = veh.pos.clone();

    veh.mesh.setWreckAppearance(true, veh.type);
    this.fx.explosion(pos.x, pos.y + 1.5, pos.z, 13, true);
    audio.playExplosion(pos, 1.3);
    this.fx.addSmokeColumn(pos.x, pos.y + 2.5, pos.z, true, 20);

    // Kill driver if inside
    const drv = veh.driver;
    if (drv) {
      drv.vehicle = null;
      (drv as any).aiDriverVehicle = null;
      if (drv.isPlayer) {
        this.killSoldier(drv, attacker, `${weaponName}（载具殉爆）`, false, pos.distanceTo(drv.pos));
        this.state = 'dead';
        this.respawnDelay = 2.8;
        this.deathOverlayTimer = 0;
        this.onToast?.('你的载具被摧毁！', 'warn');
      } else {
        this.killSoldier(drv, attacker, weaponName, false, 0);
      }
      veh.driver = null;
    }

    if (attacker && attacker.team !== veh.team) {
      attacker.vehicleKills++;
      this.addScore(attacker, SCORE_RULES.vehicleDestroy, '摧毁载具');
      const entry: KillFeedEntry = {
        killerName: attacker.name, killerTeam: attacker.team, victimName: veh.armorName, victimTeam: veh.team,
        weapon: weaponName, headshot: false, time: this.now, isVehicleDestroy: true,
      };
      this.pushKillFeed(entry);
      if (attacker.isPlayer) {
        this.onToast?.(`摧毁 ${veh.armorName} +${SCORE_RULES.vehicleDestroy}`, 'good');
        audio.playHitmarker(true, true);
        this.onHitmarker?.(true, true);
      }
    }
    // Also check bots/infantry caught in vehicle blast
    this.explodeAt(pos.x, pos.y + 1.5, pos.z, 11, 125, 60, attacker, veh.team === 0 ? 1 : 0, '载具殉爆', false);
    void weaponName;
  }

  damageSoldier(target: Soldier, dmg: number, attacker: Soldier | null, weaponName: string, isHeadshot: boolean, dist: number, part: 'head' | 'body' | 'limb'): void {
    if (!target.alive || this.state === 'menuPreview' && target.isPlayer) return;
    if (attacker && attacker.team === target.team && attacker !== target) return;

    // Player incoming damage fairness vs AI attackers (self-damage and environmental damage excluded).
    // Prevents simultaneous multi-shooter first bullets / rocket splashes from deleting 100 HP inside one frame.
    if (target.isPlayer && attacker && !attacker.isPlayer) {
      const dp = DIFFICULTY_PRESETS[this.settings.difficulty] ?? DIFFICULTY_PRESETS.standard;
      dmg *= dp.playerDamageTakenMult;
      const explosiveHit = /火箭|榴弹|手雷|地雷|高爆|穿甲弹|机炮|高炮|导弹|殉爆/.test(weaponName);
      if (explosiveHit) {
        dmg = Math.min(dmg, target.maxHp * (dp.label === '精锐' ? 0.7 : 0.55));
      } else {
        dmg = Math.min(dmg, dp.playerBulletHitCap * (isHeadshot ? 1.45 : 1));
        if (this.now - target.lastAiBulletHitTime < dp.playerAlphaGraceWindow) dmg *= 0.3;
        target.lastAiBulletHitTime = this.now;
      }
    }

    // Deploy protection
    if (this.now < target.deployProtectUntil && attacker) dmg *= 0.25;

    target.hp -= dmg;
    target.lastDamageTime = this.now;
    if (attacker) {
      const prev = target.lastDamagers.get(attacker.id);
      target.lastDamagers.set(attacker.id, { dmg: (prev?.dmg ?? 0) + dmg, time: this.now });
      target.lastKillerId = attacker.id;
    }

    if (target.isPlayer) {
      // Compute angle relative to player facing for damage direction arc
      let angle = 0;
      if (attacker) {
        const dx = attacker.pos.x - target.pos.x, dz = attacker.pos.z - target.pos.z;
        const worldAngle = Math.atan2(dx, -dz); // compass bearing from north: atan2(x, -z), clockwise positive
        // Player forward is (-sin(camYaw), -cos(camYaw)); express in same bearing convention atan2(x, -z)
        const playerHeading = Math.atan2(-Math.sin(this.camYaw), Math.cos(this.camYaw));
        angle = wrapAngle(worldAngle - playerHeading);
      }
      this.onPlayerDamaged?.(dmg, angle, Math.max(0, target.hp));
      this.shakeIntensity = Math.max(this.shakeIntensity, Math.min(0.45, dmg * 0.012));
    }

    if (target.hp <= 0) {
      this.killSoldier(target, attacker, weaponName, isHeadshot, dist);
    }
  }

  private killSoldier(target: Soldier, attacker: Soldier | null, weaponName: string, isHeadshot: boolean, dist: number): void {
    if (!target.alive) return;
    // Drop an ammo pack on death (not in gun range)
    if (!this.rangeMode) {
      this.ammoSupply.dropPack(target.pos.x, target.pos.y, target.pos.z);
    }
    target.alive = false;
    target.hp = 0;
    target.deathTime = 0;
    target.respawnCooldown = 5.5;
    target.deaths++;
    target.cancelReload();
    target.isADS = false;
    target.adsAmount = 0;
    if (target.isPlayer) {
      this.scopeOverlayActive = false;
      this.vehicleAdsAmount = 0;
      this.targetFov = this.settings.fov;
      this.camera.fov = this.settings.fov;
      this.camera.updateProjectionMatrix();
      this.vm.resetAimPose();
    }
    if (target.vehicle) {
      const v = target.vehicle as Vehicle;
      v.mesh.root.visible = true; // never leave a helicopter mesh hidden when pilot dies in optic mode
      if (v.driver === target) v.driver = null;
      target.vehicle = null;
      target.aiDriverVehicle = null;
      if (target.isPlayer) audio.setEngineLoop(false);
    }
    if (target.mesh && !target.isPlayer) target.mesh.root.visible = true;

    const killerValid = attacker && attacker.team !== target.team ? attacker : null;
    if (killerValid) {
      killerValid.kills++;
      killerValid.streak++;
      if (dist > killerValid.longestKillDist) killerValid.longestKillDist = Math.round(dist);
      let pts = SCORE_RULES.kill;
      let label = '击杀';

      // Defensive kill check: target inside a point owned by killer's team
      if (this.mode) {
        for (const ps of this.mode.points) {
          if (ps.owner === killerValid.team && Math.hypot(target.pos.x - ps.def.x, target.pos.z - ps.def.z) <= ps.def.radius + 5) {
            pts = SCORE_RULES.defendKill;
            label = '防守击杀';
            break;
          }
        }
      }
      if (isHeadshot) { pts += SCORE_RULES.headshotBonus; killerValid.headshots++; label += ' · 爆头'; }
      if (dist > 140) { pts += 25; label += ' · 远距击杀'; }
      this.addScore(killerValid, pts, label);

      if (killerValid.isPlayer) {
        audio.playHitmarker(isHeadshot, true);
        this.onHitmarker?.(isHeadshot, true);
        this.onScorePopup?.(pts, `${label} ${target.name}`);
      }
    }

    // Assists
    for (const [aid, info] of target.lastDamagers) {
      if (aid === killerValid?.id) continue;
      if (this.now - info.time > 9) continue;
      const assister = this.soldiers.find((s) => s.id === aid);
      if (assister && assister.team !== target.team) {
        assister.assists++;
        this.addScore(assister, SCORE_RULES.assist, '助攻');
        if (assister.isPlayer) this.onScorePopup?.(SCORE_RULES.assist, `助攻 ${target.name}`);
      }
    }

    const kName = killerValid ? killerValid.name : '战场炮火';
    const kTeam = killerValid ? killerValid.team : (target.team === 0 ? 1 : 0);
    this.pushKillFeed({
      killerName: kName, killerTeam: kTeam, victimName: target.name, victimTeam: target.team,
      weapon: weaponName, headshot: isHeadshot, time: this.now,
    });

    this.mode?.onKill(killerValid, target, weaponName);

    if (target.isPlayer) {
      if (this.playerFlashlight) this.playerFlashlight.visible = false;
      this.killerInfo = { name: kName, weapon: weaponName };
      this.state = 'dead';
      this.respawnDelay = 2.6;
      this.deathOverlayTimer = 0;
      audio.setEngineLoop(false);
    }
  }

  private pushKillFeed(e: KillFeedEntry): void {
    this.killFeedLog.push(e);
    if (this.killFeedLog.length > 50) this.killFeedLog.shift();
    this.onKillFeed?.(e);
  }

  addScore(s: Soldier, points: number, _reason: string): void {
    s.score += points;
    s.rankName = getRankForScore(s.score);
  }

  explodeAt(x: number, y: number, z: number, radius: number, maxDamage: number, vehicleDamage: number, attacker: Soldier | null, blastTeam: number, weaponName: string, playFx = true): void {
    if (playFx) {
      this.fx.explosion(x, y, z, radius, true);
      audio.playExplosion(new THREE.Vector3(x, y, z), radius > 10 ? 1.2 : 0.95);
    }
    const pos = new THREE.Vector3(x, y, z);
    const distToPlayer = pos.distanceTo(this.player.pos);
    if (distToPlayer < radius * 3.5) {
      this.shakeIntensity = Math.max(this.shakeIntensity, (1 - distToPlayer / (radius * 3.5)) * 0.8);
    }

    // Damage soldiers (with LOS cover check)
    for (const s of this.soldiers) {
      if (!s.alive || s.vehicle) continue;
      if (attacker && s.team === attacker.team && s !== attacker) continue; // friendly splash immunity for teammates
      const sx = s.pos.x, sy = s.pos.y + 0.9, sz = s.pos.z;
      const dx = sx - x, dy = sy - y, dz = sz - z;
      const d = Math.hypot(dx, dy, dz);
      if (d > radius) continue;
      // Cover / wall occlusion raycast
      const losHit = this.map.collision.raycast(x, y + 0.4, z, dx, dy, dz, Math.max(0.1, d - 0.2));
      let coverMult = 1.0;
      if (losHit) {
        const pen = losHit.collider ? losHit.collider.penetrable : 0;
        if (pen < 0.2) coverMult = 0.05; // behind concrete wall = nearly immune
        else coverMult = 0.45; // behind sandbag/wood = heavy reduction
      }
      const falloff = Math.pow(clamp(1 - d / radius, 0.08, 1), 0.85);
      let dmg = maxDamage * falloff * coverMult;
      if (attacker && s === attacker) dmg *= 0.62; // self-damage mitigation
      this.damageSoldier(s, dmg, attacker, weaponName, false, d, 'body');
    }

    // Near-miss suppression on player
    if (distToPlayer < radius * 2.4 && this.player.alive) {
      this.player.suppression = Math.min(1, this.player.suppression + 0.45);
      this.suppressionVignette = Math.max(this.suppressionVignette, 0.6);
      audio.playHeartbeatOrSuppression();
    }

    // Damage vehicles
    for (const v of this.vehicles) {
      if (!v.alive) continue;
      if (attacker && v.team === attacker.team) continue; // no friendly vehicle splash from own team
      const vb = v.getAABB();
      const vcx = vb.cx, vcy = (vb.cyMin + vb.cyMax) * 0.5, vcz = vb.cz;
      const dx = vcx - x, dz = vcz - z;
      const horizD = Math.hypot(dx, dz) - Math.min(vb.hx, vb.hz); // hull half-size allowance
      const d = Math.hypot(Math.max(0, horizD), vcy - y);
      if (d > radius * 1.2) continue;
      const losHit = this.map.collision.raycast(x, y + 0.5, z, dx, vcy - y, dz, Math.max(0.1, d - 1.0));
      if (losHit && losHit.collider && losHit.collider.penetrable < 0.2) continue;
      const falloff = clamp(1 - d / (radius * 1.2), 0.2, 1);
      this.damageVehicle(v, vehicleDamage * falloff, attacker, weaponName, new THREE.Vector3(x, y, z), true);
    }

    // Damage destructible sandbag fortifications in range
    for (const f of [...this.forts.forts]) {
      const d = Math.hypot(f.pos.x - x, f.pos.z - z);
      if (d < radius * 1.2) {
        this.map.collision.damageCollider(f.collider, maxDamage * 2.2 * (1 - d / (radius * 1.4)));
      }
    }

    // Range target splash damage (barrels, dummies)
    if (this.targets) {
      for (const t of this.targets.targets) {
        if (!t.alive || t.kind === 'paper') continue;
        const d = Math.hypot(t.pos.x - x, t.pos.z - z);
        if (d < radius * 1.1) {
          const dmg = Math.round(maxDamage * clamp(1 - d / (radius * 1.2), 0.2, 1));
          this.applyDamageToRangeTarget(t, dmg, false, true);
        }
      }
    }

    // Chain trigger mines
    for (const m of [...this.forts.mines]) {
      if (m.pos.distanceTo(pos) < radius) {
        this.detonateMine(m, attacker);
      }
    }
  }

  private detonateMine(m: ATMine, attackerOverride?: Soldier | null): void {
    if (!this.forts.mines.includes(m)) return;
    this.forts.removeMine(m);
    const attacker = attackerOverride !== undefined ? attackerOverride : this.soldiers.find((s) => s.id === m.ownerId) ?? null;
    this.explodeAt(m.pos.x, m.pos.y + 0.2, m.pos.z, 11, 155, 780 * (m.damageScale ?? 1), attacker, m.team, '反坦克地雷');
  }

  private wireProjectiles(): void {
    this.projectiles.onTrail = (x, y, z, kind) => {
      // Small smoke trail puffs via muzzleFlash small or reuse fx soft particles (muzzleFlash for sparks)
      if (kind === 'rocket' || kind === 'hydra' || kind === 'sam') {
        this.fx.muzzleFlash(new THREE.Vector3(x, y, z), new THREE.Vector3(0, 1, 0), false);
      }
    };

    this.projectiles.onSmoke = (p) => {
      this.fx.spawnSmokeCloud(p.pos.x, this.map.heightAt(p.pos.x, p.pos.z), p.pos.z, 9.5, 15, p.team, true);
      audio.playFootstep('snow');
    };

    this.projectiles.onExplode = (p) => {
      const spec = PROJECTILE_SPECS[p.kind];
      const attacker = this.soldiers.find((s) => s.id === p.attackerId) ?? null;
      const wName = p.kind === 'rocket' ? 'PF-98 火箭筒' : p.kind === 'gl' ? '榴弹发射器' : p.kind === 'frag' ? '破片手雷'
        : p.kind === 'shell_ap' ? '120mm 穿甲弹' : p.kind === 'ifv30' ? '30mm 机炮'
        : p.kind === 'aa25' ? '25mm 高射炮' : p.kind === 'flak' ? '57mm 近炸高射炮'
        : p.kind === 'heli30' ? '航空 30mm 机炮' : p.kind === 'hydra' ? '70mm 航空火箭弹' : p.kind === 'sam' ? '近程防空导弹'
        : '120mm 高爆弹';
      const vScale = p.vehicleDamageScale ?? 1;
      // Flak burst in the sky produces a bright flash + smoke ring even without ground impact
      if (p.proxTargetId >= 0) {
        this.fx.explosion(p.pos.x, p.pos.y, p.pos.z, 4.2, false);
        audio.playShellImpact();
      }
      this.explodeAt(p.pos.x, p.pos.y, p.pos.z, spec.radius, spec.maxDamage, spec.vehicleDamage * vScale, attacker, p.team, wName);
      // Direct armor hit bonus (on top of splash) so precise AA/heli gunfire rewards hits on helicopters
      if (p.directVehicleId >= 0 && spec.impactVehicleDamage) {
        const hitV = this.vehicles.find((v) => v.id === p.directVehicleId && v.alive && (!attacker || v.team !== attacker.team));
        if (hitV) {
          this.damageVehicle(hitV, spec.impactVehicleDamage * vScale, attacker, wName, this.vehV1.set(p.pos.x, p.pos.y, p.pos.z), true);
          if (attacker?.isPlayer) {
            audio.playHitmarker(false, !hitV.alive);
            this.onHitmarker?.(false, !hitV.alive);
          }
        }
      }
      // Proximity airburst fuse bonus against the triggering aircraft (flak fragments)
      if (p.proxTargetId >= 0 && spec.airburstDamage) {
        const proxV = this.vehicles.find((v) => v.id === p.proxTargetId && v.alive && (!attacker || v.team !== attacker.team));
        if (proxV) {
          const cy = (proxV.getAABB().cyMin + proxV.getAABB().cyMax) * 0.5;
          const d = Math.hypot(proxV.pos.x - p.pos.x, proxV.pos.z - p.pos.z, cy - p.pos.y);
          if (d <= (spec.proxRadius ?? 8) + 4) {
            this.damageVehicle(proxV, spec.airburstDamage * vScale * (1 - d / ((spec.proxRadius ?? 8) + 8)) * 1.5, attacker, wName, this.vehV1.set(p.pos.x, p.pos.y, p.pos.z), true);
            if (attacker?.isPlayer) {
              audio.playHitmarker(false, !proxV.alive);
              this.onHitmarker?.(false, !proxV.alive);
            }
          }
        }
      }
      // Direct body impact bonus damage (in addition to splash) so direct autocannon/AP hits are lethal on infantry
      if (p.directInfantryId >= 0 && spec.impactDamage) {
        const target = this.soldiers.find((s) => s.id === p.directInfantryId && s.alive);
        if (target && (!attacker || target.team !== attacker.team)) {
          const d = target.pos.distanceTo(this.vehV4.set(p.pos.x, p.pos.y, p.pos.z));
          this.damageSoldier(target, spec.impactDamage, attacker, `${wName} 直击`, false, d, 'body');
          if (attacker?.isPlayer) {
            audio.playHitmarker(false, !target.alive);
            this.onHitmarker?.(false, !target.alive);
          }
        }
      }
    };
  }

  // ── Gun Range Hit Handling ───────────────────────────────────────────────

  private handleRangeTargetHit(info: any, dmg: number, isHead: boolean, stats: ComputedStats): void {
    const t: RangeTarget = info.target;
    const finalDmg = Math.round(dmg);
    this.rs.pelletsHit++;
    if (isHead) this.rs.headshots++;
    this.rs.damageEvents.push({ t: this.now, dmg: finalDmg });
    this.rs.totalDamage += finalDmg;
    this.rs.lastHitDist = Math.hypot(t.pos.x - this.player.pos.x, t.pos.z - this.player.pos.z);

    // Bullet hole on paper / moving board (convert world point to local)
    if (t.kind === 'paper' || t.kind === 'moving') {
      const lx = info.x - t.pos.x;
      const ly = info.y - t.pos.y;
      t.addHole(lx, ly);
    }

    // Armor dummy reduction display
    const isArmorReduced = t.kind === 'dummy' && info.part !== 'head' && stats.armorPen < 0.5;
    this.applyDamageToRangeTarget(t, finalDmg, isHead, false, info.part, info.x, info.y, info.z, isArmorReduced);
  }

  private applyDamageToRangeTarget(t: RangeTarget, dmg: number, isHead: boolean, isSplash: boolean, part?: string, hx?: number, hy?: number, hz?: number, isArmorReduced = false): void {
    if (!t.alive) return;
    if (t.firstHitTime < 0) t.firstHitTime = this.now;
    let dealt = dmg;
    if (t.kind === 'dummy' && part !== 'head' && isArmorReduced) dealt = Math.round(dmg * 0.82);

    if (!isSplash) {
      const px = hx ?? t.pos.x, py = hy ?? (t.pos.y + 1.5), pz = hz ?? t.pos.z;
      this.onDamageNumber?.(px, py + 0.25, pz, `${dealt}`, isHead ? 'head' : isArmorReduced ? 'armor' : 'dmg');
    }

    if (t.kind === 'paper') {
      // Paper targets track impact rings but stay up; cap count & clear after 50 hits automatically via pool
      return;
    }

    t.hp -= dealt;
    if (t.hp <= 0 && t.alive) {
      const ttkMs = t.firstHitTime >= 0 ? Math.round((this.now - t.firstHitTime) * 1000) : 0;
      if (!isSplash) {
        this.rs.lastTTKMs = ttkMs;
        this.rs.lastKillInfo = `击倒「${t.label}」 实际耗时 ${ttkMs} ms`;
      }
      if (t.kind === 'barrel') {
        t.knockDown(8);
        this.explodeAt(t.pos.x, t.pos.y + 0.6, t.pos.z, 10, 110, 120, this.player, this.player.team, '油桶爆炸');
        this.rs.lastTTKMs = 0;
        this.rs.lastKillInfo = '引爆油桶！（8 秒后自动刷新）';
      } else {
        t.knockDown(2.6);
        if (!isSplash) {
          audio.playHitmarker(true, true);
          this.onHitmarker?.(true, true);
        }
      }
    }
  }

  getRangeStats(): RangeStatsSnapshot {
    const cutoff = this.now - 3.0;
    this.rs.damageEvents = this.rs.damageEvents.filter((e) => e.t >= this.now - 4);
    const recent = this.rs.damageEvents.filter((e) => e.t >= cutoff);
    const dps = recent.reduce((a, b) => a + b.dmg, 0) / 3.0;

    // Sliding 1-second peak DPS (true max 1s damage over current test window/session)
    let peak1s = 0;
    const evs = this.rs.damageEvents;
    for (let i = 0; i < evs.length; i++) {
      let sum = 0;
      for (let j = i; j < evs.length && evs[j].t - evs[i].t <= 1.0; j++) sum += evs[j].dmg;
      if (sum > peak1s) peak1s = sum;
    }
    this.rs.peakDps = Math.max(this.rs.peakDps, peak1s);
    const peak = this.rs.peakDps;

    return {
      shotsFired: this.rs.shotsFired,
      pelletsFired: this.rs.pelletsFired,
      pelletsHit: this.rs.pelletsHit,
      triggerHits: this.rs.triggerHits,
      headshots: this.rs.headshots,
      accuracy: this.rs.pelletsFired > 0 ? (this.rs.pelletsHit / this.rs.pelletsFired) * 100 : 0,
      headshotRate: this.rs.pelletsHit > 0 ? (this.rs.headshots / this.rs.pelletsHit) * 100 : 0,
      dpsNow: dps,
      peakDps: peak,
      totalDamage: this.rs.totalDamage,
      avgDamagePerHit: this.rs.pelletsHit > 0 ? this.rs.totalDamage / this.rs.pelletsHit : 0,
      lastHitDist: this.rs.lastHitDist,
      lastTTKMs: this.rs.lastTTKMs,
      lastKillInfo: this.rs.lastKillInfo,
    };
  }

  // ── Mode Helpers for Bots ────────────────────────────────────────────────

  getBotObjective(bot: Soldier): { x: number; z: number; pointId: string } {
    if (!this.mode) return { x: 0, z: 0, pointId: 'none' };
    const obj = this.mode.getBotObjective(bot);
    // Keep TDM bots inside high-density combat zone
    if (this.mode.modeId === 'tdm') {
      const b = this.map.tdmBounds;
      obj.x = clamp(obj.x, b.minX + 5, b.maxX - 5);
      obj.z = clamp(obj.z, b.minZ + 5, b.maxZ - 5);
    }
    return obj;
  }

  getObjectiveInfo(pointId: string): { owner: number; contested: boolean; radius: number; locked: boolean } | null {
    const ps = this.mode?.points.find((p) => p.def.id === pointId);
    if (!ps) return null;
    return { owner: ps.owner, contested: ps.contested, radius: ps.def.radius, locked: ps.locked };
  }

  isObjectiveAttacker(bot: Soldier): boolean {
    if (!this.mode) return false;
    if (this.mode.modeId === 'breakthrough') return bot.team === (this.mode as BreakthroughMode).attackerTeam;
    return this.mode.modeId === 'conquest';
  }

  fireBotLauncher(bot: Soldier, kind: 'rocket' | 'gl', dir: THREE.Vector3): boolean {
    if (!bot.alive || bot.vehicle) return false;
    const origin = bot.eyePosition(new THREE.Vector3());
    const d = dir.clone().normalize();
    const originClear = this.map.collision.raycast(origin.x, origin.y - 0.1, origin.z, d.x, d.y, d.z, 1.1);
    if (originClear) return false;
    const mx = origin.x + d.x * 0.85, my = origin.y - 0.1 + d.y * 0.85, mz = origin.z + d.z * 0.85;
    if (kind === 'rocket') {
      const speed = 165;
      this.projectiles.spawn('rocket', mx, my, mz, d.x * speed, d.y * speed, d.z * speed, bot.team, bot.id, bot.name, 0.55);
      audio.playRocketLaunch();
      this.fx.muzzleFlash(new THREE.Vector3(mx, my, mz), d, true);
      this.emitNoise(origin, 280, bot.team, bot.id);
    } else {
      const speed = 58;
      this.projectiles.spawn('gl', mx, my, mz, d.x * speed, d.y * speed, d.z * speed, bot.team, bot.id, bot.name, 0.72);
      audio.playGunshot('SG', true, origin, true);
      this.fx.muzzleFlash(new THREE.Vector3(mx, my, mz), d, false);
      this.emitNoise(origin, 150, bot.team, bot.id);
    }
    return true;
  }

  placeMineFromBot(bot: Soldier, x: number, z: number): boolean {
    if (!bot.alive || bot.classId !== 'engineer' || bot.tacCount <= 0) return false;
    for (const m of this.forts.mines) {
      if (m.team === bot.team && Math.hypot(m.pos.x - x, m.pos.z - z) < 12) return false;
    }
    const y = this.map.heightAt(x, z);
    if (this.map.collision.isPointInsideSolid(x, y + 0.3, z)) return false;
    this.forts.placeMine(x, z, y, bot.yaw, bot.team, bot.id, 0.6);
    return true;
  }

  /** True while an aircraft sits in its home helipad airspace (player-piloted aircraft must also not have fired for HELI_HOME_FIRE_GRACE seconds). */
  isAircraftInHomeAirspace(veh: Vehicle): boolean {
    if (!veh.isAircraft || !veh.alive) return false;
    const dx = veh.pos.x - veh.pad.x, dz = veh.pos.z - veh.pad.z;
    if (dx * dx + dz * dz >= this.HELI_HOME_AIRSPACE_RADIUS * this.HELI_HOME_AIRSPACE_RADIUS) return false;
    // AI pilots are protected only during the opening takeoff window; afterwards they are fair game so they don't fly forever.
    if (veh.playerControlled) return this.now - veh.lastWeaponFireTime >= this.HELI_HOME_FIRE_GRACE;
    return this.now < 34;
  }

  isBotVehicleTargetProtected(veh: Vehicle, _bot: Soldier, distToBot: number): boolean {
    if (veh.isAircraft) return this.isAircraftInHomeAirspace(veh);
    // Anti-spawncamp shield for armor sitting near its own deployment pad/base:
    // AI can still fight vehicles that push out to the front, and can close-ambush (<46m) inside the pad area.
    const padDist = Math.hypot(veh.pos.x - veh.pad.x, veh.pos.z - veh.pad.z);
    const protectedRadius = this.now < 32 ? 95 : 72;
    if (padDist < protectedRadius && distToBot > 46) return true;
    // First 16 seconds: no cross-map bot AT launches at freshly spawned armor in its deployment belt.
    if (this.now < 16 && padDist < 110) return true;
    return false;
  }

  deploySupplyCrateFromBot(bot: Soldier): boolean {
    if (!bot.alive || bot.vehicle || bot.classId !== 'support' || bot.abilityCooldown > 0) return false;
    for (const c of this.forts.crates) {
      if (c.life <= 1) continue; // ignore expired crates awaiting visual cleanup
      if (c.team === bot.team && Math.hypot(c.pos.x - bot.pos.x, c.pos.z - bot.pos.z) < 7) {
        bot.abilityCooldown = 3; // already near a friendly medical/ammo crate
        return false;
      }
    }
    const fx = -Math.sin(bot.yaw), fz = -Math.cos(bot.yaw);
    let cx = bot.pos.x + fx * 1.6, cz = bot.pos.z + fz * 1.6;
    let cy = this.map.heightAt(cx, cz);
    if (this.map.collision.isPointInsideSolid(cx, cy + 0.5, cz)) { cx = bot.pos.x; cz = bot.pos.z; cy = bot.pos.y; }
    this.forts.addSupplyCrate(cx, cz, cy, bot.team, bot.id, 35);
    bot.abilityCooldown = CLASSES.support.specialCooldown;
    return true;
  }

  usePlayerMedkit(): boolean {
    const p = this.player;
    if (!p.useMedkit()) {
      if (p.alive && !p.vehicle) {
        if (p.hp >= p.maxHp) this.onToast?.('当前生命已满，无需使用急救包', 'info');
        else if (p.medkitCharges <= 0) this.onToast?.('急救包已用完，靠近带绿十字的医疗补给箱补充', 'warn');
        else this.onToast?.(`急救包冷却中（${Math.ceil(p.medkitCooldown)}s）`, 'info');
      }
      return false;
    }
    audio.playCaptureTick(0.85);
    this.onToast?.(`使用急救包：立即恢复 35 生命，持续恢复中（剩余 ×${p.medkitCharges}）`, 'good');
    return true;
  }

  /** Unified dt-driven vehicle repair: crew self-repair, active F repair and external engineer/manual repair. */
  private updateVehicleRepairSystems(dt: number): void {
    const p = this.player;
    this.repairingVehicle = null;
    this.playerRepairRate = 0;
    let bestPlayerRate = 0;
    let bestPlayerVeh: Vehicle | null = null;
    let playerRepairShareHp = 0;

    for (const v of this.vehicles) {
      if (!v.alive) continue;
      v.repairRate = 0;
      const sinceHit = this.now - v.lastDamageTime;
      const engDriver = v.driver?.classId === 'engineer';
      let totalRate = 0;
      let playerRate = 0;

      // 1) Crew hull self-repair: requires slowing down and avoiding damage (longer delay for non-engineers).
      if (v.driver) {
        const aiAircraft = v.isAircraft && !v.driver.isPlayer;
        const passiveDelay = engDriver && !aiAircraft ? 3.0 : aiAircraft ? 11.0 : v.isAircraft ? 4.2 : 5.0;
        const passiveRate = aiAircraft ? v.maxHp * 0.006 : engDriver ? 60 : v.maxHp * 0.04;
        // Aircraft restore hull integrity once clear of fire even at cruising speed (cannot hover-park mid-combat like a tank).
        if (!aiAircraft && sinceHit >= passiveDelay && (v.isAircraft || Math.abs(v.speed) < 6)) {
          totalRate += passiveRate;
          if (v.driver.isPlayer) playerRate += passiveRate;
        }
        // Manual hold-F field repair inside vehicle: faster but needs 2s without being hit and slows the hull.
        if (v.driver.isPlayer && this.repairKeyHeld) {
          if (sinceHit >= 2.0) {
            const activeTarget = engDriver ? v.maxHp * 0.12 : v.maxHp * 0.065;
            const passiveHere = (sinceHit >= passiveDelay && Math.abs(v.speed) < 6) ? passiveRate : 0;
            const extra = Math.max(0, activeTarget - passiveHere);
            totalRate += extra;
            playerRate += Math.max(passiveHere, activeTarget);
            v.speed *= Math.max(0, 1 - dt * 3.5);
          }
        }
      } else if (sinceHit > 10) {
        totalRate += 12; // slow depot maintenance for parked damaged hulls
      }

      // 2) External foot repair (within 7.5m). Engineers auto-repair; F accelerates. Capped so squads can't insta-heal tanks.
      if (sinceHit >= 2.0) {
        let engSum = 0, otherManual = 0, playerExtSum = 0;
        for (const s of this.soldiers) {
          if (!s.alive || s.vehicle || s.team !== v.team) continue;
          if (Math.abs(s.pos.y - v.pos.y) > 4.5) continue; // cannot repair helicopters hovering far overhead from the ground
          if (Math.hypot(s.pos.x - v.pos.x, s.pos.z - v.pos.z) > 7.5) continue;
          if (s.classId === 'engineer') {
            const r = s.isPlayer && this.repairKeyHeld ? 105 : 55;
            engSum += r;
            if (s.isPlayer) playerExtSum += r;
          } else if (s.isPlayer && this.repairKeyHeld) {
            otherManual += 32;
            playerExtSum += 32;
          }
        }
        const rawExt = engSum + otherManual;
        if (rawExt > 0) {
          const cappedExt = Math.min(120, rawExt);
          const scale = cappedExt / rawExt;
          totalRate += cappedExt;
          playerRate += playerExtSum * scale;
        }
      }

      if (totalRate > 0 && v.hp < v.maxHp) {
        const before = v.hp;
        v.hp = Math.min(v.maxHp, v.hp + totalRate * dt);
        v.repairRate = (v.hp - before) / Math.max(dt, 1e-5);
        const actualPlayerRate = totalRate > 0 ? v.repairRate * (playerRate / totalRate) : 0;
        if (actualPlayerRate > bestPlayerRate) {
          bestPlayerRate = actualPlayerRate;
          bestPlayerVeh = v;
        }
        if (playerRate > 0) playerRepairShareHp += Math.min(v.maxHp - before, totalRate * dt) * (playerRate / totalRate);
      }

      // Visual sparks on actively repaired vehicles (visible to nearby players)
      if (v.repairRate > 0 && Math.random() < dt * (v === bestPlayerVeh ? 12 : 3)) {
        this.fx.impactSparks(v.pos.x + (Math.random() - 0.5) * 2.6, v.pos.y + 1.8, v.pos.z + (Math.random() - 0.5) * 2.6, 0, 1, 0, 'metal');
      }
    }

    if (bestPlayerVeh && bestPlayerRate > 0) {
      this.repairingVehicle = p.vehicle ? null : bestPlayerVeh;
      this.playerRepairRate = bestPlayerRate;
      this.repairSoundTimer -= dt;
      if (this.repairSoundTimer <= 0) { this.repairSoundTimer = 0.65; audio.playFootstep('concrete'); }
    }
    if (playerRepairShareHp > 0) {
      this.playerRepairHpAcc += playerRepairShareHp;
      if (this.playerRepairHpAcc >= 100) {
        this.playerRepairHpAcc -= 100;
        this.addScore(p, SCORE_RULES.vehicleRepair, '载具维修');
        p.resupplies++;
      }
    }

    // Nearby vehicle reference for HUD prompts (vehicles are neutral-accessible, so show for any team).
    this.nearVehicle = null;
    if (p.alive && !p.vehicle) {
      for (const v of this.vehicles) {
        if (!v.alive) continue;
        if (Math.hypot(v.pos.x - p.pos.x, v.pos.z - p.pos.z) < 7.5) { this.nearVehicle = v; break; }
      }
    }
  }

  private updateSupplyCrateHealing(dt: number): void {
    for (const c of this.forts.crates) {
      c.tickTimer -= dt;
      c.ammoTimer -= dt;
      if (c.tickTimer > 0) continue;
      c.tickTimer = 0.5; // smooth 2 Hz medical pulse instead of instant full-heal every 2.5s
      const doAmmo = c.ammoTimer <= 0;
      if (doAmmo) c.ammoTimer = 2.5;
      const owner = this.soldiers.find((s) => s.id === c.ownerId);
      let credited = false;
      for (const s of this.soldiers) {
        if (!s.alive || (c.team !== -1 && s.team !== c.team) || s.vehicle) continue;
        if (Math.hypot(s.pos.x - c.pos.x, s.pos.z - c.pos.z) >= 7.5) continue;

        // Gradual field healing: +12 per 0.5s (= 24 HP/s), only pauses very briefly under direct fire (0.6s)
        const healed = this.now - s.lastDamageTime > 0.6 ? s.healBy(12) : 0;
        const medRefilled = s.refillMedkits();
        const ammoChanged = doAmmo ? s.refillAmmoFull() : false;

        if ((healed > 0 || medRefilled || ammoChanged) && s.isPlayer) {
          audio.playCaptureTick(0.65);
          if (this.now - this.lastPackToastTime > 3.5) {
            this.lastPackToastTime = this.now;
            this.onToast?.(healed > 0 ? `医疗补给中：生命 +${Math.round(healed)}（持续回血并补充急救包）` : '已从补给箱补充弹药与急救包', 'good');
          }
        }

        if (!credited && owner && owner !== s && (healed > 0 || ammoChanged) && owner.team === s.team) {
          credited = true;
          const lastReward = this.resupplyRewardTimes.get(s) ?? -Infinity;
          if (this.now - lastReward >= 10) {
            this.resupplyRewardTimes.set(s, this.now);
            owner.resupplies++;
            if (owner.isPlayer) {
              this.addScore(owner, SCORE_RULES.resupply, '补给队友');
              this.onScorePopup?.(SCORE_RULES.resupply, `医疗/弹药补给 ${s.name}`);
            }
          }
        }
      }
    }
  }

  throwGrenadeFromBot(bot: Soldier, kind: 'frag' | 'smoke', targetPos: THREE.Vector3): boolean {
    if (kind === 'smoke') {
      // Hard quota on AI tactical smoke so battlefields are not white-out: max 4 active/in-flight per team,
      // and never stack two smoke clouds on top of the same spot. Player-thrown smoke is not capped by this.
      const activeTeamGrenades = this.projectiles.active.filter((p) => p.kind === 'smoke' && p.team === bot.team).length;
      const liveTeamZones = this.fx.smokeZones.filter((z) => z.tactical && z.team === bot.team).length;
      if (activeTeamGrenades + liveTeamZones >= 4) return false;
      if (this.fx.smokeZones.some((z) => z.tactical && Math.hypot(z.x - targetPos.x, z.z - targetPos.z) < 22)) return false;
    }
    const origin = bot.eyePosition(new THREE.Vector3());
    const dir = new THREE.Vector3(targetPos.x - origin.x, 0, targetPos.z - origin.z).normalize();
    const dist = Math.hypot(targetPos.x - origin.x, targetPos.z - origin.z);
    const speed = clamp(Math.sqrt(dist * 14), 12, 24);
    this.projectiles.spawn(kind, origin.x + dir.x * 0.5, origin.y, origin.z + dir.z * 0.5, dir.x * speed, speed * 0.42 + 4, dir.z * speed, bot.team, bot.id, bot.name);
    return true;
  }

  radioMessage(text: string, friendly = true, priority = false): void {
    audio.playRadio();
    this.onRadio?.(text, friendly);
    void priority;
  }

  // ── Main Frame Update ────────────────────────────────────────────────────

  update(dt: number, input: InputManager | null, simulationActive: boolean): void {
    this.realElapsed += dt;
    this.frameIndex++;
    this.repairKeyHeld = !!input?.isDown('KeyF');
    const q = QUALITY_PRESETS[this.settings.quality];
    this.settingsDifficulty = DIFFICULTY_PRESETS[this.settings.difficulty];

    if (this.isMenuPreview) {
      this.updateMenuPreview(dt);
      return;
    }

    // Always run weather & visual FX even on deploy screen for lively background
    const simDt = simulationActive && !this.paused ? dt : (this.state === 'deployScreen' ? dt * 0.5 : 0);
    if (this.paused) {
      // Still render current scene static
      return;
    }

    this.now += simDt;
    const p = this.player;

    // Update weather & lighting following camera/player
    this.weather.update(simDt, this.camera.position);
    this.fx.update(simDt, this.camera);

    if (this.targets) this.targets.update(simDt);
    this.forts.updateVisuals(simDt, this.now);

    // Handle player deployment animation (1.5s parachute-style drop)
    if (this.state === 'deploying') {
      if (this.adsSuppressUntilRelease && !input?.isMouseDown(2)) this.adsSuppressUntilRelease = false;
      this.deployTimer += dt;
      const t = clamp(this.deployTimer / this.DEPLOY_DURATION, 0, 1);
      const ease = 1 - Math.pow(1 - t, 2.4);
      const camY = lerp(this.deployStartPos.y, p.pos.y + p.eyeHeight(), ease);
      const camZ = lerp(this.deployStartPos.z, p.pos.z, ease);
      this.camera.position.set(p.pos.x, camY, camZ);
      this.camera.rotation.set(this.camPitch - (1 - ease) * 0.35, this.camYaw, 0, 'YXZ');
      this.camera.fov = lerp(92, this.settings.fov, ease);
      this.camera.updateProjectionMatrix();
      this.vm.update(dt, p, 0, 0, false);
      if (t >= 1) {
        this.state = this.rangeMode ? 'range' : 'playing';
        p.eyePosition(this.camera.position);
      }
      // Keep world running during drop
      this.updateWorldSimulation(simDt > 0 ? simDt : dt * 0.3);
      return;
    }

    // Handle input & player simulation
    if ((this.state === 'playing' || this.state === 'range') && simulationActive && !this.paused) {
      if (p.alive) {
        this.updatePlayerControl(dt, input);
      }
    }

    // Death & respawn flow
    if (this.state === 'dead' && !this.rangeMode) {
      this.deathOverlayTimer += dt;
      if (this.respawnDelay > 0) {
        this.respawnDelay -= dt;
      }
      // Keep camera at death position slightly raised overlooking battlefield (killcam feel)
      this.camera.position.y += dt * 1.2;
    }

    this.updateWorldSimulation(simDt);

    // Update camera matrices after updates
    this.camera.updateMatrixWorld();
  }

  private updatePlayerControl(dt: number, input: InputManager | null): void {
    const p = this.player;
    if (input) {
      const sensBase = 0.0021 * this.settings.sensitivity * (p.isADS ? this.settings.adsSensitivityMult : 1);

      if (p.vehicle) {
        this.updatePlayerInVehicle(dt, input, sensBase);
        return;
      }

      // Mouse look (with recoil recovery offsets)
      const pointerActive = input.isPointerActive();
      const allowLook = pointerActive || this.rangeMode;
      let mdx = 0, mdy = 0;
      if (allowLook) {
        mdx = input.deltaX;
        mdy = input.deltaY;
      }
      this.camYaw = wrapAngle(this.camYaw - mdx * sensBase);
      const invY = this.settings.invertY ? -1 : 1;
      this.camPitch = clamp(this.camPitch - mdy * sensBase * invY, -1.45, 1.45);

      // Keyboard arrow look (accessibility + fallback without pointer lock)
      const keyLookSpeed = 1.9 * dt;
      if (input.isDown('ArrowLeft')) this.camYaw += keyLookSpeed;
      if (input.isDown('ArrowRight')) this.camYaw -= keyLookSpeed;
      if (input.isDown('ArrowUp')) this.camPitch = clamp(this.camPitch + keyLookSpeed * 0.7, -1.45, 1.45);
      if (input.isDown('ArrowDown')) this.camPitch = clamp(this.camPitch - keyLookSpeed * 0.7, -1.45, 1.45);

      // Recoil view recovery (return partial upward kick when not shooting)
      if (this.recoilPitchKick > 0.0001) {
        const recover = this.recoilPitchKick * clamp(dt * 7, 0, 1);
        this.camPitch -= recover * 0.55;
        this.recoilPitchKick = Math.max(0, this.recoilPitchKick - recover);
      }

      p.yaw = this.camYaw;
      p.pitch = this.camPitch;

      // Stance: C toggles crouch, holding Ctrl crouches and releasing Ctrl stands back up (unless C-toggled)
      if (input.wasPressed('KeyC')) {
        p.stance = p.stance === 'crouch' ? 'stand' : 'crouch';
        (p as any).ctrlCrouch = false;
      }
      const ctrlHeld = input.isDown('ControlLeft') || input.isDown('ControlRight');
      if (ctrlHeld) {
        if (p.stance === 'stand') { p.stance = 'crouch'; (p as any).ctrlCrouch = true; }
      } else if ((p as any).ctrlCrouch) {
        (p as any).ctrlCrouch = false;
        if (p.stance === 'crouch') p.stance = 'stand';
      }
      if (input.wasPressed('KeyZ')) p.stance = p.stance === 'prone' ? 'crouch' : 'prone';

      // Lean Q / E? Q lean left (subtle camera roll)
      const targetLean = input.isDown('KeyQ') ? -0.16 : 0;
      p.lean = lerp(p.lean, targetLean, clamp(dt * 12, 0, 1));

      // ADS right mouse (after respawn, require right button to be released once before re-opening optics)
      if (this.adsSuppressUntilRelease && !input.isMouseDown(2)) this.adsSuppressUntilRelease = false;
      const wantADS = !this.adsSuppressUntilRelease && input.isMouseDown(2) && !p.reloading && p.fireCooldown < 0.2 && !p.vehicle;
      p.isADS = wantADS;
      const adsSpeed = 1000 / Math.max(60, p.currentStats().adsTime);
      p.adsAmount = clamp(p.adsAmount + (wantADS ? dt * adsSpeed : -dt * adsSpeed * 1.35), 0, 1);

      // Variable zoom N
      const stats = p.currentStats();
      if (input.wasPressed('KeyN')) {
        if (stats.variableZoom && stats.variableZoom.length > 0) {
          p.adsZoomIdx = (p.adsZoomIdx + 1) % stats.variableZoom.length;
          this.onToast?.(`倍率切换：${stats.variableZoom[p.adsZoomIdx].toFixed(1)}x`, 'info');
        } else if (stats.zoom >= 2.5) {
          // Standard scope N toggles between mid and max if available
          const alt = Math.max(1.8, Math.round(stats.zoom * 0.45 * 10) / 10);
          (p as any).altZoom = (p as any).altZoom ? undefined : alt;
          this.onToast?.(`瞄具倍率：${(p as any).altZoom ?? stats.zoom}x`, 'info');
        }
      }

      // Movement input
      let moveZ = 0, moveX = 0;
      if (input.isDown('KeyW')) moveZ += 1;
      if (input.isDown('KeyS')) moveZ -= 1;
      if (input.isDown('KeyD')) moveX += 1;
      if (input.isDown('KeyA')) moveX -= 1;
      const shiftDown = input.isDown('ShiftLeft') || input.isDown('ShiftRight');

      // Sniper breath-hold Shift while ADS (handled via sway reduction below)
      p.isSprinting = shiftDown && moveZ > 0 && !p.isADS && !p.reloading && p.stance === 'stand';

      p.simulateLocomotion(dt, this.map.collision, moveX, moveZ, p.isSprinting, input.wasPressed('Space'));

      // Footsteps sound
      const hSpeed = Math.hypot(p.vel.x, p.vel.z);
      if (p.grounded && hSpeed > 1.2) {
        p.footstepTimer -= dt * hSpeed;
        if (p.footstepTimer <= 0) {
          p.footstepTimer = p.isSprinting ? 2.4 : 2.9;
          audio.playFootstep(this.map.theme === 'snow' ? 'snow' : 'concrete');
        }
      }

      // Breathing sway when ADS with high zoom (unless holding Shift)
      if (p.isADS && stats.zoom >= 3 && !shiftDown) {
        const t = this.realElapsed * 1.9;
        this.camPitch += Math.sin(t) * 0.00025 * stats.swayMult * stats.zoom * 0.25;
        this.camYaw += Math.cos(t * 0.7) * 0.0002 * stats.swayMult * stats.zoom * 0.25;
      }

      // Weapon keys: 1 primary, 2 secondary
      if (input.wasPressed('Digit1')) { p.switchSlot(0, this.now); this.vm.setWeapon(p.primaryBuild, p.classId, 0); }
      if (input.wasPressed('Digit2')) { p.switchSlot(1, this.now); this.vm.setWeapon(p.secondaryBuild, p.classId, 1); }

      // Fire input: auto vs semi trigger
      const curStats = p.currentStats();
      if (p.slotIndex === 2 || curStats.fireMode === 'auto') {
        if (input.isMouseDown(0)) this.firePlayerWeapon();
      } else {
        if (input.wasMousePressed(0)) this.firePlayerWeapon();
      }
      // Mouse wheel cycles primary/secondary
      if (input.wheel !== 0 && !this.rangeMode) {
        const nextSlot = p.slotIndex === 0 ? 1 : 0;
        p.switchSlot(nextSlot, this.now);
        this.vm.setWeapon(nextSlot === 1 ? p.secondaryBuild : p.primaryBuild, p.classId, nextSlot);
      }

      // R reload
      if (input.wasPressed('KeyR')) this.playerStartReload();
      // G frag grenade
      if (input.wasPressed('KeyG')) this.throwFragGrenade();
      // H field medkit self-heal
      if (input.wasPressed('KeyH')) this.usePlayerMedkit();
      // 4 tactical (smoke / AT mine)
      if (input.wasPressed('Digit4')) this.throwTactical();
      // T smoke grenade (extra for engineer)
      if (input.wasPressed('KeyT') && p.classId === 'engineer') {
        if (p.tacCount > 0) {
          this.throwSmoke(p);
          this.grenadeThrowCooldown = 0.8;
        } else this.onToast?.('烟雾/地雷道具已用完', 'warn');
      }
      // B / 5 build sandbags
      if (input.wasPressed('KeyB') || input.wasPressed('Digit5')) this.buildSandbag();
      // X special ability
      if (input.wasPressed('KeyX')) this.useSpecialAbility();
      // E interact (vehicle enter/exit or resupply)
      if (input.wasPressed('KeyE')) this.tryInteractVehicle();
      // V melee / in vehicle camera toggle
      if (input.wasPressed('KeyV')) this.meleeAttack();

      // Timers on player actions
      this.grenadeThrowCooldown = Math.max(0, this.grenadeThrowCooldown - dt);
      this.buildCooldown = Math.max(0, this.buildCooldown - dt);
      this.meleeCooldown = Math.max(0, this.meleeCooldown - dt);

      // Scope overlay state & camera FOV
      const curZoom = (p as any).altZoom ?? (stats.variableZoom ? stats.variableZoom[Math.min(p.adsZoomIdx, stats.variableZoom.length - 1)] : stats.zoom);
      const zoomFactor = lerp(1, curZoom, p.adsAmount);
      // Tube-style optical scopes (scope / scope8) always use the clean magnified scope picture at every zoom step,
      // so 2.5x on a variable 6x scope (or N-key low zoom on 4x) never drops into a narrow dark 3D pipe.
      const isHighScope = stats.opticStyle === 'scope' || stats.opticStyle === 'scope8' || curZoom >= 2.8;
      this.scopeOverlayActive = p.isADS && p.adsAmount > 0.82 && isHighScope && !p.vehicle && p.slotIndex !== 2;
      this.scopeZoomText = `${curZoom.toFixed(1)}x`;
      this.targetFov = this.settings.fov / (p.vehicle ? (this.vehicleCamMode === 1 ? 2.6 : 1) : zoomFactor);
      p.eyePosition(this.camera.position);
      // Slight head bob in camera
      if (p.grounded && hSpeed > 0.5 && p.adsAmount < 0.5) {
        this.camera.position.y += Math.sin(this.bobPhaseHead(p)) * 0.025 * (1 - p.adsAmount);
      }
      this.camera.rotation.set(this.camPitch, this.camYaw, p.lean * 0.5, 'YXZ');
      this.camera.fov = lerp(this.camera.fov, this.targetFov, clamp(dt * 14, 0, 1));
      this.camera.updateProjectionMatrix();

      // Update viewmodel rig (weapon build sync when slot changes via code)
      this.vm.setWeapon(p.slotIndex === 1 ? p.secondaryBuild : p.primaryBuild, p.classId, p.slotIndex);
      this.vm.update(dt, p, mdx, mdy, this.scopeOverlayActive);

      // Laser indicator dot & beam in world
      this.updateLaserVisual();
      this.updatePlayerFlashlight();

      // Build sandbag preview ring
      this.buildRingMesh.visible = input.isDown('KeyB') === false && false; // keep clean unless preview requested

      // TDM out of bounds check
      if (this.mode?.modeId === 'tdm') {
        const b = this.map.tdmBounds;
        if (p.pos.x < b.minX - 8 || p.pos.x > b.maxX + 8 || p.pos.z < b.minZ - 8 || p.pos.z > b.maxZ + 8) {
          this.outOfBoundsTimer += dt;
          if (this.outOfBoundsTimer > 6) {
            this.damageSoldier(p, 10 * dt, null, '脱离交战区域', false, 0, 'body');
          }
        } else {
          this.outOfBoundsTimer = Math.max(0, this.outOfBoundsTimer - dt * 2);
        }
      }

      // Recon scan markers visibility
      for (const s of this.bots) {
        if (s.mesh) {
          const marked = s.alive && s.scanRevealUntil > this.now && s.team !== p.team;
          s.mesh.scanMarker.visible = marked;
        }
      }

    }
  }

  private bobPhaseHead(p: Soldier): number {
    return this.realElapsed * (p.isSprinting ? 13 : 8.5);
  }

  targetFov = 80;
  scopeOverlayActive = false;
  scopeZoomText = '';
  private adsSuppressUntilRelease = false;

  private resetPlayerAimAfterRespawn(): void {
    const p = this.player;
    p.isADS = false;
    p.adsAmount = 0;
    this.adsSuppressUntilRelease = true;
    this.scopeOverlayActive = false;
    this.vehicleAdsAmount = 0;
    this.targetFov = this.settings.fov;
    this.camera.fov = this.settings.fov;
    this.camera.updateProjectionMatrix();
    this.vm.resetAimPose();
  }

  private updateLaserVisual(): void {
    const p = this.player;
    const stats = p.currentStats();
    const hasLaser = !!stats.laser && p.slotIndex !== 2 && !p.isADS && p.adsAmount < 0.5 && p.alive;
    if (!hasLaser) {
      this.laserDotMesh.visible = false;
      this.laserBeamMesh.visible = false;
      return;
    }
    const col = stats.laser === 'green' ? 0x39ff6a : 0xff2a2a;
    (this.laserDotMesh.material as THREE.MeshBasicMaterial).color.setHex(col);
    (this.laserBeamMesh.material as THREE.MeshBasicMaterial).color.setHex(col);

    const camPos = this.camera.getWorldPosition(this.laserV1);
    const dir = this.vehV2.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const right = this.vehV3.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const down = this.vehV4.set(0, -1, 0).applyQuaternion(this.camera.quaternion);
    const beamStart = this.laserV2.copy(camPos).addScaledVector(dir, 0.75).addScaledVector(right, 0.16).addScaledVector(down, 0.13);
    const hit = this.map.collision.raycast(camPos.x, camPos.y, camPos.z, dir.x, dir.y, dir.z, 60);
    const dist = hit ? hit.dist : 60;
    const end = this.laserV3.copy(camPos).addScaledVector(dir, dist);

    this.laserDotMesh.visible = true;
    this.laserDotMesh.position.copy(end).addScaledVector(dir, -0.04);
    this.laserDotMesh.quaternion.copy(this.camera.quaternion);

    this.laserBeamMesh.visible = true;
    const len = beamStart.distanceTo(end);
    this.laserBeamMesh.position.copy(this.tmpV1.copy(beamStart).add(end).multiplyScalar(0.5));
    this.laserBeamMesh.scale.set(1, Math.max(0.1, len), 1);
    this.laserBeamMesh.quaternion.setFromUnitVectors(this.tmpV3.set(0, 1, 0), this.tmpV2.copy(end).sub(beamStart).normalize());
  }

  private updatePlayerFlashlight(): void {
    if (!this.playerFlashlight || !this.playerFlashTarget) return;
    const p = this.player;
    const on = !p.vehicle && p.alive && p.slotIndex !== 2 && p.currentStats().flashlight && !this.scopeOverlayActive;
    this.playerFlashlight.visible = on;
    if (on) {
      this.playerFlashlight.position.copy(this.camera.position);
      const dir = this.tmpV1.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
      this.playerFlashTarget.position.copy(this.camera.position).addScaledVector(dir, 30);
      this.playerFlashTarget.updateMatrixWorld();
    }
  }

  private updatePlayerInVehicle(dt: number, input: InputManager, sensBase: number): void {
    const veh = this.player.vehicle as Vehicle;
    if (!veh.alive) return;

    // Right mouse button holds the magnified vehicle optic (开镜); V still toggles persistent sight mode.
    if (this.adsSuppressUntilRelease && !input.isMouseDown(2)) this.adsSuppressUntilRelease = false;
    const wantAds = input.isMouseDown(2) && !this.adsSuppressUntilRelease;
    this.vehicleAdsAmount = clamp(this.vehicleAdsAmount + (wantAds ? dt * 11 : -dt * 14), 0, 1);
    const inOptic = this.vehicleCamMode === 1 || this.vehicleAdsAmount > 0.35;
    this.player.isADS = inOptic;
    this.player.adsAmount = this.vehicleAdsAmount;

    // Mouse rotates turret/aim; ground A/D steers hull, heli A/D strafes laterally; W/S throttle / forward-back
    const mdx = input.isPointerActive() || this.rangeMode ? input.deltaX : 0;
    const mdy = input.isPointerActive() || this.rangeMode ? input.deltaY : 0;
    const adsSensMult = wantAds ? this.settings.adsSensitivityMult : 1;
    const turretSens = sensBase * 0.85 * adsSensMult * (inOptic ? 0.48 / Math.sqrt(veh.opticZoom) : 1);
    veh.turretYaw = wrapAngle(veh.turretYaw - mdx * turretSens);
    if (input.isDown('ArrowLeft')) veh.turretYaw += 1.5 * dt;
    if (input.isDown('ArrowRight')) veh.turretYaw -= 1.5 * dt;
    if (input.isDown('ArrowUp')) veh.turretPitch = clamp(veh.turretPitch + 0.6 * dt, veh.minPitch, veh.maxPitch);
    if (input.isDown('ArrowDown')) veh.turretPitch = clamp(veh.turretPitch - 0.6 * dt, veh.minPitch, veh.maxPitch);

    veh.turretPitch = clamp(veh.turretPitch - mdy * turretSens * 0.75, veh.minPitch, veh.maxPitch);

    let throttle = 0;
    if (input.isDown('KeyW')) throttle += 1;
    if (input.isDown('KeyS')) throttle -= 1;
    let steerLeft = 0;
    if (input.isDown('KeyA')) steerLeft += 1;
    if (input.isDown('KeyD')) steerLeft -= 1;

    if (veh.isAircraft) {
      const vertIn = ((input.isDown('Space') ? 1 : 0) - ((input.isDown('ControlLeft') || input.isDown('ControlRight')) ? 1 : 0));
      // FPS-style hover flight: mouse heading steers nose, W/S forward/back thrust, A/D lateral strafe, Space/Ctrl climb/descend
      veh.integrateFlight(dt, this.map.collision, throttle, -steerLeft, vertIn, veh.turretYaw);
    } else {
      veh.integrateDrive(dt, this.map.collision, throttle, steerLeft);
    }

    // Weapon keys 1/2 & R & C & N
    if (input.wasPressed('Digit1')) {
      veh.weaponMode = 0;
      const nm = veh.type === 'mbt' ? '120mm 主炮' : veh.type === 'ifv' ? '30mm 机炮' : veh.type === 'heli' ? '30mm 航空机炮' : veh.type === 'aa' ? '双联25mm高射炮' : '双联57mm近炸高射炮';
      this.onToast?.(`已切换：${nm}`, 'info');
    }
    if (input.wasPressed('Digit2')) {
      veh.weaponMode = 1;
      const nm = (veh.type === 'mbt' || veh.type === 'ifv') ? '同轴机枪' : veh.type === 'heli' ? '70mm 火箭巢' : '近程防空导弹';
      this.onToast?.(`已切换：${nm}`, 'info');
    }
    if (input.wasPressed('KeyR')) {
      const msg = veh.reloadOrToggleAmmo();
      this.onToast?.(msg, 'info');
    }
    if (input.wasPressed('KeyN')) {
      veh.zoomWide = !veh.zoomWide;
      this.onToast?.(`观瞄倍率：${veh.opticZoom.toFixed(1)}x`, 'info');
    }
    if (input.wasPressed('KeyC')) this.deployVehicleSmoke(veh);
    if (input.wasPressed('KeyV')) this.toggleVehicleCamera();
    if (input.wasPressed('KeyE')) { this.exitVehicle(); return; }

    // Sync player position to vehicle (for capture zones & kill logic)
    this.player.pos.copy(veh.pos);
    this.player.yaw = veh.turretYaw;
    this.player.pitch = veh.turretPitch;

    // SAM target acquisition against enemy helicopters near crosshair
    if ((veh.type === 'aa' || veh.type === 'aa_gun') && veh.weaponMode === 1) {
      const cp = this.camera.getWorldPosition(new THREE.Vector3());
      const cd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
      let bestAng = 0.16; // ~9° lock cone
      let bestT: Vehicle | null = null;
      for (const ev of this.vehicles) {
        if (!ev.alive || !ev.isAircraft || ev.team === veh.team) continue;
        const eb = ev.getAABB();
        const toT = new THREE.Vector3(eb.cx - cp.x, (eb.cyMin + eb.cyMax) * 0.5 - cp.y, eb.cz - cp.z);
        const along = toT.dot(cd);
        if (along <= 10 || along > 540) continue;
        const perpSq = Math.max(0, toT.lengthSq() - along * along);
        const ang = Math.atan2(Math.sqrt(perpSq), along);
        if (ang < bestAng && this.map.collision.hasLineOfSight(cp.x, cp.y, cp.z, eb.cx, (eb.cyMin + eb.cyMax) * 0.5, eb.cz)) {
          bestAng = ang; bestT = ev;
        }
      }
      veh.lockedTargetId = bestT ? bestT.id : null;
    } else {
      veh.lockedTargetId = null;
    }

    // Camera placement: chase or gunner sight (sync turret transforms first so camera/muzzle share this frame's aim)
    this.syncVehicleAimTransforms(veh);
    this.camYaw = veh.turretYaw;
    if (this.playerFlashlight) this.playerFlashlight.visible = false;
    // Helicopter optic camera sits outside the airframe and hides own model in scope view so canopy/nose/rotor never block view.
    veh.mesh.root.visible = !(veh.isAircraft && inOptic);
    if (inOptic) {
      const dir = veh.turretForwardDir(this.vehV2);
      if (veh.isAircraft) {
        // Nose-mounted FLIR camera position well ahead of nose radome (-4.1m) and chin barrel, with ground/wall clearance.
        const fx = -Math.sin(veh.turretYaw), fz = -Math.cos(veh.turretYaw);
        const desired = this.vehV3.set(veh.pos.x + fx * 6.5, veh.pos.y + 2.35, veh.pos.z + fz * 6.5);
        desired.y = Math.max(desired.y, this.map.heightAt(desired.x, desired.z) + 1.6);
        const pivot = new THREE.Vector3(veh.pos.x + fx * 2.0, veh.pos.y + 2.35, veh.pos.z + fz * 2.0);
        const toCam = desired.clone().sub(pivot);
        const lenC = toCam.length();
        if (lenC > 0.1) {
          toCam.divideScalar(lenC);
          const wHit = this.map.collision.raycast(pivot.x, pivot.y, pivot.z, toCam.x, toCam.y, toCam.z, lenC);
          if (wHit && wHit.dist < lenC - 0.3) desired.copy(pivot).addScaledVector(toCam, Math.max(1.5, wHit.dist - 0.5));
        }
        this.camera.position.copy(desired);
      } else if (veh.type === 'aa_gun') {
        const turretPos = veh.getTurretWorldPos(this.vehV1);
        this.camera.position.copy(turretPos).addScaledVector(dir, -0.35);
        this.camera.position.y += 0.95;
      } else {
        const turretPos = veh.getTurretWorldPos(this.vehV1);
        this.camera.position.copy(turretPos).addScaledVector(dir, 1.2);
        this.camera.position.y += 0.55;
      }
      this.camera.rotation.set(veh.turretPitch, veh.turretYaw, 0, 'YXZ');
      this.targetFov = this.settings.fov / lerp(1, veh.opticZoom, this.vehicleCamMode === 1 ? 1 : Math.max(0.4, this.vehicleAdsAmount));
    } else if (veh.isAircraft) {
      // Helicopter chase cam: crosshair follows turretPitch directly while keeping the airframe framed just below
      // crosshair (~60% screen height, clear of prompt pills and bottom HUD panel).
      const lookPitch = clamp(veh.turretPitch, -1.0, 0.85);
      const cp = Math.cos(lookPitch);
      const fwd = new THREE.Vector3(-Math.sin(veh.turretYaw) * cp, Math.sin(lookPitch), -Math.cos(veh.turretYaw) * cp);
      const heliCenter = new THREE.Vector3(veh.pos.x, veh.pos.y + 2.0, veh.pos.z);
      const targetPos = heliCenter.clone().addScaledVector(fwd, -16.5);
      targetPos.y += 3.0;
      const minY = this.map.heightAt(targetPos.x, targetPos.z) + 1.8;
      targetPos.y = Math.max(targetPos.y, minY);
      this.camera.position.lerp(targetPos, clamp(dt * 16, 0, 1));
      this.camera.rotation.set(lookPitch, veh.turretYaw, 0, 'YXZ');
      this.targetFov = this.settings.fov;
    } else {
      const cp = veh.turretPitch * 0.7;
      const camDir = new THREE.Vector3(-Math.sin(veh.turretYaw) * Math.cos(cp), Math.sin(cp), -Math.cos(veh.turretYaw) * Math.cos(cp));
      const distBack = veh.type === 'aa_gun' ? 10.5 : 12.5;
      const upOff = veh.type === 'aa_gun' ? 5.2 : 5.6;
      const targetPos = veh.pos.clone().add(new THREE.Vector3(0, upOff, 0)).addScaledVector(camDir, -distBack);
      // Prevent camera going under ground or clipping behind nearby walls
      const minY = this.map.heightAt(targetPos.x, targetPos.z) + 1.8;
      targetPos.y = Math.max(targetPos.y, minY);
      const pivot = new THREE.Vector3(veh.pos.x, veh.pos.y + upOff * 0.7, veh.pos.z);
      const toCam = targetPos.clone().sub(pivot);
      const toCamLen = toCam.length();
      if (toCamLen > 0.1) {
        toCam.divideScalar(toCamLen);
        const wHit = this.map.collision.raycast(pivot.x, pivot.y, pivot.z, toCam.x, toCam.y, toCam.z, toCamLen);
        if (wHit && wHit.dist < toCamLen - 0.5) targetPos.copy(pivot).addScaledVector(toCam, Math.max(3, wHit.dist - 0.7));
      }
      this.camera.position.lerp(targetPos, clamp(dt * 14, 0, 1));
      const lookTarget = veh.pos.clone().add(new THREE.Vector3(0, 2.0, 0)).addScaledVector(camDir, 14);
      this.camera.lookAt(lookTarget);
      this.targetFov = this.settings.fov;
    }
    this.camera.fov = lerp(this.camera.fov, this.targetFov, clamp(dt * 10, 0, 1));
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();

    // Fire left mouse AFTER camera placement so shots use this exact frame's crosshair ray
    // SAM missiles fire one per click so players don't accidentally dump the whole launcher pod
    const samSlot = veh.weaponMode === 1 && (veh.type === 'aa' || veh.type === 'aa_gun');
    const curAuto = !samSlot && (veh.weaponMode === 1 || veh.type === 'ifv' || veh.type === 'heli' || veh.type === 'aa' || veh.type === 'aa_gun');
    if ((curAuto && input.isMouseDown(0)) || (!curAuto && input.wasMousePressed(0))) {
      this.firePlayerWeapon();
    }

    // Apply camera shake
    if (this.shakeIntensity > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeIntensity * 0.35;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeIntensity * 0.35;
      this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 2.2);
    }

    // Engine / rotor audio pitch from speed (static AA guns have maxSpeed 0 -> guard division)
    const spdRatio = veh.maxSpeed > 0 ? Math.abs(veh.speed) / veh.maxSpeed : 0.1;
    audio.setEngineLoop(true, veh.isAircraft ? clamp(0.35 + spdRatio * 0.6, 0, 1) : clamp(spdRatio, 0.05, 1), veh.isAircraft);
    this.vm.rig.visible = false; // hide infantry gun while in vehicle
    this.scopeOverlayActive = inOptic;
    const scopeTag = veh.isAircraft ? '直升机观瞄镜' : veh.type === 'mbt' || veh.type === 'ifv' ? '车载光学镜' : '防空光学镜';
    this.scopeZoomText = `${veh.opticZoom.toFixed(1)}x ${scopeTag} · 右键开镜`;
  }

  /**
   * Updates which capture point the player is currently standing (or driving) inside.
   * Runs every world-simulation tick regardless of foot/vehicle input so HUD progress never goes stale.
   */
  private updateCaptureZoneInfo(dt: number): void {
    const p = this.player;
    if (p.vehicle) p.pos.copy(p.vehicle.pos); // ensure vehicle occupants count toward capture zones
    this.capturePointNear = null;
    if (!this.mode || this.rangeMode || !p.alive || this.state !== 'playing') return;
    for (const ps of this.mode.points) {
      if (ps.locked) continue;
      if (Math.hypot(ps.def.x - p.pos.x, ps.def.z - p.pos.z) <= ps.def.radius) {
        this.capturePointNear = ps;
        if (ps.capTeam === p.team && ps.owner !== p.team && !ps.contested) {
          this.captureTickSoundCd -= dt;
          const stageProgress = ps.owner !== -1 ? (100 - ps.capAmount) / 100 : ps.capAmount / 100;
          if (this.captureTickSoundCd <= 0) {
            this.captureTickSoundCd = 0.6;
            audio.playCaptureTick(clamp(stageProgress, 0, 1));
          }
        }
        break;
      }
    }
  }

  private updateWorldSimulation(dt: number): void {
    if (dt <= 0) return;

    // Timers & bots respawn
    for (const b of this.bots) {
      b.tickTimers(dt, this.now);
      if (!b.alive && !b.vehicle && b.respawnCooldown <= 0 && !this.isMenuPreview) {
        // Don't respawn if game ended
        if (!this.mode || !this.mode.over) {
          this.spawnBotAtModeSpawn(b);
        }
      } else if (!b.alive && !b.vehicle && b.respawnCooldown <= 0 && this.isMenuPreview) {
        this.spawnBotAtModeSpawn(b);
      }
    }
    this.player.tickTimers(dt, this.now);
    this.bloomHeat = Math.max(0, this.bloomHeat - dt * 2.8);

    // Bot brains
    if (!this.rangeMode) {
      const botCtx: BotWorldContext = this;
      this.botBrain.update(dt, botCtx, this.bots, this.frameIndex);
      this.botBrain.decayBloom(this.bots, dt);
    }

    // Update soldier meshes, nameplates and recon scan markers
    for (const b of this.bots) {
      if (b.vehicle) {
        b.pos.copy(b.vehicle.pos);
        if (b.mesh) { b.mesh.root.visible = false; b.mesh.nameplate.visible = false; b.mesh.scanMarker.visible = false; }
        continue;
      }
      b.updateMeshTransform(dt, this.now);
      if (b.mesh) {
        const marked = b.alive && b.scanRevealUntil > this.now && b.team !== this.playerTeam;
        b.mesh.scanMarker.visible = marked;
        // Friendly nameplates within 50m (hidden on range / when dead)
        const distSq = (b.pos.x - this.camera.position.x) ** 2 + (b.pos.z - this.camera.position.z) ** 2;
        b.mesh.nameplate.visible = b.alive && b.team === this.playerTeam && distSq < 2500 && !this.rangeMode;
      }
    }

    // Vehicles update (AI drivers, timers, physics, respawn) + collision ramming + unified repair pass
    this.updateVehicles(dt);
    this.updateVehicleRamming(dt);
    this.updateVehicleRepairSystems(dt);

    // Projectiles (with vehicle armor direct impact detection)
    this.projectiles.update(dt, this.map.collision, this.vehicles, this.soldiers);
    // Check mines vs vehicles
    for (const m of [...this.forts.mines]) {
      if (m.armedTimer > 0) continue;
      for (const v of this.vehicles) {
        // AT mines only trigger under enemy ground vehicles, not friendly armor or airborne helicopters
        if (!v.alive || v.team === m.team || v.isStatic) continue;
        if (v.pos.y - this.map.heightAt(v.pos.x, v.pos.z) > 2.4) continue;
        if (Math.hypot(v.pos.x - m.pos.x, v.pos.z - m.pos.z) < 4.4) {
          this.detonateMine(m);
          break;
        }
      }
      // Also shootable mines? handled via small proximity bullet check omitted; mines trigger on vehicles & splash
    }

    // Supply crates smooth medical pulses + throttled ammo/medkit replenishment
    this.updateSupplyCrateHealing(dt);

    // Dropped ammo packs: lifetime, bobbing and proximity pickup (soldiers with ammo deficit only)
    if (!this.rangeMode) {
      this.ammoSupply.update(dt, this.now, this.soldiers, this.onAmmoPackPickup);
    } else {
      // Keep station rings rotating in gun range (no packs dropped there)
      this.ammoSupply.update(dt, this.now, [], this.onAmmoPackPickup);
    }
    // Bot emergency dry-ammo safety net: if completely out of all reserve ammo for 10s without packs, replenish basics
    for (const b of this.bots) {
      if (!b.alive || b.vehicle) continue;
      if (b.primaryMag + b.primaryReserve <= 0 && b.secondaryMag + b.secondaryReserve <= 0) {
        const t = (this.botDryTimers.get(b) ?? 0) + dt;
        if (t >= 10) { this.botDryTimers.set(b, 0); b.resupplyAmmo(1); }
        else this.botDryTimers.set(b, t);
      } else if (this.botDryTimers.get(b)) {
        this.botDryTimers.set(b, 0);
      }
    }

    // Mode rules update (not during menu preview? menu preview also updates points for lively flags, handled separately)
    if (this.mode && this.state !== 'menuPreview') {
      this.mode.ctx.now = this.now;
      this.mode.update(dt);
      this.updateCaptureZoneInfo(dt);
    } else {
      this.capturePointNear = null;
    }

    // Flag visuals update
    for (let i = 0; i < this.flags.length; i++) {
      const fv = this.flags[i];
      const ps = this.mode?.points[i];
      if (ps) {
        updateFlagVisual(fv, ps.owner, ps.contested, ps.capAmount / 100, this.now, this.playerTeam);
      }
    }

    // Audio listener update & ambient battle updates
    const camDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    audio.updateListener(this.camera.position, camDir);
    audio.update(dt);

    // Gunshot blip cleanup & decay
    if (this.gunshotBlips.length > 60) this.gunshotBlips.splice(0, this.gunshotBlips.length - 60);
    this.suppressionVignette = Math.max(0, this.suppressionVignette - dt * 0.6);

    // Apply camera shake in infantry mode
    if (!this.player.vehicle && this.shakeIntensity > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeIntensity * 0.22;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeIntensity * 0.22;
      this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 2.4);
    }

    // Keep enemy noise hearing applied (pop noiseEvents into botBrain hearing periodically)
    if (this.noiseEvents.length > 0) {
      for (const n of this.noiseEvents) {
        // Apply to bots in small radius (not every bot to keep cost low: filter bots by rough dist)
        for (const b of this.bots) {
          if (!b.alive || b.team === n.team || (b.bot && (b.bot.targetEnemyId >= 0 || b.bot.targetVehicleId >= 0))) continue;
          const dSq = (b.pos.x - n.pos.x) ** 2 + (b.pos.z - n.pos.z) ** 2;
          if (dSq < n.radius * n.radius) this.botBrain.hearSound(b, n.pos, n.radius, n.team, n.shooterId);
        }
      }
      this.noiseEvents.length = 0;
    }
  }

  private updateVehicles(dt: number): void {
    for (const v of this.vehicles) {
      v.tickTimers(dt);
      if (!v.alive) {
        // Downed helicopters fall from the sky as burning wrecks before coming to rest on terrain
        if (v.type === 'heli' && v.wreckTimer > 0) {
          const groundY = this.map.heightAt(v.pos.x, v.pos.z) + 0.25;
          if (v.pos.y > groundY + 0.05 || v.velAir.lengthSq() > 0.5) {
            v.wreckFallAcc += dt;
            v.velAir.y = Math.max(-42, v.velAir.y - 23 * dt);
            v.velAir.x *= Math.max(0, 1 - dt * 0.7);
            v.velAir.z *= Math.max(0, 1 - dt * 0.7);
            let ny = v.pos.y + v.velAir.y * dt;
            v.pos.x = clamp(v.pos.x + v.velAir.x * dt, -315, 315);
            v.pos.z = clamp(v.pos.z + v.velAir.z * dt, -315, 315);
            if (ny <= groundY) {
              ny = groundY;
              v.velAir.set(0, 0, 0);
              if (!v.wreckLandedExploded) {
                v.wreckLandedExploded = true;
                this.fx.explosion(v.pos.x, ny + 1.2, v.pos.z, 12, true);
                audio.playExplosion(v.pos, 1.2);
                this.fx.addSmokeColumn(v.pos.x, ny + 1.5, v.pos.z, true, 18);
              }
            }
            v.pos.y = ny;
            v.slopePitch = lerp(v.slopePitch, 0.34, clamp(dt * 2.5, 0, 1));
            v.bankAngle = lerp(v.bankAngle, 0.6, clamp(dt * 2.5, 0, 1));
          }
        }
        // Wreck smoking/burning visuals
        if (v.wreckTimer > 0 && Math.random() < dt * 6 * this.fx.particleScale) {
          this.fx.impactSparks(v.pos.x + (Math.random() - 0.5) * 2, v.pos.y + 2.2, v.pos.z + (Math.random() - 0.5) * 2, 0, 1, 0, 'metal');
        }
        v.syncMesh(dt, this.now);
        // Respawn fresh vehicle after wreck + delay
        if (v.wreckTimer <= 0 && v.respawnTimer >= 8) {
          const gy = this.map.heightAt(v.pad.x, v.pad.z);
          v.resetAtPad();
          v.mesh.setWreckAppearance(false, v.type);
          v.spawnGrounded(gy);
          this.onToast?.(`${v.team === this.playerTeam ? '己方' : '敌方'}增援 ${v.armorName} 已抵达出生点`, 'info');
        }
        continue;
      }

      if (v.isAircraft && this.isAircraftInHomeAirspace(v)) v.lastInHomeAirspaceTime = this.now;

      // Helicopter rotor wash / airframe buffeting dust at low altitude when hovering
      if (v.isAircraft && !v.playerControlled && v.pos.y - this.map.heightAt(v.pos.x, v.pos.z) < 8 && Math.random() < dt * 3) {
        this.fx.impactSparks(v.pos.x + (Math.random() - 0.5) * 5, this.map.heightAt(v.pos.x, v.pos.z) + 0.3, v.pos.z + (Math.random() - 0.5) * 5, 0, 0.4, 0, 'dirt');
      }

      // Player-driven handled in updatePlayerInVehicle; here handle AI driven vehicles
      if (v.playerControlled) {
        v.syncMesh(dt, this.now);
        continue;
      }

      // Drop dangling driver references when a bot was dismounted/teleported without clearing veh.driver
      if (v.driver && v.driver.vehicle !== v) {
        if (v.driver.aiDriverVehicle === v) v.driver.aiDriverVehicle = null;
        v.driver = null;
      }

      // Auto-recrew AI patrol vehicles (and idle fixed AA guns) that respawned or lost their driver
      if ((v.aiPatrol || v.isStatic) && !v.playerControlled && (!v.driver || !v.driver.alive || v.driver.vehicle !== v)) {
        v.aiCrewCheckTimer -= dt;
        if (v.aiCrewCheckTimer <= 0) {
          v.aiCrewCheckTimer = v.isStatic ? 6.5 : 3.5;
          if (!v.isStatic || this.now - v.lastDamageTime > 10) this.recrewPatrolVehicle(v);
        }
      }

      // AI driver: drive toward objective, turret target & fire
      this.updateAIVehicle(v, dt);
      v.syncMesh(dt, this.now);
    }
  }

  private crewReinforceCount = 0;
  private crewBotSeq = 1;

  private recrewPatrolVehicle(veh: Vehicle): void {
    if (!veh.alive || veh.driver) return;
    const maxR = veh.isStatic ? 85 : 125;
    const isRepairingAlly = (b: Soldier) => this.vehicles.some((fv) => fv.alive && fv.team === b.team && fv.hp < fv.maxHp && Math.hypot(fv.pos.x - b.pos.x, fv.pos.z - b.pos.z) < 9);
    // Never yank a bot out of an active infantry/anti-armor fight or another vehicle seat to fill an empty seat.
    const isEngagedInCombat = (b: Soldier) => {
      const engaged = (b.bot?.targetEnemyId ?? -1) >= 0 || (b.bot?.targetVehicleId ?? -1) >= 0;
      return engaged || (b.alive && b.lastDamagers.size > 0 && this.now - b.lastDamageTime < 4);
    };
    const candidates = this.bots
      .filter((b) => b.alive && !b.vehicle && !b.aiDriverVehicle && b.team === veh.team
        && !isRepairingAlly(b) && !isEngagedInCombat(b)
        && Math.hypot(b.pos.x - veh.pos.x, b.pos.z - veh.pos.z) <= maxR)
      .sort((a, b) => Math.hypot(a.pos.x - veh.pos.x, a.pos.z - veh.pos.z) - Math.hypot(b.pos.x - veh.pos.x, b.pos.z - veh.pos.z));
    const crew = candidates.find((b) => b.classId === 'engineer') ?? candidates[0];
    if (crew) {
      crew.vehicle = veh;
      crew.aiDriverVehicle = veh;
      if (crew.bot) { crew.bot.targetEnemyId = -1; crew.bot.targetVehicleId = -1; }
      crew.slotIndex = 0;
      if (crew.mesh) crew.mesh.root.visible = false;
      veh.driver = crew;
      veh.team = crew.team;
      veh.playerControlled = false;
      veh.weaponMode = 0;
      return;
    }
    // No nearby unengaged infantry available: dispatch a dedicated armored-crew reinforcement from base into the seat
    // (bounded per match; only for AI patrol vehicles after opening deployment) so AI tanks never sit driverless at the front.
    if (!veh.isStatic && veh.aiPatrol && this.now > 8 && this.crewReinforceCount < 14) {
      const pBuild = this.pickBotWeapon('engineer', 1000 + this.crewBotSeq * 7);
      const sBuild = this.loadouts.engineer.secondary;
      const id = 9000 + this.crewBotSeq++;
      const name = `车组-${String(this.crewReinforceCount + 1).padStart(2, '0')}`;
      const bot = new Soldier(id, name, veh.team, 'engineer', false, pBuild, sBuild);
      bot.initBotData();
      bot.createMesh(this.scene);
      const cx = veh.pos.x + Math.cos(veh.id) * 8, cz = veh.pos.z + Math.sin(veh.id) * 8;
      bot.spawnAt(cx, this.map.heightAt(cx, cz), cz, veh.yaw, this.now);
      bot.mesh!.root.visible = false;
      bot.vehicle = veh;
      bot.aiDriverVehicle = veh;
      this.soldiers.push(bot);
      this.bots.push(bot);
      this.crewReinforceCount++;
      veh.driver = bot;
      veh.team = bot.team;
      veh.playerControlled = false;
      veh.weaponMode = 0;
    }
  }

  /** AI attack helicopter pilot: orbits contested objectives at safe AGL, engages ground armor/infantry and enemy helis. */
  private updateAIHelicopter(veh: Vehicle, dt: number): void {
    const mode = this.mode;
    const col = this.map.collision;
    if (!mode) return;

    // Pick primary objective point (frontline non-owned or contested points preferred)
    const points = mode.points.filter((p: any) => !p.locked);
    let goalX = 0, goalZ = 0;
    if (points.length > 0) {
      let best = points[0], bestScore = Infinity;
      for (const ps of points) {
        const d = Math.hypot(ps.def.x - veh.pos.x, ps.def.z - veh.pos.z);
        let sc = d;
        if (ps.owner !== veh.team) sc -= 70;
        else if (ps.contested || ps.capAmount < 95) sc -= 35;
        if (sc < bestScore) { bestScore = sc; best = ps; }
      }
      goalX = best.def.x; goalZ = best.def.z;
    }

    // Target scan: enemy ground armor first, then visible infantry, then enemy helicopters in range
    let targetVeh: Vehicle | null = null;
    let targetAir: Vehicle | null = null;
    let targetSol: Soldier | null = null;
    const eyeY = veh.pos.y + 2.4;
    let bestVehD = 255;
    for (const ev of this.vehicles) {
      if (!ev.alive || ev.team === veh.team) continue;
      const b = ev.getAABB();
      const tx = b.cx, ty = (b.cyMin + b.cyMax) * 0.5, tz = b.cz;
      const d = Math.hypot(tx - veh.pos.x, tz - veh.pos.z);
      if (!ev.isAircraft && d < bestVehD) {
        if (this.isBotVehicleTargetProtected(ev, veh.driver ?? this.player, d)) continue;
        if (col.hasLineOfSight(veh.pos.x, eyeY, veh.pos.z, tx, ty, tz) && !this.fx.isSmokeBlockingLOS(veh.pos.x, eyeY, veh.pos.z, tx, ty, tz)) {
          bestVehD = d; targetVeh = ev;
        }
      } else if (ev.isAircraft && !this.isAircraftInHomeAirspace(ev) && d < (ev.playerControlled ? 140 : 195) && d < (targetAir ? Math.hypot(targetAir.pos.x - veh.pos.x, targetAir.pos.z - veh.pos.z) : Infinity)) {
        if (col.hasLineOfSight(veh.pos.x, eyeY, veh.pos.z, tx, ty, tz)) targetAir = ev;
      }
    }
    if (!targetVeh && !targetAir) {
      let bestSD = 185;
      for (const s of this.soldiers) {
        if (!s.alive || s.vehicle || s.team === veh.team) continue;
        const d = Math.hypot(s.pos.x - veh.pos.x, s.pos.z - veh.pos.z);
        if (d < bestSD && col.hasLineOfSight(veh.pos.x, eyeY, veh.pos.z, s.pos.x, s.pos.y + 1.0, s.pos.z)
          && !this.fx.isSmokeBlockingLOS(veh.pos.x, eyeY, veh.pos.z, s.pos.x, s.pos.y + 1.0, s.pos.z)) {
          bestSD = d; targetSol = s;
        }
      }
    }

    // Orbit flight around objective; damaged heli (<50% HP) pulls back modestly (stays in contested airspace, no deep-rear heal loop)
    const lowHp = veh.hp < veh.maxHp * 0.5;
    const orbitDir = veh.id % 2 === 0 ? 1 : -1;
    const ang = this.now * 0.17 * orbitDir + veh.aiOrbitPhase;
    const centerX = lowHp ? lerp(goalX, veh.pad.x, 0.3) : goalX;
    const centerZ = lowHp ? lerp(goalZ, veh.pad.z, 0.3) : goalZ;
    const orbitR = lowHp ? 56 : 92;
    const wx = clamp(centerX + Math.cos(ang) * orbitR, -275, 275);
    const wz = clamp(centerZ + Math.sin(ang) * orbitR, -275, 275);

    const groundBelow = col.terrainHeight(veh.pos.x, veh.pos.z);
    const targetAlt = groundBelow + (lowHp ? 60 : 50) + Math.sin(this.now * 0.45 + veh.id) * 5;
    const dxW = wx - veh.pos.x, dzW = wz - veh.pos.z;
    const wDist = Math.hypot(dxW, dzW) || 1;

    const sinY = Math.sin(veh.yaw), cosY = Math.cos(veh.yaw);
    const fwdDot = (dxW * (-sinY) + dzW * (-cosY)) / wDist;
    const rightDot = (dxW * cosY + dzW * (-sinY)) / wDist; // right = (cosY, -sinY)

    let targetYaw = wDist > 4 ? Math.atan2(-dxW, -dzW) : veh.yaw;
    // When attacking ground targets at close range, point nose toward target to line up chin gun & rocket pods
    if (targetVeh && bestVehD < 165) {
      targetYaw = Math.atan2(-(targetVeh.pos.x - veh.pos.x), -(targetVeh.pos.z - veh.pos.z));
    } else if (targetSol && Math.hypot(targetSol.pos.x - veh.pos.x, targetSol.pos.z - veh.pos.z) < 135) {
      targetYaw = Math.atan2(-(targetSol.pos.x - veh.pos.x), -(targetSol.pos.z - veh.pos.z));
    }

    const spdScale = clamp(wDist / 40, 0.25, 1) * (lowHp ? 1.0 : 0.85);
    let fwdIn = clamp(fwdDot * spdScale, -0.55, 1);
    let strafeRight = clamp(rightDot * spdScale * 0.65, -0.65, 0.65);
    let vertIn = clamp((targetAlt - veh.pos.y) / 9, -1, 1);

    // Terrain / building clearance ahead: raycast along hull nose and velocity direction, climb if obstruction
    const hSpd = Math.hypot(veh.velAir.x, veh.velAir.z);
    const rayDirX = hSpd > 5 ? veh.velAir.x / hSpd : -sinY;
    const rayDirZ = hSpd > 5 ? veh.velAir.z / hSpd : -cosY;
    const aheadHit = col.raycast(veh.pos.x, veh.pos.y + 2.2, veh.pos.z, rayDirX, 0, rayDirZ, 38);
    if (aheadHit || veh.pos.y - groundBelow < 20) {
      vertIn = 1;
      strafeRight = clamp(strafeRight + (veh.id % 2 === 0 ? 0.7 : -0.7), -1, 1);
      fwdIn = Math.min(fwdIn, 0.45);
    }

    veh.integrateFlight(dt, col, fwdIn, strafeRight, vertIn, targetYaw);

    // Flares & countermeasure smoke: deploy only when a SAM is genuinely closing in (not instant reaction at launch)
    const samIncoming = this.projectiles.active.some((pr) => {
      if (pr.kind !== 'sam' || pr.homingTargetId !== veh.id || pr.age < 1.25) return false;
      return Math.hypot(pr.pos.x - veh.pos.x, pr.pos.y - veh.pos.y, pr.pos.z - veh.pos.z) < 95;
    });
    if ((samIncoming || (veh.hp < veh.maxHp * 0.38 && this.now - veh.lastDamageTime < 2.5)) && veh.smokeCooldown <= 0) {
      this.deployVehicleSmoke(veh, false);
    }

    // Turret tracking & weapons
    let aimX = 0, aimY = 0, aimZ = 0;
    let tvVelX = 0, tvVelY = 0, tvVelZ = 0;
    if (targetVeh || targetAir) {
      const tv = (targetVeh ?? targetAir)!;
      const tb = tv.getAABB();
      aimX = tb.cx; aimY = (tb.cyMin + tb.cyMax) * 0.5; aimZ = tb.cz;
      tvVelX = tv.vel3D.x; tvVelY = tv.vel3D.y; tvVelZ = tv.vel3D.z;
    } else if (targetSol) {
      aimX = targetSol.pos.x; aimY = targetSol.pos.y + 1.0; aimZ = targetSol.pos.z;
      tvVelX = targetSol.vel.x; tvVelZ = targetSol.vel.z;
    }

    if (targetVeh || targetAir || targetSol) {
      const spd = 390, grav = PROJECTILE_SPECS.heli30.gravity;
      const dx = aimX - veh.pos.x, dz = aimZ - veh.pos.z;
      const horizD = Math.hypot(dx, dz) || 1;
      const dist3 = Math.hypot(dx, aimY - eyeY, dz);
      const ft = dist3 / spd;
      aimX += tvVelX * ft * 0.8;
      aimZ += tvVelZ * ft * 0.8;
      aimY += tvVelY * ft * 0.7;
      const dropComp = 0.5 * grav * ft * ft;
      const desYaw = Math.atan2(-(aimX - veh.pos.x), -(aimZ - veh.pos.z));
      const desPitch = Math.atan2(aimY + dropComp - (veh.pos.y + 1.3), horizD);
      veh.turretYaw = wrapAngle(veh.turretYaw + clamp(wrapAngle(desYaw - veh.turretYaw), -2.3 * dt, 2.3 * dt));
      veh.turretPitch = lerp(veh.turretPitch, clamp(desPitch, veh.minPitch, veh.maxPitch), clamp(dt * 5, 0, 1));

      this.syncVehicleAimTransforms(veh);
      const muzzle = veh.getMuzzleWorldPos(new THREE.Vector3(), false);
      const shootDir = new THREE.Vector3(aimX, aimY + dropComp, aimZ).sub(muzzle).normalize();
      const airGunSpread = targetAir && !targetVeh ? (targetAir.playerControlled ? 0.034 : 0.022) : 0.022;
      shootDir.x += (Math.random() - 0.5) * airGunSpread;
      shootDir.y += (Math.random() - 0.5) * airGunSpread;
      shootDir.z += (Math.random() - 0.5) * airGunSpread;
      shootDir.normalize();
      const barrelDir = veh.turretForwardDir(new THREE.Vector3());
      const err = barrelDir.angleTo(shootDir);

      // Strafing burst discipline: 5-round bursts with 1.6s pauses (fair to ground troops and more realistic)
      if (veh.aiBurstPause <= 0 && err < 0.11 && veh.aiFireCooldown <= 0 && veh.mainReload <= 0
        && col.hasLineOfSight(muzzle.x, muzzle.y, muzzle.z, aimX, aimY, aimZ)) {
        if (veh.aiBurstLeft <= 0) veh.aiBurstLeft = 5;
        if (veh.consumeMainShot()) {
          const attId = veh.driver?.id ?? -1, attName = veh.driver?.name ?? 'AI 飞行员';
          this.projectiles.spawn('heli30', muzzle.x, muzzle.y, muzzle.z, shootDir.x * spd, shootDir.y * spd, shootDir.z * spd, veh.team, attId, attName, 0.45);
          veh.lastWeaponFireTime = this.now;
          audio.playGunshot('LMG', false, muzzle, false);
          this.fx.muzzleFlash(muzzle, shootDir, false);
          veh.flashMuzzle();
          this.fx.tracer(muzzle.x, muzzle.y, muzzle.z, muzzle.x + shootDir.x * 180, muzzle.y + shootDir.y * 180, muzzle.z + shootDir.z * 180, spd);
          veh.aiFireCooldown = 0.24;
          veh.aiBurstLeft--;
          if (veh.aiBurstLeft <= 0) veh.aiBurstPause = (targetAir && !targetVeh && targetAir.playerControlled) ? 2.2 : 1.6;
          this.botBrain.reportVehicleThreat(veh, this.now);
        }
      }

      // Unguided rocket pod salvo against armor / helicopters (AI-tuned damage scale so it pressures rather than one-shots)
      const rocketRangeMax = targetAir && !targetVeh ? (targetAir.playerControlled ? 150 : 195) : 225;
      if ((targetVeh || targetAir) && veh.aiMissileCooldown <= 0 && err < 0.14 && horizD < rocketRangeMax && veh.flareTimer <= 0) {
        const attId = veh.driver?.id ?? -1, attName = veh.driver?.name ?? 'AI 飞行员';
        for (let k = 0; k < 2; k++) {
          const podPos = veh.getPodWorldPos(new THREE.Vector3(), true);
          const tVel = this.computeBallisticVelocity(podPos, new THREE.Vector3(aimX, aimY, aimZ), 185, PROJECTILE_SPECS.hydra.gravity, new THREE.Vector3());
          const rd = tVel.normalize();
          rd.x += (k === 0 ? -0.025 : 0.025) + (Math.random() - 0.5) * 0.03;
          rd.y += (Math.random() - 0.5) * 0.025;
          rd.z += (Math.random() - 0.5) * 0.03;
          rd.normalize();
          this.projectiles.spawn('hydra', podPos.x, podPos.y, podPos.z, rd.x * 185, rd.y * 185, rd.z * 185, veh.team, attId, attName, 0.32);
          veh.lastWeaponFireTime = this.now;
          this.fx.muzzleFlash(podPos, rd, false);
        }
        audio.playRocketLaunch(veh.pos);
        veh.aiMissileCooldown = 11 + (veh.id % 4);
      }
    } else {
      veh.turretYaw = wrapAngle(veh.turretYaw + clamp(wrapAngle(veh.yaw - veh.turretYaw), -1.2 * dt, 1.2 * dt));
      veh.turretPitch = lerp(veh.turretPitch, -0.12, clamp(dt * 2, 0, 1));
    }
  }

  /** AI AA gunner (SPAA and fixed 57mm emplacement): prioritizes enemy helicopters with lead-predicted flak + homing SAMs. */
  private updateAIAAGunner(veh: Vehicle, dt: number): void {
    const col = this.map.collision;
    const turretOrigin = veh.getTurretWorldPos(new THREE.Vector3());
    const eyeY = turretOrigin.y + 0.4;
    const eyeX = turretOrigin.x, eyeZ = turretOrigin.z;

    let airTarget: Vehicle | null = null;
    // Effective AA envelope (230m fixed / 250m SPAA): rear-base AA defends its own airspace bubble instead of
    // shelling mid-map objectives from deep rear positions. At most one AI AA gun may engage a player aircraft at once.
    let airD = veh.type === 'aa_gun' ? 360 : 340; // AI helicopters orbit far objectives; fixed AA must cover mid-map airspace
    for (const ev of this.vehicles) {
      if (!ev.alive || !ev.isAircraft || ev.team === veh.team || this.isAircraftInHomeAirspace(ev)) continue;
      const b = ev.getAABB();
      const ty = (b.cyMin + b.cyMax) * 0.5;
      const d3 = Math.hypot(b.cx - eyeX, ty - eyeY, b.cz - eyeZ);
      const maxEngage = ev.playerControlled ? (veh.type === 'aa_gun' ? 230 : 250) : airD;
      if (d3 >= maxEngage) continue;
      // Fire discipline: don't shell non-player aircraft hovering right next to a protected player heli in home airspace (flak splash spillover)
      if (!ev.playerControlled && this.vehicles.some((pv) => pv.isAircraft && pv.playerControlled && pv.alive && this.isAircraftInHomeAirspace(pv)
        && Math.hypot(pv.pos.x - ev.pos.x, pv.pos.y - ev.pos.y, pv.pos.z - ev.pos.z) < 24)) continue;
      if (ev.playerControlled && this.hasCloserAAGunnerFor(ev, veh, eyeX, eyeY, eyeZ, d3)) continue;
      if (col.hasLineOfSight(eyeX, eyeY, eyeZ, b.cx, ty, b.cz) && !this.fx.isSmokeBlockingLOS(eyeX, eyeY, eyeZ, b.cx, ty, b.cz)) {
        airD = d3; airTarget = ev;
      }
    }

    // SPAA secondary role: engage ground armor/infantry within 155m when sky is clear of enemy helicopters
    let groundVeh: Vehicle | null = null;
    let groundD = 155;
    if (!airTarget && veh.type === 'aa') {
      for (const ev of this.vehicles) {
        if (!ev.alive || ev.isAircraft || ev.team === veh.team) continue;
        const b = ev.getAABB();
        const ty = (b.cyMin + b.cyMax) * 0.5;
        const d = Math.hypot(b.cx - eyeX, b.cz - eyeZ);
        if (d < groundD && col.hasLineOfSight(eyeX, eyeY, eyeZ, b.cx, ty, b.cz) && !this.fx.isSmokeBlockingLOS(eyeX, eyeY, eyeZ, b.cx, ty, b.cz)) {
          groundD = d; groundVeh = ev;
        }
      }
    }

    const kind: ProjectileKind = veh.type === 'aa_gun' ? 'flak' : 'aa25';
    const spd = kind === 'flak' ? 370 : 430;
    const grav = PROJECTILE_SPECS[kind].gravity;

    if (airTarget) {
      if (airTarget.playerControlled) {
        airTarget.aaThreatUntil = this.now + 0.4;
        airTarget.aaThreatDist = airD;
      }
      const b = airTarget.getAABB();
      const tx0 = b.cx, ty0 = (b.cyMin + b.cyMax) * 0.5, tz0 = b.cz;
      // Iterative intercept lead so shells meet a moving helicopter
      let ft = airD / spd;
      let tx = tx0, ty = ty0, tz = tz0;
      for (let i = 0; i < 2; i++) {
        tx = tx0 + airTarget.vel3D.x * ft * 0.68;
        ty = ty0 + airTarget.vel3D.y * ft * 0.65;
        tz = tz0 + airTarget.vel3D.z * ft * 0.68;
        ft = Math.hypot(tx - eyeX, ty - eyeY, tz - eyeZ) / spd;
      }
      const horizD = Math.hypot(tx - eyeX, tz - eyeZ) || 1;
      const dropComp = 0.5 * grav * ft * ft;
      const desYaw = Math.atan2(-(tx - eyeX), -(tz - eyeZ));
      const desPitch = Math.atan2(ty + dropComp - eyeY, horizD);
      const turnRate = veh.type === 'aa_gun' ? 1.65 : 2.1;
      veh.turretYaw = wrapAngle(veh.turretYaw + clamp(wrapAngle(desYaw - veh.turretYaw), -turnRate * dt, turnRate * dt));
      veh.turretPitch = lerp(veh.turretPitch, clamp(desPitch, veh.minPitch, veh.maxPitch), clamp(dt * 5.5, 0, 1));

      this.syncVehicleAimTransforms(veh);
      const muzzle = veh.getMuzzleWorldPos(new THREE.Vector3(), false);
      const shootDir = new THREE.Vector3(tx - muzzle.x, ty + dropComp - muzzle.y, tz - muzzle.z).normalize();
      const barrelDir = veh.turretForwardDir(new THREE.Vector3());
      const err = barrelDir.angleTo(shootDir);

      // IFF deconfliction: brief hold before AI AA opens fire on an aircraft that just left protected home airspace
      const iffHold = airTarget.playerControlled && (this.now - airTarget.lastInHomeAirspaceTime) < this.HELI_HOME_FIRE_GRACE + 0.9;
      if (!iffHold && veh.aiBurstPause <= 0 && veh.mainReload <= 0 && err < 0.05) {
        if (veh.aiBurstLeft <= 0) veh.aiBurstLeft = airTarget.playerControlled ? (veh.type === 'aa' ? 6 : 3) : (veh.type === 'aa' ? 9 : 5);
        if (col.hasLineOfSight(muzzle.x, muzzle.y, muzzle.z, tx, ty, tz) && veh.consumeMainShot()) {
          const attId = veh.driver?.id ?? -1, attName = veh.driver?.name ?? '防空炮手';
          const sdir = shootDir.clone();
          // Distance-scaled dispersion against player aircraft: tight at close AA defense range, dispersed at long edge.
          const spread = airTarget.playerControlled ? 0.028 * (0.8 + airD / 260) : 0.016;
          sdir.x += (Math.random() - 0.5) * spread;
          sdir.y += (Math.random() - 0.5) * spread;
          sdir.z += (Math.random() - 0.5) * spread;
          sdir.normalize();
          this.projectiles.spawn(kind, muzzle.x, muzzle.y, muzzle.z, sdir.x * spd, sdir.y * spd, sdir.z * spd, veh.team, attId, attName, 0.38);
          if (kind === 'flak') audio.playCannonFire(muzzle, false);
          else audio.playGunshot('LMG', false, muzzle, false);
          this.fx.muzzleFlash(muzzle, sdir, false);
          veh.flashMuzzle(true);
          this.fx.tracer(muzzle.x, muzzle.y, muzzle.z, muzzle.x + sdir.x * 360, muzzle.y + sdir.y * 360, muzzle.z + sdir.z * 360, spd);
          veh.aiBurstLeft--;
          if (veh.aiBurstLeft <= 0) veh.aiBurstPause = veh.type === 'aa'
            ? (airTarget.playerControlled ? 1.5 : 1.05)
            : (airTarget.playerControlled ? 1.95 : 1.1);
          this.botBrain.reportVehicleThreat(veh, this.now);
        }
      }

      // AI homing SAM launch with generous cooldown (counterable with C flares / cover)
      const samRange = airTarget.playerControlled ? (veh.type === 'aa_gun' ? 235 : 245) : (veh.type === 'aa_gun' ? 340 : 320);
      if (!iffHold && veh.aiMissileCooldown <= 0 && airD < samRange && airTarget.flareTimer <= 0) {
        const tDir = new THREE.Vector3(tx - muzzle.x, ty - muzzle.y, tz - muzzle.z).normalize();
        if (barrelDir.angleTo(tDir) < 0.55 && col.hasLineOfSight(muzzle.x, muzzle.y, muzzle.z, tx, ty, tz)) {
          const pod = veh.getPodWorldPos(new THREE.Vector3(), true);
          const attId = veh.driver?.id ?? -1, attName = veh.driver?.name ?? '防空炮手';
          const iv = new THREE.Vector3(tx, ty + 6, tz).sub(pod).normalize().multiplyScalar(125);
          const samScale = airTarget.playerControlled ? 0.32 : 0.82; // lethal enough vs AI helis so they don't orbit forever
          this.projectiles.spawn('sam', pod.x, pod.y, pod.z, iv.x, iv.y, iv.z, veh.team, attId, attName, samScale, airTarget.id);
          audio.playRocketLaunch(pod);
          this.fx.muzzleFlash(pod, iv.clone().normalize(), false);
          veh.aiMissileCooldown = airTarget.playerControlled ? 22 + (veh.id % 5) : 12 + (veh.id % 5);
          if (airTarget.playerControlled || this.player.vehicle === airTarget) {
            this.onToast?.('警告：敌方高射阵地发射防空导弹！按 C 投放热诱弹规避！', 'warn');
          }
        }
      }
      return;
    }

    if (groundVeh) {
      const b = groundVeh.getAABB();
      const ty = (b.cyMin + b.cyMax) * 0.5;
      const dx = b.cx - eyeX, dz = b.cz - eyeZ;
      const horizD = Math.hypot(dx, dz) || 1;
      const ft = horizD / spd;
      const dropComp = 0.5 * grav * ft * ft;
      const desYaw = Math.atan2(-dx, -dz);
      const desPitch = Math.atan2(ty + dropComp - eyeY, horizD);
      veh.turretYaw = wrapAngle(veh.turretYaw + clamp(wrapAngle(desYaw - veh.turretYaw), -1.8 * dt, 1.8 * dt));
      veh.turretPitch = lerp(veh.turretPitch, clamp(desPitch, veh.minPitch, veh.maxPitch), clamp(dt * 5, 0, 1));
      this.syncVehicleAimTransforms(veh);
      const muzzle = veh.getMuzzleWorldPos(new THREE.Vector3(), false);
      const aimDir = new THREE.Vector3(b.cx, ty + dropComp, b.cz).sub(muzzle).normalize();
      if (veh.turretForwardDir(new THREE.Vector3()).angleTo(aimDir) < 0.04 && veh.aiBurstPause <= 0 && veh.mainReload <= 0) {
        if (veh.aiBurstLeft <= 0) veh.aiBurstLeft = 6;
        if (col.hasLineOfSight(muzzle.x, muzzle.y, muzzle.z, b.cx, ty, b.cz) && veh.consumeMainShot()) {
          const attId = veh.driver?.id ?? -1, attName = veh.driver?.name ?? '防空炮手';
          this.projectiles.spawn('aa25', muzzle.x, muzzle.y, muzzle.z, aimDir.x * spd, aimDir.y * spd, aimDir.z * spd, veh.team, attId, attName, 0.45);
          audio.playGunshot('LMG', false, muzzle, false);
          this.fx.muzzleFlash(muzzle, aimDir, false);
          veh.flashMuzzle(true);
          this.fx.tracer(muzzle.x, muzzle.y, muzzle.z, muzzle.x + aimDir.x * 200, muzzle.y + aimDir.y * 200, muzzle.z + aimDir.z * 200, spd);
          veh.aiBurstLeft--;
          if (veh.aiBurstLeft <= 0) veh.aiBurstPause = 1.6;
        }
      }
      return;
    }

    // Idle sky-watch scan: fixed AA sweeps sky around its facing direction; SPAA scans horizon
    if (veh.type === 'aa_gun') {
      const baseYaw = veh.yaw + Math.sin(this.now * 0.22 + veh.id) * 1.5;
      veh.turretYaw = wrapAngle(veh.turretYaw + clamp(wrapAngle(baseYaw - veh.turretYaw), -0.5 * dt, 0.5 * dt));
      veh.turretPitch = lerp(veh.turretPitch, 0.42 + Math.sin(this.now * 0.31 + veh.id) * 0.18, clamp(dt * 1.5, 0, 1));
    } else {
      veh.turretYaw = wrapAngle(veh.turretYaw + Math.sin(this.now * 0.35 + veh.id) * 0.2 * dt);
      veh.turretPitch = lerp(veh.turretPitch, 0.15, clamp(dt * 2, 0, 1));
    }
  }

  /** True if a different closer AI-manned friendly AA emplacement can already engage this player aircraft (prevents multi-AA crossfire). */
  private hasCloserAAGunnerFor(target: Vehicle, self: Vehicle, eyeX: number, eyeY: number, eyeZ: number, selfD3: number): boolean {
    const col = this.map.collision;
    const tb = target.getAABB();
    const ty = (tb.cyMin + tb.cyMax) * 0.5;
    for (const v of this.vehicles) {
      if (v === self || !v.alive || (v.type !== 'aa' && v.type !== 'aa_gun') || v.team !== self.team || v.playerControlled) continue;
      if (!v.driver || !v.driver.alive || v.driver.isPlayer) continue;
      const maxR = v.type === 'aa_gun' ? 230 : 250;
      const tv = v.getTurretWorldPos(this.vehV4);
      const vd = Math.hypot(tb.cx - tv.x, ty - (tv.y + 0.4), tb.cz - tv.z);
      if (vd < selfD3 && vd < maxR && col.hasLineOfSight(tv.x, tv.y + 0.4, tv.z, tb.cx, ty, tb.cz)) return true;
    }
    void eyeX; void eyeY; void eyeZ;
    return false;
  }

  private resolveVehicleStaticPenetration(veh: Vehicle): void {
    if (veh.isStatic) return;
    const col = this.map.collision;
    const sinY = Math.sin(veh.yaw), cosY = Math.cos(veh.yaw);
    const localPts = [-2.3, 0, 2.3];
    for (let pass = 0; pass < 2; pass++) {
      let cx = 0, cz = 0;
      for (const lz of localPts) {
        const pt = { x: veh.pos.x + lz * sinY, z: veh.pos.z + lz * cosY };
        col.pushCircleOut(pt, veh.pos.y, 2.4, 1.95);
        cx += pt.x - lz * sinY;
        cz += pt.z - lz * cosY;
      }
      veh.pos.x = cx / 3;
      veh.pos.z = cz / 3;
    }
  }

  private vehicleNavGrid: VehicleNavGrid | null = null;
  private vehicleNav(): VehicleNavGrid {
    if (!this.vehicleNavGrid) this.vehicleNavGrid = new VehicleNavGrid(this.map.collision);
    return this.vehicleNavGrid;
  }

  private vehicleHullFits(x: number, z: number, yaw: number): boolean {
    const col = this.map.collision;
    const lim = col.boundsHalfSize - 7;
    if (Math.abs(x) > lim || Math.abs(z) > lim) return false;
    const sinY = Math.sin(yaw), cosY = Math.cos(yaw);
    const groundY = col.terrainHeight(x, z);
    for (const lz of [-2.3, 0, 2.3]) {
      const pt = { x: x + lz * sinY, z: z + lz * cosY };
      if (col.pushCircleOut(pt, groundY, 2.4, 1.95)) return false;
    }
    return true;
  }

  /** Fast three-ray corridor check (hull width) for per-frame lookahead and direct-goal checks. */
  private vehicleRouteClear(ax: number, az: number, bx: number, bz: number): boolean {
    const col = this.map.collision;
    const dist = Math.hypot(bx - ax, bz - az);
    if (dist < 0.5) return true;
    const dx = (bx - ax) / dist, dz = (bz - az) / dist;
    const px = -dz, pz = dx;
    const y = col.terrainHeight(ax, az) + 1.15;
    for (const off of [-2.1, 0, 2.1]) {
      const ox = ax + px * off, oz = az + pz * off;
      const hit = col.raycast(ox, y, oz, dx, 0, dz, dist + 0.5);
      if (hit && hit.dist < dist - 0.5) return false;
    }
    return true;
  }

  private findVehicleGoalSlot(veh: Vehicle, gx: number, gz: number, pointRadius: number, inTdm: boolean): { x: number; z: number } {
    const ring = Math.min(11, pointRadius * 0.45);
    const b = this.map.tdmBounds;
    const baseAng = (veh.id * 2.39996) % (Math.PI * 2);
    let best = { x: gx, z: gz };
    let bestScore = Infinity;
    for (let k = 0; k < 8; k++) {
      const ang = baseAng + k * (Math.PI * 2 / 8);
      const r = k === 7 ? ring * 0.35 : ring;
      let x = gx + Math.cos(ang) * r, z = gz + Math.sin(ang) * r;
      if (inTdm) {
        x = clamp(x, b.minX + 18, b.maxX - 18);
        z = clamp(z, b.minZ + 18, b.maxZ - 18);
      }
      const yaw = Math.atan2(-(x - veh.pos.x), -(z - veh.pos.z));
      let score = Math.hypot(x - veh.pos.x, z - veh.pos.z) * 0.35 + k * 1.5;
      if (!this.vehicleHullFits(x, z, yaw)) score += 120;
      for (const ov of this.vehicles) {
        if (ov === veh || !ov.alive || ov.isAircraft || ov.isStatic) continue;
        const d = Math.hypot(ov.pos.x - x, ov.pos.z - z);
        if (d < 11) score += (11 - d) * 14;
      }
      if (score < bestScore) { bestScore = score; best = { x, z }; }
    }
    if (!this.vehicleHullFits(best.x, best.z, Math.atan2(-(best.x - veh.pos.x), -(best.z - veh.pos.z)))) {
      const navPoint = this.vehicleNav().nearestOpenPoint(gx, gz);
      if (!inTdm || (navPoint.x >= b.minX + 14 && navPoint.x <= b.maxX - 14 && navPoint.z >= b.minZ + 14 && navPoint.z <= b.maxZ - 14)) {
        return navPoint;
      }
    }
    return best;
  }

  private pickTDMArmorGoal(veh: Vehicle): { x: number; z: number; key: string } {
    const b = this.map.tdmBounds;
    const layout = [[0.5, 0.5], [0.32, 0.32], [0.68, 0.32], [0.32, 0.68], [0.68, 0.68], [0.5, 0.25], [0.5, 0.75]];
    const enemyInf = this.soldiers.filter((s) => s.alive && !s.vehicle && s.team !== veh.team);
    const enemyArmor = this.vehicles.filter((v) => v.alive && v.team !== veh.team && !v.isAircraft);
    let best = { x: (b.minX + b.maxX) * 0.5, z: (b.minZ + b.maxZ) * 0.5, key: 'tdm_0' };
    let bestScore = Infinity;
    for (let i = 0; i < layout.length; i++) {
      const x = b.minX + (b.maxX - b.minX) * layout[i][0];
      const z = b.minZ + (b.maxZ - b.minZ) * layout[i][1];
      const key = `tdm_${i}`;
      const d = Math.hypot(x - veh.pos.x, z - veh.pos.z);
      let enemies = 0;
      for (const s of enemyInf) if (Math.hypot(s.pos.x - x, s.pos.z - z) < 68) enemies++;
      for (const v of enemyArmor) if (Math.hypot(v.pos.x - x, v.pos.z - z) < 90) enemies += 2;
      let armorCrowd = 0;
      for (const o of this.vehicles) {
        if (o === veh || !o.alive || o.isAircraft || o.isStatic || !o.driver || o.driver.isPlayer || !o.aiGoalKey) continue;
        if (Math.hypot(o.aiGoal.x - x, o.aiGoal.z - z) < 28) armorCrowd++;
      }
      const hash = Math.abs(Math.sin(veh.id * 12.9898 + i * 78.233 + Math.floor(this.now / 14)) * 43758.5453) % 1;
      const score = d * 0.65 - Math.min(110, enemies * 9) + armorCrowd * 48 + (key === veh.aiGoalKey ? 165 : 0) + hash * 22;
      if (score < bestScore) { bestScore = score; best = { x, z, key }; }
    }
    const slot = this.findVehicleGoalSlot(veh, best.x, best.z, 16, true);
    return { x: slot.x, z: slot.z, key: best.key };
  }

  private triggerVehicleRecovery(
    veh: Vehicle, leftClear: number, rightClear: number,
    rayClear: (offset: number, maxDist?: number) => number,
  ): void {
    veh.aiRecoveryCount++;
    veh.aiLastRecoveryTime = this.now;
    const side = leftClear > rightClear + 1.5 ? 1 : rightClear > leftClear + 1.5 ? -1 : -veh.aiEscapeSteer;
    veh.aiEscapeSteer = side || 1;
    veh.aiDetourDir = side || 1;
    const rearClear = rayClear(Math.PI, 10);
    if (rearClear >= 4.2) {
      veh.aiReverseTimer = veh.type === 'mbt' ? 1.65 : 1.4;
      veh.aiPivotTimer = 0;
    } else {
      veh.aiReverseTimer = 0;
      veh.aiPivotTimer = 1.5;
    }
    veh.aiDetourTimer = 3.5;
    veh.aiStuckTimer = 0;
    veh.aiRepathTimer = Math.min(veh.aiRepathTimer, 1.6);
  }

  /** Last-resort recovery for vehicles trapped in geometry pockets after repeated reverse/detour cycles fail. */
  private recoverVehicleFromTrap(veh: Vehicle, goalX: number, goalZ: number): void {
    const curDist = Math.hypot(goalX - veh.pos.x, goalZ - veh.pos.z);
    const candidates: { x: number; z: number; score: number }[] = [];
    const consider = (x: number, z: number, fromPath: boolean) => {
      if (this.mode?.modeId === 'tdm') {
        const b = this.map.tdmBounds;
        if (x < b.minX + 6 || x > b.maxX - 6 || z < b.minZ + 6 || z > b.maxZ - 6) return;
      }
      const dGoal = Math.hypot(goalX - x, goalZ - z);
      if (dGoal > curDist - 8 && curDist > 30) return;
      const yaw = Math.atan2(-(goalX - x), -(goalZ - z));
      if (!this.vehicleHullFits(x, z, yaw)) return;
      for (const ov of this.vehicles) {
        if (ov !== veh && ov.alive && !ov.isAircraft && Math.hypot(ov.pos.x - x, ov.pos.z - z) < 7.5) return;
      }
      const jump = Math.hypot(x - veh.pos.x, z - veh.pos.z);
      const linked = fromPath || this.vehicleRouteClear(veh.pos.x, veh.pos.z, x, z);
      candidates.push({ x, z, score: dGoal + (linked ? 0 : 45) + jump * 0.15 });
    };

    for (const p of veh.aiPath) consider(p.x, p.z, true);
    const baseAng = Math.atan2(goalX - veh.pos.x, goalZ - veh.pos.z);
    for (const r of [18, 28, 40, 54]) {
      for (const off of [0, -0.35, 0.35, -0.75, 0.75, -1.25, 1.25]) {
        const a = baseAng + off;
        consider(veh.pos.x + Math.sin(a) * r, veh.pos.z + Math.cos(a) * r, false);
      }
    }
    for (const n of this.vehicleNav().nearbyOpenPoints(veh.pos.x, veh.pos.z, 65)) consider(n.x, n.z, true);
    if (candidates.length === 0) return;
    candidates.sort((a, b) => a.score - b.score);
    const pick = candidates[0];
    veh.pos.set(pick.x, this.map.heightAt(pick.x, pick.z), pick.z);
    veh.yaw = Math.atan2(-(goalX - pick.x), -(goalZ - pick.z));
    veh.turretYaw = veh.yaw;
    veh.speed = 0;
    veh.vel3D.set(0, 0, 0);
    veh.aiReverseTimer = 0;
    veh.aiPivotTimer = 0;
    veh.aiDetourTimer = 1.2;
    veh.aiStuckTimer = 0;
    veh.aiStuckTimeNoProgress = 0;
    veh.aiProgressTimer = 0;
    veh.aiProgressAnchorX = veh.pos.x;
    veh.aiProgressAnchorZ = veh.pos.z;
    veh.aiRecoveryCount = 0;
    veh.aiLastRecoveryTime = this.now;
    veh.aiPath = [];
    veh.aiPathIndex = 0;
    veh.aiRepathTimer = 0;
  }

  private updateAIVehicle(veh: Vehicle, dt: number): void {
    const mode = this.mode;
    if (!mode) return;

    if (!veh.driver || veh.driver.isPlayer || !veh.driver.alive || veh.driver.vehicle !== veh) {
      if (veh.driver && (!veh.driver.alive || (!veh.driver.isPlayer && veh.driver.vehicle !== veh))) veh.driver = null;
      return;
    }
    veh.driver.pos.copy(veh.pos);

    // AI gunner always uses the main gun (a player boarding then exiting may leave weaponMode on coax).
    veh.weaponMode = 0;

    if (veh.isAircraft) {
      this.updateAIHelicopter(veh, dt);
      return;
    }
    if (veh.isStatic) {
      this.updateAIAAGunner(veh, dt);
      return;
    }

    const col = this.map.collision;
    const isTDM = mode.modeId === 'tdm';
    veh.aiGoalReevalTimer -= dt;
    veh.aiGoalAge += dt;

    // Pick a genuine frontline/combat objective. Using the mode's objective selector avoids
    // secure friendly rear flags beating active enemy/contested flags. TDM has no flags, so it
    // patrols active combat hotspots inside tdmBounds and advances to a new one on arrival.
    if (isTDM) {
      const distPrev = Math.hypot(veh.aiGoal.x - veh.pos.x, veh.aiGoal.z - veh.pos.z);
      if (!veh.aiGoalKey || veh.aiGoalReevalTimer <= 0 || distPrev < 16) {
        const next = this.pickTDMArmorGoal(veh);
        veh.aiGoalKey = next.key;
        veh.aiGoal.set(next.x, veh.pos.y, next.z);
        veh.aiGoalReevalTimer = 14 + (veh.id % 5);
        veh.aiGoalAge = 0;
        veh.aiGoalCheckTimer = 0;
        veh.aiGoalStartDist = Math.hypot(next.x - veh.pos.x, next.z - veh.pos.z);
        veh.aiNoGoalCycles = 0;
        veh.aiPath = [];
        veh.aiPathIndex = 0;
        veh.aiRepathTimer = 0;
      }
    } else if (!veh.aiGoalKey || veh.aiGoalReevalTimer <= 0) {
      const obj = mode.getBotObjective(veh.driver);
      const ps = mode.points.find((p: any) => p.def.id === obj.pointId);
      const key = obj.pointId || (ps ? ps.def.id : 'front');
      const gy = this.map.heightAt(veh.aiGoal.x, veh.aiGoal.z);
      const slotBlocked = col.isPointInsideSolid(veh.aiGoal.x, gy + 1.1, veh.aiGoal.z);
      if (key !== veh.aiGoalKey || slotBlocked) {
        const slot = this.findVehicleGoalSlot(veh, obj.x, obj.z, ps?.def.radius ?? 18, false);
        veh.aiGoal.set(slot.x, veh.pos.y, slot.z);
        veh.aiGoalAge = 0;
        veh.aiGoalCheckTimer = 0;
        veh.aiGoalStartDist = Math.hypot(slot.x - veh.pos.x, slot.z - veh.pos.z);
        veh.aiNoGoalCycles = 0;
        veh.aiPath = [];
        veh.aiPathIndex = 0;
        veh.aiRepathTimer = 0;
      }
      veh.aiGoalKey = key;
      veh.aiGoalReevalTimer = 2.5;
    }

    const goalX = veh.aiGoal.x, goalZ = veh.aiGoal.z;
    veh.aiGoal.y = veh.pos.y;
    const arriveDist = isTDM ? 15 : 9;
    const distToGoal = Math.hypot(goalX - veh.pos.x, goalZ - veh.pos.z);
    const shouldMove = distToGoal > arriveDist;

    // Ray helpers (angles are relative to hull yaw).
    const rayClear = (angleOffset: number, maxDist = 20): number => {
      const a = veh.yaw + angleOffset;
      const dx = -Math.sin(a), dz = -Math.cos(a);
      const hit = col.raycast(veh.pos.x, veh.pos.y + 1.05, veh.pos.z, dx, 0, dz, maxDist);
      return hit ? hit.dist : maxDist;
    };
    const corridorClear = (angleOffset: number, maxDist = 22): number => Math.min(
      rayClear(angleOffset - 0.13, maxDist), rayClear(angleOffset, maxDist), rayClear(angleOffset + 0.13, maxDist),
    );

    // Route around city blocks with hull-width validation; never append non-fitting infantry-only nodes.
    veh.aiRepathTimer -= dt;
    if (shouldMove && (veh.aiRepathTimer <= 0 || veh.aiPath.length === 0)) {
      let raw: { x: number; z: number }[] = [{ x: goalX, z: goalZ }];
      try {
        const found = this.vehicleNav().findPath(veh.pos.x, veh.pos.z, goalX, goalZ);
        if (found.length > 0) raw = found;
      } catch { /* fall back to direct */ }
      // Keep A* order around corners; only merge adjacent near-duplicate points, never skip across a building.
      const smoothed: { x: number; z: number }[] = [];
      for (const p of raw) {
        const prev = smoothed[smoothed.length - 1];
        if (!prev || Math.hypot(prev.x - p.x, prev.z - p.z) > 3) smoothed.push({ x: p.x, z: p.z });
      }
      const last = smoothed[smoothed.length - 1];
      if (last && Math.hypot(last.x - goalX, last.z - goalZ) > 4 && this.vehicleRouteClear(last.x, last.z, goalX, goalZ)) {
        smoothed.push({ x: goalX, z: goalZ });
      }
      // Drop leading nodes already passed relative to the next segment so a fresh path never U-turns back.
      let startIdx = 0;
      while (startIdx < smoothed.length - 1) {
        const n0 = smoothed[startIdx], n1 = smoothed[startIdx + 1];
        const sx = n1.x - n0.x, sz = n1.z - n0.z;
        const lenSq = sx * sx + sz * sz || 1;
        const along = ((veh.pos.x - n0.x) * sx + (veh.pos.z - n0.z) * sz) / lenSq;
        const d0 = Math.hypot(n0.x - veh.pos.x, n0.z - veh.pos.z);
        if (d0 < 11 || (along > 0.35 && along < 1.5)) startIdx++;
        else break;
      }
      veh.aiPath = smoothed;
      veh.aiPathIndex = startIdx;
      veh.aiRepathTimer = 6.0 + (veh.id % 3) * 0.4;
    }

    // Online lookahead drops waypoints passed along the path direction (even at speed); never orbit behind a node.
    let steerTargetX = goalX, steerTargetZ = goalZ;
    if (shouldMove && veh.aiPath.length > 0) {
      if (veh.aiPathIndex >= veh.aiPath.length) veh.aiPathIndex = veh.aiPath.length - 1;
      let guard = 0;
      while (veh.aiPathIndex < veh.aiPath.length - 1 && guard++ < 4) {
        const cur = veh.aiPath[veh.aiPathIndex];
        const next = veh.aiPath[veh.aiPathIndex + 1];
        const dCur = Math.hypot(cur.x - veh.pos.x, cur.z - veh.pos.z);
        const sx = next.x - cur.x, sz = next.z - cur.z;
        const lenSq = sx * sx + sz * sz || 1;
        const along = ((veh.pos.x - cur.x) * sx + (veh.pos.z - cur.z) * sz) / lenSq;
        const segLen = Math.sqrt(lenSq);
        const lateral = Math.abs((veh.pos.x - cur.x) * sz - (veh.pos.z - cur.z) * sx) / (segLen || 1);
        if (dCur < 12 || (along > 0.45 && lateral < 15) || this.vehicleRouteClear(veh.pos.x, veh.pos.z, next.x, next.z)) veh.aiPathIndex++;
        else break;
      }
      const cur = veh.aiPath[veh.aiPathIndex];
      if (Math.hypot(cur.x - veh.pos.x, cur.z - veh.pos.z) > 3 || veh.aiPathIndex < veh.aiPath.length - 1) {
        steerTargetX = cur.x; steerTargetZ = cur.z;
      }
      if (veh.aiPathIndex < veh.aiPath.length - 1 && Math.hypot(cur.x - veh.pos.x, cur.z - veh.pos.z) < 20) {
        const next = veh.aiPath[veh.aiPathIndex + 1];
        if (this.vehicleRouteClear(veh.pos.x, veh.pos.z, next.x, next.z)) { steerTargetX = next.x; steerTargetZ = next.z; }
      }
    }
    if (shouldMove && distToGoal < 45 && this.vehicleRouteClear(veh.pos.x, veh.pos.z, goalX, goalZ)) {
      steerTargetX = goalX; steerTargetZ = goalZ;
    }

    const effectiveSteerX = Math.hypot(steerTargetX - veh.pos.x, steerTargetZ - veh.pos.z) > 0.5 ? steerTargetX : goalX;
    const effectiveSteerZ = Math.hypot(steerTargetX - veh.pos.x, steerTargetZ - veh.pos.z) > 0.5 ? steerTargetZ : goalZ;
    const steerGoalYaw = Math.atan2(-(effectiveSteerX - veh.pos.x), -(effectiveSteerZ - veh.pos.z));
    const goalDiff = wrapAngle(steerGoalYaw - veh.yaw);

    // Hull-width fan steering around the desired heading, strongly penalizing blocked corridors.
    const offsets = [0, -0.32, 0.32, -0.68, 0.68, -1.1, 1.1, -1.6, 1.6, -2.3, 2.3];
    let bestRel = goalDiff, bestScore = -Infinity, bestClr = 22;
    for (const delta of offsets) {
      const off = goalDiff + delta;
      const clr = Math.min(corridorClear(off, 22), 22);
      // Penalize deviation from the target direction (delta), not deviation from current hull heading —
      // penalizing current-heading deviation makes a moving tank keep driving away from its target.
      const sc = clr * 1.25 - Math.abs(delta) * 10 - (clr < 4.8 ? 32 : 0);
      if (sc > bestScore) { bestScore = sc; bestRel = off; bestClr = clr; }
    }
    const dyaw = wrapAngle(bestRel);
    const absDyaw = Math.abs(dyaw);
    // Tracked steering: neutral/low-speed pivot for large heading errors prevents high-speed orbit around waypoints.
    let steerLeft = clamp(dyaw * 3.2, -1, 1);
    const distToSteerTarget = Math.hypot(steerTargetX - veh.pos.x, steerTargetZ - veh.pos.z);
    let throttle = bestClr < 4.2 ? 0 : absDyaw > 0.5 ? 0 : absDyaw > 0.3 ? 0.25 : 0.88;
    if (throttle > 0 && distToSteerTarget < 18 && !(steerTargetX === goalX && steerTargetZ === goalZ)) {
      throttle = Math.min(throttle, 0.45);
    }

    const leftClear = rayClear(Math.PI / 2, 14);
    const rightClear = rayClear(-Math.PI / 2, 14);
    const frontClear = corridorClear(0, 20);
    if (leftClear < 5.5) steerLeft -= (5.5 - leftClear) * 0.26;
    if (rightClear < 5.5) steerLeft += (5.5 - rightClear) * 0.26;

    // Soft separation from other hulls ahead so armored columns fan around rather than shoving nose-to-tail.
    for (const ov of this.vehicles) {
      if (ov === veh || !ov.alive || ov.isStatic || ov.isAircraft || Math.abs(ov.pos.y - veh.pos.y) > 4) continue;
      const dx = ov.pos.x - veh.pos.x, dz = ov.pos.z - veh.pos.z;
      const od = Math.hypot(dx, dz);
      if (od >= 13 || od < 0.01) continue;
      const toOther = Math.atan2(-dx, -dz);
      const relOther = wrapAngle(toOther - veh.yaw);
      if (Math.abs(relOther) < 1.25) {
        const side = relOther > 0.06 ? -1 : relOther < -0.06 ? 1 : (veh.id < ov.id ? 1 : -1);
        steerLeft += side * (1 - od / 13) * 1.15;
      }
    }
    steerLeft = clamp(steerLeft, -1, 1);

    // Keep TDM armor inside the combat area rather than circling out in the rear/base belt.
    if (isTDM) {
      const b = this.map.tdmBounds;
      const nearEdge = veh.pos.x < b.minX + 14 || veh.pos.x > b.maxX - 14 || veh.pos.z < b.minZ + 14 || veh.pos.z > b.maxZ - 14;
      if (nearEdge) {
        const inwardYaw = Math.atan2(-((b.minX + b.maxX) * 0.5 - veh.pos.x), -((b.minZ + b.maxZ) * 0.5 - veh.pos.z));
        steerLeft = clamp(steerLeft + clamp(wrapAngle(inwardYaw - veh.yaw) * 2, -1, 1) * 0.75, -1, 1);
      }
    }

    // Reach the capture slot and hold to take/defend it; TDM switches targets on arrival instead of parking.
    if (!isTDM && distToGoal < arriveDist + 1.5 && frontClear > 7 && veh.aiDetourTimer <= 0 && veh.aiReverseTimer <= 0 && veh.aiPivotTimer <= 0) {
      throttle = 0;
      steerLeft = 0;
    }

    // Nose/corner blocked with both diagonals obstructed: pivot in place toward open side.
    const sideAheadClear = Math.max(corridorClear(-0.55, 14), corridorClear(0.55, 14));
    if (frontClear < 5.8 && sideAheadClear < 8.2 && veh.aiReverseTimer <= 0 && veh.aiPivotTimer <= 0) {
      throttle = 0;
      steerLeft = leftClear >= rightClear ? 1 : -1;
    }

    if (veh.aiDetourTimer > 0 && veh.aiReverseTimer <= 0 && veh.aiPivotTimer <= 0) {
      veh.aiDetourTimer = Math.max(0, veh.aiDetourTimer - dt);
      const detourRel = wrapAngle(goalDiff + veh.aiDetourDir * 0.85);
      if (corridorClear(detourRel * 0.6, 16) > 7) {
        steerLeft = clamp(steerLeft * 0.35 + clamp(detourRel * 1.5, -1, 1) * 0.65, -1, 1);
        throttle = Math.max(throttle, Math.abs(detourRel) > 1.0 ? 0.28 : 0.78);
      }
    }

    if (veh.aiPivotTimer > 0) {
      veh.aiPivotTimer = Math.max(0, veh.aiPivotTimer - dt);
      throttle = 0;
      steerLeft = veh.aiEscapeSteer;
      if (frontClear > 10 && Math.abs(goalDiff) < 0.55) veh.aiPivotTimer = 0;
    } else if (veh.aiReverseTimer > 0) {
      veh.aiReverseTimer = Math.max(0, veh.aiReverseTimer - dt);
      const rearClear = rayClear(Math.PI, 10);
      if (rearClear < 3.8) {
        veh.aiReverseTimer = 0;
        veh.aiPivotTimer = 1.45;
        throttle = 0;
        steerLeft = veh.aiEscapeSteer;
      } else {
        throttle = -0.85;
        steerLeft = -veh.aiEscapeSteer * 0.7;
      }
    }

    const prevX = veh.pos.x, prevZ = veh.pos.z, prevYaw = veh.yaw;
    if (shouldMove || Math.abs(throttle) > 0 || Math.abs(steerLeft) > 0) {
      veh.integrateDrive(dt, col, throttle, steerLeft);
    } else {
      veh.speed = 0;
      veh.integrateDrive(dt, col, 0, 0);
    }

    // Vehicles drive in from home pads without teleporting; once inside the TDM combat zone, keep them in it.
    if (isTDM) {
      const b = this.map.tdmBounds;
      const inside = veh.pos.x >= b.minX && veh.pos.x <= b.maxX && veh.pos.z >= b.minZ && veh.pos.z <= b.maxZ;
      if (inside) veh.aiEnteredCombatZone = true;
      if (veh.aiEnteredCombatZone) {
        veh.pos.x = clamp(veh.pos.x, b.minX + 4, b.maxX - 4);
        veh.pos.z = clamp(veh.pos.z, b.minZ + 4, b.maxZ - 4);
      }
    }

    const moved = Math.hypot(veh.pos.x - prevX, veh.pos.z - prevZ);
    const yawStep = Math.abs(wrapAngle(veh.yaw - prevYaw));

    if (shouldMove && veh.aiReverseTimer <= 0 && veh.aiPivotTimer <= 0) {
      const expected = Math.abs(throttle) * veh.maxSpeed * dt;
      if ((throttle > 0.3 && (moved < expected * 0.22 || (veh.lastDriveBlocked && Math.abs(veh.speed) < 1.5)))
        || (throttle === 0 && Math.abs(steerLeft) > 0.5 && yawStep < 0.001)) {
        veh.aiStuckTimer += dt;
      } else {
        veh.aiStuckTimer = Math.max(0, veh.aiStuckTimer - dt);
      }
      if (veh.aiStuckTimer >= 0.85 && this.now - veh.aiLastRecoveryTime > 1.7) {
        this.triggerVehicleRecovery(veh, leftClear, rightClear, rayClear);
      }
    } else {
      veh.aiStuckTimer = Math.max(0, veh.aiStuckTimer - dt * 2);
    }

    // Net-progress watchdog catches oscillation / repeated reverse loops that per-frame checks miss.
    if (shouldMove) {
      veh.aiProgressTimer += dt;
      if (veh.aiProgressTimer >= 2.5) {
        const disp = Math.hypot(veh.pos.x - veh.aiProgressAnchorX, veh.pos.z - veh.aiProgressAnchorZ);
        veh.aiProgressTimer = 0;
        veh.aiProgressAnchorX = veh.pos.x;
        veh.aiProgressAnchorZ = veh.pos.z;
        if (disp < 2.5) {
          veh.aiStuckTimeNoProgress += 2.5;
          if (veh.aiStuckTimeNoProgress >= 7.5) {
            this.recoverVehicleFromTrap(veh, goalX, goalZ);
          } else if (this.now - veh.aiLastRecoveryTime > 1.7) {
            this.triggerVehicleRecovery(veh, leftClear, rightClear, rayClear);
          }
        } else {
          veh.aiStuckTimeNoProgress = Math.max(0, veh.aiStuckTimeNoProgress - 2.5);
          veh.aiRecoveryCount = Math.max(0, veh.aiRecoveryCount - 1);
        }
      }
    } else {
      veh.aiProgressTimer = 0;
      veh.aiProgressAnchorX = veh.pos.x;
      veh.aiProgressAnchorZ = veh.pos.z;
      veh.aiStuckTimeNoProgress = 0;
    }

    // Goal-distance watchdog: guarantees a vehicle circling locally still reaches the frontline or is relocated.
    veh.aiGoalCheckTimer += dt;
    if (veh.aiGoalCheckTimer >= 8) {
      const startD = veh.aiGoalStartDist;
      veh.aiGoalCheckTimer = 0;
      veh.aiGoalStartDist = distToGoal;
      if (shouldMove && startD > arriveDist + 15 && distToGoal > startD - 10) {
        veh.aiNoGoalCycles++;
        if (veh.aiNoGoalCycles >= 2) {
          this.recoverVehicleFromTrap(veh, goalX, goalZ);
        } else {
          veh.aiPath = [];
          veh.aiRepathTimer = 0;
          this.triggerVehicleRecovery(veh, leftClear, rightClear, rayClear);
        }
      } else {
        veh.aiNoGoalCycles = 0;
      }
    }

    // Defensive smoke screen when recently damaged below half health, buying time to self-repair / disengage
    if (veh.hp < veh.maxHp * 0.35 && this.now - veh.lastDamageTime < 3) {
      this.deployVehicleSmoke(veh, false);
    }

    // Self-propelled AA handles its own anti-air/ground targeting and firing
    if (veh.type === 'aa') {
      this.updateAIAAGunner(veh, dt);
      return;
    }

    // Turret targeting: find enemy vehicles first, else enemy infantry within LOS
    let targetVeh: Vehicle | null = null;
    let targetSoldier: Soldier | null = null;
    const turretEyeY = veh.pos.y + 3.2;
    let bestVehD = 320;
    for (const ev of this.vehicles) {
      if (!ev.alive || ev.isAircraft || ev.team === veh.team) continue;
      const rawD = Math.hypot(ev.pos.x - veh.pos.x, ev.pos.z - veh.pos.z);
      // Same spawn/base anti-spawncamp protection for AI vehicle gunners as for infantry AT launchers
      if (this.isBotVehicleTargetProtected(ev, veh.driver ?? this.player, rawD)) continue;
      const d = rawD * (ev.isStatic ? 1.7 : 1);
      if (d < bestVehD && !this.fx.isSmokeBlockingLOS(veh.pos.x, turretEyeY, veh.pos.z, ev.pos.x, ev.pos.y + 1.6, ev.pos.z)
        && this.map.collision.hasLineOfSight(veh.pos.x, turretEyeY, veh.pos.z, ev.pos.x, ev.pos.y + 1.6, ev.pos.z)) {
        bestVehD = d; targetVeh = ev;
      }
    }
    // Limit simultaneous AI ground gunners on a single player-driven vehicle to at most 2 (anti-crossfire fairness)
    if (targetVeh && (targetVeh.playerControlled || targetVeh.driver?.isPlayer) && veh.aiTargetVehId !== targetVeh.id) {
      let gunners = 0;
      for (const ov of this.vehicles) {
        if (ov === veh || !ov.alive || ov.playerControlled || ov.isAircraft) continue;
        if (ov.aiTargetVehId === targetVeh.id) gunners++;
      }
      if (gunners >= 2) targetVeh = null;
    }
    veh.aiTargetVehId = targetVeh ? targetVeh.id : -1;
    let bestSD = 185;
    if (!targetVeh) {
      for (const s of this.soldiers) {
        if (!s.alive || s.vehicle || s.team === veh.team) continue;
        const d = Math.hypot(s.pos.x - veh.pos.x, s.pos.z - veh.pos.z);
        if (d < bestSD && !this.fx.isSmokeBlockingLOS(veh.pos.x, turretEyeY, veh.pos.z, s.pos.x, s.pos.y + 1.2, s.pos.z)
          && this.map.collision.hasLineOfSight(veh.pos.x, turretEyeY, veh.pos.z, s.pos.x, s.pos.y + 1.2, s.pos.z)) {
          bestSD = d; targetSoldier = s;
        }
      }
    }

    if (targetVeh || targetSoldier) {
      const tx = targetVeh ? targetVeh.pos.x : targetSoldier!.pos.x;
      const ty = targetVeh ? targetVeh.pos.y + 1.5 : targetSoldier!.pos.y + 1.1;
      const tz = targetVeh ? targetVeh.pos.z : targetSoldier!.pos.z;
      const dx = tx - veh.pos.x, dz = tz - veh.pos.z;
      const horizD = Math.hypot(dx, dz);
      const desiredTurretYaw = Math.atan2(-dx, -dz);
      const kind: ProjectileKind = veh.type === 'mbt' ? (targetVeh ? 'shell_ap' : 'shell_he') : 'ifv30';
      const spd = veh.type === 'mbt' ? (kind === 'shell_ap' ? 320 : 220) : 330;
      const gravity = kind === 'shell_ap' ? 3 : kind === 'shell_he' ? 6 : 7.5;
      const flightT = Math.max(0.05, horizD / spd);
      const dropComp = 0.5 * gravity * flightT * flightT;
      const barrelPivotY = veh.pos.y + 2.35;
      const desiredPitch = Math.atan2(ty + dropComp - barrelPivotY, horizD);
      veh.turretYaw = wrapAngle(veh.turretYaw + clamp(wrapAngle(desiredTurretYaw - veh.turretYaw), -2.4 * dt, 2.4 * dt));
      veh.turretPitch = lerp(veh.turretPitch, clamp(desiredPitch, -0.2, 0.38), clamp(dt * 6, 0, 1));

      // Sync mesh before reading muzzle so barrel position matches the current turret angle (not last frame's).
      this.syncVehicleAimTransforms(veh);
      const muzzle = veh.getMuzzleWorldPos(new THREE.Vector3());
      const aimPoint = new THREE.Vector3(tx, ty + dropComp, tz);
      if (targetVeh) {
        aimPoint.x += (targetVeh.vel3D?.x ?? -Math.sin(targetVeh.yaw) * targetVeh.speed) * flightT * 0.65;
        aimPoint.z += (targetVeh.vel3D?.z ?? -Math.cos(targetVeh.yaw) * targetVeh.speed) * flightT * 0.65;
      } else if (targetSoldier) {
        aimPoint.x += targetSoldier.vel.x * flightT * 0.5;
        aimPoint.z += targetSoldier.vel.z * flightT * 0.5;
      }

      // Converge fire from the actual muzzle position toward the target (no barrel-length parallax offset).
      const vsPlayerVeh = !!(targetVeh && (targetVeh.playerControlled || targetVeh.driver?.isPlayer));
      const shootDir = aimPoint.clone().sub(muzzle).normalize();
      const spreadXZ = vsPlayerVeh ? 0.052 : 0.014;
      shootDir.x += (Math.random() - 0.5) * spreadXZ;
      shootDir.z += (Math.random() - 0.5) * spreadXZ;
      shootDir.y += (Math.random() - 0.5) * (vsPlayerVeh ? 0.028 : 0.01);
      shootDir.normalize();

      const aimYaw = Math.atan2(-shootDir.x, -shootDir.z);
      const barrelDirNow = veh.turretForwardDir(new THREE.Vector3());
      const angleErr = barrelDirNow.angleTo(shootDir);
      // Sustained-fire burst discipline against player-driven armor: IFVs fire 8-round bursts then pause,
      // rather than hosing nonstop at pinpoint accuracy.
      if (vsPlayerVeh && veh.aiBurstPause > 0) return;
      if (Math.abs(wrapAngle(aimYaw - veh.turretYaw)) < 0.09 && angleErr < 0.075 && veh.aiFireCooldown <= 0) {
        // Prevent barrel-through-wall shots: if wall intersects barrel, pull spawn back in front of obstruction (or skip if blocked).
        const turretOrigin = veh.getTurretWorldPos(new THREE.Vector3());
        const toMuzzle = muzzle.clone().sub(turretOrigin);
        const muzzleLen = toMuzzle.length() || 1;
        const barrelDir = toMuzzle.divideScalar(muzzleLen);
        const barrelHit = col.raycast(turretOrigin.x, turretOrigin.y, turretOrigin.z, barrelDir.x, barrelDir.y, barrelDir.z, muzzleLen + 0.5);
        let spawnPos = muzzle;
        let clearToFire = true;
        if (barrelHit && barrelHit.dist < muzzleLen) {
          const safeD = barrelHit.dist - 0.45;
          if (safeD > 1.8) spawnPos = turretOrigin.clone().addScaledVector(barrelDir, safeD);
          else clearToFire = false;
        }
        if (clearToFire && col.hasLineOfSight(spawnPos.x, spawnPos.y, spawnPos.z, tx, ty, tz)) {
          const shooterBot = veh.driver;
          const attackerId = shooterBot ? shooterBot.id : -1;
          const attackerName = shooterBot ? shooterBot.name : 'AI 装甲兵';
          if (veh.consumeMainShot()) {
            if (veh.type === 'mbt') {
              this.projectiles.spawn(kind, spawnPos.x, spawnPos.y, spawnPos.z, shootDir.x * spd, shootDir.y * spd, shootDir.z * spd, veh.team, attackerId, attackerName, 0.6);
              audio.playCannonFire(spawnPos, false);
              this.fx.muzzleFlash(spawnPos, shootDir, true);
              veh.flashMuzzle();
              veh.aiFireCooldown = 0.9;
              this.botBrain.reportVehicleThreat(veh, this.now);
            } else {
              this.projectiles.spawn('ifv30', spawnPos.x, spawnPos.y, spawnPos.z, shootDir.x * spd, shootDir.y * spd, shootDir.z * spd, veh.team, attackerId, attackerName, 0.6);
              audio.playGunshot('LMG', false, spawnPos, false);
              if (vsPlayerVeh) {
                if (veh.aiBurstLeft <= 0) veh.aiBurstLeft = 8;
                veh.aiBurstLeft--;
                veh.aiFireCooldown = 0.11;
                if (veh.aiBurstLeft <= 0) { veh.aiBurstPause = 2.4; veh.aiBurstLeft = 0; }
              } else {
                veh.aiFireCooldown = 0.05;
              }
              this.botBrain.reportVehicleThreat(veh, this.now);
            }
          }
        }
      }
    } else {
      // Idle turret scan gently
      veh.turretYaw = wrapAngle(veh.turretYaw + Math.sin(this.now * 0.3 + veh.id) * 0.15 * dt);
      veh.turretPitch = lerp(veh.turretPitch, 0.02, dt);
    }
  }

  /** Vehicle ramming & collision damage: run-over damage to infantry and kinetic impact damage between hulls. */
  private updateVehicleRamming(dt: number): void {
    void dt;
    // 1) Vehicle -> infantry run-over
    for (const v of this.vehicles) {
      if (!v.alive || v.isStatic) continue;
      const spd = v.isAircraft ? Math.hypot(v.velAir.x, v.velAir.z) : Math.abs(v.speed);
      if (spd < 2.2) continue;
      const gy = this.map.heightAt(v.pos.x, v.pos.z);
      if (v.isAircraft && v.pos.y - gy > 3.4) continue;
      for (const s of this.soldiers) {
        if (!s.alive || s.vehicle || s === v.driver || s.team === v.team) continue;
        const dx = s.pos.x - v.pos.x, dz = s.pos.z - v.pos.z;
        const distSq = dx * dx + dz * dz;
        if (distSq > 3.1 * 3.1 || Math.abs(s.pos.y - v.pos.y) > 2.5) continue;
        const lastHit = this.ramHitTimes.get(s) ?? -10;
        if (this.now - lastHit < 0.45) continue;
        this.ramHitTimes.set(s, this.now);
        const dmg = Math.min(240, spd * 22);
        this.damageSoldier(s, dmg, v.driver && v.driver.team !== s.team ? v.driver : null, '载具撞击碾压', false, Math.sqrt(distSq), 'body');
        const d = Math.sqrt(distSq) || 1;
        s.pos.x += (dx / d) * 1.4;
        s.pos.z += (dz / d) * 1.4;
        this.fx.impactSparks(s.pos.x, s.pos.y + 0.6, s.pos.z, 0, 1, 0, 'dirt');
        if (v.playerControlled || s.isPlayer) {
          this.shakeIntensity = Math.max(this.shakeIntensity, 0.35);
          audio.playArmorHit(s.pos);
        }
      }
    }

    // 2) Hull-on-hull collision separation + kinetic ram damage
    for (let i = 0; i < this.vehicles.length; i++) {
      const a = this.vehicles[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < this.vehicles.length; j++) {
        const b = this.vehicles[j];
        if (!b.alive) continue;
        if (Math.abs(a.pos.y - b.pos.y) > 3.6) continue;
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const dist = Math.hypot(dx, dz);
        const minD = a.isStatic || b.isStatic ? 5.2 : 6.4;
        if (dist >= minD || dist < 1e-4) continue;
        const nx = dx / dist, nz = dz / dist;
        // Positional separation so hulls don't overlap pass-through, then push back out of static walls.
        const pushA = a.isStatic ? 0 : b.isStatic ? minD - dist : (minD - dist) * 0.5;
        const pushB = b.isStatic ? 0 : a.isStatic ? minD - dist : (minD - dist) * 0.5;
        a.pos.x -= nx * pushA; a.pos.z -= nz * pushA;
        b.pos.x += nx * pushB; b.pos.z += nz * pushB;
        this.resolveVehicleStaticPenetration(a);
        this.resolveVehicleStaticPenetration(b);

        const avx = a.vel3D?.x ?? 0, avz = a.vel3D?.z ?? 0, avy = a.vel3D?.y ?? 0;
        const bvx = b.vel3D?.x ?? 0, bvz = b.vel3D?.z ?? 0, bvy = b.vel3D?.y ?? 0;
        const relSpeed = Math.hypot(avx - bvx, avz - bvz, avy - bvy);
        if (relSpeed < 3.5 || a.aiRamCooldown > 0 || b.aiRamCooldown > 0) continue;
        a.aiRamCooldown = 0.7; b.aiRamCooldown = 0.7;
        const massOf = (t: Vehicle['type']) => t === 'mbt' ? 1.35 : t === 'ifv' ? 1.1 : t === 'heli' ? 0.9 : 1.0;
        const baseDmg = relSpeed * 17;
        a.speed *= -0.3; b.speed *= -0.3;
        a.velAir.x *= -0.3; a.velAir.z *= -0.3; b.velAir.x *= -0.3; b.velAir.z *= -0.3;
        const mid = a.pos.clone().lerp(b.pos, 0.5).add(new THREE.Vector3(0, 1.3, 0));
        this.fx.impactSparks(mid.x, mid.y, mid.z, 0, 1, 0, 'metal');
        audio.playArmorHit(mid);
        if (a.playerControlled || b.playerControlled) this.shakeIntensity = Math.max(this.shakeIntensity, 0.5);
        // Cross-team ram deals kinetic damage scaled by relative mass (friendly bumps just separate)
        if (a.team !== b.team) {
          this.damageVehicle(a, baseDmg * (massOf(b.type) / massOf(a.type)), b.driver && b.driver.team !== a.team ? b.driver : null, '载具撞击', mid, true);
          this.damageVehicle(b, baseDmg * (massOf(a.type) / massOf(b.type)), a.driver && a.driver.team !== b.team ? a.driver : null, '载具撞击', mid, true);
        }
      }
    }
  
    // Keep AI-driven TDM ground vehicles inside combat bounds after pairwise hull separation pushes.
    if (this.mode?.modeId === 'tdm') {
      const b = this.map.tdmBounds;
      for (const v of this.vehicles) {
        if (!v.alive || v.isAircraft || v.isStatic || v.playerControlled || !v.aiEnteredCombatZone) continue;
        v.pos.x = clamp(v.pos.x, b.minX + 4, b.maxX - 4);
        v.pos.z = clamp(v.pos.z, b.minZ + 4, b.maxZ - 4);
      }
    }
}

  private updateMenuPreview(dt: number): void {
    // Run world simulation continuously without mode end stopping match
    this.now += dt;
    this.weather.update(dt, this.camera.position);
    this.fx.update(dt, this.camera);
    for (const b of this.bots) {
      b.tickTimers(dt, this.now);
      if (!b.alive && b.respawnCooldown <= 0) this.spawnBotAtModeSpawn(b);
    }
    this.botBrain.update(dt, this, this.bots, this.frameIndex);
    for (const b of this.bots) {
      if (b.vehicle) { b.pos.copy(b.vehicle.pos); if (b.mesh) b.mesh.root.visible = false; continue; }
      b.updateMeshTransform(dt, this.now);
    }
    this.updateVehicles(dt);
    this.projectiles.update(dt, this.map.collision, this.vehicles, this.soldiers);
    if (this.mode) {
      this.mode.ctx.now = this.now;
      // Keep tickets high in preview
      if (!this.mode.ticketsAreKills) {
        this.mode.teamTickets[0] = Math.max(this.mode.teamTickets[0], 600);
        this.mode.teamTickets[1] = Math.max(this.mode.teamTickets[1], 600);
      }
      this.mode.update(dt);
    }
    for (let i = 0; i < this.flags.length; i++) {
      const fv = this.flags[i];
      const ps = this.mode?.points[i];
      if (ps) updateFlagVisual(fv, ps.owner, ps.contested, ps.capAmount / 100, this.now, this.playerTeam);
    }

    // Cinematic orbiting flyover camera over the battlefield center
    this.menuCamAngle += dt * 0.045;
    const r = 175;
    const cx = Math.cos(this.menuCamAngle) * r;
    const cz = Math.sin(this.menuCamAngle) * r * 0.85 - 10;
    const cy = 62 + Math.sin(this.menuCamAngle * 1.7) * 18;
    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(Math.sin(this.menuCamAngle * 0.7) * 45, 8, Math.cos(this.menuCamAngle * 0.6) * 35 - 15);
    this.camera.fov = 58;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    audio.updateListener(this.camera.position, new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion));
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.vm.resize(aspect);
  }

  dispose(): void {
    audio.setEngineLoop(false);
    this.vm.dispose();
    for (const v of this.vehicles) v.dispose();
    for (const s of this.soldiers) {
      if (s.mesh) s.mesh.dispose();
    }
    // Dispose dynamically generated flag letter sprite textures
    for (const fv of this.flags) {
      const map = fv.sprite.material.map;
      if (map) map.dispose();
    }
    if (this.targets) this.targets.dispose();
    this.projectiles.dispose();
    this.ammoSupply.dispose();
    this.forts.clear();
    this.forts.group.removeFromParent();
    this.map.dispose();
    this.map.group.removeFromParent();
    this.fx.dispose();
    this.weather.dispose();
    if (this.playerFlashlight) {
      (this.playerFlashlight as unknown as { dispose?: () => void }).dispose?.();
      this.playerFlashlight.removeFromParent();
    }
    this.playerFlashTarget?.removeFromParent();
    // Remove scene children (camera, lights, sky, etc.)
    this.scene.clear();
  }
}
