import type { AttachmentDef, SlotId, WeaponDef, SkinDef } from './types';
import { ALL_SLOTS } from './types';
import type { ClassId } from '../core/settings';
import type { WeaponCategory } from '../config/balance';

export const DEFAULT_ATTACHMENT: Record<SlotId, string> = {
  muzzle: 'muz_std',
  barrel: 'bar_std',
  underbarrel: 'ub_none',
  optic: '', // filled per weapon defaultOptic
  tactical: 'tac_none',
  magazine: 'mag_std',
  stock: 'stk_std',
  grip: 'grp_std',
  ammo: 'ammo_std',
};

export const ATTACHMENTS: AttachmentDef[] = [
  // ═══ 1. 枪口装置 Muzzle (11 options) ═══
  { id: 'muz_std', slot: 'muzzle', name: '标准枪口', short: '标准', desc: '原厂枪口配置，无额外修正。', pros: [], cons: [], mods: { muzzleStyle: 'none' } },
  { id: 'muz_supp', slot: 'muzzle', name: '战术消音器', short: '消音', desc: '大幅降低枪声传播半径，隐蔽偷袭核心配件。', pros: ['枪声暴露半径 -70%', '垂直后坐 -8%'], cons: ['有效射程 -10%'], mods: { suppressor: true, muzzleStyle: 'suppressor', noiseMult: 0.3, recoilVMult: 0.92, rangeMult: 0.9, handlingAdd: -3 } },
  { id: 'muz_flash', slot: 'muzzle', name: '消焰器', short: '消焰', desc: '抑制枪口火光，提升夜暗环境隐蔽性并略微降低散布。', pros: ['消除枪口火光', '开镜散布 -8%', '暴露半径 -12%'], cons: [], mods: { flashHider: true, muzzleStyle: 'flash', spreadAdsMult: 0.92, noiseMult: 0.88 } },
  { id: 'muz_brake', slot: 'muzzle', name: '高效制退器', short: '制退', desc: '通过侧向导流大幅抑制枪口上跳，代价是巨响与火光。', pros: ['垂直后坐 -22%', '水平后坐 -10%'], cons: ['枪声暴露半径 +25%'], mods: { muzzleStyle: 'brake', recoilVMult: 0.78, recoilHMult: 0.9, noiseMult: 1.25 } },
  { id: 'muz_comp', slot: 'muzzle', name: '竞赛补偿器', short: '补偿', desc: '专门抑制横向偏移，连射弹道更聚拢。', pros: ['水平后坐 -30%'], cons: ['垂直后坐 +4%'], mods: { muzzleStyle: 'comp', recoilHMult: 0.7, recoilVMult: 1.04 } },
  { id: 'muz_intsupp', slot: 'muzzle', name: '一体式消音长管', short: '一体消', desc: '枪管与消音腔一体化设计，隐蔽与射程兼得，但重量较大。', pros: ['暴露半径 -75%', '有效射程 +8%', '水平后坐 -10%'], cons: ['开镜速度 -10%', '机动 -4%'], mods: { suppressor: true, suppressorIntegrated: true, muzzleStyle: 'suppressorLong', noiseMult: 0.25, rangeMult: 1.08, recoilHMult: 0.9, adsTimeMult: 1.1, moveMult: 0.96 } },
  { id: 'muz_lightsupp', slot: 'muzzle', name: '轻型快拆消音器', short: '轻消音', desc: '超轻短消音结构，几乎不拖慢开镜速度。', pros: ['暴露半径 -55%', '开镜速度 +3%'], cons: ['有效射程 -5%'], mods: { suppressor: true, muzzleStyle: 'suppressorShort', noiseMult: 0.45, rangeMult: 0.95, adsTimeMult: 0.97 } },
  { id: 'muz_heavybrake', slot: 'muzzle', name: '重型双室制退器', short: '重制退', desc: '为狙击与重机枪设计的巨型制退器，极致压枪。', pros: ['垂直后坐 -30%', '后坐恢复 +'], cons: ['暴露半径 +35%', '开镜速度 -5%'], mods: { muzzleStyle: 'brake', recoilVMult: 0.7, recoilHMult: 0.88, noiseMult: 1.35, adsTimeMult: 1.05 } },
  { id: 'muz_deltabrake', slot: 'muzzle', name: '三角棱镜制退器', short: '棱镜', desc: '平衡上下与水平后坐的全能枪口。', pros: ['垂直后坐 -15%', '水平后坐 -15%'], cons: ['暴露半径 +15%'], mods: { muzzleStyle: 'brake', recoilVMult: 0.85, recoilHMult: 0.85, noiseMult: 1.15 } },
  { id: 'muz_compensatorAdv', slot: 'muzzle', name: '液压缓冲补偿器', short: '液压补', desc: '内置缓冲腔降低连续射击抖动。', pros: ['水平后坐 -22%', '开镜散布 -10%'], cons: ['垂直后坐 -3%（代价是重量，开镜略慢）', '开镜速度 -4%'], mods: { muzzleStyle: 'comp', recoilHMult: 0.78, spreadAdsMult: 0.9, recoilVMult: 0.97, adsTimeMult: 1.04 } },
  { id: 'muz_tacticalFlash', slot: 'muzzle', name: '战术三叉消焰器', short: '三叉焰', desc: '经典军规消焰器，兼顾射速与隐蔽。', pros: ['消除枪口火光', '开镜散布 -5%', '换弹时间 -4%'], cons: ['暴露半径 -5%'], mods: { flashHider: true, muzzleStyle: 'flash', spreadAdsMult: 0.95, reloadTimeMult: 0.96, noiseMult: 0.95 } },

  // ═══ 2. 枪管 Barrel (8 options) ═══
  { id: 'bar_std', slot: 'barrel', name: '标准枪管', short: '标准', desc: '原厂长度枪管，性能均衡。', pros: [], cons: [], mods: {} },
  { id: 'bar_longheavy', slot: 'barrel', name: '加长重型枪管', short: '加长重管', desc: '增加火药燃尽行程与弹头初速，中远距离王者。', pros: ['有效射程 +25%', '后坐 -10%', '开镜散布 -12%'], cons: ['开镜速度 -12%', '机动 -5%'], mods: { rangeMult: 1.25, recoilVMult: 0.9, recoilHMult: 0.9, spreadAdsMult: 0.88, adsTimeMult: 1.12, moveMult: 0.95, handlingAdd: -6 } },
  { id: 'bar_short', slot: 'barrel', name: '短突击枪管', short: '短突击', desc: '缩短枪管提升近距机动与腰射灵活性。', pros: ['开镜速度 +15%', '腰射散布 -10%', '机动 +4%'], cons: ['有效射程 -20%'], mods: { adsTimeMult: 0.85, spreadHipMult: 0.9, rangeMult: 0.8, moveMult: 1.04, handlingAdd: 5 } },
  { id: 'bar_carbon', slot: 'barrel', name: '碳纤维轻型管', short: '碳纤管', desc: '碳纤包裹轻量化枪管，大幅减重且保证散热。', pros: ['开镜速度 +8%', '机动 +3%', '水平后坐 -6%'], cons: ['有效射程 -6%'], mods: { adsTimeMult: 0.92, moveMult: 1.03, recoilHMult: 0.94, rangeMult: 0.94, handlingAdd: 4 } },
  { id: 'bar_sniper', slot: 'barrel', name: '狙击浮置长管', short: '浮置长管', desc: '自由浮置精密枪管，极限远射精度。', pros: ['有效射程 +35%', '开镜散布 -22%', '初速 +15%'], cons: ['开镜速度 -18%', '腰射散布 +15%'], mods: { rangeMult: 1.35, spreadAdsMult: 0.78, velocityMult: 1.15, adsTimeMult: 1.18, spreadHipMult: 1.15, handlingAdd: -8 } },
  { id: 'bar_forged', slot: 'barrel', name: '精锻重管', short: '精锻管', desc: '厚壁精锻工艺抑制连射热变形与抖动。', pros: ['垂直后坐 -12%', '水平后坐 -10%', '有效射程 +12%'], cons: ['机动 -4%', '开镜速度 -6%'], mods: { recoilVMult: 0.88, recoilHMult: 0.9, rangeMult: 1.12, moveMult: 0.96, adsTimeMult: 1.06 } },
  { id: 'bar_mid', slot: 'barrel', name: '战术中距枪管', short: '中距管', desc: '在射程与操控之间取得平衡的 14.5 寸方案。', pros: ['有效射程 +12%', '开镜散布 -6%'], cons: ['开镜速度 -3%'], mods: { rangeMult: 1.12, spreadAdsMult: 0.94, adsTimeMult: 1.03 } },
  { id: 'bar_micro', slot: 'barrel', name: '超短近战管', short: '超短管', desc: '极致短管 CQB 特化，狭窄空间如鱼得水。', pros: ['开镜速度 +20%', '腰射散布 -15%', '机动 +6%'], cons: ['有效射程 -30%', '垂直后坐 +12%'], mods: { adsTimeMult: 0.8, spreadHipMult: 0.85, rangeMult: 0.7, moveMult: 1.06, recoilVMult: 1.12 } },

  // ═══ 3. 下挂导轨 Underbarrel (9 options) ═══
  { id: 'ub_none', slot: 'underbarrel', name: '无下挂配件', short: '无', desc: '裸护木导轨，不增加重量。', pros: [], cons: [], mods: {} },
  { id: 'ub_vert', slot: 'underbarrel', name: '垂直前握把', short: '垂直握把', desc: '最经典的压枪握把，强力抑制垂直后坐。', pros: ['垂直后坐 -18%'], cons: ['水平后坐 +4%', '开镜速度 -3%'], mods: { recoilVMult: 0.82, recoilHMult: 1.04, adsTimeMult: 1.03, handlingAdd: -1 } },
  { id: 'ub_angled', slot: 'underbarrel', name: '斜角战术握把', short: '斜角握把', desc: '斜向握持提升指向性与开镜响应速度。', pros: ['水平后坐 -15%', '开镜速度 +8%'], cons: ['垂直后坐 +3%'], mods: { recoilHMult: 0.85, adsTimeMult: 0.92, recoilVMult: 1.03, handlingAdd: 3 } },
  { id: 'ub_handstop', slot: 'underbarrel', name: '战术阻手器', short: '阻手器', desc: '紧凑阻手设计让腰射指向更稳定。', pros: ['腰射散布 -20%', '水平后坐 -8%'], cons: ['开镜速度 -5%'], mods: { spreadHipMult: 0.8, recoilHMult: 0.92, adsTimeMult: 1.05 } },
  { id: 'ub_bipod', slot: 'underbarrel', name: '折叠两脚架握把', short: '脚架握把', desc: '蹲姿与卧姿射击时展开脚架，巨额后坐减免。', pros: ['蹲/趴时后坐额外 -40%', '垂直后坐 -8%', '屏息晃动 -25%'], cons: ['开镜速度 -6%'], mods: { bipod: true, recoilVMult: 0.92, swayMult: 0.75, adsTimeMult: 1.06 }, onlyCategories: ['LMG', 'DMR', 'SR', 'AR'] },
  { id: 'ub_skeleton', slot: 'underbarrel', name: '骨架轻量化前握把', short: '轻量前握', desc: '镂空骨架结构兼顾握持稳定与超轻重量。', pros: ['开镜速度 +6%', '垂直后坐 -8%', '机动 +2%'], cons: ['水平后坐 +5%'], mods: { adsTimeMult: 0.94, recoilVMult: 0.92, recoilHMult: 1.05, moveMult: 1.02 } },
  { id: 'ub_heavy', slot: 'underbarrel', name: '重型战术稳定前握', short: '重稳定握', desc: '带配重块的缓冲前握，连射稳定性拉满。', pros: ['垂直后坐 -14%', '水平后坐 -14%'], cons: ['机动 -3%', '开镜速度 -7%'], mods: { recoilVMult: 0.86, recoilHMult: 0.86, moveMult: 0.97, adsTimeMult: 1.07 } },
  { id: 'ub_canted', slot: 'underbarrel', name: '侧偏竞技前握把', short: '侧偏握把', desc: '人体工学侧偏角度，加速开镜与腰射转换。', pros: ['开镜速度 +10%', '腰射散布 -12%'], cons: ['垂直后坐 +6%'], mods: { adsTimeMult: 0.9, spreadHipMult: 0.88, recoilVMult: 1.06 } },
  { id: 'ub_gp25', slot: 'underbarrel', name: 'GP-25 下挂榴弹', short: 'GP-25', desc: '突击兵专属下挂榴弹发射器！装备后按 X 直接切换下挂榴弹射击（不占用背包榴弹），爆破掩体后敌军。', pros: ['解锁/强化 X 榴弹发射能力', '榴弹备弹 +3 发'], cons: ['主枪开镜速度 -8%', '主枪机动 -2%'], mods: { glTube: true, adsTimeMult: 1.08, moveMult: 0.98 }, onlyCategories: ['AR'], onlyClasses: ['assault'] },

  // ═══ 4. 光学瞄具 Optic (11 options) ═══
  { id: 'optic_iron', slot: 'optic', name: '机械瞄具', short: '机瞄', desc: '原厂机械准星照门，开镜最快无遮挡。', pros: ['开镜速度 +5%', '视野零遮挡'], cons: ['放大倍率 1.0x'], mods: { opticStyle: 'iron', zoom: 1.08, adsTimeMult: 0.95 } },
  { id: 'optic_reddot', slot: 'optic', name: '红点瞄准镜 T1', short: '红点', desc: '经典开放式红点，小巧清晰近中距神器。', pros: ['清晰红点镜内视野', '开镜视野放大 1.15x'], cons: ['开镜速度 -2%'], mods: { opticStyle: 'reddot', zoom: 1.15, adsTimeMult: 1.02 } },
  { id: 'optic_holo', slot: 'optic', name: '全息瞄准镜 HHS', short: '全息', desc: '全息圆环分划，近距扫射压枪反馈直观。', pros: ['全息环分划利于跟枪', '开镜视野放大 1.2x'], cons: ['镜框略大'], mods: { opticStyle: 'holo', zoom: 1.2, adsTimeMult: 1.04 } },
  { id: 'optic_micro15', slot: 'optic', name: '1.5倍 微棱镜瞄具', short: '1.5倍镜', desc: '微棱镜紧凑结构，兼顾近距与50m点射。', pros: ['1.5 倍真实视野放大', '开镜散布 -8%'], cons: ['开镜速度 -5%'], mods: { opticStyle: 'reflex', zoom: 1.5, spreadAdsMult: 0.92, adsTimeMult: 1.05 } },
  { id: 'optic_acog15', slot: 'optic', name: '1.5倍 战术棱镜镜', short: '1.5棱镜', desc: '紧凑棱镜光学瞄具，自带精细分划。', pros: ['1.5 倍放大', '开镜散布 -8%'], cons: ['开镜速度 -4%'], mods: { opticStyle: 'reflex', zoom: 1.5, spreadAdsMult: 0.92, adsTimeMult: 1.04 } },
  { id: 'optic_2x', slot: 'optic', name: '2倍 战术瞄准镜', short: '2倍镜', desc: '中近距黄金倍率，透视边框视野宽阔。', pros: ['2.0 倍真实 FOV 放大', '开镜散布 -12%'], cons: ['开镜速度 -8%'], mods: { opticStyle: 'acog', zoom: 2.0, spreadAdsMult: 0.88, adsTimeMult: 1.08 } },
  { id: 'optic_acog3', slot: 'optic', name: '3倍 ACOG 瞄具', short: '3倍ACOG', desc: '经典三角分划 3 倍镜，中距离点射神器。', pros: ['3.0 倍放大', '开镜散布 -16%'], cons: ['开镜速度 -12%'], mods: { opticStyle: 'acog', zoom: 3.0, spreadAdsMult: 0.84, adsTimeMult: 1.12 } },
  { id: 'optic_scope4', slot: 'optic', name: '4倍 战术瞄准镜', short: '4倍镜', desc: '4 倍高清光学镜，十字密位分划。', pros: ['4.0 倍放大', '开镜散布 -20%'], cons: ['开镜速度 -14%'], mods: { opticStyle: 'scope', zoom: 4.0, spreadAdsMult: 0.8, adsTimeMult: 1.14 } },
  { id: 'optic_scope6', slot: 'optic', name: '6倍 可变倍率镜', short: '6倍可变', desc: '支持按 N 键在 2.5 倍与 6 倍之间快速变倍！远近通吃。', pros: ['按 N 切换 2.5x / 6x', '6x 时开镜散布 -25%'], cons: ['开镜速度 -16%'], mods: { opticStyle: 'scope', zoom: 6.0, variableZoom: [2.5, 6.0], spreadAdsMult: 0.75, adsTimeMult: 1.16 } },
  { id: 'optic_scope8', slot: 'optic', name: '8倍 专业狙击镜', short: '8倍镜', desc: '高倍狙击镜，细密云杉分划配黑色镜筒视野。', pros: ['8.0 倍超远放大', '开镜散布 -30%'], cons: ['开镜速度 -20%', '近战视野受限'], mods: { opticStyle: 'scope8', zoom: 8.0, spreadAdsMult: 0.7, adsTimeMult: 1.2 } },
  { id: 'optic_lpvo', slot: 'optic', name: '1-6倍 LPVO 速瞄', short: 'LPVO', desc: '真 1-6 倍可变倍光学速瞄，N 键切换 1.2x / 3x / 6x。', pros: ['N 键三档变倍 1.2x/3x/6x', '近远全能'], cons: ['开镜速度 -9%'], mods: { opticStyle: 'acog', zoom: 1.2, variableZoom: [1.2, 3.0, 6.0], spreadAdsMult: 0.88, adsTimeMult: 1.09 } },

  // ═══ 5. 战术配件 Tactical (7 options) ═══
  { id: 'tac_none', slot: 'tactical', name: '无战术配件', short: '无', desc: '不占用导轨空间，不增加重量。', pros: [], cons: [], mods: {} },
  { id: 'tac_peq15', slot: 'tactical', name: 'PEQ-15 激光指示器', short: 'PEQ激光', desc: '可见红色激光显著提高腰射指向，但激光线可能被近处敌人察觉。', pros: ['腰射散布 -18%', '开镜散布 -10%'], cons: ['腰射时激光可见，AI 发现概率 +10%'], mods: { laser: 'red', spreadHipMult: 0.82, spreadAdsMult: 0.9, laserVisibilityBonus: 0.1 } },
  { id: 'tac_light', slot: 'tactical', name: '战术强光手电', short: '强光手电', desc: '超亮战术照明灯，在阴暗楼道与雨雾中照亮目标（自动随枪开关）。', pros: ['照亮前方暗部区域', '腰射散布 -6%'], cons: ['枪身侧面反光可能暴露位置'], mods: { flashlight: true, spreadHipMult: 0.94 } },
  { id: 'tac_ir', slot: 'tactical', name: '红外激光模块', short: '红外激光', desc: '不可见红外激光，保留腰射精度加成的隐蔽流派选择。', pros: ['腰射散布 -15%', '极难被敌人察觉'], cons: ['腰射提升略低于红光'], mods: { laser: 'ir', spreadHipMult: 0.85, laserVisibilityBonus: 0.02 } },
  { id: 'tac_peq15g', slot: 'tactical', name: 'AN/PEQ 绿激光', short: '绿激光', desc: '高亮绿色激光，白天辨识度更高，瞄具辅助更稳定。', pros: ['腰射散布 -20%', '开镜散布 -12%'], cons: ['绿光高亮，AI 发现概率 +14%'], mods: { laser: 'green', spreadHipMult: 0.8, spreadAdsMult: 0.88, laserVisibilityBonus: 0.14 } },
  { id: 'tac_sidelight', slot: 'tactical', name: '微型侧导轨战术灯', short: '侧灯', desc: '轻量侧挂照明组件，重量极轻。', pros: ['照明辅助', '开镜速度 +2%'], cons: ['无后坐增益'], mods: { flashlight: true, adsTimeMult: 0.98 } },
  { id: 'tac_laserCombo', slot: 'tactical', name: '激光灯一体战术盒', short: '灯镭一体', desc: '集成激光指示器与战术灯的多功能战术盒。', pros: ['腰射散布 -18%', '战术照明 + 激光指示'], cons: ['枪身重量略增，开镜 -4%', 'AI 发现概率 +10%'], mods: { laser: 'red', flashlight: true, spreadHipMult: 0.82, adsTimeMult: 1.04, laserVisibilityBonus: 0.1 } },

  // ═══ 6. 供弹具 Magazine (9 options) ═══
  { id: 'mag_std', slot: 'magazine', name: '原厂弹匣', short: '原厂', desc: '原厂标准供弹具。', pros: [], cons: [], mods: {} },
  { id: 'mag_fast', slot: 'magazine', name: '快拔套弹匣', short: '快拔', desc: '快拔弹匣套大幅缩短换弹动作时间。', pros: ['换弹时间 -30%'], cons: ['弹容量不变'], mods: { reloadTimeMult: 0.7, magStyle: 'thin' } },
  { id: 'mag_ext', slot: 'magazine', name: '扩容弹匣', short: '扩容', desc: '加长弹匣提升单弹匣续航。', pros: ['弹匣容量 +33%'], cons: ['换弹时间 +10%', '机动 -2%'], mods: { magMult: 1.33, reloadTimeMult: 1.1, moveMult: 0.98 }, excludeCategories: ['LMG', 'SG'] },
  { id: 'mag_largeext', slot: 'magazine', name: '大扩容弹匣', short: '大扩容', desc: '超大容量加长弹匣，适合持续交火。', pros: ['弹匣容量 +50%'], cons: ['换弹时间 +15%', '开镜速度 -4%', '机动 -4%'], mods: { magMult: 1.5, reloadTimeMult: 1.15, adsTimeMult: 1.04, moveMult: 0.96 }, excludeCategories: ['LMG', 'SG'] },
  { id: 'mag_drum', slot: 'magazine', name: '重型弹鼓', short: '弹鼓', desc: '大容量圆形弹鼓，泼水般的持续火力。', pros: ['弹匣容量 +100%'], cons: ['换弹时间 +35%', '机动 -8%', '开镜速度 -10%'], mods: { magMult: 2.0, reloadTimeMult: 1.35, moveMult: 0.92, adsTimeMult: 1.1, magStyle: 'drum', handlingAdd: -8 }, excludeCategories: ['LMG', 'HG', 'SG'] },
  { id: 'mag_poly', slot: 'magazine', name: '轻型聚合物弹匣', short: '轻弹匣', desc: '减重工程塑料弹匣，轻量化改装必选。', pros: ['机动 +2%', '开镜速度 +4%', '换弹时间 -8%'], cons: ['弹匣容量 -10%'], mods: { magMult: 0.9, moveMult: 1.02, adsTimeMult: 0.96, reloadTimeMult: 0.92, magStyle: 'straight' }, excludeCategories: ['LMG'] },
  { id: 'mag_sg_ext', slot: 'magazine', name: '霰弹加长管/扩容匣', short: '霰弹扩容', desc: '延长管式弹仓或扩容盒，霰弹续航提升。', pros: ['弹容量 +40%'], cons: ['换弹时间 +12%'], mods: { magMult: 1.4, reloadTimeMult: 1.12, magStyle: 'straight' }, onlyCategories: ['SG'] },
  { id: 'mag_sg_drum', slot: 'magazine', name: '霰弹 20 发弹鼓', short: '霰弹鼓', desc: '霰弹专用大弹鼓，AA-12 与连喷推土机终极形态。', pros: ['弹容量 +85%'], cons: ['换弹时间 +30%', '机动 -5%'], mods: { magMult: 1.85, reloadTimeMult: 1.3, moveMult: 0.95, magStyle: 'drum' }, onlyCategories: ['SG'] },
  { id: 'mag_lmg_belt150', slot: 'magazine', name: '150 发扩容弹链箱', short: '150链箱', desc: '大容量金属弹链箱，持续火力再升级。', pros: ['弹链容量 +50%'], cons: ['换弹时间 +18%', '机动 -5%'], mods: { magMult: 1.5, reloadTimeMult: 1.18, moveMult: 0.95, magStyle: 'box' }, onlyCategories: ['LMG'] },
  { id: 'mag_lmg_fast', slot: 'magazine', name: '快装柔性弹链袋', short: '快装弹袋', desc: '帆布柔性弹袋减轻重量并加快换弹。', pros: ['换弹时间 -22%', '机动 +3%'], cons: ['弹链容量 -20%'], mods: { magMult: 0.8, reloadTimeMult: 0.78, moveMult: 1.03, magStyle: 'box' }, onlyCategories: ['LMG'] },
  { id: 'mag_auto', slot: 'magazine', name: '全自动击发改装组件', short: '全自动组件', desc: '特殊流派改装！将半自动精确射手步枪或 Glock 18 改造为全自动泼水武器（会牺牲部分单发伤害与稳定性）。', pros: ['解锁全自动射击模式', '射速 +40%', 'Glock 18 更可达 1150 RPM'], cons: ['单发伤害 -14%', '后坐力 +30%'], mods: { autoConversion: true, forceFireMode: 'auto', rpmMult: 1.4, damageMult: 0.86, recoilVMult: 1.3, recoilHMult: 1.25 }, onlyWeapons: ['SVD', 'M110', 'SKS', 'Glock18'] },
  { id: 'mag_glock33', slot: 'magazine', name: 'Glock 33 发加长弹匣', short: '33发弹匣', desc: 'Glock 专用加长弹匣，子弹量近乎翻倍。', pros: ['弹匣容量 +94%', '换弹时间仅 +8%'], cons: ['机动 -3%'], mods: { magMult: 1.94, reloadTimeMult: 1.08, moveMult: 0.97 }, onlyWeapons: ['Glock18'] },

  // ═══ 7. 枪托 Stock (7 options) ═══
  { id: 'stk_std', slot: 'stock', name: '原厂枪托', short: '原厂托', desc: '标准配置枪托。', pros: [], cons: [], mods: { stockStyle: 'std' } },
  { id: 'stk_heavy', slot: 'stock', name: '重型稳定托', short: '重型托', desc: '厚重托垫吸收后坐冲击，压枪稳如泰山。', pros: ['后坐 -15%', '屏息/呼吸晃动 -20%'], cons: ['ADS 移速 -10%', '开镜速度 -5%'], mods: { recoilVMult: 0.85, recoilHMult: 0.85, adsMoveMult: 0.9, swayMult: 0.8, adsTimeMult: 1.05, stockStyle: 'heavy', handlingAdd: -3 } },
  { id: 'stk_light', slot: 'stock', name: '轻型突击托', short: '轻突托', desc: '精简骨架减重，开镜与机动更敏捷。', pros: ['开镜速度 +10%', '机动 +2%'], cons: ['垂直后坐 +6%'], mods: { adsTimeMult: 0.9, moveMult: 1.02, recoilVMult: 1.06, stockStyle: 'light', handlingAdd: 3 }, excludeCategories: ['HG'] },
  { id: 'stk_sniper', slot: 'stock', name: '托腮板缓冲狙击托', short: '狙击托', desc: '可调托腮板与橡胶缓冲垫，远程狙击专精。', pros: ['屏息晃动 -35%', '垂直后坐 -18%', '开镜散布 -10%'], cons: ['机动 -4%'], mods: { swayMult: 0.65, recoilVMult: 0.82, spreadAdsMult: 0.9, moveMult: 0.96, stockStyle: 'sniper', handlingAdd: -2 }, excludeCategories: ['HG', 'SMG'] },
  { id: 'stk_none', slot: 'stock', name: '无托短托改装', short: '无托短', desc: '拆掉枪托或改最短缓冲托，近距离开镜极快。', pros: ['开镜速度 +15%', '冲刺回枪快'], cons: ['后坐力 +12%'], mods: { adsTimeMult: 0.85, recoilVMult: 1.12, recoilHMult: 1.12, switchTimeMult: 0.88, stockStyle: 'none', handlingAdd: 6 }, excludeCategories: ['HG'] },
  { id: 'stk_skeleton', slot: 'stock', name: '骨架折叠托', short: '骨架托', desc: '钢管折叠枪托兼顾便携与贴腮稳定。', pros: ['开镜速度 +7%', '水平后坐 -8%'], cons: ['垂直后坐 +4%'], mods: { adsTimeMult: 0.93, recoilHMult: 0.92, recoilVMult: 1.04, stockStyle: 'skeleton' }, excludeCategories: ['HG'] },
  { id: 'stk_balanced', slot: 'stock', name: '平衡配重战术托', short: '平衡托', desc: '前后配重均衡的进阶战术枪托。', pros: ['后坐 -9%', '开镜移速 +8%'], cons: ['换弹时间 +4%'], mods: { recoilVMult: 0.91, recoilHMult: 0.91, adsMoveMult: 1.08, reloadTimeMult: 1.04, stockStyle: 'std' }, excludeCategories: ['HG'] },

  // ═══ 8. 后握把 Pistol Grip (6 options) ═══
  { id: 'grp_std', slot: 'grip', name: '标准握把', short: '标准', desc: '原厂后握把。', pros: [], cons: [], mods: { gripStyle: 'std' } },
  { id: 'grp_ergo', slot: 'grip', name: '人体工学握把', short: '人机握把', desc: '贴合手型的坡度过渡，显著提升出枪与换弹手感。', pros: ['开镜速度 +12%', '换弹时间 -5%'], cons: ['水平后坐 +4%'], mods: { adsTimeMult: 0.88, reloadTimeMult: 0.95, recoilHMult: 1.04, gripStyle: 'ergo', handlingAdd: 4 } },
  { id: 'grp_rubber', slot: 'grip', name: '橡胶防滑握把', short: '橡胶握把', desc: '高摩擦橡胶颗粒牢牢锁死手腕。', pros: ['垂直后坐 -12%', '水平后坐 -8%'], cons: ['开镜速度 -2%'], mods: { recoilVMult: 0.88, recoilHMult: 0.92, adsTimeMult: 1.02, gripStyle: 'std', handlingAdd: 1 } },
  { id: 'grp_skeleton', slot: 'grip', name: '镂空轻量握把', short: '镂空握把', desc: '极致镂空减重，提升切枪与跑打速度。', pros: ['切枪时间 -18%', '机动 +2%', '开镜速度 +5%'], cons: ['垂直后坐 +5%'], mods: { moveMult: 1.02, adsTimeMult: 0.95, recoilVMult: 1.05, gripStyle: 'skeleton' } },
  { id: 'grp_comp', slot: 'grip', name: '竞赛窄型握把', short: '窄握把', desc: '小角度竞赛握把缩短手指到扳机距离。', pros: ['射速 +6%', '开镜速度 +6%'], cons: ['腰射散布 +5%'], mods: { rpmMult: 1.06, adsTimeMult: 0.94, spreadHipMult: 1.05, gripStyle: 'ergo' } },
  { id: 'grp_heavy', slot: 'grip', name: '重型木质/胶木握把', short: '重木握', desc: '高密度实木质感握把，沉稳压枪。', pros: ['垂直后坐 -10%', '呼吸晃动 -10%'], cons: ['机动 -2%'], mods: { recoilVMult: 0.9, swayMult: 0.9, moveMult: 0.98, gripStyle: 'std' } },

  // ═══ 9. 特殊弹药 Ammo (4 options) ═══
  { id: 'ammo_std', slot: 'ammo', name: '标准弹药', short: '标准弹', desc: '标准军用全金属被甲弹。', pros: [], cons: [], mods: {} },
  { id: 'ammo_ap', slot: 'ammo', name: '高穿透穿甲弹 AP', short: 'AP穿甲', desc: '硬质钢芯弹穿墙破甲，对人威力略降。', pros: ['对载具伤害 +40%', '穿甲/掩体穿透 +40%', '有效射程 +5%'], cons: ['对人伤害 -8%'], mods: { apAmmo: true, damageMult: 0.92, rangeMult: 1.05, penetrationAdd: 0.4, vehicleDamageMult: 1.4 }, excludeCategories: ['SG'] },
  { id: 'ammo_hp', slot: 'ammo', name: '空尖弹 HP', short: '空尖HP', desc: '弹头扩张造成更大创伤，中近距秒杀能力更强。', pros: ['对人伤害 +12%'], cons: ['有效射程 -15%', '穿甲能力 -20%'], mods: { hpAmmo: true, damageMult: 1.12, rangeMult: 0.85, penetrationAdd: -0.2 }, excludeCategories: ['SG'] },
  { id: 'ammo_slug', slot: 'ammo', name: '独头弹 Slug', short: '独头弹', desc: '8 颗弹丸变 1 颗高伤重弹头，让霰弹枪变身中距离重锤！', pros: ['弹丸合并为 1 发高伤独头弹', '射程 +120%', '开镜散布大幅缩小'], cons: ['失去多弹丸面杀伤'], mods: { slugAmmo: true }, onlyCategories: ['SG'] },
];

export const ATTACHMENT_MAP = new Map<string, AttachmentDef>(ATTACHMENTS.map((a) => [a.id, a]));

export const SLOT_LIST: SlotId[] = ['muzzle', 'barrel', 'underbarrel', 'optic', 'tactical', 'magazine', 'stock', 'grip', 'ammo'];

export function isAttachmentAllowed(att: AttachmentDef, weapon: WeaponDef, classId?: ClassId): boolean {
  if (att.onlyWeapons && !att.onlyWeapons.includes(weapon.id)) return false;
  if (att.onlyCategories && !att.onlyCategories.includes(weapon.category)) return false;
  if (att.excludeCategories && att.excludeCategories.includes(weapon.category)) return false;
  if (att.onlyClasses && classId && !att.onlyClasses.includes(classId)) return false;
  // Pistols only get close-range optics
  if (att.slot === 'optic' && weapon.category === 'HG') {
    const allowed = ['optic_iron', 'optic_reddot', 'optic_holo', 'optic_micro15'];
    if (!allowed.includes(att.id)) return false;
  }
  // GP-25 only for Assault — when classId omitted (preview general), show if AR
  return true;
}

export function getAttachmentsForSlot(slot: SlotId, weapon: WeaponDef, classId?: ClassId): AttachmentDef[] {
  return ATTACHMENTS.filter((a) => a.slot === slot && isAttachmentAllowed(a, weapon, classId));
}

export function getAttachment(id: string): AttachmentDef | undefined {
  return ATTACHMENT_MAP.get(id);
}

// 皮肤涂装（纯程序迷彩）
export const SKINS: SkinDef[] = [
  { id: 'tactical_black', name: '碳黑战术', baseColor: '#23282e', accentColor: '#171a1e', pattern: 'plain', metalColor: '#383e46' },
  { id: 'desert', name: '沙漠迷彩', baseColor: '#c4a772', accentColor: '#8a7045', pattern: 'camo', metalColor: '#3b3a36' },
  { id: 'jungle', name: '丛林迷彩', baseColor: '#4b6339', accentColor: '#2d3d24', pattern: 'camo', metalColor: '#272b27' },
  { id: 'snow_digital', name: '雪地数码', baseColor: '#dce4ea', accentColor: '#8c9aa6', pattern: 'digital', metalColor: '#49525b' },
  { id: 'crimson', name: '猩红枪焰', baseColor: '#9e1b25', accentColor: '#1c1e22', pattern: 'stripe', metalColor: '#2b2d30' },
  { id: 'carbon_grid', name: '碳黑网格', baseColor: '#1c2026', accentColor: '#343c48', pattern: 'grid', metalColor: '#444c58' },
  { id: 'mud_earth', name: '荒野泥涂', baseColor: '#6e5a3f', accentColor: '#4b3d2b', pattern: 'camo', metalColor: '#3a332b' },
  { id: 'titanium_blue', name: '钛银冰蓝', baseColor: '#7d94a8', accentColor: '#3b7ea1', pattern: 'stripe', metalColor: '#525e6a' },
];

export const SKIN_MAP = new Map<string, SkinDef>(SKINS.map((s) => [s.id, s]));

export { ALL_SLOTS };
