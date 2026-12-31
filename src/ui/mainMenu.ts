import { MODE_INFO, MAP_INFO, CLASSES, CLASS_LIST, CONTROL_HELP, DIFFICULTY_PRESETS } from '../config/balance';
import type { ModeId, MapId, TeamId } from '../config/balance';
import type { ClassId, GameSettings, DifficultyLevel, QualityLevel } from '../core/settings';
import { saveSettings } from '../core/settings';
import { audio } from '../audio/audioEngine';
import { icon } from './icons';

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

  constructor(rootContainer: HTMLElement, settings: GameSettings) {
    this.settings = settings;
    this.root = document.createElement('div');
    this.root.className = 'screen main-menu';
    rootContainer.appendChild(this.root);
    this.render();
  }

  show(): void { this.root.classList.remove('hidden'); this.render(); }
  hide(): void { this.root.classList.add('hidden'); }

  private render(): void {
    const { modeId, mapId, playerTeam } = this.config;
    const mInfo = MODE_INFO[modeId];

    this.root.innerHTML = `
      <div class="mm-header">
        <div class="logo-wrap">
          <h1>战争地带 <span>· 三战</span></h1>
          <div class="logo-sub">WAR ZONE 2031 ｜ 现代全面战争</div>
        </div>
        <div class="mm-faction-badge">
          <div class="fb-label">当前阵营</div>
          <div class="fb-name" style="color:${playerTeam === 0 ? '#60a5fa' : '#fb923c'}">${playerTeam === 0 ? '北境协约 Pact North' : '苍蓝同盟 Azure Union'}</div>
          <div class="fb-sub">离线单机 · AI Bot 大战场</div>
        </div>
      </div>

      <div class="mm-body">
        <div class="mm-left">
          <div>
            <div class="section-label">作战模式</div>
            <div class="mode-cards">
              ${(['breakthrough', 'conquest', 'tdm'] as ModeId[]).map((m) => `
                <div class="mode-card ${modeId === m ? 'selected' : ''}" data-mode="${m}">
                  <h3>${MODE_INFO[m].name}</h3>
                  <div class="sub">${MODE_INFO[m].subtitle}</div>
                  <p>${MODE_INFO[m].desc}</p>
                </div>
              `).join('')}
            </div>
            <div class="rule-list">${mInfo.rules.map((r) => `<span>${r}</span>`).join('')}</div>
          </div>

          <div>
            <div class="section-label">战区地图</div>
            <div class="map-row">
              ${(['city', 'desert', 'snow'] as MapId[]).map((id) => `
                <div class="map-card ${mapId === id ? 'selected' : ''}" data-map="${id}">
                  <div class="map-thumb ${id}">${MAP_THUMBS[id]}</div>
                  <div class="map-info"><h4>${MAP_INFO[id].name}</h4><span>${MAP_INFO[id].theme}</span></div>
                </div>
              `).join('')}
            </div>
            <div class="map-desc">${MAP_INFO[mapId].desc} ｜ 天气：${MAP_INFO[mapId].weather}</div>
          </div>

          <div class="settings-panel">
          <div class="setting-grid">
            <div class="setting-item">
              <label>我方阵营</label>
              <select id="mm-team">
                <option value="0" ${playerTeam === 0 ? 'selected' : ''}>北境协约</option>
                <option value="1" ${playerTeam === 1 ? 'selected' : ''}>苍蓝同盟</option>
              </select>
            </div>
            ${modeId === 'breakthrough' ? `
            <div class="setting-item">
              <label>攻防职责</label>
              <select id="mm-role">
                <option value="atk" ${this.config.attackerSideIsPlayer ? 'selected' : ''}>担任进攻方（破阵）</option>
                <option value="def" ${!this.config.attackerSideIsPlayer ? 'selected' : ''}>担任防守方（坚守）</option>
              </select>
            </div>` : `<div class="setting-item"><label>模式时长</label><div class="setting-value">${modeId === 'conquest' ? '20 分钟 · 800票' : '12 分钟 · 100杀'}</div></div>`}
            <div class="setting-item">
              <label>AI 难度</label>
              <select id="mm-diff">
                <option value="recruit" ${this.settings.difficulty === 'recruit' ? 'selected' : ''}>新兵</option>
                <option value="standard" ${this.settings.difficulty === 'standard' ? 'selected' : ''}>标准</option>
                <option value="elite" ${this.settings.difficulty === 'elite' ? 'selected' : ''}>精锐</option>
              </select>
            </div>
            <div class="setting-item">
              <label>战场规模</label>
              <select id="mm-size">
                <option value="16" ${this.settings.squadSize === 16 ? 'selected' : ''}>16 v 16（32 单位）</option>
                <option value="24" ${this.settings.squadSize === 24 ? 'selected' : ''}>24 v 24（48 单位）</option>
                <option value="32" ${this.settings.squadSize === 32 ? 'selected' : ''}>32 v 32（64 单位）</option>
              </select>
            </div>
          </div>

          <div class="setting-grid" style="grid-template-columns:repeat(4,1fr)">
            <div class="setting-item">
              <label>画质档位</label>
              <select id="mm-quality">
                <option value="low" ${this.settings.quality === 'low' ? 'selected' : ''}>低（高帧率）</option>
                <option value="medium" ${this.settings.quality === 'medium' ? 'selected' : ''}>中（推荐）</option>
                <option value="high" ${this.settings.quality === 'high' ? 'selected' : ''}>高（精细阴影）</option>
              </select>
            </div>
            <div class="setting-item">
              <label>鼠标灵敏度 <span id="sens-lbl" style="color:#fbbf24">${this.settings.sensitivity.toFixed(2)}</span></label>
              <input type="range" id="mm-sens" min="0.2" max="3.5" step="0.05" value="${this.settings.sensitivity}" style="width:100%" />
            </div>
            <div class="setting-item">
              <label>战场音量 <span id="vol-lbl" style="color:#fbbf24">${Math.round(this.settings.volume * 100)}%</span></label>
              <input type="range" id="mm-vol" min="0" max="1" step="0.05" value="${this.settings.volume}" style="width:100%" />
            </div>
            <div class="setting-item">
              <label>默认兵种</label>
              <select id="mm-class">
                ${CLASS_LIST.map((c) => `<option value="${c.id}" ${this.config.classId === c.id ? 'selected' : ''}>${c.name}（${c.defaultPrimary}）</option>`).join('')}
              </select>
            </div>
          </div>
          </div>

          <div class="mm-actions">
            <button id="mm-start" class="primary-btn">${icon('play', 14)}<span>开始行动</span></button>
            <button id="mm-gunsmith">${icon('wrench', 15)}<span>军械库改装</span></button>
            <button id="mm-range" class="accent-btn">${icon('target', 15)}<span>靶场试枪</span></button>
            <button id="mm-help">${icon('keyboard', 15)}<span>操作说明</span></button>
          </div>
        </div>

        <div style="flex:1;pointer-events:none"></div>
      </div>

      <div class="mm-footer">
        <span>WAR ZONE 2031 · 版本 1.0</span>
        <span>架空世界观 · 纯离线单机 · 全武器与配件解锁</span>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents(): void {
    const q = (s: string) => this.root.querySelector(s) as HTMLElement | null;
    this.root.querySelectorAll('[data-mode]').forEach((el) => {
      el.addEventListener('click', () => {
        this.config.modeId = (el as HTMLElement).dataset.mode as ModeId;
        this.render();
      });
    });
    this.root.querySelectorAll('[data-map]').forEach((el) => {
      el.addEventListener('click', () => {
        const m = (el as HTMLElement).dataset.map as MapId;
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
        <h2>《战争地带》操作与玩法说明</h2>
        <div class="help-grid">
          ${CONTROL_HELP.map(([k, v]) => `<div class="help-key">${k}</div><div>${v}</div>`).join('')}
        </div>
        <div style="font-size:12.5px;color:#94a3b8;line-height:1.75;margin-top:10px">
          <b style="color:#fbbf24">进阶提示：</b><br/>
          · 兵种限制主武器枪型（如工程兵可用 DMR、侦察兵可用 SR/DMR），手枪全兵种通用；改装在军械库完成，无等级解锁门槛。<br/>
          · 消音器能将枪声暴露半径压缩 70% 以上，大幅缩小 AI 听觉索敌范围；激光指示器提升腰射精度。<br/>
          · 烟雾弹会真实阻挡 AI 视线射线（同时阻挡你的视线），可掩护占点与救援。<br/>
          · 坦克正面装甲有减伤，侧后方与穿甲弹伤害更高；载具减速停车且脱战后可自动自修，按住 F 主动维修，工程兵靠近友车自动维修且效率更高。<br/>
          · 步兵脱离受击 4~4.5 秒后自动回血（蹲/卧更快）；按 H 使用随身急救包立即+持续回血，支援兵医疗补给箱可持续回血并补满急救包。<br/>
          · 浏览器 Pointer Lock 规则：点击「部署」后会自动锁定鼠标；按 ESC 解锁并打开暂停菜单，若锁定冷却未结束，点击画面即可重新锁定。
        </div>
        <div style="text-align:right;margin-top:16px"><button id="help-close" class="primary-btn">明白了</button></div>
      </div>
    `;
    this.root.appendChild(el);
    this.modalEl = el;
    el.querySelector('#help-close')?.addEventListener('click', () => this.closeModal());
  }

  closeModal(): void {
    if (this.modalEl) { this.modalEl.remove(); this.modalEl = null; }
  }
}
