import type { BattleSession } from '../game';
import { CLASSES, FACTIONS, getRankForScore, teamUIColor } from '../config/balance';
import type { GameSettings } from '../core/settings';
import { saveSettings } from '../core/settings';
import { audio } from '../audio/audioEngine';
import { icon } from './icons';
import { getMeritProfile, getMeritRank } from '../core/merit';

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
    const m = s.mode;
    const renderTeam = (team: 0 | 1) => {
      const list = s.soldiers.filter((x) => x.team === team).sort((a, b) => b.score - a.score || b.kills - a.kills);
      const color = teamUIColor(team, s.playerTeam);
      const relation = team === s.playerTeam ? '我方' : '敌方';
      let shown = list.slice(0, 16);
      if (team === s.playerTeam && !shown.includes(s.player) && list.includes(s.player)) {
        shown = [...shown.slice(0, 15), s.player];
      }
      return `
        <div class="sb-team" style="--sb-team:${color}">
          <div class="sb-team-head">
            <h3><span class="sb-side-tag">${relation}</span>${FACTIONS[team].name}</h3>
            <span class="sb-team-score">${m ? Math.ceil(m.teamTickets[team]) : list.reduce((a, b) => a + b.kills, 0)}</span>
          </div>
          <table class="sb-table">
            <thead><tr><th>呼号</th><th>兵种</th><th class="num">击杀</th><th class="num">阵亡</th><th class="num">助攻</th><th class="num">得分</th><th class="rank-col">军衔</th></tr></thead>
            <tbody>
              ${shown.map((x) => `
                <tr class="${x.isPlayer ? 'me' : ''}">
                  <td class="name">${x.isPlayer ? '<i></i>' : ''}${x.name}</td><td class="cls">${CLASSES[x.classId].name}</td>
                  <td class="num">${x.kills}</td><td class="num">${x.deaths}</td><td class="num">${x.assists}</td>
                  <td class="num score">${x.score}</td><td class="rank-col">${getRankForScore(x.score)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    };

    const my = s.playerTeam;
    const enemy = (my === 0 ? 1 : 0) as 0 | 1;
    const time = m ? `${Math.floor(m.timeRemaining / 60)}:${String(Math.floor(m.timeRemaining % 60)).padStart(2, '0')}` : '--:--';
    const modeName = m?.modeId === 'breakthrough' ? '突破战线' : m?.modeId === 'conquest' ? '全面征服' : '全面冲突';
    this.root.style.background = 'rgba(4, 9, 15, 0.64)';
    this.root.innerHTML = `
      <div class="scoreboard-wrap">
        <div class="sb-kicker"><span>TACTICAL NETWORK // 战场数据链</span><span><kbd>TAB</kbd> 松开返回战斗</span></div>
        <div class="sb-scorebar">
          <div class="sb-score-side friendly"><span>${FACTIONS[my].name}</span><b>${m ? Math.ceil(m.teamTickets[my]) : '—'}</b></div>
          <div class="sb-match-meta"><b>${s.map.name}</b><span>${modeName} · 剩余 ${time}${m?.overtime ? ' · 加时' : ''} · 我的功勋段位：<em style="color:${getMeritRank(getMeritProfile().merit).color};font-style:normal">${getMeritRank(getMeritProfile().merit).fullName}</em></span></div>
          <div class="sb-score-side enemy"><b>${m ? Math.ceil(m.teamTickets[enemy]) : '—'}</b><span>${FACTIONS[enemy].name}</span></div>
        </div>
        <div class="sb-teams">${renderTeam(my)}${renderTeam(enemy)}</div>
      </div>
    `;
  }

  private renderPause(settings: GameSettings): void {
    const isRange = this.session?.rangeMode ?? false;
    this.root.style.background = 'rgba(4, 8, 14, 0.7)';
    this.root.innerHTML = `
      <div class="pause-stage">
        <div class="pause-box">
          <div class="pause-kicker">PAUSE // ${isRange ? 'RANGE MENU' : 'TACTICAL MENU'}</div>
          <h2>${isRange ? '靶场菜单' : '战斗暂停'}</h2>
          <div class="pause-rows">
            <div class="pause-row"><span>鼠标灵敏度 <b id="p-sens-v">${settings.sensitivity.toFixed(2)}</b></span><input type="range" id="p-sens" min="0.2" max="3.5" step="0.05" value="${settings.sensitivity}" /></div>
            <div class="pause-row"><span>战场音量 <b id="p-vol-v">${Math.round(settings.volume * 100)}%</b></span><input type="range" id="p-vol" min="0" max="1" step="0.05" value="${settings.volume}" /></div>
            <div class="pause-row"><span>基础视野 FOV <b id="p-fov-v">${settings.fov}</b></span><input type="range" id="p-fov" min="65" max="105" step="1" value="${settings.fov}" /></div>
            <div class="pause-row"><span>HUD 缩放 <b id="p-hud-scale-v">${Math.round((settings.hudScale ?? 1) * 100)}%</b></span><input type="range" id="p-hud-scale" min="0.85" max="1.15" step="0.05" value="${settings.hudScale ?? 1}" /></div>
            <div class="pause-row"><span>画质档位</span>
              <select id="p-quality">
                <option value="low" ${settings.quality === 'low' ? 'selected' : ''}>低画质（流畅）</option>
                <option value="medium" ${settings.quality === 'medium' ? 'selected' : ''}>中画质（均衡）</option>
                <option value="high" ${settings.quality === 'high' ? 'selected' : ''}>高画质（精细）</option>
              </select>
            </div>
          </div>
          <div class="pause-help">
            <span><kbd>ESC</kbd> 继续并锁定鼠标</span><span><kbd>TAB</kbd> 计分板</span>
            <span><kbd>WASD</kbd> 移动</span><span><kbd>R</kbd> 换弹</span><span><kbd>X</kbd> 兵种专属</span><span><kbd>E</kbd> 载具/补给</span>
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
    (q('#p-hud-scale') as HTMLInputElement).addEventListener('input', (e) => {
      settings.hudScale = Number((e.target as HTMLInputElement).value);
      q('#p-hud-scale-v').textContent = `${Math.round(settings.hudScale * 100)}%`;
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
