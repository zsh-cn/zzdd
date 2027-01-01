/**
 * Persistent career merit (功勋) & ranked tier (段位) progression.
 *
 * Durability strategy:
 *  - Primary long-term store: IndexedDB (`WarZoneMeritDB` / object store `career`).
 *  - Synchronous mirror & offline fallback: localStorage (`wz_merit_profile_v1`).
 *  - In-memory cache keeps synchronous UI rendering instant; IndexedDB hydration merges by `updatedAt`
 *    on startup so progress survives page reloads, browser restarts and localStorage eviction.
 */

export interface MeritMatchRecord {
  at: number;
  mode: string;
  score: number;
  kills: number;
  merit: number;
  win: boolean;
}

export interface MeritProfile {
  version: 1;
  merit: number;
  matches: number;
  wins: number;
  kills: number;
  deaths: number;
  assists: number;
  captures: number;
  vehicleKills: number;
  scoreTotal: number;
  bestStreak: number;
  updatedAt: number;
  history: MeritMatchRecord[];
}

export interface MeritRankInfo {
  tierName: string;
  fullName: string;
  color: string;
  minMerit: number;
  nextMerit: number; // -1 for top rank
  progress01: number; // 0..1 within current major tier
  tierIndex: number;
}

export interface MeritMatchSummary {
  earned: number;
  beforeMerit: number;
  afterMerit: number;
  beforeName: string;
  afterName: string;
  promoted: boolean;
  rankAfter: MeritRankInfo;
}

export const MERIT_TIERS: { name: string; minMerit: number; color: string }[] = [
  { name: '青铜', minMerit: 0, color: '#cd8b52' },
  { name: '白银', minMerit: 1200, color: '#cbd5e1' },
  { name: '黄金', minMerit: 3200, color: '#f5c542' },
  { name: '铂金', minMerit: 6800, color: '#5eead4' },
  { name: '钻石', minMerit: 12500, color: '#7dd3fc' },
  { name: '大师', minMerit: 21000, color: '#c084fc' },
  { name: '宗师', minMerit: 33000, color: '#fb7185' },
  { name: '传奇统帅', minMerit: 50000, color: '#fbbf24' },
];

const SUB_DIVISIONS = ['V', 'IV', 'III', 'II', 'I'];

export function getMeritRank(merit: number): MeritRankInfo {
  const m = Number.isFinite(merit) ? Math.max(0, merit) : 0;
  let idx = 0;
  for (let i = 0; i < MERIT_TIERS.length; i++) {
    if (m >= MERIT_TIERS[i].minMerit) idx = i;
  }
  const tier = MERIT_TIERS[idx];
  const next = idx + 1 < MERIT_TIERS.length ? MERIT_TIERS[idx + 1] : null;
  if (!next) {
    return { tierName: tier.name, fullName: tier.name, color: tier.color, minMerit: tier.minMerit, nextMerit: -1, progress01: 1, tierIndex: idx };
  }
  const span = Math.max(1, next.minMerit - tier.minMerit);
  const p = Math.max(0, Math.min(0.9999, (m - tier.minMerit) / span));
  const divIdx = Math.min(4, Math.floor(p * 5));
  return {
    tierName: tier.name,
    fullName: `${tier.name} ${SUB_DIVISIONS[divIdx]}`,
    color: tier.color,
    minMerit: tier.minMerit,
    nextMerit: next.minMerit,
    progress01: Math.max(0, Math.min(1, (m - tier.minMerit) / span)),
    tierIndex: idx,
  };
}

const STORAGE_KEY = 'wz_merit_profile_v1';
const IDB_NAME = 'WarZoneMeritDB';
const IDB_STORE = 'career';
const IDB_KEY = 'career_profile';

export function defaultMeritProfile(): MeritProfile {
  return {
    version: 1, merit: 0, matches: 0, wins: 0, kills: 0, deaths: 0, assists: 0,
    captures: 0, vehicleKills: 0, scoreTotal: 0, bestStreak: 0, updatedAt: 0, history: [],
  };
}

function sanitizeProfile(raw: unknown): MeritProfile {
  const d = defaultMeritProfile();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Partial<MeritProfile>;
  const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);
  return {
    version: 1,
    merit: Math.floor(num(r.merit)),
    matches: Math.floor(num(r.matches)),
    wins: Math.floor(num(r.wins)),
    kills: Math.floor(num(r.kills)),
    deaths: Math.floor(num(r.deaths)),
    assists: Math.floor(num(r.assists)),
    captures: Math.floor(num(r.captures)),
    vehicleKills: Math.floor(num(r.vehicleKills)),
    scoreTotal: Math.floor(num(r.scoreTotal)),
    bestStreak: Math.floor(num(r.bestStreak)),
    updatedAt: num(r.updatedAt),
    history: Array.isArray(r.history) ? r.history.filter((h) => h && typeof h === 'object').slice(0, 20) : [],
  };
}

let cache: MeritProfile = (() => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return sanitizeProfile(JSON.parse(raw));
  } catch { /* ignore */ }
  return defaultMeritProfile();
})();

const listeners = new Set<() => void>();
let idbAvailable = true;

function notifyListeners(): void {
  for (const cb of listeners) {
    try { cb(); } catch { /* ignore */ }
  }
}

export function onMeritChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getMeritProfile(): MeritProfile {
  return cache;
}

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (!idbAvailable || typeof indexedDB === 'undefined') { resolve(null); return; }
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { idbAvailable = false; resolve(null); };
      req.onblocked = () => resolve(null);
    } catch {
      idbAvailable = false;
      resolve(null);
    }
  });
}

function idbRead(): Promise<MeritProfile | null> {
  return openIdb().then((db) => new Promise<MeritProfile | null>((resolve) => {
    if (!db) { resolve(null); return; }
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => {
        const val = req.result?.data;
        db.close();
        resolve(val ? sanitizeProfile(val) : null);
      };
      req.onerror = () => { try { db.close(); } catch { /* */ } resolve(null); };
    } catch {
      try { db.close(); } catch { /* */ }
      resolve(null);
    }
  }));
}

function idbWrite(profile: MeritProfile): Promise<void> {
  return openIdb().then((db) => new Promise<void>((resolve) => {
    if (!db) { resolve(); return; }
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({ key: IDB_KEY, data: profile });
      tx.oncomplete = () => { try { db.close(); } catch { /* */ } resolve(); };
      tx.onerror = () => { try { db.close(); } catch { /* */ } resolve(); };
      tx.onabort = () => { try { db.close(); } catch { /* */ } resolve(); };
    } catch {
      try { db.close(); } catch { /* */ }
      resolve();
    }
  }));
}

let idbQueue: Promise<void> = Promise.resolve();

function persist(profile: MeritProfile): void {
  cache = profile;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(profile)); } catch { /* ignore quota */ }
  // Serialize IndexedDB writes so rapid successive updates never overlap transactions on fresh connections.
  idbQueue = idbQueue.then(() => idbWrite(profile)).catch(() => {});
}

/** Resolves once all queued IndexedDB writes have committed. */
export function flushMeritWrites(): Promise<void> {
  return idbQueue;
}

let initPromise: Promise<MeritProfile> | null = null;

/** Loads the newest profile from IndexedDB (merging with the localStorage mirror) and resolves when synced. */
export function initMeritStore(): Promise<MeritProfile> {
  if (initPromise) return initPromise;
  initPromise = idbRead().then((fromIdb) => {
    const localUpdated = cache.updatedAt;
    const idbUpdated = fromIdb?.updatedAt ?? -1;
    if (fromIdb && idbUpdated >= localUpdated) {
      if (idbUpdated > localUpdated || fromIdb.merit !== cache.merit) {
        cache = fromIdb;
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cache)); } catch { /* */ }
      }
    } else if (localUpdated > idbUpdated) {
      // Seed/upgrade IndexedDB from newer localStorage record
      idbWrite(cache).catch(() => {});
    }
    notifyListeners();
    return cache;
  });
  return initPromise;
}

export interface MatchMeritInput {
  isPlayerMatch: boolean;
  score: number;
  kills: number;
  deaths: number;
  assists: number;
  captures: number;
  vehicleKills: number;
  bestStreak: number;
  winner: number; // -1 draw/forfeit, 0/1 team
  playerTeam: number;
  modeId: string;
  /** Minimum elapsed seconds or minimum score gate to prevent awarding for 0-second test/teardown stubs. */
  meaningful: boolean;
}

export function computeMeritEarned(input: MatchMeritInput): number {
  if (!input.isPlayerMatch || !input.meaningful) return 0;
  const winBonus = input.winner === input.playerTeam ? 160 : input.winner === -1 ? 70 : 40;
  return Math.round(input.score * 0.35 + input.kills * 10 + input.captures * 35 + input.vehicleKills * 45 + input.assists * 8 + winBonus);
}

export function awardMeritForMatch(input: MatchMeritInput): MeritMatchSummary {
  const before = cache.merit;
  const beforeName = getMeritRank(before).fullName;
  const earned = computeMeritEarned(input);
  const win = input.winner === input.playerTeam && input.winner !== -1;
  const after = before + earned;
  const next: MeritProfile = {
    ...cache,
    merit: after,
    matches: input.meaningful ? cache.matches + 1 : cache.matches,
    wins: input.meaningful && win ? cache.wins + 1 : cache.wins,
    kills: cache.kills + (input.meaningful ? input.kills : 0),
    deaths: cache.deaths + (input.meaningful ? input.deaths : 0),
    assists: cache.assists + (input.meaningful ? input.assists : 0),
    captures: cache.captures + (input.meaningful ? input.captures : 0),
    vehicleKills: cache.vehicleKills + (input.meaningful ? input.vehicleKills : 0),
    scoreTotal: cache.scoreTotal + (input.meaningful ? input.score : 0),
    bestStreak: Math.max(cache.bestStreak, input.meaningful ? input.bestStreak : 0),
    updatedAt: Date.now(),
    history: input.meaningful ? [{
      at: Date.now(), mode: input.modeId, score: input.score, kills: input.kills, merit: earned, win,
    }, ...cache.history].slice(0, 20) : cache.history,
  };
  persist(next);
  notifyListeners();
  const afterRank = getMeritRank(after);
  return {
    earned,
    beforeMerit: before,
    afterMerit: after,
    beforeName,
    afterName: afterRank.fullName,
    promoted: afterRank.tierIndex > getMeritRank(before).tierIndex || (afterRank.fullName !== beforeName && earned > 0),
    rankAfter: afterRank,
  };
}

/** Test/admin helper: overwrite profile (used by tests to verify persistence round-trip). */
export function setMeritProfileForTest(p: MeritProfile): void {
  persist(sanitizeProfile(p));
  notifyListeners();
}
