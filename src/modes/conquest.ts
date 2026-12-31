import { GameMode } from './baseMode';
import type { ModeContext, SpawnOption } from './baseMode';
import type { TeamId } from '../config/balance';
import type { Soldier } from '../entities/soldier';
import { getSquadMembership } from '../ai/squad';

export class ConquestMode extends GameMode {
  bleedAccum = [0, 0];
  private botLocks = new Map<string, { pointId: string; until: number }>();

  constructor(ctx: ModeContext) {
    super('conquest', ctx, 20 * 60);
    this.teamTickets = [800, 800];
    this.initPoints(ctx.map.conquestPoints, -1, false, () => -1);
    ctx.radioMessage('全面征服开始！夺取 A~E 五处据点，控制多数区域令敌军兵力不断流失！', true, true);
  }

  override getModeDisplayGoal(): string {
    return '全面征服 · 占领并守住多数据点';
  }

  protected override tickRules(dt: number): void {
    let c0 = 0, c1 = 0;
    for (const p of this.points) {
      if (p.owner === 0) c0++;
      else if (p.owner === 1) c1++;
    }
    const applyBleed = (loser: 0 | 1, own: number, other: number) => {
      const diff = own - other;
      const rate = diff * 1.0 + 0.5;
      this.bleedAccum[loser] += rate * dt;
      while (this.bleedAccum[loser] >= 1) {
        this.bleedAccum[loser] -= 1;
        this.teamTickets[loser] = Math.max(0, this.teamTickets[loser] - 1);
      }
    };
    if (c0 >= 3 && c0 > c1) applyBleed(1, c0, c1);
    if (c1 >= 3 && c1 > c0) applyBleed(0, c1, c0);
  }

  protected override handleTimerExpired(): void {
    const t0 = Math.round(this.teamTickets[0]), t1 = Math.round(this.teamTickets[1]);
    this.finish(t0 > t1 ? 0 : t1 > t0 ? 1 : -1, '20 分钟战斗结束，按剩余兵力票判定胜负');
  }

  getPointCounts(): [number, number] {
    let c0 = 0, c1 = 0;
    for (const p of this.points) {
      if (p.owner === 0) c0++;
      else if (p.owner === 1) c1++;
    }
    return [c0, c1];
  }

  /** Enemy, neutral or actively contested flags — what bots should attack on the frontline. */
  private getFrontlineTargets(team: TeamId) {
    return this.points.filter((p) => !p.locked && (p.owner !== team || p.contested));
  }

  override getBotObjective(bot: Soldier): { x: number; z: number; pointId: string } {
    const now = this.ctx.now;
    // Unconditional priority: enemy and uncaptured points first, then contested friendly points, then any unlocked point.
    const enemyOrNeutral = this.points.filter((p) => !p.locked && p.owner !== bot.team);
    const contestedOwned = this.points.filter((p) => !p.locked && p.owner === bot.team && (p.contested || p.capAmount < 96));
    const fallback = this.points.filter((p) => !p.locked);
    const pool = enemyOrNeutral.length > 0 ? enemyOrNeutral : contestedOwned.length > 0 ? contestedOwned : fallback;
    if (pool.length === 0) return { x: 0, z: 0, pointId: 'none' };

    const squad = getSquadMembership(bot, this.ctx.soldiers);
    const leader = this.ctx.soldiers.find((s) => s.id === squad.leaderId && s.alive && s.team === bot.team);
    const refPos = leader ? leader.pos : bot.pos;
    const existing = this.botLocks.get(squad.key);
    if (existing && now < existing.until) {
      const cur = pool.find((p) => p.def.id === existing.pointId);
      // Immediately drop a lock as soon as the flag is captured by our side (do not keep marching to it for 20s).
      if (cur && (cur.owner !== bot.team || cur.contested)) {
        return { x: cur.def.x, z: cur.def.z, pointId: cur.def.id };
      }
    }

    const ownedFriendly = this.points.filter((p) => p.owner === bot.team);
    // Count committed fireteams rather than individual bots, and discount this squad's stale lock so it can re-evaluate fairly.
    const assigned = new Map<string, number>();
    for (const [key, l] of this.botLocks) {
      if (key === squad.key) continue;
      if (now < l.until) assigned.set(l.pointId, (assigned.get(l.pointId) ?? 0) + 1);
    }

    let best = pool[0];
    let bestScore = Infinity;
    for (const ps of pool) {
      const botDist = Math.hypot(ps.def.x - refPos.x, ps.def.z - refPos.z);
      // Frontline flag = enemy flag adjacent to our territory (short distance to nearest friendly-owned flag).
      let frontDist = 0;
      if (ownedFriendly.length > 0) {
        frontDist = Math.min(...ownedFriendly.map((fp) => Math.hypot(ps.def.x - fp.def.x, ps.def.z - fp.def.z)));
      }
      const hash = Math.abs(Math.sin((squad.group + bot.team * 17) * 12.9898 + ps.index * 78.233) * 43758.5453) % 1;
      // Squads have coherent objectives, while several squads fan out across different flags instead of forming one deathball.
      let score = botDist * 0.85 + frontDist * 0.3 + (assigned.get(ps.def.id) ?? 0) * 62 + hash * 38;
      if (ps.contested) score -= 24;
      if (ps.owner === -1) score -= 10; // neutral points are faster to capture, slight priority
      if (score < bestScore) { bestScore = score; best = ps; }
    }

    this.botLocks.set(squad.key, { pointId: best.def.id, until: now + 14 + (squad.group % 4) });
    return { x: best.def.x, z: best.def.z, pointId: best.def.id };
  }

  override getSpawnOptions(): SpawnOption[] {
    return this.getSpawnOptionsForTeam(this.ctx.playerTeam);
  }

  getSpawnOptionsForTeam(team: TeamId): SpawnOption[] {
    const out = this.baseSpawnOptions(team);
    for (const ps of this.points) {
      if (ps.owner === team && !ps.contested) {
        out.push({
          id: `pt_${ps.index}`, label: `${ps.def.label} ${ps.def.name}`, sublabel: '己方已占据点',
          type: 'point', x: ps.def.x, z: ps.def.z, pointIndex: ps.index, safe: true,
        });
      }
    }
    out.push(...this.squadSpawnOptions(team));
    return out;
  }

  /**
   * Bots deploy at the friendly-owned capture point closest to the enemy/contested frontline,
   * never a random deep rear flag. Falls back to main base only when no owned point is safe.
   */
  override getBotSpawnPosition(team: TeamId, _initial = false): { x: number; y: number; z: number; yaw: number } {
    const map = this.ctx.map;
    const targets = this.getFrontlineTargets(team);

    const ownedPoints = this.points
      .filter((p) => p.owner === team && !p.contested)
      .map((ps) => {
        let frontDist = Infinity;
        for (const t of targets) {
          const d = Math.hypot(ps.def.x - t.def.x, ps.def.z - t.def.z);
          if (d < frontDist) frontDist = d;
        }
        if (!Number.isFinite(frontDist)) frontDist = 0;
        // Enemy pressure just outside the circle penalizes an otherwise close flag so bots don't spawn into a firing line.
        let nearbyEnemies = 0;
        for (const s of this.ctx.soldiers) {
          if (!s.alive || s.team === team) continue;
          const d = Math.hypot(s.pos.x - ps.def.x, s.pos.z - ps.def.z);
          if (d < 38) nearbyEnemies++;
        }
        return { ps, score: frontDist + nearbyEnemies * 75 };
      })
      .sort((a, b) => a.score - b.score)
      .map((entry) => entry.ps);

    if (ownedPoints.length > 0) {
      // Strong preference for the #1 nearest-to-front flag (78%), occasional split to #2/#3 for multi-front coverage.
      const roll = Math.random();
      const startIdx = roll < 0.78 ? 0 : roll < 0.93 ? Math.min(1, ownedPoints.length - 1) : Math.min(2, ownedPoints.length - 1);
      const order = [ownedPoints[startIdx], ...ownedPoints.slice(0, startIdx), ...ownedPoints.slice(startIdx + 1)];

      for (const ps of order) {
        // Point-level safety: do not spawn on a flag already infiltrated by enemies.
        if (this.hasEnemyNear(ps.def.x, ps.def.z, team, 24)) continue;
        for (let tries = 0; tries < 24; tries++) {
          const r = 2.5 + Math.sqrt(Math.random()) * (ps.def.radius * 0.68);
          const a = Math.random() * Math.PI * 2;
          const x = ps.def.x + Math.cos(a) * r, z = ps.def.z + Math.sin(a) * r;
          const y = map.heightAt(x, z);
          if (map.collision.isPointInsideSolid(x, y + 1, z)) continue;
          if (this.hasEnemyNear(x, z, team, 24)) continue;
          const look = this.nearestTargetTo(x, z, targets);
          const yaw = look ? Math.atan2(-(look.def.x - x), -(look.def.z - z)) : Math.random() * Math.PI * 2;
          return { x, y, z, yaw };
        }
      }
    }

    // Safe fallback: main base (and forward staging only while our team holds no capture point at all).
    const base = map.bases[team];
    for (let tries = 0; tries < 24; tries++) {
      const r = Math.sqrt(Math.random()) * 24;
      const a = Math.random() * Math.PI * 2;
      const x = base.x + Math.cos(a) * r, z = base.z + Math.sin(a) * r;
      const y = map.heightAt(x, z);
      if (map.collision.isPointInsideSolid(x, y + 1, z)) continue;
      if (this.hasEnemyNear(x, z, team, 30)) continue;
      const look = this.nearestTargetTo(x, z, targets);
      const yaw = look ? Math.atan2(-(look.def.x - x), -(look.def.z - z)) : (team === 0 ? Math.PI : 0);
      return { x, y, z, yaw };
    }
    return { x: base.x, y: map.heightAt(base.x, base.z), z: base.z, yaw: team === 0 ? Math.PI : 0 };
  }

  private hasEnemyNear(x: number, z: number, team: TeamId, radius: number): boolean {
    const rSq = radius * radius;
    for (const s of this.ctx.soldiers) {
      if (!s.alive || s.team === team) continue;
      if ((s.pos.x - x) ** 2 + (s.pos.z - z) ** 2 < rSq) return true;
    }
    return false;
  }

  private nearestTargetTo(x: number, z: number, targets: { def: { x: number; z: number } }[]): { def: { x: number; z: number } } | null {
    let best: { def: { x: number; z: number } } | null = null;
    let bd = Infinity;
    for (const t of targets) {
      const d = (t.def.x - x) ** 2 + (t.def.z - z) ** 2;
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }
}
