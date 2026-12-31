import type { WeaponDef } from './types';
import type { WeaponCategory } from '../config/balance';

export const WEAPONS: WeaponDef[] = [
  // ── AR (7) ──────────────────────────────────────────────────────────
  {
    id: 'M4A1', name: 'M4A1', category: 'AR', caliber: '5.56×45mm', tag: '均衡主力', fireMode: 'auto', rpm: 800,
    damageNear: 28, damageFar: 20, rangeNear: 32, rangeFar: 75, headshotMult: 1.8, pellets: 1, magSize: 30,
    reloadTime: 2.1, recoilV: 0.92, recoilH: 0.42, spreadHip: 2.4, spreadAds: 0.22, adsTime: 220, muzzleVelocity: 880,
    noiseRadius: 230, moveMult: 1.0, adsMoveMult: 0.55, switchTime: 0.42, armorPen: 0.35, vehicleDamage: 3.5,
    defaultOptic: 'optic_reddot', lengthScale: 1.0, desc: '经典模块化卡宾枪，全距离均衡，改装流派极其丰富。',
  },
  {
    id: 'HK416', name: 'HK416', category: 'AR', caliber: '5.56×45mm', tag: '中距激光', fireMode: 'auto', rpm: 850,
    damageNear: 28, damageFar: 21, rangeNear: 31, rangeFar: 72, headshotMult: 1.8, pellets: 1, magSize: 30,
    reloadTime: 2.1, recoilV: 0.86, recoilH: 0.34, spreadHip: 2.4, spreadAds: 0.2, adsTime: 210, muzzleVelocity: 890,
    noiseRadius: 230, moveMult: 1.0, adsMoveMult: 0.55, switchTime: 0.42, armorPen: 0.36, vehicleDamage: 3.5,
    defaultOptic: 'optic_reddot', lengthScale: 1.0, desc: '短行程活塞结构，后坐柔和指向精准，中远距离稳枪流首选。',
  },
  {
    id: 'AK12', name: 'AK-12', category: 'AR', caliber: '5.45×39mm', tag: '精准俄系', fireMode: 'auto', rpm: 700,
    damageNear: 30, damageFar: 21, rangeNear: 36, rangeFar: 85, headshotMult: 1.8, pellets: 1, magSize: 30,
    reloadTime: 2.2, recoilV: 1.02, recoilH: 0.44, spreadHip: 2.5, spreadAds: 0.2, adsTime: 230, muzzleVelocity: 880,
    noiseRadius: 240, moveMult: 0.99, adsMoveMult: 0.53, switchTime: 0.44, armorPen: 0.38, vehicleDamage: 4,
    defaultOptic: 'optic_reddot', lengthScale: 1.02, desc: '现代化 AK 平台，精度与射程出色，适合中距点射与半改。',
  },
  {
    id: 'AK47', name: 'AK-47', category: 'AR', caliber: '7.62×39mm', tag: '经典重锤', fireMode: 'auto', rpm: 600,
    damageNear: 36, damageFar: 26, rangeNear: 38, rangeFar: 90, headshotMult: 1.85, pellets: 1, magSize: 30,
    reloadTime: 2.4, recoilV: 1.52, recoilH: 0.82, spreadHip: 2.8, spreadAds: 0.26, adsTime: 250, muzzleVelocity: 715,
    noiseRadius: 260, moveMult: 0.97, adsMoveMult: 0.5, switchTime: 0.46, armorPen: 0.45, vehicleDamage: 4.5,
    defaultOptic: 'optic_iron', lengthScale: 1.04, desc: '大口径高伤搭配明显后坐力，控制得当即可两三枪带走敌人。',
  },
  {
    id: 'SCARH', name: 'SCAR-H', category: 'AR', caliber: '7.62×51mm', tag: '7.62 重口径', fireMode: 'auto', rpm: 550,
    damageNear: 40, damageFar: 29, rangeNear: 40, rangeFar: 95, headshotMult: 1.85, pellets: 1, magSize: 20,
    reloadTime: 2.3, recoilV: 1.42, recoilH: 0.58, spreadHip: 2.8, spreadAds: 0.24, adsTime: 240, muzzleVelocity: 800,
    noiseRadius: 265, moveMult: 0.97, adsMoveMult: 0.5, switchTime: 0.45, armorPen: 0.5, vehicleDamage: 5,
    defaultOptic: 'optic_reddot', lengthScale: 1.03, desc: '全威力战斗步枪，三枪致死区间广，中近距离威慑力极强。',
  },
  {
    id: 'QBZ191', name: 'QBZ-191', category: 'AR', caliber: '5.8×42mm', tag: '新锐快反', fireMode: 'auto', rpm: 780,
    damageNear: 29, damageFar: 21, rangeNear: 34, rangeFar: 82, headshotMult: 1.8, pellets: 1, magSize: 30,
    reloadTime: 1.95, recoilV: 0.82, recoilH: 0.38, spreadHip: 2.3, spreadAds: 0.2, adsTime: 198, muzzleVelocity: 930,
    noiseRadius: 225, moveMult: 1.03, adsMoveMult: 0.58, switchTime: 0.4, armorPen: 0.38, vehicleDamage: 3.5,
    defaultOptic: 'optic_reddot', lengthScale: 0.96, desc: '新一代突击步枪，开镜快、换弹快、人机工效出色。',
  },
  {
    id: 'AUGA3', name: 'AUG A3', category: 'AR', caliber: '5.56×45mm', tag: '自带低倍镜', fireMode: 'auto', rpm: 720,
    damageNear: 28, damageFar: 20, rangeNear: 38, rangeFar: 86, headshotMult: 1.8, pellets: 1, magSize: 30,
    reloadTime: 2.35, recoilV: 0.76, recoilH: 0.3, spreadHip: 2.5, spreadAds: 0.18, adsTime: 225, muzzleVelocity: 950,
    noiseRadius: 225, moveMult: 0.99, adsMoveMult: 0.55, switchTime: 0.45, armorPen: 0.36, vehicleDamage: 3.5,
    defaultOptic: 'optic_acog15', lengthScale: 0.95, desc: '无托结构高初速，原厂自带 1.5 倍导轨瞄具，可换装高倍镜。',
  },

  // ── SMG (4) ─────────────────────────────────────────────────────────
  {
    id: 'MP5A3', name: 'MP5A3', category: 'SMG', caliber: '9×19mm', tag: '新手友好', fireMode: 'auto', rpm: 800,
    damageNear: 26, damageFar: 17, rangeNear: 19, rangeFar: 46, headshotMult: 1.8, pellets: 1, magSize: 30,
    reloadTime: 2.0, recoilV: 0.54, recoilH: 0.28, spreadHip: 1.65, spreadAds: 0.26, adsTime: 175, muzzleVelocity: 400,
    noiseRadius: 200, moveMult: 1.06, adsMoveMult: 0.68, switchTime: 0.34, armorPen: 0.2, vehicleDamage: 2,
    defaultOptic: 'optic_reddot', lengthScale: 0.8, desc: '低后坐高容错，腰射精准，巷战入门与进阶皆宜。',
  },
  {
    id: 'Vector', name: 'Vector .45', category: 'SMG', caliber: '.45 ACP', tag: '近战蒸发', fireMode: 'auto', rpm: 1120,
    damageNear: 25, damageFar: 15, rangeNear: 14, rangeFar: 35, headshotMult: 1.75, pellets: 1, magSize: 25,
    reloadTime: 2.05, recoilV: 0.92, recoilH: 0.52, spreadHip: 1.8, spreadAds: 0.32, adsTime: 165, muzzleVelocity: 260,
    noiseRadius: 210, moveMult: 1.08, adsMoveMult: 0.7, switchTime: 0.33, armorPen: 0.18, vehicleDamage: 1.8,
    defaultOptic: 'optic_reddot', lengthScale: 0.72, desc: '1100+ RPM 恐怖近战射速瞬间蒸发敌人，弹匣较小依赖扩容。',
  },
  {
    id: 'UMP45', name: 'UMP45', category: 'SMG', caliber: '.45 ACP', tag: '慢射高伤', fireMode: 'auto', rpm: 650,
    damageNear: 36, damageFar: 23, rangeNear: 21, rangeFar: 48, headshotMult: 1.8, pellets: 1, magSize: 25,
    reloadTime: 2.15, recoilV: 0.84, recoilH: 0.38, spreadHip: 1.9, spreadAds: 0.25, adsTime: 190, muzzleVelocity: 260,
    noiseRadius: 205, moveMult: 1.05, adsMoveMult: 0.66, switchTime: 0.35, armorPen: 0.22, vehicleDamage: 2.2,
    defaultOptic: 'optic_reddot', lengthScale: 0.82, desc: '慢射速大口径冲锋枪，单发伤害接近步枪，上手简单。',
  },
  {
    id: 'P90', name: 'P90', category: 'SMG', caliber: '5.7×28mm', tag: '50发导轨', fireMode: 'auto', rpm: 900,
    damageNear: 24, damageFar: 16, rangeNear: 21, rangeFar: 50, headshotMult: 1.8, pellets: 1, magSize: 50,
    reloadTime: 2.4, recoilV: 0.64, recoilH: 0.4, spreadHip: 1.75, spreadAds: 0.28, adsTime: 180, muzzleVelocity: 715,
    noiseRadius: 210, moveMult: 1.06, adsMoveMult: 0.66, switchTime: 0.35, armorPen: 0.42, vehicleDamage: 2.2,
    defaultOptic: 'optic_reddot', lengthScale: 0.78, desc: '50 发大容量顶置弹匣配导轨瞄具，穿甲性能在冲锋枪中拔尖。',
  },

  // ── LMG (3) ─────────────────────────────────────────────────────────
  {
    id: 'M249', name: 'M249 SAW', category: 'LMG', caliber: '5.56×45mm', tag: '100发弹链', fireMode: 'auto', rpm: 820,
    damageNear: 28, damageFar: 22, rangeNear: 40, rangeFar: 95, headshotMult: 1.8, pellets: 1, magSize: 100,
    reloadTime: 5.2, recoilV: 1.05, recoilH: 0.65, spreadHip: 4.5, spreadAds: 0.42, adsTime: 320, muzzleVelocity: 915,
    noiseRadius: 280, moveMult: 0.88, adsMoveMult: 0.38, switchTime: 0.62, armorPen: 0.4, vehicleDamage: 4.2,
    defaultOptic: 'optic_holo', lengthScale: 1.12, desc: '100 发弹链均衡机枪，蹲下或架枪后后坐力大幅降低。',
  },
  {
    id: 'PKM', name: 'PKM', category: 'LMG', caliber: '7.62×54R', tag: '高压制重弹', fireMode: 'auto', rpm: 650,
    damageNear: 34, damageFar: 26, rangeNear: 45, rangeFar: 110, headshotMult: 1.85, pellets: 1, magSize: 100,
    reloadTime: 5.6, recoilV: 1.32, recoilH: 0.68, spreadHip: 4.8, spreadAds: 0.4, adsTime: 340, muzzleVelocity: 825,
    noiseRadius: 290, moveMult: 0.85, adsMoveMult: 0.36, switchTime: 0.65, armorPen: 0.52, vehicleDamage: 5.5,
    defaultOptic: 'optic_iron', lengthScale: 1.15, desc: '通用机枪重火力，远距伤害衰减低，压制冲锋的不二之选。',
  },
  {
    id: 'MG3', name: 'MG3', category: 'LMG', caliber: '7.62×51mm', tag: '1200泼水', fireMode: 'auto', rpm: 1200,
    damageNear: 25, damageFar: 18, rangeNear: 30, rangeFar: 75, headshotMult: 1.8, pellets: 1, magSize: 100,
    reloadTime: 5.0, recoilV: 1.62, recoilH: 1.02, spreadHip: 5.5, spreadAds: 0.6, adsTime: 330, muzzleVelocity: 820,
    noiseRadius: 300, moveMult: 0.88, adsMoveMult: 0.36, switchTime: 0.64, armorPen: 0.48, vehicleDamage: 4.5,
    defaultOptic: 'optic_iron', lengthScale: 1.14, desc: '1200 RPM 撕布机火力，后坐剧烈需配合脚架与卧姿使用。',
  },

  // ── DMR (3) ─────────────────────────────────────────────────────────
  {
    id: 'SVD', name: 'SVD', category: 'DMR', caliber: '7.62×54R', tag: '中远点射', fireMode: 'semi', rpm: 260,
    damageNear: 58, damageFar: 44, rangeNear: 80, rangeFar: 180, headshotMult: 1.9, pellets: 1, magSize: 10,
    reloadTime: 2.7, recoilV: 2.6, recoilH: 0.6, spreadHip: 4.2, spreadAds: 0.09, adsTime: 310, muzzleVelocity: 830,
    noiseRadius: 280, moveMult: 0.94, adsMoveMult: 0.45, switchTime: 0.5, armorPen: 0.58, vehicleDamage: 8,
    defaultOptic: 'optic_acog3', lengthScale: 1.18, desc: '经典精确射手步枪，中远距离半自动点射两枪致命。',
  },
  {
    id: 'M110', name: 'M110 SASS', category: 'DMR', caliber: '7.62×51mm', tag: '消音精准', fireMode: 'semi', rpm: 290,
    damageNear: 54, damageFar: 42, rangeNear: 85, rangeFar: 190, headshotMult: 1.9, pellets: 1, magSize: 20,
    reloadTime: 2.6, recoilV: 2.05, recoilH: 0.48, spreadHip: 3.8, spreadAds: 0.08, adsTime: 290, muzzleVelocity: 815,
    noiseRadius: 275, moveMult: 0.94, adsMoveMult: 0.45, switchTime: 0.5, armorPen: 0.55, vehicleDamage: 7,
    defaultOptic: 'optic_scope4', lengthScale: 1.16, desc: '20 发弹匣高精度连狙，配合消音器化身暗夜死神。',
  },
  {
    id: 'SKS', name: 'SKS', category: 'DMR', caliber: '7.62×39mm', tag: '可扩20发', fireMode: 'semi', rpm: 280,
    damageNear: 56, damageFar: 42, rangeNear: 65, rangeFar: 155, headshotMult: 1.9, pellets: 1, magSize: 10,
    reloadTime: 2.4, recoilV: 2.2, recoilH: 0.7, spreadHip: 3.6, spreadAds: 0.1, adsTime: 275, muzzleVelocity: 735,
    noiseRadius: 265, moveMult: 0.96, adsMoveMult: 0.48, switchTime: 0.46, armorPen: 0.45, vehicleDamage: 6.5,
    defaultOptic: 'optic_reddot', lengthScale: 1.08, desc: '经典半自动步枪现代魔改，可扩 20 发弹匣甚至全自动改装。',
  },

  // ── SR (3) ──────────────────────────────────────────────────────────
  {
    id: 'AWM', name: 'AWM', category: 'SR', caliber: '.338 Lapua', tag: '超远栓动', fireMode: 'bolt', rpm: 45,
    damageNear: 110, damageFar: 92, rangeNear: 120, rangeFar: 300, headshotMult: 2.0, pellets: 1, magSize: 5,
    reloadTime: 3.4, recoilV: 5.5, recoilH: 1.1, spreadHip: 8, spreadAds: 0.025, adsTime: 390, muzzleVelocity: 936,
    noiseRadius: 320, moveMult: 0.88, adsMoveMult: 0.32, switchTime: 0.62, armorPen: 0.75, vehicleDamage: 14,
    defaultOptic: 'optic_scope8', lengthScale: 1.3, desc: '.338 马格南高精度栓动狙击，按住 Shift 屏息超远狙杀。',
  },
  {
    id: 'M82A1', name: 'Barrett M82A1', category: 'SR', caliber: '.50 BMG', tag: '.50 反器材', fireMode: 'semi', rpm: 95,
    damageNear: 96, damageFar: 78, rangeNear: 110, rangeFar: 280, headshotMult: 1.95, pellets: 1, magSize: 10,
    reloadTime: 3.8, recoilV: 4.2, recoilH: 1.0, spreadHip: 8.5, spreadAds: 0.03, adsTime: 420, muzzleVelocity: 853,
    noiseRadius: 360, moveMult: 0.82, adsMoveMult: 0.28, switchTime: 0.68, armorPen: 0.92, vehicleDamage: 48,
    defaultOptic: 'optic_scope6', lengthScale: 1.36, desc: '.50 口径反器材半自动大狙，不仅能秒步兵，对坦克装甲车也有可观伤害！',
  },
  {
    id: 'Mosin', name: '莫辛纳甘 魔改', category: 'SR', caliber: '7.62×54R', tag: '老枪新装彩蛋', fireMode: 'bolt', rpm: 38,
    damageNear: 118, damageFar: 95, rangeNear: 140, rangeFar: 340, headshotMult: 2.1, pellets: 1, magSize: 5,
    reloadTime: 3.6, recoilV: 6.4, recoilH: 1.2, spreadHip: 8.5, spreadAds: 0.03, adsTime: 400, muzzleVelocity: 865,
    noiseRadius: 330, moveMult: 0.9, adsMoveMult: 0.33, switchTime: 0.6, armorPen: 0.72, vehicleDamage: 12,
    defaultOptic: 'optic_iron', lengthScale: 1.34, desc: '传奇老枪加装现代皮卡汀尼导轨配件的魔改彩蛋，单发伤害极高，原厂机瞄硬核体验。',
  },

  // ── SG (3) ──────────────────────────────────────────────────────────
  {
    id: 'M870', name: 'M870', category: 'SG', caliber: '12 Gauge', tag: '泵动近战王', fireMode: 'pump', rpm: 68,
    damageNear: 16, damageFar: 7, rangeNear: 9, rangeFar: 26, headshotMult: 1.5, pellets: 8, magSize: 8,
    reloadTime: 3.1, recoilV: 4.5, recoilH: 0.9, spreadHip: 3.4, spreadAds: 2.2, adsTime: 240, muzzleVelocity: 410,
    noiseRadius: 260, moveMult: 1.0, adsMoveMult: 0.56, switchTime: 0.4, armorPen: 0.2, vehicleDamage: 3,
    defaultOptic: 'optic_iron', lengthScale: 1.06, desc: '8 颗弹丸面杀伤，近战一发入魂，改装独头弹可变身中距重锤。',
  },
  {
    id: 'S12K', name: 'S12K', category: 'SG', caliber: '12 Gauge', tag: '半自动连喷', fireMode: 'semi', rpm: 210,
    damageNear: 13, damageFar: 6, rangeNear: 10, rangeFar: 28, headshotMult: 1.5, pellets: 8, magSize: 8,
    reloadTime: 2.5, recoilV: 3.2, recoilH: 0.85, spreadHip: 3.5, spreadAds: 2.3, adsTime: 230, muzzleVelocity: 400,
    noiseRadius: 255, moveMult: 1.0, adsMoveMult: 0.56, switchTime: 0.4, armorPen: 0.2, vehicleDamage: 3,
    defaultOptic: 'optic_reddot', lengthScale: 1.02, desc: 'AK 结构半自动霰弹枪，扩容弹匣加持下清房效率惊人。',
  },
  {
    id: 'AA12', name: 'AA-12', category: 'SG', caliber: '12 Gauge', tag: '全自动推土机', fireMode: 'auto', rpm: 320,
    damageNear: 11, damageFar: 5, rangeNear: 9, rangeFar: 24, headshotMult: 1.45, pellets: 8, magSize: 12,
    reloadTime: 3.0, recoilV: 2.1, recoilH: 0.9, spreadHip: 3.8, spreadAds: 2.5, adsTime: 240, muzzleVelocity: 380,
    noiseRadius: 255, moveMult: 0.96, adsMoveMult: 0.54, switchTime: 0.46, armorPen: 0.2, vehicleDamage: 3,
    defaultOptic: 'optic_reddot', lengthScale: 1.02, desc: '全自动连喷近战推土机，按住左键一路平推，弹鼓改装续航翻倍。',
  },

  // ── HG (3) ──────────────────────────────────────────────────────────
  {
    id: 'Glock18', name: 'Glock 18', category: 'HG', caliber: '9×19mm', tag: '可改全自动', fireMode: 'semi', rpm: 450,
    damageNear: 25, damageFar: 16, rangeNear: 15, rangeFar: 38, headshotMult: 1.8, pellets: 1, magSize: 17,
    reloadTime: 1.5, recoilV: 0.75, recoilH: 0.4, spreadHip: 1.8, spreadAds: 0.4, adsTime: 130, muzzleVelocity: 375,
    noiseRadius: 190, moveMult: 1.08, adsMoveMult: 0.72, switchTime: 0.27, armorPen: 0.2, vehicleDamage: 1.5,
    defaultOptic: 'optic_iron', lengthScale: 0.52, desc: '切枪最快的保命利器，可安装全自动击发组件与 33 发扩容弹匣。',
  },
  {
    id: 'P226', name: 'P226', category: 'HG', caliber: '9×19mm', tag: '均衡副武', fireMode: 'semi', rpm: 400,
    damageNear: 30, damageFar: 18, rangeNear: 18, rangeFar: 42, headshotMult: 1.85, pellets: 1, magSize: 18,
    reloadTime: 1.55, recoilV: 0.78, recoilH: 0.32, spreadHip: 1.7, spreadAds: 0.35, adsTime: 135, muzzleVelocity: 390,
    noiseRadius: 190, moveMult: 1.08, adsMoveMult: 0.72, switchTime: 0.28, armorPen: 0.22, vehicleDamage: 1.6,
    defaultOptic: 'optic_iron', lengthScale: 0.54, desc: '均衡大容量战术手枪，全兵种通用，稳定可靠的副武器。',
  },
  {
    id: 'Deagle', name: 'Desert Eagle .50', category: 'HG', caliber: '.50 AE', tag: '两枪击倒', fireMode: 'semi', rpm: 190,
    damageNear: 58, damageFar: 34, rangeNear: 22, rangeFar: 50, headshotMult: 1.95, pellets: 1, magSize: 7,
    reloadTime: 1.8, recoilV: 2.6, recoilH: 0.65, spreadHip: 2.2, spreadAds: 0.3, adsTime: 160, muzzleVelocity: 470,
    noiseRadius: 245, moveMult: 1.04, adsMoveMult: 0.65, switchTime: 0.32, armorPen: 0.5, vehicleDamage: 4,
    defaultOptic: 'optic_iron', lengthScale: 0.6, desc: '手炮级 .50 AE 大威力手枪，近距离两枪击倒，高手副武器首选。',
  },
];

export const WEAPON_MAP: Map<string, WeaponDef> = new Map(WEAPONS.map((w) => [w.id, w]));

export function getWeaponDef(id: string): WeaponDef {
  const def = WEAPON_MAP.get(id);
  if (!def) throw new Error(`Unknown weapon id: ${id}`);
  return def;
}

export const CATEGORY_LABELS: Record<WeaponCategory | 'ALL', string> = {
  ALL: '全部',
  AR: '突击步枪 AR',
  SMG: '冲锋枪 SMG',
  LMG: '轻机枪 LMG',
  DMR: '精确射手 DMR',
  SR: '狙击枪 SR',
  SG: '霰弹枪 SG',
  HG: '手枪 HG',
};

export function weaponsByCategory(cat: WeaponCategory | 'ALL'): WeaponDef[] {
  return cat === 'ALL' ? WEAPONS : WEAPONS.filter((w) => w.category === cat);
}
