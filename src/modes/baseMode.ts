import type { PointDef } from '../world/maps';
import type { TeamId, ModeId } from '../config/balance';
import { FACTIONS } from '../config/balance';
import type { Soldier } from '../entities/soldier';

export interface CapturePointState {
  def: PointDef;
  index: number;
  owner: number; // -1 neutral, 0, 1
  capAmount: number; // 0..100: 100 when owned by owner; dropping toward 0 when neutralized
  capTeam: number; // team currently progressing capture
  contested: boolean;
  locked: boolean;
  count0: number;
  count1: number;
  sectorIndex: number;
  alertCooldown: number;
}

export interface SpawnOption {
  id: string;
  label: string;
  sublabel: string;
  type: 'base' | 'point' | 'squad';
  x: number;
  z: number;
  pointIndex?: number;
  soldierId?: number;
  safe: boolean;
}

export interface ModeContext {
  map: any;
  soldiers: Soldier[];
  player: Soldier;
  playerTeam: TeamId;
  now: number;
  radioMessage: (text: string, friendly?: boolean, priority?: boolean) => void;
  onPointCapturedEvent: (ps: CapturePointState, prevOwner: number, capturers: Soldier[]) => void;
  onPointNeutralizedEvent: (ps: CapturePointState) => void;
  onModeEnded: (winner: number, reason: string) => void;
  onSectorChanged?: (newSectorIndex: number) => void;
  isPositionClear?: (x: number, y: number, z: number) => boolean;
}

export abstract class GameMode {
  modeId: ModeId;
  ctx: ModeContext;
  points: CapturePointState[] = [];
  teamTickets: [number, number] = [800, 800];
  ticketsAreKills = false;
  timeLimit: number;
  timeRemaining: number;
  over = false;
  winner: number = -1;
  endReason = '';
  overtime = false;

  protected captureAcc = new Map<number, number>();

  constructor(modeId: ModeId, ctx: ModeContext, timeLimit: number) {
    this.modeId = modeId;
    this.ctx = ctx;
    this.timeLimit = timeLimit;
    this.timeRemaining = timeLimit;
  }

  protected initPoints(defs: PointDef[], ownerInit: number, lockedInit: boolean, sectorOf: (d: PointDef, i: number) => number): void {
    this.points = defs.map((d, i) => ({
      def: d,
      index: i,
      owner: ownerInit,
      capAmount: ownerInit === -1 ? 0 : 100,
      capTeam: ownerInit === -1 ? 0 : ownerInit,
      contested: false,
      locked: lockedInit,
      count0: 0,
      count1: 0,
      sectorIndex: sectorOf(d, i),
      alertCooldown: 0,
    }));
  }

  getModeDisplayGoal(): string {
    return '';
  }

  onKill(killer: Soldier | null, victim: Soldier, weaponName: string): void {
    // Default: victim's team loses 1 ticket
    if (victim.team === 0 || victim.team === 1) {
      this.teamTickets[victim.team] = Math.max(0, this.teamTickets[victim.team] - 1);
    }
    void killer; void weaponName;
  }

  update(dt: number): void {
    if (this.over) return;

    // Timer with Breakthrough overtime override via checkOvertimeActive()
    if (this.timeRemaining > 0) {
      this.timeRemaining -= dt;
      if (this.timeRemaining <= 0) {
        this.timeRemaining = 0;
        if (this.checkOvertimeActive()) {
          this.overtime = true;
        } else {
          this.handleTimerExpired();
          if (this.over) return;
        }
      }
    } else if (this.overtime && !this.checkOvertimeActive()) {
      // Overtime ended because capture was interrupted/secured
      this.handleTimerExpired();
      if (this.over) return;
    }

    this.updateCapture(dt);
    this.tickRules(dt);
    this.checkWinConditions();
  }

  protected updateCapture(dt: number): void {
    const teamCounts: [number, number] = [0, 0];
    for (const ps of this.points) {
      if (ps.alertCooldown > 0) ps.alertCooldown -= dt;
      if (ps.locked) {
        ps.contested = false;
        ps.count0 = 0; ps.count1 = 0;
        continue;
      }
      teamCounts[0] = 0; teamCounts[1] = 0;
      const rSq = ps.def.radius * ps.def.radius;
      for (const s of this.ctx.soldiers) {
        if (!s.alive) continue;
        const dx = s.pos.x - ps.def.x, dz = s.pos.z - ps.def.z;
        if (dx * dx + dz * dz <= rSq) {
          teamCounts[s.team]++;
        }
      }
      ps.count0 = teamCounts[0];
      ps.count1 = teamCounts[1];
      ps.contested = teamCounts[0] > 0 && teamCounts[1] > 0;

      // Contested points freeze capture progress (standard Conquest/Breakthrough hold rule)
      if (ps.contested) {
        this.notifyPointUnderAttack(ps);
        continue;
      }

      const t = teamCounts[0] > teamCounts[1] ? 0 : teamCounts[1] > teamCounts[0] ? 1 : -1;
      if (t === -1) continue;

      const n = teamCounts[t];
      const baseRate = 100 / 12; // solo ~12s on neutral point
      const rate = baseRate * Math.min(2.6, 1 + (n - 1) * 0.28);

      const prevOwner = ps.owner;
      if (ps.owner !== -1 && ps.owner !== t) {
        // Stage 1: neutralize enemy point (lower capAmount from 100 -> 0)
        ps.capTeam = t;
        ps.capAmount -= rate * dt;
        this.notifyPointUnderAttack(ps);
        if (ps.capAmount <= 0) {
          ps.capAmount = 0;
          ps.owner = -1;
          this.ctx.onPointNeutralizedEvent(ps);
        }
      } else if (ps.owner === -1) {
        // Stage 2: capture neutral point 0 -> 100
        if (ps.capTeam !== t && ps.capAmount > 0) {
          // Clear opposing team's progress first
          ps.capAmount -= rate * dt;
          if (ps.capAmount <= 0) { ps.capAmount = 0; ps.capTeam = t; }
        } else {
          ps.capTeam = t;
          ps.capAmount += rate * dt;
          if (ps.capAmount >= 100) {
            ps.capAmount = 100;
            ps.owner = t;
            const capturers = this.soldiersInside(ps);
            this.ctx.onPointCapturedEvent(ps, prevOwner, capturers);
          }
        }
      } else {
        // Owner present securing point back to 100
        ps.capTeam = t;
        ps.capAmount = Math.min(100, ps.capAmount + rate * 2.2 * dt);
      }
    }
    void teamCounts;
  }

  private soldiersInside(ps: CapturePointState): Soldier[] {
    const out: Soldier[] = [];
    const rSq = ps.def.radius * ps.def.radius;
    for (const s of this.ctx.soldiers) {
      if (!s.alive || s.team !== ps.capTeam) continue;
      const dx = s.pos.x - ps.def.x, dz = s.pos.z - ps.def.z;
      if (dx * dx + dz * dz <= rSq) out.push(s);
    }
    return out;
  }

  private notifyPointUnderAttack(ps: CapturePointState): void {
    if (ps.alertCooldown > 0 || ps.owner === -1) return;
    const team = ps.owner;
    // Only alert once every 18s per point
    ps.alertCooldown = 18;
    const label = ps.def.label;
    if (team === this.ctx.playerTeam) {
      this.ctx.radioMessage(`${label} 据点遭到敌军攻击！速去增援！`, false, true);
    } else {
      this.ctx.radioMessage(`我方正在进攻 ${label} 据点`, true, false);
    }
  }

  protected checkOvertimeActive(): boolean {
    return false;
  }

  protected handleTimerExpired(): void {
    // Default winner by tickets
    const t0 = this.teamTickets[0], t1 = this.teamTickets[1];
    this.finish(t0 > t1 ? 0 : t1 > t0 ? 1 : -1, '时间耗尽，按兵力票判定胜负');
  }

  protected tickRules(_dt: number): void { /* subclasses */ }
  protected checkWinConditions(): void {
    if (this.teamTickets[0] <= 0) this.finish(1, `${FACTIONS[1].name}兵力耗尽，战斗胜利`);
    else if (this.teamTickets[1] <= 0) this.finish(0, `${FACTIONS[0].name}兵力耗尽，战斗胜利`);
  }

  protected finish(winner: number, reason: string): void {
    if (this.over) return;
    this.over = true;
    this.winner = winner;
    this.endReason = reason;
    this.ctx.onModeEnded(winner, reason);
  }

  // AI objective: {x, z, pointId}
  abstract getBotObjective(bot: Soldier): { x: number; z: number; pointId: string };

  abstract getSpawnOptions(): SpawnOption[];

  getSpawnPosition(optionId?: string): { x: number; y: number; z: number; yaw: number } {
    const opts = this.getSpawnOptions();
    let opt = optionId ? opts.find((o) => o.id === optionId) : undefined;
    if (!opt) opt = opts[0];

    const map = this.ctx.map;
    const myTeam = this.ctx.playerTeam;
    // Bot spawning uses team-specific base: override via getBotSpawnPosition
    return this.resolveSpawnCoord(opt, myTeam);
  }

  protected resolveSpawnCoord(opt: SpawnOption | undefined, team: TeamId): { x: number; y: number; z: number; yaw: number } {
    const map = this.ctx.map;
    let baseX = map.bases[team].x, baseZ = map.bases[team].z, spread = 18;
    let goalX = 0, goalZ = 0;

    if (opt) {
      if (opt.type === 'point' && opt.pointIndex !== undefined) {
        const ps = this.points[opt.pointIndex];
        if (ps) { baseX = ps.def.x; baseZ = ps.def.z; spread = ps.def.radius * 0.7; }
      } else if (opt.type === 'squad' && opt.soldierId !== undefined) {
        const s = this.ctx.soldiers.find((it) => it.id === opt.soldierId && it.alive);
        if (s) { baseX = s.pos.x; baseZ = s.pos.z; spread = 7; }
      } else {
        baseX = opt.x; baseZ = opt.z; spread = 16;
      }
    }
    // Find forward look target
    const targets = this.points.filter((p) => !p.locked);
    if (targets.length > 0) {
      let best = targets[0];
      let bd = Infinity;
      for (const t of targets) {
        const d = (t.def.x - baseX) ** 2 + (t.def.z - baseZ) ** 2;
        if (d < bd) { bd = d; best = t; }
      }
      goalX = best.def.x; goalZ = best.def.z;
    }

    for (let tries = 0; tries < 18; tries++) {
      const r = Math.sqrt(Math.random()) * spread;
      const a = Math.random() * Math.PI * 2;
      const x = baseX + Math.cos(a) * r;
      const z = baseZ + Math.sin(a) * r;
      const y = map.heightAt(x, z);
      const clear = this.ctx.isPositionClear ? this.ctx.isPositionClear(x, y, z) : !map.collision.isPointInsideSolid(x, y + 1, z);
      if (clear) {
        const yaw = Math.atan2(-(goalX - x), -(goalZ - z));
        return { x, y, z, yaw };
      }
    }
    const y = map.heightAt(baseX, baseZ);
    return { x: baseX, y, z: baseZ, yaw: 0 };
  }

  getBotSpawnPosition(team: TeamId, _initial = false): { x: number; y: number; z: number; yaw: number } {
    const myTeam = this.ctx.playerTeam;
    this.ctx.playerTeam = team;
    try {
      // Choose random valid spawn option for bots (prefer points near objective)
      const opts = this.getSpawnOptions().filter((o) => o.safe !== false);
      let opt: SpawnOption | undefined;
      if (opts.length > 0) {
        // Weight: mostly point spawns or base, not squad (avoid clumping)
        const nonSquad = opts.filter((o) => o.type !== 'squad');
        const pool = nonSquad.length > 0 ? nonSquad : opts;
        opt = pool[Math.floor(Math.random() * pool.length)];
      }
      return this.resolveSpawnCoord(opt, team);
    } finally {
      this.ctx.playerTeam = myTeam;
    }
  }

  protected baseSpawnOptions(team: TeamId): SpawnOption[] {
    const map = this.ctx.map;
    const b = map.bases[team];
    return [{ id: `base_${team}`, label: '主基地', sublabel: b.name, type: 'base', x: b.x, z: b.z, safe: true }];
  }

  protected squadSpawnOptions(team: TeamId): SpawnOption[] {
    const out: SpawnOption[] = [];
    for (const s of this.ctx.soldiers) {
      if (!s.alive || s.isPlayer || s.team !== team || s.vehicle) continue;
      // Skip teammates in immediate enemy proximity so squad spawns stay safe
      let hot = false;
      for (const other of this.ctx.soldiers) {
        if (!other.alive || other.team === team) continue;
        if (Math.hypot(other.pos.x - s.pos.x, other.pos.z - s.pos.z) < 22) { hot = true; break; }
      }
      if (hot) continue;
      out.push({
        id: `squad_${s.id}`, label: `队友 · ${s.name}`, sublabel: `附近安全位置`,
        type: 'squad', x: s.pos.x, z: s.pos.z, soldierId: s.id, safe: true,
      });
      if (out.length >= 3) break;
    }
    return out;
  }
}
