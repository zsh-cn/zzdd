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
    ];
    ctx.radioMessage('全面冲突开始！在高密度交战区内歼灭敌军，率先达成 100 次击杀！', true, true);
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
    const map = this.ctx.map;
    const b = map.tdmBounds;
    // Two forward safe anchors inside/near combat zone edge per team
    const isTeam0Side = true;
    const anchorNorthZ = Math.max(b.minZ + 6, -125);
    const anchorSouthZ = Math.min(b.maxZ - 6, 125);
    const ownBase = team === 0
      ? { x: map.bases[0].x * 0.3, z: Math.max(b.minZ - 35, -168) }
      : { x: map.bases[1].x * 0.3, z: Math.min(b.maxZ + 35, 168) };
    void isTeam0Side;

    const out: SpawnOption[] = [
      { id: `base_${team}`, label: '团队集结基地', sublabel: '安全后方复活点', type: 'base', x: ownBase.x, z: ownBase.z, safe: true },
      { id: `flank_${team}_0`, label: '侧翼突击点', sublabel: '交战区侧翼快速增援', type: 'base', x: -70, z: team === 0 ? anchorNorthZ + 35 : anchorSouthZ - 35, safe: true },
      { id: `flank_${team}_1`, label: '侧翼迂回点', sublabel: '交战区另一侧', type: 'base', x: 72, z: team === 0 ? anchorNorthZ + 45 : anchorSouthZ - 45, safe: true },
      ...this.squadSpawnOptions(team),
    ];
    void map;
    return out;
  }

  getBotSpawnPosition(team: TeamId): { x: number; y: number; z: number; yaw: number } {
    const map = this.ctx.map;
    const b = map.tdmBounds;
    const opts = this.getSpawnOptionsForTeam(team);
    const chosen = Math.random() < 0.55 ? opts[1 + (Math.random() < 0.5 ? 0 : 1)] : opts[0];
    for (let i = 0; i < 16; i++) {
      const x = chosen.x + (Math.random() - 0.5) * 26;
      const z = chosen.z + (Math.random() - 0.5) * 26;
      // Keep inside or near combat zone so TDM stays intense
      const cx = Math.max(b.minX, Math.min(b.maxX, x));
      const cz = Math.max(b.minZ, Math.min(b.maxZ, z));
      const y = map.heightAt(cx, cz);
      if (!map.collision.isPointInsideSolid(cx, y + 1, cz)) {
        return { x: cx, y, z: cz, yaw: team === 0 ? Math.PI : 0 };
      }
    }
    const cx = b.minX + 30 + Math.random() * (b.maxX - b.minX - 60);
    const cz = team === 0 ? b.minZ + 15 : b.maxZ - 15;
    return { x: cx, y: map.heightAt(cx, cz), z: cz, yaw: team === 0 ? Math.PI : 0 };
  }

  getSpawnPosition(optionId?: string): { x: number; y: number; z: number; yaw: number } {
    const opts = this.getSpawnOptions();
    const opt = opts.find((o) => o.id === optionId) ?? opts[0];
    return this.resolveSpawnCoord(opt, this.ctx.playerTeam);
  }
}
