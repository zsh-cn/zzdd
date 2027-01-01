import type { ClassId, QualityLevel, DifficultyLevel } from '../core/settings';
import type { IconName } from '../ui/icons';

export type WeaponCategory = 'AR' | 'SMG' | 'LMG' | 'DMR' | 'SR' | 'SG' | 'HG';
export type TeamId = 0 | 1;
export type ModeId = 'breakthrough' | 'conquest' | 'tdm';
export type MapId = 'city' | 'desert' | 'snow';

export interface ClassDef {
  id: ClassId;
  name: string;
  enName: string;
  role: string;
  color: string;
  icon: IconName;
  defaultPrimary: string;
  defaultSecondary: string;
  allowedPrimary: WeaponCategory[];
  specialName: string;
  specialDesc: string;
  specialCooldown: number;
  hpRegenDelay: number;
  description: string;
}

export const CLASSES: Record<ClassId, ClassDef> = {
  assault: {
    id: 'assault',
    name: '突击兵',
    enName: 'Assault',
    role: '正面突破 · 反掩体',
    color: '#ef4444',
    icon: 'crosshair',
    defaultPrimary: 'M4A1',
    defaultSecondary: 'Glock18',
    allowedPrimary: ['AR', 'SMG', 'SG'],
    specialName: '榴弹发射器',
    specialDesc: '切换下挂/手持榴弹发射器（X 切换持握，左键发射），高爆溅射清除掩体后敌人',
    specialCooldown: 5.5,
    hpRegenDelay: 4.5,
    description: '正面突击尖刀，擅长突破防线与清理房间。专属榴弹发射器可打击掩体后的敌人。',
  },
  support: {
    id: 'support',
    name: '支援兵',
    enName: 'Support',
    role: '火力压制 · 补给续航',
    color: '#f59e0b',
    icon: 'medical',
    defaultPrimary: 'M249',
    defaultSecondary: 'P226',
    allowedPrimary: ['LMG', 'SMG', 'AR', 'SG'],
    specialName: '弹药医疗补给箱',
    specialDesc: '按 X 部署补给箱：立即补充自身弹药/急救包并回血 65，持续为周围 7.5m 友军回血补弹',
    specialCooldown: 12,
    hpRegenDelay: 4,
    description: '班组火力核心与后勤支柱。架设轻机枪压制敌军，用补给箱保障全队续航。',
  },
  engineer: {
    id: 'engineer',
    name: '工程兵',
    enName: 'Engineer',
    role: '反装甲 · 工事破坏',
    color: '#10b981',
    icon: 'wrench',
    defaultPrimary: 'HK416',
    defaultSecondary: 'P226',
    allowedPrimary: ['AR', 'SMG', 'SG', 'DMR'],
    specialName: 'PF-98 火箭筒',
    specialDesc: '按 X 切换 PF-98 火箭筒（左键发射火箭弹，R 装填）；靠近友方载具自动维修，按住 F 加速抢修；4 键布设反坦克地雷',
    specialCooldown: 0,
    hpRegenDelay: 4.5,
    description: '装甲克星。携带 PF-98 反坦克火箭筒与反坦克地雷，靠近友方载具时自动进行维修。',
  },
  recon: {
    id: 'recon',
    name: '侦察兵',
    enName: 'Recon',
    role: '远程狙杀 · 战场感知',
    color: '#38bdf8',
    icon: 'radar',
    defaultPrimary: 'M110',
    defaultSecondary: 'Glock18',
    allowedPrimary: ['SR', 'DMR', 'SMG', 'HG'],
    specialName: '侦察脉冲扫描',
    specialDesc: '按 X 释放侦察脉冲，标记前方扇形区域及周围 60m 内的敌人，在小地图与视野中高亮 8 秒',
    specialCooldown: 18,
    hpRegenDelay: 4.5,
    description: '暗夜幽灵与战场之眼。精准射手步枪与栓动大狙远程收割，侦察脉冲掌握敌情。',
  },
};

export const CLASS_LIST: ClassDef[] = [CLASSES.assault, CLASSES.support, CLASSES.engineer, CLASSES.recon];

export interface FactionDef {
  id: TeamId;
  name: string;
  enName: string;
  color: string;
  uiColor: string;
  uniformColor: number;
  vestColor: number;
  desc: string;
}

export const FACTIONS: Record<TeamId, FactionDef> = {
  0: {
    id: 0,
    name: '北境协约',
    enName: 'Pact North',
    color: '#60a5fa',
    uiColor: '#4da6ff',
    uniformColor: 0x556579,
    vestColor: 0x34404e,
    desc: '机械化重装风格 · 蓝灰识别色',
  },
  1: {
    id: 1,
    name: '苍蓝同盟',
    enName: 'Azure Union',
    color: '#fb923c',
    uiColor: '#ff7a3d',
    uniformColor: 0xa8874c,
    vestColor: 0x6b5433,
    desc: '快速机动与精锐步兵 · 橙黄识别色',
  },
};

// Friendly/enemy UI colors from the player's perspective
export function teamUIColor(team: TeamId, playerTeam: TeamId): string {
  return team === playerTeam ? '#38bdf8' : '#ff6b3d';
}

export const MODE_INFO: Record<ModeId, { name: string; subtitle: string; desc: string; rules: string[] }> = {
  breakthrough: {
    name: '突破战线',
    subtitle: '攻防模式 · BREAKTHROUGH',
    desc: '沿 4 个战略区域纵深推进。每区 2 个据点，全部占领后战线前推并补充兵力。',
    rules: ['进攻方初始 260 兵力票，阵亡扣 1 票', '每解放一个战略区域奖励 +80 兵力票', '占领 D 区全部据点进攻方胜；25 分钟或票尽防守方胜'],
  },
  conquest: {
    name: '全面征服',
    subtitle: '占领模式 · CONQUEST',
    desc: '全图 5 个据点同时开放争夺。控制多数据点令敌方持续失血。',
    rules: ['双方初始各 800 兵力票，阵亡扣 1 票', '控制 ≥3 个据点时，敌方按据点差持续掉票', '20 分钟到时剩余票数高者获胜'],
  },
  tdm: {
    name: '全面冲突',
    subtitle: '团队竞技 · TEAM DEATHMATCH',
    desc: '划定高密度交战区纯枪法对决，支持基地与队友附近安全重生。',
    rules: ['率先达到 100 次击杀的队伍获胜', '或 12 分钟结束时击杀数领先者胜', '无占点压力，高密度正面冲突'],
  },
};

export const MAP_INFO: Record<MapId, { name: string; enName: string; theme: string; desc: string; accent: string; weather: string }> = {
  city: {
    name: '碎城防线',
    enName: 'SHATTERED CITY',
    theme: '东欧工业城废墟',
    desc: '钟楼广场、断桥公路与可进入的多层残破楼房，巷战与远程火力交织。',
    accent: '#94a3b8',
    weather: '阴云冷灰 · 浓烟弥漫',
  },
  desert: {
    name: '赤沙油田',
    enName: 'CRIMSON OILFIELD',
    theme: '中东荒漠炼油厂',
    desc: '巨型储油罐群、炼油塔与管道架桥，沙丘起伏间爆发装甲冲锋。',
    accent: '#f59e0b',
    weather: '黄沙扬尘 · 暖色低阳',
  },
  snow: {
    name: '寒港风暴',
    enName: 'FROSTPORT STORM',
    theme: '北欧雪雾港口',
    desc: '彩色集装箱迷宫、港口吊机与联排仓库，风雪雾霭中近距离激战。',
    accent: '#7dd3fc',
    weather: '蓝灰雪雾 · 飘雪粒子',
  },
};

export interface QualityPreset {
  pixelRatio: number;
  shadows: boolean;
  shadowMapSize: number;
  shadowRadius: number;
  particleScale: number;
  fogDensity: number;
  drawDistance: number;
}

export const QUALITY_PRESETS: Record<QualityLevel, QualityPreset> = {
  low: { pixelRatio: 0.8, shadows: false, shadowMapSize: 512, shadowRadius: 55, particleScale: 0.5, fogDensity: 0.0072, drawDistance: 220 },
  medium: { pixelRatio: 1.15, shadows: true, shadowMapSize: 1024, shadowRadius: 80, particleScale: 0.85, fogDensity: 0.0042, drawDistance: 360 },
  high: { pixelRatio: 1.6, shadows: true, shadowMapSize: 2048, shadowRadius: 105, particleScale: 1.25, fogDensity: 0.0032, drawDistance: 480 },
};

export interface DifficultyPreset {
  reactionTime: [number, number];
  aimErrorDeg: number;
  burstLength: [number, number];
  sightRange: number;
  aggression: number;
  label: string;
  /** Human-target fairness knobs: slower first-spot/re-peek reaction, limited simultaneous focusers, gentler spread & damage. */
  playerReactionMult: number;
  playerSpreadMult: number;
  playerDamageTakenMult: number;
  maxPlayerFocusers: number;
  playerMinReaction: number;
  playerBulletHitCap: number;
  playerAlphaGraceWindow: number;
}

export const DIFFICULTY_PRESETS: Record<DifficultyLevel, DifficultyPreset> = {
  recruit: { reactionTime: [0.65, 1.05], aimErrorDeg: 3.4, burstLength: [3, 6], sightRange: 130, aggression: 0.6, label: '新兵', playerReactionMult: 1.55, playerSpreadMult: 1.75, playerDamageTakenMult: 0.65, maxPlayerFocusers: 2, playerMinReaction: 0.95, playerBulletHitCap: 18, playerAlphaGraceWindow: 0.18 },
  standard: { reactionTime: [0.36, 0.66], aimErrorDeg: 1.75, burstLength: [4, 9], sightRange: 175, aggression: 0.8, label: '标准', playerReactionMult: 1.4, playerSpreadMult: 1.55, playerDamageTakenMult: 0.82, maxPlayerFocusers: 2, playerMinReaction: 0.65, playerBulletHitCap: 22, playerAlphaGraceWindow: 0.15 },
  elite: { reactionTime: [0.22, 0.4], aimErrorDeg: 0.95, burstLength: [5, 13], sightRange: 210, aggression: 0.95, label: '精锐', playerReactionMult: 1.15, playerSpreadMult: 1.2, playerDamageTakenMult: 1.0, maxPlayerFocusers: 3, playerMinReaction: 0.5, playerBulletHitCap: 25, playerAlphaGraceWindow: 0.12 },
};

export const SCORE_RULES = {
  kill: 100,
  headshotBonus: 25,
  assist: 50,
  capture: 200,
  defendKill: 150,
  resupply: 25,
  vehicleRepair: 25,
  vehicleDestroy: 200,
};

export const RANKS = [
  { minScore: 0, name: '列兵' },
  { minScore: 600, name: '上等兵' },
  { minScore: 1500, name: '下士' },
  { minScore: 2800, name: '中士' },
  { minScore: 4500, name: '上士' },
  { minScore: 6500, name: '少尉' },
  { minScore: 9000, name: '中尉' },
  { minScore: 12500, name: '上尉' },
  { minScore: 17000, name: '少校' },
  { minScore: 23000, name: '王牌指挥官' },
];

export function getRankForScore(score: number): string {
  let name = RANKS[0].name;
  for (const r of RANKS) if (score >= r.minScore) name = r.name;
  return name;
}

export const BOT_CALLSIGNS = [
  '猎鹰', '雪豹', '雷霆', '磐石', '夜莺', '毒刺', '北风', '利刃', '幽灵', '铁砧',
  '苍狼', '孤星', '赤焰', '寒鸦', '破晓', '磐龙', '沙暴', '飞鹰', '暗影', '霹雳',
  '北极星', '重锤', '短剑', '游隼', '黑曜', '猎犬', '曙光', '战狼', '极光', '长城',
  '风暴', '山猫', '银狐', '秃鹫', '钢爪', '烈焰', '雷鸣', '破冰', '刃风', '天鹰',
];

export const CONTROL_HELP: [string, string][] = [
  ['W A S D', '移动'],
  ['Shift', '冲刺 / 狙击开镜屏息'],
  ['鼠标左键', '开火（半自动/栓动点击射击）'],
  ['鼠标右键', '机瞄 / 开镜 (ADS)；载具内按住右键开启车载光学瞄具'],
  ['R', '换弹（载具内切换高爆/穿甲弹）'],
  ['1 / 2', '主武器 / 副武器（载具内切换主炮/机枪）'],
  ['X', '兵种专属装备（榴弹/补给箱/火箭筒/侦察扫描）'],
  ['G', '破片手雷'],
  ['4', '战术投掷（烟雾弹；工程兵为反坦克地雷）'],
  ['T', '烟雾弹（工程兵额外烟幕途径）'],
  ['H', '使用随身急救包回血（2 个充能，立即 +35 并持续恢复，补给箱补满）'],
  ['按住 F', '主动/加速维修载具（车内或车外使用；工程兵维修效率更高）'],
  ['B / 5', '建造沙袋工事（消耗建造点，自动回复）'],
  ['E', '上下载具（载具中立，任意阵营均可驾驶）或使用弹药/医疗补给箱'],
  ['C / Ctrl', '蹲伏（载具内按 C 释放烟幕/直升机热诱弹；直升机内 Ctrl 下降）'],
  ['Space / Ctrl', '直升机内爬升 / 下降（W/S 前后推力，A/D 平移，鼠标转向瞄准）'],
  ['Z', '趴下（大幅降低后坐与散布）'],
  ['N', '可变倍瞄具切换倍率'],
  ['Tab', '计分板（靶场内：随时打开改装面板）'],
  ['Q / V', 'Q 探头 / V 快速近战攻击'],
  ['ESC', '暂停菜单 / 释放鼠标'],
];
