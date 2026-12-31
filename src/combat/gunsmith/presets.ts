import type { WeaponBuild } from '../types';
import type { ClassId } from '../../core/settings';
import { CLASSES, CLASS_LIST } from '../../config/balance';
import { createDefaultBuild, sanitizeBuild, classAllowsWeapon } from './pipeline';

const PRESETS_KEY = 'wz_gunsmith_presets_v1';
const LOADOUT_KEY = 'wz_class_loadouts_v1';
export const MAX_CUSTOM_PRESETS = 5;

export interface CustomPreset {
  name: string;
  build: WeaponBuild;
  createdAt: number;
}

type PresetStore = Record<string, CustomPreset[]>;

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJSON(key: string, val: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    /* ignore quota */
  }
}

export function getCustomPresets(weaponId: string): CustomPreset[] {
  const store = readJSON<PresetStore>(PRESETS_KEY, {});
  const list = store && typeof store === 'object' ? store[weaponId] : undefined;
  if (!Array.isArray(list)) return [];
  return list
    .filter((it) => !!it && typeof it.name === 'string' && !!it.build && typeof it.build.weaponId === 'string' && it.build.weaponId === weaponId)
    .slice(0, MAX_CUSTOM_PRESETS);
}

export function saveCustomPreset(weaponId: string, name: string, build: WeaponBuild, slotIndex?: number): { ok: boolean; msg: string } {
  const store = readJSON<PresetStore>(PRESETS_KEY, {});
  const list = Array.isArray(store[weaponId]) ? store[weaponId].slice(0, MAX_CUSTOM_PRESETS) : [];
  const trimmed = (name || '').trim().slice(0, 20) || `${weaponId} 方案 ${list.length + 1}`;
  if (typeof slotIndex === 'number' && slotIndex >= 0 && slotIndex < MAX_CUSTOM_PRESETS) {
    if (slotIndex < list.length) {
      list[slotIndex] = { name: trimmed, build: { ...build, weaponId }, createdAt: Date.now() };
    } else {
      while (list.length < slotIndex) list.push({ name: `空方案`, build: createDefaultBuild(weaponId), createdAt: Date.now() });
      list.push({ name: trimmed, build: { ...build, weaponId }, createdAt: Date.now() });
    }
  } else {
    if (list.length >= MAX_CUSTOM_PRESETS) return { ok: false, msg: `每把枪最多保存 ${MAX_CUSTOM_PRESETS} 套方案，请先覆盖或删除旧方案` };
    list.push({ name: trimmed, build: { ...build, weaponId }, createdAt: Date.now() });
  }
  store[weaponId] = list;
  writeJSON(PRESETS_KEY, store);
  return { ok: true, msg: `已保存改装方案「${trimmed}」` };
}

export function deleteCustomPreset(weaponId: string, index: number): void {
  const store = readJSON<PresetStore>(PRESETS_KEY, {});
  const list = store[weaponId];
  if (Array.isArray(list) && index >= 0 && index < list.length) {
    list.splice(index, 1);
    store[weaponId] = list;
    writeJSON(PRESETS_KEY, store);
  }
}

export interface ClassLoadout {
  primary: WeaponBuild;
  secondary: WeaponBuild;
}

export type AllLoadouts = Record<ClassId, ClassLoadout>;

export function defaultLoadoutForClass(classId: ClassId): ClassLoadout {
  const cls = CLASSES[classId];
  return {
    primary: createDefaultBuild(cls.defaultPrimary),
    secondary: createDefaultBuild(cls.defaultSecondary),
  };
}

export function loadAllClassLoadouts(): AllLoadouts {
  const raw = readJSON<Partial<AllLoadouts>>(LOADOUT_KEY, {});
  const out = {} as AllLoadouts;
  for (const cls of CLASS_LIST) {
    const cid = cls.id;
    const base = defaultLoadoutForClass(cid);
    const saved = raw[cid];
    if (saved) {
      try {
        const pBuild = sanitizeBuild(saved.primary, cid);
        const sBuild = sanitizeBuild(saved.secondary, cid);
        out[cid] = {
          primary: classAllowsWeapon(cid, pBuild.weaponId, false) ? pBuild : base.primary,
          secondary: classAllowsWeapon(cid, sBuild.weaponId, true) ? sBuild : base.secondary,
        };
      } catch {
        out[cid] = base;
      }
    } else {
      out[cid] = base;
    }
  }
  return out;
}

export function saveAllClassLoadouts(loadouts: AllLoadouts): void {
  writeJSON(LOADOUT_KEY, loadouts);
}
