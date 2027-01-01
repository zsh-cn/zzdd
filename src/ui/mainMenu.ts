import { MODE_INFO, MAP_INFO, CLASS_LIST, CONTROL_HELP } from '../config/balance';
import type { ModeId, MapId, TeamId } from '../config/balance';
import type { ClassId, GameSettings, DifficultyLevel, QualityLevel } from '../core/settings';
import { saveSettings } from '../core/settings';
import { audio } from '../audio/audioEngine';
import { icon } from './icons';
import { getMeritProfile, getMeritRank, MERIT_TIERS } from '../core/merit';

const MAP_THUMBS: Record<MapId, string> = {
  city: `<svg viewBox="0 0 210 56" preserveAspectRatio="none" aria-hidden="true"><rect width="210" height="56" fill="#263340"/><path fill="#1a2530" d="M0 38h18V20h20v18h12V12h22v26h10V24h24v14h16V8h6l4-6 4 6h6v30h18V18h24v20h16v-12h20v32H0z"/><path fill="#111922" d="M0 44h210v12H0z"/><path stroke="#334657" stroke-width="2" d="M22 32h60M124 32h60"/></svg>`,
  desert: `<svg viewBox="0 0 210 56" preserveAspectRatio="none" aria-hidden="true"><rect width="210" height="56" fill="#332d23"/><circle cx="164" cy="18" r="10" fill="#6e5a39"/><path fill="#25211a" d="M0 40q45-12 95-2t115 0v18H0z"/><g fill="#1b1914"><rect x="24" y="22" width="34" height="22" rx="2"/><rect x="64" y="26" width="26" height="18" rx="2"/><path d="M124 44 132 14h6l8 30h-4l-7-25-7 25zM128 28h12M126 35h16" stroke="#1b1914" stroke-width="2.5"/><rect x="158" y="24" width="30" height="22" rx="2"/></g></svg>`,
  snow: `<svg viewBox="0 0 210 56" preserveAspectRatio="none" aria-hidden="true"><rect width="210" height="56" fill="#2a3a4a"/><path fill="#9cb2c4" d="M0 42h210v14H0z"/><g fill="#18242f"><rect x="14" y="30" width="32" height="12"/><rect x="16" y="21" width="28" height="9" opacity=".8"/><rect x="148" y="28" width="40" height="14"/><path d="M56 42V12h6v30h-6zm0-30 42 6v3l-42-6zm36 6h2v14h-2zM104 42V16h5v26z" /></g></svg>`,
};

export interface MenuConfigState {
  modeId: ModeId;
  mapId: MapId;
  playerTeam: TeamId;
  attackerSideIsPlayer: boolean; // for breakthrough: does player play attacker?
  classId: ClassId;
}

export class MainMenu {
  root: HTMLDivElement;
  config: MenuConfigState = {
    modeId: 'conquest',
    mapId: 'city',
    playerTeam: 0,
    attackerSideIsPlayer: true,
    classId: 'assault',
  };
  settings: GameSettings;

  onStartMatch?: (cfg: MenuConfigState) => void;
  onOpenGunsmith?: () => void;
  onEnterRange?: () => void;
  onPreviewMapChange?: (mapId: MapId) => void;
  onSettingsChanged?: (s: GameSettings) => void;

  private modalEl: HTMLDivElement | null = null;

  private meritCardHtml(): string {
    const p = getMeritProfile();
    const r = getMeritRank(p.merit);
    const nextTier = MERIT_TIERS[r.tierIndex + 1];
    const winRate = p.matches > 0 ? Math.round((p.wins / p.matches) * 100) : 0;
    const pct = r.nextMerit > 0 ? Math.round(r.progress01 * 100) : 100;
    return `
      <div class="mm-merit-card" id="mm-merit-card" role="button" tabindex="0" title="点击查看功勋段位阶梯与战绩记录（数据由 IndexedDB + 本地镜像持久保存）" style="--merit-color:${r.color}">
        <div class="mc-top">
          <span class="mc-shield">${icon('shield', 20)}</span>
          <div class="mc-rank">
            <div class="mc-label">功勋段位 · ${p.merit} 功勋</div>
            <div class="mc-name" style="color:${r.color}">${r.fullName}</div>
          </div>
          <span class="mc-detail">详情 ›</span>
        </div>
        <div class="mc-track"><i style="width:${pct}%"></i></div>
        <div class="mc-meta">
          <span>${nextTier ? `距 ${nextTier.name} ${Math.max(0, r.nextMerit - p.merit)} 功勋` : '已达最高段位'}</span>
          <span>${p.matches} 场 · 胜率 ${winRate}% · 击杀 ${p.kills}</span>
        </div>
      </div>`;
  }

  refreshMerit(): void {
    const el = this.root.querySelector('#mm-merit-card');
    if (el) el.outerHTML = this.meritCardHtml();
    this.bindMeritCard();
  }

  private bindMeritCard(): void {
    const el = this.root.querySelector('#mm-merit-card') as HTMLElement | null;
    if (!el) return;
    const open = () => { audio.playUiClick(); this.showMeritModal(); };
    el.onclick = open;
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  }

  showMeritModal(): void {
    this.closeModal();
    const p = getMeritProfile();
    const r = getMeritRank(p.merit);
    const winRate = p.matches > 0 ? Math.round((p.wins / p.matches) * 100) : 0;
    const modeLabel = (m: string) => m === 'breakthrough' ? '突破战线' : m === 'tdm' ? '全面冲突' : '全面征服';
    const el = document.createElement('div');
    el.className = 'modal-backdrop';
    el.innerHTML = `
      <div class="modal-box merit-modal">
        <div class="modal-kicker">MERIT & RANK // 功勋段位体系</div>
        <h2 style="color:${r.color}">${icon('shield', 20)} ${r.fullName} · ${p.merit} 功勋</h2>
        <div class="merit-stats-grid">
          <div><span>累计场次</span><b>${p.matches}</b></div>
          <div><span>胜率</span><b>${winRate}%</b></div>
          <div><span>总击杀</span><b>${p.kills}</b></div>
          <div><span>占点次数</span><b>${p.captures}</b></div>
          <div><span>摧毁载具</span><b>${p.vehicleKills}</b></div>
          <div><span>最高连杀</span><b>${p.bestStreak}</b></div>
        </div>
        <div class="modal-scroll">
          <div class="merit-ladder">
            ${MERIT_TIERS.map((t) => `
              <div class="ml-row ${t.name === r.tierName ? 'current' : ''}" style="--tier-color:${t.color}">
                <span class="ml-badge">${icon('shield', 15)} ${t.name}</span>
                <span class="ml-req">${t.minMerit} 功勋起</span>
                <span class="ml-state">${p.merit >= t.minMerit ? (t.name === r.tierName ? '当前段位' : '已达成') : '未解锁'}</span>
              </div>`).join('')}
          </div>
          <div class="merit-notes">
            · 每个大段位细分为 V ~ I 五个小段，通过完成战局积累功勋晋升。<br/>
            · 功勋结算：战局得分加成 + 击杀 / 占点 / 摧毁载具 / 助攻奖励 + 胜负奖励，提前退出仅结算已获得的战术表现部分。<br/>
            · 存档采用 <b>IndexedDB 持久数据库 + localStorage 双写镜像</b>，刷新或重启浏览器均不丢失。
          </div>
          <h4 class="mh-sub">最近战局记录</h4>
          ${p.history.length > 0 ? `<div class="mh-history">${p.history.slice(0, 8).map((h) => `
            <div class="mh-row"><span>${new Date(h.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
            <span>${modeLabel(h.mode)}</span><b style="color:${h.win ? '#5bbcff' : '#ff8b6b'}">${h.win ? '胜利' : '战斗'}</b>
            <span>${h.score} 分 / ${h.kills} 杀</span><b>+${h.merit} 功勋</b></div>`).join('')}</div>` : '<div class="mh-empty">暂无战局记录，出击赢取第一笔功勋！</div>'}
        </div>
        <div class="modal-actions"><button id="merit-close" class="primary-btn">确认返回</button></div>
      </div>`;
    this.root.appendChild(el);
    this.modalEl = el;
    el.querySelector('#merit-close')?.addEventListener('click', () => this.closeModal());
    el.addEventListener('mousedown', (e) => { if (e.target === el) this.closeModal(); });
  }

  constructor(rootContainer: HTMLElement, settings: GameSettings) {
    this.settings = settings;
    this.root = document.createElement('div');
    this.root.className = 'screen main-menu';
    rootContainer.appendChild(this.root);
    this.render();
  }

  show(): void { this.closeModal(); this.root.classList.remove('hidden'); this.render(); }
  hide(): void { this.root.classList.add('hidden'); }

  private render(): void {
    const { modeId, mapId, playerTeam } = this.config;
    const mInfo = MODE_INFO[modeId];

    this.root.innerHTML = `
      <div class="mm-header">
        <div class="logo-wrap">
          <div class="mm-kicker"><span class="mm-live-dot"></span>TACTICAL COMMAND // 战术指挥终端</div>
          <h1>战争地带 <span>· 三战</span></h1>
          <div class="logo-sub">WAR ZONE 2031 <i>/</i> 现代全面战争</div>
        </div>
        <div class="mm-header-right">
          <div class="mm-faction-badge">
            <div class="fb-label">我方编制 · FRIENDLY UNIT</div>
            <div class="fb-name">${playerTeam === 0 ? '北境协约 Pact North' : '苍蓝同盟 Azure Union'}</div>
            <div class="fb-sub"><span class="mm-status-pill">离线战备</span> AI Bot 大战场 · 本地数据链</div>
          </div>
          ${this.meritCardHtml()}
        </div>
      </div>

      <div class="mm-body">
        <div class="mm-left">
          <section class="mm-section">
            <div class="section-label"><span>作战模式</span><small>GAME MODE</small></div>
            <div class="mode-cards">
              ${(['breakthrough', 'conquest', 'tdm'] as ModeId[]).map((m, i) => `
                <div class="mode-card ${modeId === m ? 'selected' : ''}" data-mode="${m}" tabindex="0" role="button" aria-pressed="${modeId === m}">
                  <div class="mode-top"><span class="mode-code">0${i + 1}</span><span class="mode-select-state">${modeId === m ? '已选择' : '选择'}</span></div>
                  <h3>${MODE_INFO[m].name}</h3>
                  <div class="sub">${MODE_INFO[m].subtitle}</div>
                  <p>${MODE_INFO[m].desc}</p>
                </div>
              `).join('')}
            </div>
            <div class="rule-list">${mInfo.rules.map((r) => `<span>${r}</span>`).join('')}</div>
          </section>

          <section class="mm-section">
            <div class="section-label"><span>战区地图</span><small>THEATER OF OPERATIONS</small></div>
            <div class="map-row">
              ${(['city', 'desert', 'snow'] as MapId[]).map((id, i) => `
                <div class="map-card ${mapId === id ? 'selected' : ''}" data-map="${id}" tabindex="0" role="button" aria-pressed="${mapId === id}">
                  <div class="map-thumb ${id}">${MAP_THUMBS[id]}<span class="map-index">0${i + 1}</span></div>
                  <div class="map-info"><h4>${MAP_INFO[id].name}</h4><span>${MAP_INFO[id].theme}</span></div>
                </div>
              `).join('')}
            </div>
            <div class="map-desc">${MAP_INFO[mapId].desc} <b>天气：</b>${MAP_INFO[mapId].weather}</div>
          </section>

          <div class="settings-panel">
            <div class="settings-head"><span>${icon('crosshair', 12)} 行动参数</span><small>MISSION PARAMETERS</small></div>
            <div class="setting-grid">
              <div class="setting-item">
                <label for="mm-team">我方阵营</label>
                <select id="mm-team">
                  <option value="0" ${playerTeam === 0 ? 'selected' : ''}>北境协约</option>
                  <option value="1" ${playerTeam === 1 ? 'selected' : ''}>苍蓝同盟</option>
                </select>
              </div>
              ${modeId === 'breakthrough' ? `
              <div class="setting-item">
                <label for="mm-role">攻防职责</label>
                <select id="mm-role">
                  <option value="atk" ${this.config.attackerSideIsPlayer ? 'selected' : ''}>担任进攻方</option>
                  <option value="def" ${!this.config.attackerSideIsPlayer ? 'selected' : ''}>担任防守方</option>
                </select>
              </div>` : `<div class="setting-item"><label>规则时限</label><div class="setting-value">${modeId === 'conquest' ? '20 分钟 · 800 票' : '12 分钟 · 100 杀'}</div></div>`}
              <div class="setting-item">
                <label for="mm-diff">AI 难度</label>
                <select id="mm-diff">
                  <option value="recruit" ${this.settings.difficulty === 'recruit' ? 'selected' : ''}>新兵</option>
                  <option value="standard" ${this.settings.difficulty === 'standard' ? 'selected' : ''}>标准</option>
                  <option value="elite" ${this.settings.difficulty === 'elite' ? 'selected' : ''}>精锐</option>
                </select>
              </div>
              <div class="setting-item">
                <label for="mm-size">战场规模</label>
                <select id="mm-size">
                  <option value="16" ${this.settings.squadSize === 16 ? 'selected' : ''}>16 v 16（32 单位）</option>
                  <option value="24" ${this.settings.squadSize === 24 ? 'selected' : ''}>24 v 24（48 单位）</option>
                  <option value="32" ${this.settings.squadSize === 32 ? 'selected' : ''}>32 v 32（64 单位）</option>
                </select>
              </div>
            </div>
            <div class="setting-grid four">
              <div class="setting-item">
                <label for="mm-quality">画质档位</label>
                <select id="mm-quality">
                  <option value="low" ${this.settings.quality === 'low' ? 'selected' : ''}>低（高帧率）</option>
                  <option value="medium" ${this.settings.quality === 'medium' ? 'selected' : ''}>中（推荐）</option>
                  <option value="high" ${this.settings.quality === 'high' ? 'selected' : ''}>高（精细阴影）</option>
                </select>
              </div>
              <div class="setting-item range-item">
                <label for="mm-sens">鼠标灵敏度 <span id="sens-lbl">${this.settings.sensitivity.toFixed(2)}</span></label>
                <input type="range" id="mm-sens" min="0.2" max="3.5" step="0.05" value="${this.settings.sensitivity}" />
              </div>
              <div class="setting-item range-item">
                <label for="mm-vol">战场音量 <span id="vol-lbl">${Math.round(this.settings.volume * 100)}%</span></label>
                <input type="range" id="mm-vol" min="0" max="1" step="0.05" value="${this.settings.volume}" />
              </div>
              <div class="setting-item">
                <label for="mm-class">默认兵种</label>
                <select id="mm-class">
                  ${CLASS_LIST.map((c) => `<option value="${c.id}" ${this.config.classId === c.id ? 'selected' : ''}>${c.name}（${c.defaultPrimary}）</option>`).join('')}
                </select>
              </div>
            </div>
          </div>

          <div class="mm-actions">
            <button id="mm-start" class="primary-btn">${icon('play', 14)}<span>开始行动</span></button>
            <button id="mm-gunsmith" class="accent-btn">${icon('wrench', 15)}<span>军械库改装</span></button>
            <button id="mm-range">${icon('target', 15)}<span>靶场试枪</span></button>
            <button id="mm-help">${icon('keyboard', 15)}<span>操作说明</span></button>
          </div>
        </div>

        <aside class="mm-brief">
          <div class="brief-kicker">MISSION BRIEF // 当前行动简报</div>
          <div class="brief-map">${MAP_INFO[mapId].name}</div>
          <div class="brief-row"><span>模式</span><b>${mInfo.name}</b></div>
          <div class="brief-row"><span>天气</span><b>${MAP_INFO[mapId].weather}</b></div>
          <div class="brief-row"><span>编制</span><b>${this.settings.squadSize} v ${this.settings.squadSize}</b></div>
          <div class="brief-hint">选择左侧模式与战区后点击「开始行动」进入部署</div>
        </aside>
      </div>

      <div class="mm-footer">
        <span><b>WZ-2031</b> TACTICAL BUILD · 1.0</span>
        <span>架空世界观 · 纯离线单机 · 全武器与配件解锁</span>
      </div>
    `;

    this.bindEvents();
    this.bindMeritCard();
  }

  private bindEvents(): void {
    const q = (s: string) => this.root.querySelector(s) as HTMLElement | null;
    const bindCard = (el: Element, focusSelector: string, activate: () => void) => {
      el.addEventListener('click', activate);
      el.addEventListener('keydown', (e) => {
        const key = (e as KeyboardEvent).key;
        if (key === 'Enter' || key === ' ') {
          e.preventDefault(); activate();
          (this.root.querySelector(focusSelector) as HTMLElement | null)?.focus();
        }
      });
    };
    this.root.querySelectorAll('[data-mode]').forEach((el) => {
      const mode = (el as HTMLElement).dataset.mode as ModeId;
      bindCard(el, `[data-mode="${mode}"]`, () => {
        this.config.modeId = mode;
        this.render();
      });
    });
    this.root.querySelectorAll('[data-map]').forEach((el) => {
      const m = (el as HTMLElement).dataset.map as MapId;
      bindCard(el, `[data-map="${m}"]`, () => {
        if (m !== this.config.mapId) {
          this.config.mapId = m;
          this.onPreviewMapChange?.(m);
        }
        this.render();
      });
    });

    (q('#mm-team') as HTMLSelectElement)?.addEventListener('change', (e) => {
      this.config.playerTeam = Number((e.target as HTMLSelectElement).value) as TeamId;
      this.render();
    });
    (q('#mm-role') as HTMLSelectElement)?.addEventListener('change', (e) => {
      this.config.attackerSideIsPlayer = (e.target as HTMLSelectElement).value === 'atk';
    });
    (q('#mm-diff') as HTMLSelectElement)?.addEventListener('change', (e) => {
      this.settings.difficulty = (e.target as HTMLSelectElement).value as DifficultyLevel;
      saveSettings(this.settings); this.onSettingsChanged?.(this.settings);
    });
    (q('#mm-size') as HTMLSelectElement)?.addEventListener('change', (e) => {
      this.settings.squadSize = Number((e.target as HTMLSelectElement).value) as 16 | 24 | 32;
      saveSettings(this.settings); this.onSettingsChanged?.(this.settings);
    });
    (q('#mm-quality') as HTMLSelectElement)?.addEventListener('change', (e) => {
      this.settings.quality = (e.target as HTMLSelectElement).value as QualityLevel;
      saveSettings(this.settings); this.onSettingsChanged?.(this.settings);
    });
    (q('#mm-sens') as HTMLInputElement)?.addEventListener('input', (e) => {
      this.settings.sensitivity = Number((e.target as HTMLInputElement).value);
      (q('#sens-lbl') as HTMLElement).textContent = this.settings.sensitivity.toFixed(2);
      saveSettings(this.settings); this.onSettingsChanged?.(this.settings);
    });
    (q('#mm-vol') as HTMLInputElement)?.addEventListener('input', (e) => {
      this.settings.volume = Number((e.target as HTMLInputElement).value);
      (q('#vol-lbl') as HTMLElement).textContent = `${Math.round(this.settings.volume * 100)}%`;
      audio.setVolume(this.settings.volume);
      saveSettings(this.settings); this.onSettingsChanged?.(this.settings);
    });
    (q('#mm-class') as HTMLSelectElement)?.addEventListener('change', (e) => {
      this.config.classId = (e.target as HTMLSelectElement).value as ClassId;
    });

    q('#mm-start')?.addEventListener('click', () => {
      audio.init();
      this.onStartMatch?.({ ...this.config });
    });
    q('#mm-gunsmith')?.addEventListener('click', () => {
      audio.init();
      this.onOpenGunsmith?.();
    });
    q('#mm-range')?.addEventListener('click', () => {
      audio.init();
      this.onEnterRange?.();
    });
    q('#mm-help')?.addEventListener('click', () => this.showHelpModal());
  }

  showHelpModal(): void {
    this.closeModal();
    const el = document.createElement('div');
    el.className = 'modal-backdrop';
    el.innerHTML = `
      <div class="modal-box">
        <div class="modal-kicker">FIELD MANUAL // 战术手册</div>
        <h2>《战争地带》操作与玩法说明</h2>
        <div class="modal-scroll">
          <div class="help-grid">
            ${CONTROL_HELP.map(([k, v]) => `<div class="help-key">${k}</div><div>${v}</div>`).join('')}
          </div>
          <div class="help-notes">
          <b>进阶战术提示</b><br/>
          · 兵种限制主武器枪型（如工程兵可用 DMR、侦察兵可用 SR/DMR），手枪全兵种通用；改装在军械库完成，无等级解锁门槛。<br/>
          · 消音器能将枪声暴露半径压缩 70% 以上，大幅缩小 AI 听觉索敌范围；激光指示器提升腰射精度。<br/>
          · 烟雾弹会真实阻挡 AI 视线射线（同时阻挡你的视线），可掩护占点与救援。<br/>
          · 坦克正面装甲有减伤，侧后方与穿甲弹伤害更高；载具减速停车且脱战后可自动自修，按住 F 主动维修，工程兵靠近友车自动维修且效率更高。<br/>
          · 载具为中立可驾驶装备，任意阵营均可按 E 登车；车内按住鼠标右键开启车载光学瞄具（N 变倍，V 切换固定瞄具视角），高速冲撞步兵与敌方车辆可造成撞击伤害。<br/>
          · 双层及多层建筑室内均设有楼梯通往二层；战局表现转化为功勋并累计晋升段位（主菜单功勋卡片查看）。<br/>
          · 步兵脱离受击 4~4.5 秒后自动回血（蹲/卧更快）；按 H 使用随身急救包立即+持续回血，支援兵医疗补给箱可持续回血并补满急救包。<br/>
            · 浏览器 Pointer Lock 规则：点击「部署」后会自动锁定鼠标；按 ESC 解锁并打开暂停菜单，若锁定冷却未结束，点击画面即可重新锁定。
          </div>
        </div>
        <div class="modal-actions"><button id="help-close" class="primary-btn">确认返回</button></div>
      </div>
    `;
    this.root.appendChild(el);
    this.modalEl = el;
    el.querySelector('#help-close')?.addEventListener('click', () => this.closeModal());
    el.addEventListener('mousedown', (e) => { if (e.target === el) this.closeModal(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); this.closeModal(); } });
    (el.querySelector('#help-close') as HTMLButtonElement | null)?.focus({ preventScroll: true });
    const scroller = el.querySelector('.modal-scroll') as HTMLElement | null;
    if (scroller) scroller.scrollTop = 0;
  }

  closeModal(): void {
    if (this.modalEl) { this.modalEl.remove(); this.modalEl = null; }
  }
}
