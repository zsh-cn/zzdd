import type { WeaponCategory } from '../config/balance';
import type { ClassId } from '../core/settings';
import type { IconName } from '../ui/icons';

export type SlotId = 'muzzle' | 'barrel' | 'underbarrel' | 'optic' | 'tactical' | 'magazine' | 'stock' | 'grip' | 'ammo';
export const GUN_SLOTS: SlotId[] = ['muzzle', 'barrel', 'underbarrel', 'optic', 'tactical', 'magazine', 'stock', 'grip'];
export const ALL_SLOTS: SlotId[] = [...GUN_SLOTS, 'ammo'];

export const SLOT_LABELS: Record<SlotId, string> = {
  muzzle: '枪口装置',
  barrel: '枪管',
  underbarrel: '下挂导轨',
  optic: '光学瞄具',
  tactical: '战术配件',
  magazine: '供弹具',
  stock: '枪托',
  grip: '后握把',
  ammo: '特殊弹药',
};

export const SLOT_ICONS: Record<SlotId, IconName> = {
  muzzle: 'slot-muzzle',
  barrel: 'slot-barrel',
  underbarrel: 'slot-underbarrel',
  optic: 'slot-optic',
  tactical: 'slot-tactical',
  magazine: 'slot-magazine',
  stock: 'slot-stock',
  grip: 'slot-grip',
  ammo: 'slot-ammo',
};

export type FireMode = 'auto' | 'semi' | 'bolt' | 'pump';
export type OpticStyle = 'iron' | 'reddot' | 'holo' | 'reflex' | 'acog' | 'scope' | 'scope8';

export interface WeaponDef {
  id: string; // e.g. M4A1
  name: string; // display name
  category: WeaponCategory;
  caliber: string;
  tag: string;
  fireMode: FireMode;
  rpm: number;
  damageNear: number;
  damageFar: number;
  rangeNear: number;
  rangeFar: number;
  headshotMult: number;
  pellets: number;
  magSize: number;
  reloadTime: number; // seconds
  recoilV: number; // deg per shot
  recoilH: number; // deg per shot
  spreadHip: number; // deg cone
  spreadAds: number; // deg cone
  adsTime: number; // ms
  muzzleVelocity: number; // m/s
  noiseRadius: number; // m hearing radius for AI
  moveMult: number; // mobility multiplier (1.0 = full infantry speed)
  adsMoveMult: number;
  switchTime: number; // seconds
  armorPen: number; // 0..1 armor penetration & wall penetration factor
  vehicleDamage: number; // bullet damage vs armored vehicles (non-AT guns low, Barrett high)
  defaultOptic: string;
  lengthScale: number; // visual gun size scale
  desc: string;
}

export interface WeaponBuild {
  weaponId: string;
  attachments: Record<SlotId, string>;
  skin: string;
}

export interface AttachmentMods {
  // Multipliers (1 = unchanged)
  damageMult?: number;
  rangeMult?: number;
  recoilVMult?: number;
  recoilHMult?: number;
  spreadHipMult?: number;
  spreadAdsMult?: number;
  adsTimeMult?: number;
  reloadTimeMult?: number;
  noiseMult?: number;
  moveMult?: number;
  adsMoveMult?: number;
  magMult?: number;
  rpmMult?: number;
  swayMult?: number;
  switchTimeMult?: number;
  // Additives
  damageAdd?: number;
  adsTimeAdd?: number; // ms
  reloadAdd?: number; // s
  spreadAdsAdd?: number;
  magAdd?: number;
  velocityMult?: number;
  // Flags / special
  suppressor?: boolean;
  flashHider?: boolean;
  brakeVisual?: 'brake' | 'comp';
  suppressorIntegrated?: boolean;
  flashlight?: boolean;
  laser?: 'red' | 'green' | 'ir';
  laserVisibilityBonus?: number; // AI detection increase
  penetrationAdd?: number; // added to armorPen
  vehicleDamageMult?: number;
  hpAmmo?: boolean;
  apAmmo?: boolean;
  slugAmmo?: boolean;
  autoConversion?: boolean;
  forceFireMode?: FireMode;
  bipod?: boolean;
  glTube?: boolean;
  magStyle?: 'straight' | 'curved' | 'drum' | 'box' | 'thin';
  stockStyle?: 'std' | 'heavy' | 'light' | 'sniper' | 'none' | 'skeleton';
  gripStyle?: 'std' | 'angled' | 'ergo' | 'skeleton';
  muzzleStyle?: 'none' | 'suppressor' | 'suppressorShort' | 'suppressorLong' | 'flash' | 'brake' | 'comp';
  opticStyle?: OpticStyle;
  zoom?: number;
  variableZoom?: number[];
  zoomTimePenalty?: number;
  handlingAdd?: number;
}

export interface AttachmentDef {
  id: string;
  slot: SlotId;
  name: string;
  short: string; // compact label on slot chip
  desc: string;
  pros: string[];
  cons: string[];
  mods: AttachmentMods;
  // Restrictions: undefined means universal (subject to slot category rules)
  onlyCategories?: WeaponCategory[];
  excludeCategories?: WeaponCategory[];
  onlyClasses?: ClassId[];
  onlyWeapons?: string[];
}

export interface SkinDef {
  id: string;
  name: string;
  baseColor: string;
  accentColor: string;
  pattern?: 'camo' | 'digital' | 'stripe' | 'grid' | 'plain';
  metalColor: string;
}

export interface ComputedStats {
  def: WeaponDef;
  fireMode: FireMode;
  rpm: number;
  damageNear: number;
  damageFar: number;
  rangeNear: number;
  rangeFar: number;
  headshotMult: number;
  limbMult: number;
  pellets: number;
  spreadPelletMult: number;
  magSize: number;
  reserveAmmo: number;
  reloadTime: number;
  recoilV: number;
  recoilH: number;
  spreadHip: number;
  spreadAds: number;
  adsTime: number;
  muzzleVelocity: number;
  noiseRadius: number;
  moveMult: number;
  adsMoveMult: number;
  switchTime: number;
  armorPen: number;
  vehicleDamage: number;
  zoom: number;
  variableZoom?: number[];
  opticStyle: OpticStyle;
  swayMult: number;
  handling: number; // 0..100
  suppressed: boolean;
  suppressorIntegrated: boolean;
  flashlight: boolean;
  laser: 'red' | 'green' | 'ir' | null;
  laserVisibilityBonus: number;
  bipod: boolean;
  glTube: boolean;
  magStyle: string;
  stockStyle: string;
  gripStyle: string;
  muzzleStyle: string;
  bars: {
    damage: number;
    range: number;
    recoil: number;
    handling: number;
    hipfire: number;
    capacity: number;
    stealth: number;
  };
  ttkMs: { dist: number; ms: number; shots: number }[];
}
