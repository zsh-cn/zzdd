import { clamp } from './math';

export type QualityLevel = 'low' | 'medium' | 'high';
export type DifficultyLevel = 'recruit' | 'standard' | 'elite';
export type ClassId = 'assault' | 'support' | 'engineer' | 'recon';

export interface GameSettings {
  sensitivity: number; // 0.2 ~ 5, multiplier
  adsSensitivityMult: number;
  volume: number; // 0 ~ 1
  fov: number; // 65 ~ 105
  quality: QualityLevel;
  difficulty: DifficultyLevel;
  squadSize: 16 | 24 | 32; // per team -> 32 / 48 / 64 total
  invertY: boolean;
  hudScale: number; // 0.85 ~ 1.15 peripheral HUD scale
}

const KEY = 'wz_settings_v1';

const DEFAULTS: GameSettings = {
  sensitivity: 1.0,
  adsSensitivityMult: 0.7,
  volume: 0.75,
  fov: 80,
  quality: 'medium',
  difficulty: 'standard',
  squadSize: 16,
  invertY: false,
  hudScale: 1,
};

export function loadSettings(): GameSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return sanitizeSettings({ ...DEFAULTS, ...parsed });
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULTS };
}

function finiteOr(v: unknown, fallback: number): number {
  // Number(null)/Number('') === 0 which would silently mute audio or zero sliders on corrupt JSON
  const n = (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function sanitizeSettings(s: GameSettings): GameSettings {
  return {
    sensitivity: clamp(finiteOr(s?.sensitivity, 1), 0.2, 5),
    adsSensitivityMult: clamp(finiteOr(s?.adsSensitivityMult, 0.7), 0.2, 1.5),
    volume: clamp(finiteOr(s?.volume, DEFAULTS.volume), 0, 1),
    fov: clamp(finiteOr(s?.fov, 80), 65, 105),
    quality: s.quality === 'low' || s.quality === 'high' ? s.quality : 'medium',
    difficulty: s.difficulty === 'recruit' || s.difficulty === 'elite' ? s.difficulty : 'standard',
    squadSize: s.squadSize === 32 ? 32 : s.squadSize === 24 ? 24 : 16,
    invertY: Boolean(s.invertY),
    hudScale: clamp(finiteOr(s?.hudScale, 1), 0.85, 1.15),
  };
}

export function saveSettings(s: GameSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(sanitizeSettings(s)));
  } catch {
    /* ignore */
  }
}
