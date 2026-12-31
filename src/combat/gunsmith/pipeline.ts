import type { WeaponBuild, ComputedStats, SlotId, AttachmentMods } from '../types';
import { GUN_SLOTS, ALL_SLOTS } from '../types';
import { getWeaponDef } from '../weapons';
import { DEFAULT_ATTACHMENT, getAttachment, getAttachmentsForSlot, SKIN_MAP } from '../attachments';
import { CLASSES } from '../../config/balance';
import type { ClassId } from '../../core/settings';
import { clamp } from '../../core/math';

export function defaultAttachmentsForWeapon(weaponId: string): Record<SlotId, string> {
  const def = getWeaponDef(weaponId);
  const res: Record<SlotId, string> = { ...DEFAULT_ATTACHMENT };
  res.optic = def.defaultOptic;
  return res;
}

export function createDefaultBuild(weaponId: string, skin = 'tactical_black'): WeaponBuild {
  return {
    weaponId,
    attachments: defaultAttachmentsForWeapon(weaponId),
    skin: SKIN_MAP.has(skin) ? skin : 'tactical_black',
  };
}

export function sanitizeBuild(build: WeaponBuild, classId?: ClassId): WeaponBuild {
  const def = getWeaponDef(build?.weaponId);
  const attachments = { ...(build?.attachments ?? ({} as Record<SlotId, string>)) };
  for (const slot of ALL_SLOTS) {
    const options = getAttachmentsForSlot(slot, def, classId);
    const ids = new Set(options.map((o) => o.id));
    if (!ids.has(attachments[slot])) {
      const fallback = slot === 'optic'
        ? (options.find((o) => o.id === def.defaultOptic)?.id ?? options[0]?.id ?? 'optic_iron')
        : (options.find((o) => o.id === DEFAULT_ATTACHMENT[slot])?.id ?? options[0]?.id ?? '');
      attachments[slot] = fallback;
    }
  }
  return {
    weaponId: def.id,
    attachments,
    skin: SKIN_MAP.has(build.skin) ? build.skin : 'tactical_black',
  };
}

interface MultAcc {
  damage: number; range: number; recoilV: number; recoilH: number;
  spreadHip: number; spreadAds: number; adsTime: number; reloadTime: number;
  noise: number; move: number; adsMove: number; mag: number; rpm: number; sway: number;
  velocity: number; switchTime: number;
}

export function computeStats(build: WeaponBuild, classId?: ClassId): ComputedStats {
  const def = getWeaponDef(build.weaponId);
  const m: MultAcc = {
    damage: 1, range: 1, recoilV: 1, recoilH: 1, spreadHip: 1, spreadAds: 1,
    adsTime: 1, reloadTime: 1, noise: 1, move: 1, adsMove: 1, mag: 1, rpm: 1,
    sway: 1, velocity: 1, switchTime: 1,
  };

  let dmgAdd = 0, adsTimeAdd = 0, reloadAdd = 0, spreadAdsAdd = 0, magAdd = 0;
  let penAdd = 0, vehDmgMult = 1, handlingAdd = 0;
  let suppressed = false, suppressorIntegrated = false, flashlight = false;
  let laser: ComputedStats['laser'] = null;
  let laserVisibilityBonus = 0;
  let bipod = false, glTube = false, slug = false;
  let fireMode = def.fireMode;
  let magStyle = def.category === 'AR' && (def.id === 'AK12' || def.id === 'AK47') ? 'curved' : def.category === 'LMG' ? 'box' : 'straight';
  let stockStyle = 'std';
  let gripStyle = 'std';
  let muzzleStyle = 'none';
  let opticStyle: ComputedStats['opticStyle'] = 'iron';
  let zoom = 1.1;
  let variableZoom: number[] | undefined;

  const applyMods = (mods: AttachmentMods) => {
    if (mods.damageMult !== undefined) m.damage *= mods.damageMult;
    if (mods.rangeMult !== undefined) m.range *= mods.rangeMult;
    if (mods.recoilVMult !== undefined) m.recoilV *= mods.recoilVMult;
    if (mods.recoilHMult !== undefined) m.recoilH *= mods.recoilHMult;
    if (mods.spreadHipMult !== undefined) m.spreadHip *= mods.spreadHipMult;
    if (mods.spreadAdsMult !== undefined) m.spreadAds *= mods.spreadAdsMult;
    if (mods.adsTimeMult !== undefined) m.adsTime *= mods.adsTimeMult;
    if (mods.reloadTimeMult !== undefined) m.reloadTime *= mods.reloadTimeMult;
    if (mods.noiseMult !== undefined) m.noise *= mods.noiseMult;
    if (mods.moveMult !== undefined) m.move *= mods.moveMult;
    if (mods.adsMoveMult !== undefined) m.adsMove *= mods.adsMoveMult;
    if (mods.magMult !== undefined) m.mag *= mods.magMult;
    if (mods.rpmMult !== undefined) m.rpm *= mods.rpmMult;
    if (mods.swayMult !== undefined) m.sway *= mods.swayMult;
    if (mods.velocityMult !== undefined) m.velocity *= mods.velocityMult;
    if (mods.switchTimeMult !== undefined) m.switchTime *= mods.switchTimeMult;

    if (mods.damageAdd !== undefined) dmgAdd += mods.damageAdd;
    if (mods.adsTimeAdd !== undefined) adsTimeAdd += mods.adsTimeAdd;
    if (mods.reloadAdd !== undefined) reloadAdd += mods.reloadAdd;
    if (mods.spreadAdsAdd !== undefined) spreadAdsAdd += mods.spreadAdsAdd;
    if (mods.magAdd !== undefined) magAdd += mods.magAdd;
    if (mods.penetrationAdd !== undefined) penAdd += mods.penetrationAdd;
    if (mods.vehicleDamageMult !== undefined) vehDmgMult *= mods.vehicleDamageMult;
    if (mods.handlingAdd !== undefined) handlingAdd += mods.handlingAdd;

    if (mods.suppressor) suppressed = true;
    if (mods.suppressorIntegrated) suppressorIntegrated = true;
    if (mods.flashlight) flashlight = true;
    if (mods.laser) laser = mods.laser;
    if (mods.laserVisibilityBonus !== undefined) laserVisibilityBonus = Math.max(laserVisibilityBonus, mods.laserVisibilityBonus);
    if (mods.bipod) bipod = true;
    if (mods.glTube) glTube = true;
    if (mods.slugAmmo) slug = true;
    if (mods.autoConversion) fireMode = 'auto';
    if (mods.forceFireMode) fireMode = mods.forceFireMode;
    if (mods.magStyle) magStyle = mods.magStyle;
    if (mods.stockStyle) stockStyle = mods.stockStyle;
    if (mods.gripStyle) gripStyle = mods.gripStyle;
    if (mods.muzzleStyle && mods.muzzleStyle !== 'none') muzzleStyle = mods.muzzleStyle;
    else if (mods.muzzleStyle === 'none' && mods === getAttachment(DEFAULT_ATTACHMENT.muzzle)?.mods) muzzleStyle = 'none';
    if (mods.opticStyle) opticStyle = mods.opticStyle;
    if (mods.zoom !== undefined) zoom = mods.zoom;
    if (mods.variableZoom) {
      variableZoom = mods.variableZoom;
      zoom = mods.variableZoom[0];
    }
  };

  // Apply muzzle style reset if default muzzle selected
  for (const slot of ALL_SLOTS) {
    const id = build.attachments[slot];
    const att = getAttachment(id);
    if (!att) continue;
    if (slot === 'muzzle' && att.mods.muzzleStyle === 'none') muzzleStyle = 'none';
    if (slot === 'optic' && !att.mods.variableZoom) variableZoom = undefined;
    applyMods(att.mods);
  }

  const handling = clamp(60 + handlingAdd, 20, 95);
  const handlingAdsFactor = clamp(1 - (handling - 60) * 0.0032, 0.84, 1.2);

  let pellets = def.pellets;
  let spreadPelletMult = 1;
  let damageNear = (def.damageNear * m.damage + dmgAdd);
  let damageFar = (def.damageFar * m.damage + dmgAdd * 0.75);
  let rangeNear = def.rangeNear * m.range;
  let rangeFar = def.rangeFar * m.range;
  let spreadHip = def.spreadHip * m.spreadHip;
  let spreadAds = def.spreadAds * m.spreadAds + spreadAdsAdd;
  let recoilV = def.recoilV * m.recoilV;
  let headshotMult = def.headshotMult;
  let magSize = def.magSize * m.mag + magAdd;
  let rpm = def.rpm * m.rpm;
  let recoilRecoveryNote = 1;

  if (slug && def.pellets > 1) {
    const baseNearTotal = def.damageNear * def.pellets;
    const baseFarTotal = def.damageFar * def.pellets;
    pellets = 1;
    spreadPelletMult = 0;
    damageNear = baseNearTotal * 0.68 * m.damage;
    damageFar = baseFarTotal * 0.68 * m.damage;
    rangeNear *= 2.5;
    rangeFar *= 2.8;
    spreadAds = 0.32;
    spreadHip = spreadHip * 0.55;
    recoilV *= 1.15;
    headshotMult = 1.8;
  }

  if (def.id === 'Glock18' && fireMode === 'auto') {
    rpm = Math.max(rpm, 1150);
  }

  if (fireMode === 'semi') rpm = Math.min(rpm, 420);
  rpm = clamp(rpm, 35, 1350);

  const adsTime = clamp((def.adsTime * m.adsTime + adsTimeAdd) * handlingAdsFactor, 85, 720);
  const reloadTime = clamp(def.reloadTime * m.reloadTime + reloadAdd, 0.8, 9);
  magSize = clamp(Math.round(magSize), 1, 300);
  spreadHip = clamp(spreadHip, 0.1, 18);
  spreadAds = clamp(spreadAds, 0.01, 10);
  recoilV = clamp(recoilV, 0.15, 12);
  const recoilH = clamp(def.recoilH * m.recoilH, 0.05, 6);

  rangeNear = Math.max(4, rangeNear);
  rangeFar = Math.max(rangeNear + 5, rangeFar);

  const reserveMagsBase = def.category === 'LMG' ? 4 : def.category === 'SR' ? 10 : def.category === 'SG' ? 5 : def.category === 'HG' ? 5 : 6;
  const reserveAmmo = Math.round(magSize * reserveMagsBase * (classId === 'support' ? 1.4 : 1));

  const noiseRadius = clamp(def.noiseRadius * m.noise, 30, 500);
  const armorPen = clamp(def.armorPen + penAdd, 0, 1.2);
  const vehicleDamage = def.vehicleDamage * vehDmgMult;

  const damageAt = (d: number) => {
    if (d <= rangeNear) return damageNear * pellets;
    if (d >= rangeFar) return damageFar * pellets;
    return damageNear * pellets + ((damageFar - damageNear) * pellets * (d - rangeNear)) / (rangeFar - rangeNear);
  };
  const intervalSec = 60 / rpm;
  const ttkMs = [0, 10, 20, 30, 40, 50].map((dist) => {
    const shots = Math.max(1, Math.ceil(100 / Math.max(1, damageAt(dist))));
    const ms = shots <= 1 ? 0 : Math.round((shots - 1) * intervalSec * 1000);
    return { dist, ms, shots };
  });

  const effCloseDmg = damageNear * pellets;
  const dps = effCloseDmg * rpm / 60;
  const bars = {
    damage: clamp(Math.round(effCloseDmg * 0.42 + dps * 0.045), 8, 100),
    range: clamp(Math.round(rangeNear * 0.62 + (rangeFar - rangeNear) * 0.22), 5, 100),
    recoil: clamp(Math.round(102 - (recoilV * 12.5 + recoilH * 11)), 5, 100),
    handling: clamp(Math.round(100 - (adsTime - 140) * 0.16 + (handling - 60) * 0.5), 5, 100),
    hipfire: clamp(Math.round(105 - spreadHip * (def.pellets > 1 && pellets > 1 ? 6 : 13)), 5, 100),
    capacity: clamp(Math.round(magSize * (def.category === 'LMG' ? 0.85 : def.category === 'SG' ? 3.6 : def.category === 'HG' ? 3.5 : 1.6)), 5, 100),
    stealth: clamp(Math.round(105 - (noiseRadius / 360) * 95), 5, 100),
  };

  // Suppressor visual style fallback if muzzle attachment didn't specify style
  if (suppressed && muzzleStyle === 'none') muzzleStyle = suppressorIntegrated ? 'suppressorLong' : 'suppressor';

  return {
    def,
    fireMode,
    rpm: Math.round(rpm),
    damageNear: Math.round(damageNear * 10) / 10,
    damageFar: Math.round(damageFar * 10) / 10,
    rangeNear: Math.round(rangeNear),
    rangeFar: Math.round(rangeFar),
    headshotMult,
    limbMult: 0.86,
    pellets,
    spreadPelletMult,
    magSize,
    reserveAmmo,
    reloadTime: Math.round(reloadTime * 100) / 100,
    recoilV: Math.round(recoilV * 100) / 100,
    recoilH: Math.round(recoilH * 100) / 100,
    spreadHip: Math.round(spreadHip * 100) / 100,
    spreadAds: Math.round(spreadAds * 100) / 100,
    adsTime: Math.round(adsTime),
    muzzleVelocity: Math.round(def.muzzleVelocity * m.velocity),
    noiseRadius: Math.round(noiseRadius),
    moveMult: Math.round(clamp(def.moveMult * m.move, 0.5, 1.3) * 1000) / 1000,
    adsMoveMult: Math.round(clamp(def.adsMoveMult * m.adsMove, 0.15, 1.0) * 1000) / 1000,
    switchTime: Math.round(clamp(def.switchTime * m.switchTime * (0.85 + (handling / 300)), 0.15, 1.2) * 100) / 100,
    armorPen,
    vehicleDamage: Math.round(vehicleDamage * 10) / 10,
    zoom,
    variableZoom,
    opticStyle,
    swayMult: clamp(m.sway, 0.4, 2),
    handling: Math.round(handling),
    suppressed,
    suppressorIntegrated,
    flashlight,
    laser,
    laserVisibilityBonus: clamp(laserVisibilityBonus, 0, 0.5),
    bipod,
    glTube,
    magStyle,
    stockStyle,
    gripStyle,
    muzzleStyle,
    bars,
    ttkMs,
  };
}

export function damageAtDistance(stats: ComputedStats, distance: number, headshot = false, limb = false): number {
  const base = distance <= stats.rangeNear
    ? stats.damageNear
    : distance >= stats.rangeFar
      ? stats.damageFar
      : stats.damageNear + ((stats.damageFar - stats.damageNear) * (distance - stats.rangeNear)) / (stats.rangeFar - stats.rangeNear);
  const mult = headshot ? stats.headshotMult : limb ? stats.limbMult : 1;
  return Math.max(1, Math.round(base * mult));
}

export interface TemplateDef {
  id: string;
  name: string;
  desc: string;
  overrides: Partial<Record<SlotId, string>>;
  preferred: Partial<Record<SlotId, string[]>>; // fallback chain if override unavailable
}

export const GUNSMITH_TEMPLATES: TemplateDef[] = [
  {
    id: 'laser_mid',
    name: '满配激光中距',
    desc: '极致后坐控制与中距精度，激光稳健流派',
    overrides: {},
    preferred: {
      muzzle: ['muz_brake', 'muz_deltabrake', 'muz_comp'],
      barrel: ['bar_mid', 'bar_longheavy', 'bar_forged'],
      underbarrel: ['ub_vert', 'ub_heavy'],
      optic: ['optic_acog3', 'optic_2x', 'optic_micro15'],
      tactical: ['tac_peq15', 'tac_ir'],
      stock: ['stk_heavy'],
      grip: ['grp_rubber'],
    },
  },
  {
    id: 'stealth_night',
    name: '消音暗夜偷袭',
    desc: '枪声暴露半径缩小约 70%，幽灵般渗透敌后',
    overrides: { ammo: 'ammo_std' },
    preferred: {
      muzzle: ['muz_intsupp', 'muz_supp', 'muz_lightsupp'],
      barrel: ['bar_mid', 'bar_std'],
      optic: ['optic_holo', 'optic_reddot'],
      tactical: ['tac_ir', 'tac_peq15'],
      magazine: ['mag_ext', 'mag_std'],
      stock: ['stk_heavy'],
      grip: ['grp_rubber'],
    },
  },
  {
    id: 'cqb_hipfire',
    name: '近战跑打腰射',
    desc: '超快开镜 + 激光腰射流，巷战近身无解',
    overrides: {},
    preferred: {
      muzzle: ['muz_comp', 'muz_lightsupp'],
      barrel: ['bar_micro', 'bar_short'],
      underbarrel: ['ub_handstop', 'ub_angled'],
      optic: ['optic_holo', 'optic_reddot'],
      tactical: ['tac_peq15g', 'tac_peq15'],
      magazine: ['mag_ext', 'mag_fast'],
      stock: ['stk_none', 'stk_light'],
      grip: ['grp_ergo'],
    },
  },
  {
    id: 'long_range',
    name: '远射高精度',
    desc: '长枪管高倍镜，远程点射与架枪压制',
    overrides: {},
    preferred: {
      muzzle: ['muz_heavybrake', 'muz_brake'],
      barrel: ['bar_sniper', 'bar_longheavy'],
      underbarrel: ['ub_bipod', 'ub_vert'],
      optic: ['optic_scope6', 'optic_scope4', 'optic_acog3'],
      stock: ['stk_sniper', 'stk_heavy'],
      grip: ['grp_rubber'],
    },
  },
  {
    id: 'ap_breach',
    name: '穿甲重装突破',
    desc: 'AP 穿甲弹强化对掩体与轻装甲毁伤',
    overrides: { ammo: 'ammo_ap' },
    preferred: {
      muzzle: ['muz_deltabrake', 'muz_comp'],
      barrel: ['bar_longheavy', 'bar_std'],
      underbarrel: ['ub_heavy', 'ub_vert'],
      magazine: ['mag_largeext', 'mag_ext'],
      stock: ['stk_balanced', 'stk_heavy'],
      grip: ['grp_rubber'],
    },
  },
  {
    id: 'factory',
    name: '原厂标准配置',
    desc: '恢复枪械出厂默认属性',
    overrides: {},
    preferred: {},
  },
];

export function applyTemplate(build: WeaponBuild, templateId: string, classId?: ClassId): WeaponBuild {
  const tpl = GUNSMITH_TEMPLATES.find((t) => t.id === templateId);
  const def = getWeaponDef(build.weaponId);
  const next: WeaponBuild = {
    weaponId: def.id,
    attachments: { ...defaultAttachmentsForWeapon(def.id), ...build.attachments },
    skin: build.skin,
  };
  if (!tpl) return next;
  if (templateId === 'factory') {
    next.attachments = defaultAttachmentsForWeapon(def.id);
    return next;
  }
  const pickFrom = (slot: SlotId, wanted: string[]) => {
    const options = getAttachmentsForSlot(slot, def, classId);
    const ids = new Set(options.map((o) => o.id));
    for (const w of wanted) if (ids.has(w)) return w;
    return null;
  };
  for (const [slotKey, wanted] of Object.entries(tpl.preferred)) {
    const slot = slotKey as SlotId;
    if (slot === 'optic' && (def.category === 'SR' || def.category === 'DMR') && templateId !== 'cqb_hipfire' && templateId !== 'long_range') {
      // keep special sniper defaults except CQB / dedicated long-range scope template
      continue;
    }
    const chosen = pickFrom(slot, wanted);
    if (chosen) next.attachments[slot] = chosen;
  }
  for (const [slotKey, attId] of Object.entries(tpl.overrides)) {
    const slot = slotKey as SlotId;
    const options = getAttachmentsForSlot(slot, def, classId);
    if (options.some((o) => o.id === attId)) next.attachments[slot] = attId;
  }
  return sanitizeBuild(next, classId);
}

export function classAllowsWeapon(classId: ClassId, weaponId: string, isSecondary = false): boolean {
  const def = getWeaponDef(weaponId);
  if (isSecondary) return def.category === 'HG';
  return CLASSES[classId].allowedPrimary.includes(def.category);
}
