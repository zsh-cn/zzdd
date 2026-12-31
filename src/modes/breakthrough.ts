import { GameMode } from './baseMode';
import type { ModeContext, SpawnOption } from './baseMode';
import type { TeamId } from '../config/balance';
import { FACTIONS } from '../config/balance';
import type { Soldier } from '../entities/soldier';
import { getSquadMembership } from '../ai/squad';

export class BreakthroughMode extends GameMode {
  attackerTeam: TeamId;
  defenderTeam: TeamId;
  sectorIndex = 0; // 0..3 active sector
  sectorsCleared = 0;
  private sectorAdvanceLock = 0;
  private attackerLocks = new Map<string, { pointId: string; until: number }>();
  private defenderLocks = new Map<string, { pointId: string; until: number }>();

  constructor(ctx: ModeContext, attackerTeam: TeamId = 0) {
    super('breakthrough', ctx, 25 * 60);
    this.attackerTeam = attackerTeam;
    this.defenderTeam = attackerTeam === 0 ? 1 : 0;
    this.teamTickets[attackerTeam] = 260;
    this.teamTickets[this.defenderTeam] = 9999; // infinite shown as ∞ on HUD
    this.sectorIndex = 0;
    this.initPoints(ctx.map.breakthroughPoints, this.defenderTeam, true, (_d, i) => Math.floor(i / 2));
    // Unlock sector 0 (points 0 & 1), rest locked & owned by defender
    for (const p of this.points) {
      p.owner = this.defenderTeam;
      p.capAmount = 100;
      p.locked = p.sectorIndex !== 0;
    }
    ctx.radioMessage(`突破战线开始！进攻方目标：依次夺取 A、B、C、D 四个战略区域。`, true, true);
  }

  override getModeDisplayGoal(): string {
    const secName = 'ABCD'[this.sectorIndex];
    return `突破战线 · 当前战线：${secName} 区`;
  }

  override onKill(killer: Soldier | null, victim: Soldier, weaponName: string): void {
    if (victim.team === this.attackerTeam) {
      this.teamTickets[this.attackerTeam] = Math.max(0, this.teamTickets[this.attackerTeam] - 1);
    }
    void killer; void weaponName;
  }

  protected override checkOvertimeActive(): boolean {
    // Overtime continues while attackers actively capturing (progress > 2% and attackers inside, not contested-lost)
    for (const i of [this.sectorIndex * 2, this.sectorIndex * 2 + 1]) {
      const ps = this.points[i];
      if (!ps || ps.owner === this.attackerTeam) continue;
      const activeCap = (ps.capTeam === this.attackerTeam && ((ps.owner === -1 && ps.capAmount > 2) || (ps.owner === this.defenderTeam && ps.capAmount < 98)))
        || ps.count1 > 0 || ps.count0 > 0;
      if (activeCap && (this.countTeamOnPoint(ps, this.attackerTeam) > 0)) return true;
    }
    return false;
  }

  private countTeamOnPoint(ps: any, team: number): number {
    return team === 0 ? ps.count0 : ps.count1;
  }

  protected override handleTimerExpired(): void {
    this.overtime = false;
    this.finish(this.defenderTeam, '25 分钟作战时间耗尽，防守方成功守住战线');
  }

  protected override tickRules(dt: number): void {
    if (this.sectorAdvanceLock > 0) this.sectorAdvanceLock -= dt;
    if (this.over || this.sectorIndex > 3 || this.sectorAdvanceLock > 0) return;

    const sec = this.ctx.map.sectors[this.sectorIndex];
    if (!sec) return;
    const allOwned = sec.pointIndices.every((idx: number) => this.points[idx].owner === this.attackerTeam);

    if (allOwned) {
      // Sector liberated! +80 tickets bonus, advance frontline
      this.sectorsCleared++;
      this.teamTickets[this.attackerTeam] += 80;
      const oldSector = this.sectorIndex;

      if (this.sectorIndex >= 3) {
        this.finish(this.attackerTeam, `进攻方成功解放 D 区全部据点，突破战线胜利！（奖励 +80 兵力票已结算）`);
        return;
      }

      this.sectorIndex++;
      this.sectorAdvanceLock = 2.0;
      // Lock & reset previous sector to attacker-owned secured (locked for defenders so line moves cleanly)
      for (const idx of sec.pointIndices) {
        const ps = this.points[idx];
        ps.locked = true;
        ps.owner = this.attackerTeam;
        ps.capAmount = 100;
        ps.contested = false;
      }
      // Unlock new sector points (owned by defender, full bar)
      const nextSec = this.ctx.map.sectors[this.sectorIndex];
      for (const idx of nextSec.pointIndices) {
        const ps = this.points[idx];
        ps.locked = false;
        ps.owner = this.defenderTeam;
        ps.capAmount = 100;
        ps.capTeam = this.attackerTeam;
        ps.contested = false;
      }

      this.ctx.radioMessage(`区域解放！${'ABCD'[oldSector]} 区已控制，奖励 +80 兵力票！战线推进至 ${nextSec.label}！`, true, true);
      this.ctx.onSectorChanged?.(this.sectorIndex);
    }
  }

  protected override checkWinConditions(): void {
    if (this.over) return;
    if (this.teamTickets[this.attackerTeam] <= 0) {
      this.overtime = false;
      this.finish(this.defenderTeam, '进攻方兵力票耗尽，防守方守住阵地');
    }
  }

  override getBotObjective(bot: Soldier): { x: number; z: number; pointId: string } {
    const sec = this.ctx.map.sectors[Math.min(3, this.sectorIndex)];
    const p0 = this.points[sec.pointIndices[0]];
    const p1 = this.points[sec.pointIndices[1]];

    if (bot.team === this.attackerTeam) {
      // A point owned by attackers is NOT secure while enemies are still inside it (contested) or neutralizing it.
      // Keeping bots there until capAmount recovers to 100 stops the endless capture -> abandon -> recapture loop.
      const needsAttention = (p: any) => p && (p.owner !== this.attackerTeam || p.contested || (p.owner === this.attackerTeam && p.capAmount < 99.5));
      const candidates = [p0, p1].filter(needsAttention);
      const pool = candidates.length > 0 ? candidates : [p0, p1];
      const now = this.ctx.now;

      const squad = getSquadMembership(bot, this.ctx.soldiers);
      const leader = this.ctx.soldiers.find((s) => s.id === squad.leaderId && s.alive && s.team === bot.team);
      const refPos = leader ? leader.pos : bot.pos;
      const locked = this.attackerLocks.get(squad.key);
      if (locked && now < locked.until) {
        const cur = pool.find((p) => p.def.id === locked.pointId && needsAttention(p));
        if (cur) return { x: cur.def.x, z: cur.def.z, pointId: cur.def.id };
      }

      // Whole fireteams commit to a prong together, with a strong per-squad balance between main and secondary thrusts.
      const assigned = new Map<string, number>();
      for (const [key, l] of this.attackerLocks) {
        if (key === squad.key) continue;
        if (now < l.until) assigned.set(l.pointId, (assigned.get(l.pointId) ?? 0) + 1);
      }

      let chosen = pool[0];
      let bestScore = Infinity;
      for (const ps of pool) {
        const d = Math.hypot(ps.def.x - refPos.x, ps.def.z - refPos.z);
        const progress = ps.owner === this.defenderTeam
          ? Math.max(0, Math.min(1, (100 - ps.capAmount) / 100))
          : Math.max(0, Math.min(1, ps.capAmount / 100));
        const hash = Math.abs(Math.sin((squad.group + bot.team * 13) * 12.9898 + ps.index * 78.233) * 43758.5453) % 1;
        const ownButThreatened = ps.owner === this.attackerTeam;
        let score = d * 0.85 - progress * 28 + (ps.contested ? -22 : 0) + (ownButThreatened ? -38 : 0) + (assigned.get(ps.def.id) ?? 0) * 20 + (hash - 0.5) * 14;
        // Mildly prefer the closest point to this squad's current lane.
        if (Math.abs(ps.def.x - refPos.x) < Math.abs((ps === p0 ? p1 : p0).def.x - refPos.x)) score -= 8;
        if (score < bestScore) { bestScore = score; chosen = ps; }
      }
      this.attackerLocks.set(squad.key, { pointId: chosen.def.id, until: now + 12 + (squad.group % 4) });
      return { x: chosen.def.x, z: chosen.def.z, pointId: chosen.def.id };
    } else {
      // Defenders reinforce in fireteams, spreading perimeter garrisons instead of every bot picking the nearest flag.
      const squad = getSquadMembership(bot, this.ctx.soldiers);
      const leader = this.ctx.soldiers.find((s) => s.id === squad.leaderId && s.alive && s.team === bot.team);
      const refPos = leader ? leader.pos : bot.pos;
      const now = this.ctx.now;
      const threatened = [p0, p1].filter((p) => p.contested || (p.capTeam === this.attackerTeam && p.capAmount < 99 && p.owner !== this.attackerTeam));
      const pool = threatened.length > 0 ? threatened : [p0, p1];
      const locked = this.defenderLocks.get(squad.key);
      if (locked && now < locked.until && pool.some((p) => p.def.id === locked.pointId)) {
        const cur = pool.find((p) => p.def.id === locked.pointId)!;
        return { x: cur.def.x, z: cur.def.z, pointId: cur.def.id };
      }

      const assigned = new Map<string, number>();
      for (const [key, l] of this.defenderLocks) {
        if (key !== squad.key && now < l.until) assigned.set(l.pointId, (assigned.get(l.pointId) ?? 0) + 1);
      }
      let chosen = pool[0];
      let bestScore = Infinity;
      for (const ps of pool) {
        const d = Math.hypot(ps.def.x - refPos.x, ps.def.z - refPos.z) - (ps.contested ? 20 : 0);
        const hash = Math.abs(Math.sin((squad.group + bot.team * 19) * 17.31 + ps.index * 53.7) * 43758.5453) % 1;
        const score = d * 0.72 + (assigned.get(ps.def.id) ?? 0) * (threatened.length > 1 ? 22 : 0) + hash * 38;
        if (score < bestScore) { bestScore = score; chosen = ps; }
      }
      this.defenderLocks.set(squad.key, { pointId: chosen.def.id, until: now + 10 + (squad.group % 4) });
      return { x: chosen.def.x, z: chosen.def.z, pointId: chosen.def.id };
    }
  }

  override getSpawnOptions(): SpawnOption[] {
    return this.getSpawnOptionsForTeam(this.ctx.playerTeam);
  }

  /**
   * Defender reinforcement anchor BEHIND the active sector (south / +Z, defenders' own rear).
   * Map-authored defenderSpawn arrays sit between the attacker's approach and the flags, which
   * dropped reinforcements directly onto the attack lane and inside capture zones.
   */
  private getDefenderFallbackPoint(): { x: number; z: number } {
    const map = this.ctx.map;
    const sec = map.sectors[Math.min(3, this.sectorIndex)];
    const pts = sec ? sec.pointIndices.map((i: number) => this.points[i]).filter(Boolean) : [];
    if (!pts.length) return { x: map.bases[1].x, z: map.bases[1].z };
    const avgX = pts.reduce((sum: number, p: any) => sum + p.def.x, 0) / pts.length;
    const frontZ = Math.max(...pts.map((p: any) => p.def.z));
    // 72m behind the deepest active flag: outside capture zone and gives attackers holding a flag time to consolidate.
    const z = Math.min(frontZ + 72, map.bases[1].z - 20);
    return { x: avgX, z };
  }

  private isNearActiveCaptureZone(x: number, z: number, extraMargin: number): boolean {
    for (const ps of this.points) {
      if (ps.locked || ps.sectorIndex !== this.sectorIndex) continue;
      const minDist = ps.def.radius + extraMargin;
      if ((ps.def.x - x) ** 2 + (ps.def.z - z) ** 2 < minDist * minDist) return true;
    }
    return false;
  }

  private isSpawnSpotOpen(x: number, y: number, z: number): boolean {
    const map = this.ctx.map;
    for (const [ox, oz] of [[0, 0], [0.58, 0], [-0.58, 0], [0, 0.58], [0, -0.58]]) {
      if (map.collision.isPointInsideSolid(x + ox, y + 0.4, z + oz)) return false;
      if (map.collision.isPointInsideSolid(x + ox, y + 1.45, z + oz)) return false;
    }
    return true;
  }

  private isEnemyNear(x: number, z: number, team: TeamId, radius: number): boolean {
    const rSq = radius * radius;
    for (const s of this.ctx.soldiers) {
      if (!s.alive || s.team === team) continue;
      if ((s.pos.x - x) ** 2 + (s.pos.z - z) ** 2 < rSq) return true;
    }
    return false;
  }

  getSpawnOptionsForTeam(team: TeamId): SpawnOption[] {
    const map = this.ctx.map;
    const out: SpawnOption[] = [];
    const curSec = map.sectors[Math.min(3, this.sectorIndex)];

    if (team === this.attackerTeam) {
      // Front staging FIRST as safe default; captured flags (including ACTIVE-sector flags with locked=false) follow.
      const stage = this.getAttackerFrontStaging();
      out.push({ id: `front_${this.sectorIndex}`, label: `${curSec.label}突击出发阵地`, sublabel: '距前线约 52m · 快速投入进攻', type: 'base', x: stage.x, z: stage.z, safe: true });

      // Any point owned by the team and not currently contested is a valid spawn — it does NOT need to be locked in a rear sector.
      const ownedPoints = this.points
        .filter((ps) => ps.owner === team && !ps.contested)
        .sort((a, b) => (b.sectorIndex - a.sectorIndex) || (a.index - b.index)); // current active flags first
      for (const ps of ownedPoints) {
        const isActiveSector = ps.sectorIndex === this.sectorIndex;
        out.push({
          id: `pt_${ps.index}`,
          label: `${ps.def.label} ${ps.def.name}`,
          sublabel: isActiveSector ? '当前战线已控据点 · 立即增援' : '后方已控据点',
          type: 'point', x: ps.def.x, z: ps.def.z, pointIndex: ps.index, safe: true,
        });
      }

      out.push({ id: `base_${team}`, label: '进攻方主基地', sublabel: `${FACTIONS[team].name}纵深集结营地`, type: 'base', x: map.bases[0].x, z: map.bases[0].z, safe: true });
      out.push(...this.squadSpawnOptions(team));
      return out;
    }

    out.push({ id: `base_${team}`, label: '防守方主基地', sublabel: `${FACTIONS[team].name}纵深营地`, type: 'base', x: map.bases[1].x, z: map.bases[1].z, safe: true });
    const fb = this.getDefenderFallbackPoint();
    out.push({ id: `def_${this.sectorIndex}`, label: `${curSec.label}后方增援线`, sublabel: '战线后方集结（不在据点内刷新）', type: 'base', x: fb.x, z: fb.z, safe: true });
    for (const ps of this.points) {
      if (ps.owner === team && !ps.contested && ps.locked && ps.sectorIndex < this.sectorIndex) {
        out.push({
          id: `pt_${ps.index}`, label: `${ps.def.label} ${ps.def.name}`, sublabel: '后方已控据点',
          type: 'point', x: ps.def.x, z: ps.def.z, pointIndex: ps.index, safe: true,
        });
      }
    }
    out.push(...this.squadSpawnOptions(team).filter((o) => !this.isNearActiveCaptureZone(o.x, o.z, 10)));
    return out;
  }

  /** Forward assault staging line ~52m north (-Z) of active sector's nearest flag edge. */
  private getAttackerFrontStaging(): { x: number; z: number } {
    const map = this.ctx.map;
    const sec = map.sectors[Math.min(3, this.sectorIndex)];
    const pts = sec ? sec.pointIndices.map((i: number) => this.points[i]).filter(Boolean) : [];
    if (!pts.length) return { x: map.bases[0].x, z: map.bases[0].z + 60 };
    const avgX = pts.reduce((sum: number, p: any) => sum + p.def.x, 0) / pts.length;
    const nearestEdgeZ = Math.min(...pts.map((p: any) => p.def.z));
    return { x: avgX, z: nearestEdgeZ - 52 };
  }

  private attackerLookTarget(team: TeamId, x: number, z: number): { x: number; z: number } {
    const sec = this.ctx.map.sectors[Math.min(3, this.sectorIndex)];
    const pts = (sec ? sec.pointIndices.map((i: number) => this.points[i]) : []).filter((p: any) => p && p.owner !== team);
    if (!pts.length) return { x: 0, z: 0 };
    const best = pts.reduce((prev: any, cur: any) => Math.hypot(cur.def.x - x, cur.def.z - z) < Math.hypot(prev.def.x - x, prev.def.z - z) ? cur : prev, pts[0]);
    return { x: best.def.x, z: best.def.z };
  }

  /** Find a clear, non-solid, enemy-safe position inside an owned friendly capture point. */
  private findSafePointSpawn(ps: { def: { x: number; z: number; radius: number } }, team: TeamId): { x: number; y: number; z: number; yaw: number } | null {
    const map = this.ctx.map;
    const targets = this.points.filter((p) => !p.locked && p.owner !== team);
    const lookPool = targets.length > 0 ? targets : this.points.filter((p) => !p.locked);

    for (let i = 0; i < 36; i++) {
      const enemyClearR = i < 24 ? 15 : 7;
      const r = 2 + Math.sqrt(Math.random()) * (ps.def.radius * 0.68);
      const a = Math.random() * Math.PI * 2;
      const x = ps.def.x + Math.cos(a) * r, z = ps.def.z + Math.sin(a) * r;
      const y = map.heightAt(x, z);
      if (Math.hypot(x - ps.def.x, z - ps.def.z) > ps.def.radius) continue;
      if (!this.isSpawnSpotOpen(x, y, z)) continue;
      if (this.isEnemyNear(x, z, team, enemyClearR)) continue;

      let goalX = x, goalZ = z + (team === this.attackerTeam ? 1 : -1);
      if (lookPool.length > 0) {
        const best = lookPool.reduce((prev, cur) => Math.hypot(cur.def.x - x, cur.def.z - z) < Math.hypot(prev.def.x - x, prev.def.z - z) ? cur : prev, lookPool[0]);
        goalX = best.def.x; goalZ = best.def.z;
      }
      return { x, y, z, yaw: Math.atan2(-(goalX - x), -(goalZ - z)) };
    }
    return null;
  }

  override getBotSpawnPosition(team: TeamId, initial = false): { x: number; y: number; z: number; yaw: number } {
    const map = this.ctx.map;
    const faceYaw = team === this.attackerTeam ? Math.PI : 0;

    if (team === this.attackerTeam) {
      // Bots also use captured friendly points occasionally (both active-sector and locked rear flags).
      if (!initial && Math.random() < 0.15) {
        const ownedSafe = this.points.filter((p) => p.owner === team && !p.contested);
        if (ownedSafe.length > 0) {
          const ps = ownedSafe[Math.floor(Math.random() * ownedSafe.length)];
          const ptSpawn = this.findSafePointSpawn(ps, team);
          if (ptSpawn) return ptSpawn;
        }
      }

      const stage = this.getAttackerFrontStaging();
      const look = this.attackerLookTarget(team, stage.x, stage.z);
      const anchorX = stage.x, anchorZ = stage.z, spread = 24;
      const lookYaw = Math.atan2(-(look.x - anchorX), -(look.z - anchorZ));
      for (let i = 0; i < 32; i++) {
        const r = Math.sqrt(Math.random()) * spread;
        const a = Math.random() * Math.PI * 2;
        const x = anchorX + Math.cos(a) * r, z = anchorZ + Math.sin(a) * r;
        const y = map.heightAt(x, z);
        if (!this.isSpawnSpotOpen(x, y, z)) continue;
        const ay = map.heightAt(anchorX, anchorZ) + 1.15;
        if (!map.collision.hasLineOfSight(anchorX, ay, anchorZ, x, y + 1.15, z)) continue;
        if (this.isNearActiveCaptureZone(x, z, 8) || this.isEnemyNear(x, z, team, 28)) continue;
        const exactYaw = Math.atan2(-(look.x - x), -(look.z - z));
        return { x, y, z, yaw: exactYaw };
      }
      return { x: anchorX, y: map.heightAt(anchorX, anchorZ), z: anchorZ, yaw: lookYaw };
    }

    // Defender initial setup: deploy in cover positions on the perimeter OUTSIDE capture circles
    if (initial) {
      const sec = map.sectors[Math.min(3, this.sectorIndex)];
      for (let i = 0; i < 20 && sec; i++) {
        const ps = this.points[sec.pointIndices[i % sec.pointIndices.length]];
        if (!ps) continue;
        const a = Math.random() * Math.PI * 2;
        const r = ps.def.radius + 6 + Math.random() * 10; // 23..33m from flag center (radius is 17m)
        const x = ps.def.x + Math.cos(a) * r, z = ps.def.z + Math.sin(a) * r;
        const y = map.heightAt(x, z);
        if (!this.isSpawnSpotOpen(x, y, z)) continue;
        if (this.isNearActiveCaptureZone(x, z, 5) || this.isEnemyNear(x, z, team, 32)) continue;
        return { x, y, z, yaw: faceYaw };
      }
    }

    // Defender reinforcements: rear fallback line behind the sector, never on or beside an active flag,
    // and never directly on top of attacking players/bots that already pushed behind the line.
    const fb = this.getDefenderFallbackPoint();
    for (let i = 0; i < 24; i++) {
      const useBase = i >= 16; // last attempts: fall back to deep main base if rear line is overrun
      const baseX = useBase ? map.bases[1].x : fb.x;
      const baseZ = useBase ? map.bases[1].z : fb.z;
      const spread = useBase ? 20 : 16;
      const r = Math.sqrt(Math.random()) * spread;
      const a = Math.random() * Math.PI * 2;
      const x = baseX + Math.cos(a) * r, z = baseZ + Math.sin(a) * r;
      const y = map.heightAt(x, z);
      if (!this.isSpawnSpotOpen(x, y, z)) continue;
      if (this.isNearActiveCaptureZone(x, z, 12) || this.isEnemyNear(x, z, team, 34)) continue;
      return { x, y, z, yaw: faceYaw };
    }

    // Safe hard fallback: south defender main base
    const bx = map.bases[1].x + (Math.random() - 0.5) * 20;
    const bz = map.bases[1].z + (Math.random() - 0.5) * 20;
    return { x: bx, y: map.heightAt(bx, bz), z: bz, yaw: faceYaw };
  }

  override getSpawnPosition(optionId?: string): { x: number; y: number; z: number; yaw: number } {
    const team = this.ctx.playerTeam;
    const opts = this.getSpawnOptionsForTeam(team);
    let opt = optionId ? opts.find((o) => o.id === optionId) : undefined;

    if (opt?.type === 'point' && opt.pointIndex !== undefined) {
      const ps = this.points[opt.pointIndex];
      if (ps && ps.owner === team && !ps.contested) {
        const ptSpawn = this.findSafePointSpawn(ps, team);
        if (ptSpawn) return ptSpawn;
      }
      // Selected point became contested/overrun (or ID was stale): never spawn directly on the flag center under fire.
      opt = undefined;
    }
    if (!opt) opt = opts.find((o) => o.id === `front_${this.sectorIndex}`) ?? opts[0];
    return this.resolveSpawnCoord(opt, team);
  }

  describeAttackerSide(): string {
    return `${FACTIONS[this.attackerTeam].name}（进攻方）`;
  }
}
