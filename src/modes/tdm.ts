import { GameMode } from './baseMode';
import type { ModeContext, SpawnOption } from './baseMode';
import type { TeamId } from '../config/balance';
import type { Soldier } from '../entities/soldier';
import { getSquadMembership } from '../ai/squad';

export class TDMMode extends GameMode {
  teamKills: [number, number] = [0, 0];
  targetKills = 100;
  private hotspots: { x: number; z: number }[] = [];
  private squadGoals = new Map<string, { x: number; z: number; pointId: string; hotspotIndex: number; until: number }>();

  constructor(ctx: ModeContext) {
    super('tdm', ctx, 12 * 60);
    this.ticketsAreKills = true;
    this.points = []; // no capture points in TDM
    const map = ctx.map;
    const b = map.tdmBounds;
    const cx = (b.minX + b.maxX) * 0.5, cz = (b.minZ + b.maxZ) * 0.5;
    this.hotspots = [
      { x: cx, z: cz },
      { x: b.minX + 40, z: b.minZ + 45 }, { x: b.maxX - 40, z: b.minZ + 45 },
      { x: b.minX + 45, z: b.maxZ - 45 }, { x: b.maxX - 45, z: b.maxZ - 45 },
      { x: cx - 60, z: cz + 20 }, { x: cx + 65, z: cz - 20 },
    ].map((h) => this.clampInside(h.x, h.z, 16));
    ctx.radioMessage('全面冲突开始！在高密度交战区内歼灭敌军，率先达成 100 次击杀！', true, true);
  }

  private clampInside(x: number, z: number, inset = 6): { x: number; z: number } {
    const b = this.ctx.map.tdmBounds;
    const mx = Math.min(inset, (b.maxX - b.minX) * 0.2);
    const mz = Math.min(inset, (b.maxZ - b.minZ) * 0.2);
    return {
      x: Math.max(b.minX + mx, Math.min(b.maxX - mx, x)),
      z: Math.max(b.minZ + mz, Math.min(b.maxZ - mz, z)),
    };
  }

  private isInsideCombatZone(x: number, z: number, inset = 0): boolean {
    const b = this.ctx.map.tdmBounds;
    return x >= b.minX + inset && x <= b.maxX - inset && z >= b.minZ + inset && z <= b.maxZ - inset;
  }

  private isSpawnClear(x: number, z: number): boolean {
    const map = this.ctx.map;
    const y = map.heightAt(x, z);
    if (map.collision.isPointInsideSolid(x, y + 0.9, z) || map.collision.isPointInsideSolid(x, y + 1.8, z)) return false;
    return this.ctx.isPositionClear ? this.ctx.isPositionClear(x, y, z) : true;
  }

  private hasEnemyNear(x: number, z: number, team: TeamId, radius: number): boolean {
    const rSq = radius * radius;
    for (const s of this.ctx.soldiers) {
      if (!s.alive || s.team === team) continue;
      if ((s.pos.x - x) ** 2 + (s.pos.z - z) ** 2 < rSq) return true;
    }
    return false;
  }

  override getModeDisplayGoal(): string {
    return `全面冲突 · 目标击杀 ${this.targetKills}`;
  }

  override onKill(killer: Soldier | null, victim: Soldier, weaponName: string): void {
    if (killer && killer.team !== victim.team) {
      this.teamKills[killer.team]++;
      this.teamTickets[0] = this.teamKills[0];
      this.teamTickets[1] = this.teamKills[1];
    }
  }

  protected override handleTimerExpired(): void {
    const k0 = this.teamKills[0], k1 = this.teamKills[1];
    this.finish(k0 > k1 ? 0 : k1 > k0 ? 1 : -1, '12 分钟战斗结束，按团队击杀数判定胜负');
  }

  protected override checkWinConditions(): void {
    if (this.teamKills[0] >= this.targetKills) {
      this.finish(0, `团队击杀率先达到 ${this.targetKills} 次，战斗胜利！`);
    } else if (this.teamKills[1] >= this.targetKills) {
      this.finish(1, `团队击杀率先达到 ${this.targetKills} 次，战斗胜利！`);
    }
  }

  override getBotObjective(bot: Soldier): { x: number; z: number; pointId: string } {
    const now = this.ctx.now;
    const squad = getSquadMembership(bot, this.ctx.soldiers);
    const leader = this.ctx.soldiers.find((s) => s.id === squad.leaderId && s.alive && s.team === bot.team);
    const refPos = leader ? leader.pos : bot.pos;
    const existing = this.squadGoals.get(squad.key);
    if (existing && now < existing.until && Math.hypot(existing.x - refPos.x, existing.z - refPos.z) > 15) {
      return { x: existing.x, z: existing.z, pointId: existing.pointId };
    }

    const committed = new Map<number, number>();
    for (const [key, goal] of this.squadGoals) {
      if (key === squad.key) continue;
      if (now < goal.until) committed.set(goal.hotspotIndex, (committed.get(goal.hotspotIndex) ?? 0) + 1);
    }

    let bestIndex = 0;
    let bestScore = Infinity;
    for (let i = 0; i < this.hotspots.length; i++) {
      const h = this.hotspots[i];
      const d = Math.hypot(h.x - refPos.x, h.z - refPos.z);
      const hash = Math.abs(Math.sin((squad.group + bot.team * 23) * 41.17 + i * 19.31 + Math.floor(now / 30)) * 43758.5453) % 1;
      const score = d * 0.45 + (committed.get(i) ?? 0) * 58 + hash * 70;
      if (score < bestScore) { bestScore = score; bestIndex = i; }
    }

    const h = this.hotspots[bestIndex];
    const jx = (Math.sin(squad.group * 7.13 + now * 0.03) * 0.5) * 28;
    const jz = (Math.cos(squad.group * 5.71 + now * 0.03) * 0.5) * 28;
    const map = this.ctx.map;
    const x = Math.max(map.tdmBounds.minX + 10, Math.min(map.tdmBounds.maxX - 10, h.x + jx));
    const z = Math.max(map.tdmBounds.minZ + 10, Math.min(map.tdmBounds.maxZ - 10, h.z + jz));
    const goal = { x, z, pointId: `tdm_s${squad.group}_h${bestIndex}`, hotspotIndex: bestIndex, until: now + 13 + (squad.group % 4) };
    this.squadGoals.set(squad.key, goal);
    return { x, z, pointId: goal.pointId };
  }

  override getSpawnOptions(): SpawnOption[] {
    return this.getSpawnOptionsForTeam(this.ctx.playerTeam);
  }

  getSpawnOptionsForTeam(team: TeamId): SpawnOption[] {
    const b = this.ctx.map.tdmBounds;
    const width = b.maxX - b.minX, depth = b.maxZ - b.minZ;
    const insetX = Math.min(26, width * 0.2), insetZ = Math.min(26, depth * 0.2);
    const basePos = this.clampInside((this.ctx.map.bases[team]?.x ?? 0) * 0.35, team === 0 ? b.minZ + insetZ : b.maxZ - insetZ, 26);
    const flankDepthA = Math.min(depth * 0.28, insetZ + 20);
    const flankDepthB = Math.min(depth * 0.34, insetZ + 32);
    const f0 = this.clampInside(b.minX + width * 0.25, team === 0 ? b.minZ + flankDepthA : b.maxZ - flankDepthA, 20);
    const f1 = this.clampInside(b.minX + width * 0.75, team === 0 ? b.minZ + flankDepthB : b.maxZ - flankDepthB, 20);

    // Every fixed option is well inside tdmBounds (base spread radius 16 stays at least 10m inside).
    const out: SpawnOption[] = [
      { id: `base_${team}`, label: '团队前线集结点', sublabel: '交战区内本方侧复活点', type: 'base', x: basePos.x, z: basePos.z, safe: true },
      { id: `flank_${team}_0`, label: '侧翼突击点', sublabel: '交战区左翼快速增援', type: 'base', x: f0.x, z: f0.z, safe: true },
      { id: `flank_${team}_1`, label: '侧翼迂回点', sublabel: '交战区右翼快速增援', type: 'base', x: f1.x, z: f1.z, safe: true },
      // Squad spawns are only offered while the teammate itself is safely inside the combat zone.
      ...this.squadSpawnOptions(team).filter((o) => this.isInsideCombatZone(o.x, o.z, 14) && this.isSpawnClear(o.x, o.z)),
    ];
    return out;
  }

  protected override resolveSpawnCoord(opt: SpawnOption | undefined, team: TeamId): { x: number; y: number; z: number; yaw: number } {
    return this.findSafeSpawn(opt, team);
  }

  private findSafeSpawn(opt: SpawnOption | undefined, team: TeamId): { x: number; y: number; z: number; yaw: number } {
    const b = this.ctx.map.tdmBounds;
    const map = this.ctx.map;
    let ax = opt?.x ?? (b.minX + b.maxX) * 0.5;
    let az = opt?.z ?? (b.minZ + b.maxZ) * 0.5;
    if (opt?.type === 'squad' && opt.soldierId !== undefined) {
      const s = this.ctx.soldiers.find((it) => it.id === opt.soldierId && it.alive && it.team === team);
      if (s && this.isInsideCombatZone(s.pos.x, s.pos.z, 8)) { ax = s.pos.x; az = s.pos.z; }
    }
    const spread = opt?.type === 'squad' ? 7 : 14;
    const anchor = this.clampInside(ax, az, spread + 8);
    ax = anchor.x; az = anchor.z;

    const lookX = (b.minX + b.maxX) * 0.5, lookZ = (b.minZ + b.maxZ) * 0.5;
    const makeResult = (x: number, z: number) => {
      const p = this.clampInside(x, z, 5);
      const y = map.heightAt(p.x, p.z);
      const yaw = Math.atan2(-(lookX - p.x), -(lookZ - p.z));
      return { x: p.x, y, z: p.z, yaw };
    };

    for (let tries = 0; tries < 32; tries++) {
      const r = Math.sqrt(Math.random()) * spread;
      const a = Math.random() * Math.PI * 2;
      const p = this.clampInside(ax + Math.cos(a) * r, az + Math.sin(a) * r, 5);
      if (!this.isSpawnClear(p.x, p.z)) continue;
      if (tries < 22 && this.hasEnemyNear(p.x, p.z, team, 16)) continue;
      return makeResult(p.x, p.z);
    }

    // Deterministic fallback rings and a full-grid sweep guarantee an in-bounds, non-solid spawn.
    for (const radius of [0, 8, 14, 20, 28, 38, 50]) {
      const count = radius === 0 ? 1 : 16;
      for (let k = 0; k < count; k++) {
        const a = (k / count) * Math.PI * 2;
        const p = this.clampInside(ax + Math.cos(a) * radius, az + Math.sin(a) * radius, 5);
        if (this.isSpawnClear(p.x, p.z)) return makeResult(p.x, p.z);
      }
    }
    for (let x = b.minX + 12; x <= b.maxX - 12; x += 20) {
      for (let z = b.minZ + 12; z <= b.maxZ - 12; z += 20) {
        if (this.isSpawnClear(x, z)) return makeResult(x, z);
      }
    }
    const center = this.clampInside(lookX, lookZ, 5);
    return makeResult(center.x, center.z);
  }

  getBotSpawnPosition(team: TeamId): { x: number; y: number; z: number; yaw: number } {
    const opts = this.getSpawnOptionsForTeam(team).filter((o) => o.type !== 'squad');
    const pool = opts.length > 0 ? opts : this.getSpawnOptionsForTeam(team);
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    return this.findSafeSpawn(chosen, team);
  }

  getSpawnPosition(optionId?: string): { x: number; y: number; z: number; yaw: number } {
    const opts = this.getSpawnOptionsForTeam(this.ctx.playerTeam);
    const opt = opts.find((o) => o.id === optionId) ?? opts[0];
    return this.findSafeSpawn(opt, this.ctx.playerTeam);
  }
}
