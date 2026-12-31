import type { Soldier } from '../entities/soldier';

export const SQUAD_SIZE = 4;

export interface SquadMembership {
  key: string;
  group: number;
  memberIndex: number;
  size: number;
  leaderId: number;
}

/**
 * Deterministic 4-man fireteams per faction. Roster membership is based on all team bots
 * (not only living ones) so indices and approach lanes do not shuffle whenever someone dies.
 */
export function getSquadMembership(bot: Soldier, soldiers: Soldier[]): SquadMembership {
  const roster = soldiers
    .filter((s) => !s.isPlayer && s.team === bot.team)
    .sort((a, b) => a.id - b.id);
  let index = roster.findIndex((s) => s.id === bot.id);
  if (index < 0) index = Math.abs(bot.id) % SQUAD_SIZE;
  const group = Math.floor(index / SQUAD_SIZE);
  const memberIndex = index % SQUAD_SIZE;
  const size = Math.min(SQUAD_SIZE, Math.max(1, roster.length - group * SQUAD_SIZE));
  const leaderId = roster[group * SQUAD_SIZE]?.id ?? bot.id;
  return { key: `${bot.team}:${group}`, group, memberIndex, size, leaderId };
}

/** Stable [0, 1) hash used for individual judgment so bots do not all rank candidates identically. */
export function hash01(a: number, b: number, salt = 0): number {
  let h = (Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + salt * 1013, 0xc2b2ae35)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
