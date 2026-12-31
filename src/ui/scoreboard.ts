import type { BattleSession } from '../game';
import { CLASSES, FACTIONS, getRankForScore } from '../config/balance';
import type { GameSettings } from '../core/settings';
import { saveSettings } from '../core/settings';
import { audio } from '../audio/audioEngine';
import { icon } from './icons';

export class ScoreboardUI {
  root: HTMLDivElement;
  isOpen = false;
  private mode: 'scoreboard' | 'pause' = 'scoreboard';
  private session: BattleSession | null = null;
  private lastRender = 0;

  onResume?: () => void;
  onRedeploy?: () => void;
  onQuitToMenu?: () => void;
  onOpenGunsmithFromRange?: () => void;
  onResetRange?: () => void;
  onSettingsChanged?: (s: GameSettings) => void;

  constructor(rootContainer: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hidden';
    this.root.style.position = 'absolute';
    this.root.style.inset = '0';
    this.root.style.zIndex = '40';
    this.root.style.pointerEvents = 'auto';
    rootContainer.appendChild(this.root);
  }

  showScoreboard(session: BattleSession): void {
    this.session = session;
    this.mode = 'scoreboard';
    this.isOpen = true;
    this.root.classList.remove('hidden');
    this.renderScoreboard();
  }

  showPause(session: BattleSession, settings: GameSettings): void {
    this.session = session;
    this.mode = 'pause';
    this.isOpen = true;
    this.root.classList.remove('hidden');
    this.renderPause(settings);
  }

  hide(): void {
    this.isOpen = false;
    this.root.classList.add('hidden');
  }

  updateLive(session: BattleSession): void {
    if (!this.isOpen || this.mode !== 'scoreboard') return;
    if (performance.now() - this.lastRender > 400) {
      this.session = session;
      this.renderScoreboard();
    }
  }

  private renderScoreboard(): void {
    if (!this.session) return;
    const s = this.session;
    const renderTeam = (team: 0 | 1) => {
      const list = s.soldiers.filter((x) => x.team === team).sort((a, b) => b.score - a.score);
      const f = FACTIONS[team];
      const tag = team === s.playerTeam ? '（我方）' : '（敌方）';
      let shown = list.slice(0, 18);
      if (team === s.playerTeam && !shown.includes(s.player) && list.includes(s.player)) {
        shown = [...shown.slice(0, 17), s.player];
      }
      return `
        <div class="sb-team">
          <h3 style="border-color:${f.color};color:${f.color}">${f.name} ${tag} · ${list.reduce((a, b) => a + b.kills, 0)} 击杀</h3>
          <table class="sb-table">
            <thead><tr><th>呼号</th><th>兵种</th><th>K</th><th>D</th><th>助攻</th><th>得分</th><th>军衔</th></tr></thead>
            <tbody>
              ${shown.map((x) => `
                <tr class="${x.isPlayer ? 'me' : ''}">
                  <td>${x.name}</td><td style="font-size:11px">${CLASSES[x.classId].name}</td>
                  <td>${x.kills}</td><td>${x.deaths}</td><td>${x.assists}</td>
                  <td style="color:#fbbf24">${x.score}</td><td style="font-size:11px;color:#94a3b8">${getRankForScore(x.score)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    };

    this.root.style.background = 'rgba(4, 8, 14, 0.55)';
    this.root.innerHTML = `
      <div class="scoreboard-wrap">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
          <b style="font-size:18px;color:#f8fafc">战场计分板 · ${s.map.name}</b>
          <span style="font-size:13px;color:#94a3b8">按住 Tab 查看 · ${s.mode ? `剩余时间 ${Math.floor(s.mode.timeRemaining / 60)}:${String(Math.floor(s.mode.timeRemaining % 60)).padStart(2, '0')}` : ''}</span>
        </div>
        <div class="sb-teams">${renderTeam(0)}${renderTeam(1)}</div>
      </div>
    `;
  }

  private renderPause(settings: GameSettings): void {
    const isRange = this.session?.rangeMode ?? false;
    this.root.style.background = 'rgba(4, 8, 14, 0.7)';
    this.root.innerHTML = `
      <div style="position:absolute;inset:0;display:flex">
        <div class="pause-box">
          <h2>${isRange ? '靶场菜单' : '战斗暂停'}</h2>
          <div class="pause-row"><span>鼠标灵敏度 <b id="p-sens-v" style="color:#fbbf24">${settings.sensitivity.toFixed(2)}</b></span><input type="range" id="p-sens" min="0.2" max="3.5" step="0.05" value="${settings.sensitivity}" style="width:160px" /></div>
          <div class="pause-row"><span>战场音量 <b id="p-vol-v" style="color:#fbbf24">${Math.round(settings.volume * 100)}%</b></span><input type="range" id="p-vol" min="0" max="1" step="0.05" value="${settings.volume}" style="width:160px" /></div>
          <div class="pause-row"><span>基础视野 FOV <b id="p-fov-v" style="color:#fbbf24">${settings.fov}</b></span><input type="range" id="p-fov" min="65" max="105" step="1" value="${settings.fov}" style="width:160px" /></div>
          <div class="pause-row"><span>画质档位</span>
            <select id="p-quality">
              <option value="low" ${settings.quality === 'low' ? 'selected' : ''}>低画质（流畅）</option>
              <option value="medium" ${settings.quality === 'medium' ? 'selected' : ''}>中画质（均衡）</option>
              <option value="high" ${settings.quality === 'high' ? 'selected' : ''}>高画质（精细）</option>
            </select>
          </div>
          <div style="font-size:11.5px;color:#94a3b8;line-height:1.7;margin-top:12px;border-top:1px solid rgba(148,163,184,0.2);padding-top:10px">
            ESC / 继续战斗：返回战场并锁定鼠标<br/>
            WASD 移动 · 左键开火 · 右键开镜 · R 换弹 · G 手雷 · 4 战术道具<br/>
            X 兵种专属 · B 沙袋工事 · E 上下车 · C 蹲伏 · Z 趴下 · Shift 冲刺/屏息
          </div>
          <div class="p-btns">
            <button id="pb-resume" class="primary-btn">${isRange ? '继续试枪' : '继续战斗'}</button>
            ${isRange ? `<button id="pb-gunsmith" class="accent-btn">${icon('wrench', 14)}<span>打开改装面板 (Tab)</span></button>
            <button id="pb-reset-range">重置靶位与统计</button>` : `<button id="pb-redeploy">重新部署（换兵种/位置）</button>`}
            <button id="pb-quit">退出至主菜单</button>
          </div>
        </div>
      </div>
    `;

    const q = (sel: string) => this.root.querySelector(sel) as HTMLElement;
    (q('#p-sens') as HTMLInputElement).addEventListener('input', (e) => {
      settings.sensitivity = Number((e.target as HTMLInputElement).value);
      q('#p-sens-v').textContent = settings.sensitivity.toFixed(2);
      saveSettings(settings); this.onSettingsChanged?.(settings);
    });
    (q('#p-vol') as HTMLInputElement).addEventListener('input', (e) => {
      settings.volume = Number((e.target as HTMLInputElement).value);
      q('#p-vol-v').textContent = `${Math.round(settings.volume * 100)}%`;
      audio.setVolume(settings.volume);
      saveSettings(settings); this.onSettingsChanged?.(settings);
    });
    (q('#p-fov') as HTMLInputElement).addEventListener('input', (e) => {
      settings.fov = Number((e.target as HTMLInputElement).value);
      q('#p-fov-v').textContent = `${settings.fov}`;
      saveSettings(settings); this.onSettingsChanged?.(settings);
    });
    (q('#p-quality') as HTMLSelectElement).addEventListener('change', (e) => {
      settings.quality = (e.target as HTMLSelectElement).value as any;
      saveSettings(settings); this.onSettingsChanged?.(settings);
    });

    q('#pb-resume').addEventListener('click', () => this.onResume?.());
    q('#pb-redeploy')?.addEventListener('click', () => { this.hide(); this.onRedeploy?.(); });
    q('#pb-gunsmith')?.addEventListener('click', () => { this.hide(); this.onOpenGunsmithFromRange?.(); });
    q('#pb-reset-range')?.addEventListener('click', () => { this.session?.resetRangeStats(); this.hide(); this.onResume?.(); });
    q('#pb-quit').addEventListener('click', () => { this.hide(); this.onQuitToMenu?.(); });
  }
}
