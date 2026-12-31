import type { BattleSession } from '../game';
import { CLASSES, FACTIONS } from '../config/balance';
import type { Soldier } from '../entities/soldier';
import { icon } from './icons';

export class EndScreenUI {
  root: HTMLDivElement;
  isOpen = false;
  onPlayAgain?: () => void;
  onMainMenu?: () => void;
  onOpenGunsmith?: () => void;

  constructor(rootContainer: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'screen end-screen hidden';
    rootContainer.appendChild(this.root);
  }

  show(session: BattleSession, winner: number, reason: string): void {
    this.isOpen = true;
    this.root.classList.remove('hidden');

    const p = session.player;
    const myTeam = p.team;
    const isDraw = winner === -1;
    const isVictory = winner === myTeam;
    const bannerText = isDraw ? '战 局 平 局' : isVictory ? '胜 利' : '战 败';
    const bannerColor = isDraw ? '#cbd5e1' : isVictory ? '#fbbf24' : '#f87171';

    const m = session.mode;
    let scoreLabel0 = '', scoreLabel1 = '', val0 = '', val1 = '';
    const t0 = FACTIONS[0].name, t1 = FACTIONS[1].name;
    if (m?.modeId === 'breakthrough') {
      scoreLabel0 = `进攻方区域突破数`;
      scoreLabel1 = `进攻方剩余兵力票`;
      val0 = `${(m as any).sectorsCleared} / 4`;
      val1 = `${Math.max(0, Math.ceil(m.teamTickets[(m as any).attackerTeam]))}`;
    } else if (m?.modeId === 'tdm') {
      scoreLabel0 = `${t0} 团队击杀`;
      scoreLabel1 = `${t1} 团队击杀`;
      val0 = `${(m as any).teamKills[0]}`;
      val1 = `${(m as any).teamKills[1]}`;
    } else {
      scoreLabel0 = `${t0} 剩余兵力票`;
      scoreLabel1 = `${t1} 剩余兵力票`;
      val0 = `${Math.max(0, Math.ceil(m?.teamTickets[0] ?? 0))}`;
      val1 = `${Math.max(0, Math.ceil(m?.teamTickets[1] ?? 0))}`;
    }

    const sorted = [...session.soldiers].sort((a, b) => b.score - a.score);
    const top10 = sorted.slice(0, 10);

    // MVP titles
    const bestSniper = [...session.soldiers].sort((a, b) => (b.headshots * 10 + b.longestKillDist * 0.1) - (a.headshots * 10 + a.longestKillDist * 0.1))[0];
    const bestArmor = [...session.soldiers].sort((a, b) => b.vehicleKills - a.vehicleKills || b.kills - a.kills)[0];
    const bestCap = [...session.soldiers].sort((a, b) => b.captures - a.captures || b.score - a.score)[0];
    const overallMVP = sorted[0];

    const kd = p.deaths > 0 ? (p.kills / p.deaths).toFixed(2) : `${p.kills}`;

    this.root.innerHTML = `
      <div class="end-banner">
        <h1 style="color:${bannerColor}">${bannerText}</h1>
        <p>${reason} ｜ ${session.map.name}</p>
      </div>

      <div class="end-score-cards">
        <div class="end-score-box">
          <div style="font-size:12px;color:#94a3b8">${scoreLabel0}</div>
          <div class="n" style="color:#38bdf8">${val0}</div>
        </div>
        <div class="end-score-box">
          <div style="font-size:12px;color:#94a3b8">${scoreLabel1}</div>
          <div class="n" style="color:#ff6b3d">${val1}</div>
        </div>
      </div>

      <div class="mvp-row">
        <div class="mvp-card"><div class="t">${icon('crown', 13)}全场最佳 MVP</div><div class="n">${overallMVP?.name ?? '—'}</div><div class="s">${overallMVP?.score ?? 0} 分</div></div>
        <div class="mvp-card"><div class="t">${icon('scope', 13)}最佳狙击手</div><div class="n">${bestSniper?.name ?? '—'}</div><div class="s">爆头 ${bestSniper?.headshots ?? 0} 次</div></div>
        <div class="mvp-card"><div class="t">${icon('armor', 13)}装甲杀手</div><div class="n">${bestArmor?.name ?? '—'}</div><div class="s">摧毁载具 ${bestArmor?.vehicleKills ?? 0} 辆</div></div>
        <div class="mvp-card"><div class="t">${icon('flag', 13)}占点先锋</div><div class="n">${bestCap?.name ?? '—'}</div><div class="s">占领据点 ${bestCap?.captures ?? 0} 次</div></div>
      </div>

      <div class="end-grid">
        <div class="end-card">
          <h3>我的战场生涯结算（${FACTIONS[myTeam].name}）</h3>
          <table class="sb-table">
            <tbody>
              <tr><td>军衔称号</td><td style="color:#fbbf24;font-weight:700">${p.rankName}</td></tr>
              <tr><td>击杀 / 阵亡 / K/D</td><td>${p.kills} / ${p.deaths} / <b>${kd}</b></td></tr>
              <tr><td>助攻次数</td><td>${p.assists}</td></tr>
              <tr><td>爆头击杀</td><td>${p.headshots}</td></tr>
              <tr><td>占领据点次数</td><td>${p.captures}</td></tr>
              <tr><td>摧毁载具</td><td>${p.vehicleKills}</td></tr>
              <tr><td>构筑工事 / 补给队友</td><td>${p.buildCount} 次 / ${p.resupplies} 次</td></tr>
              <tr><td>总得分</td><td style="color:#fbbf24;font-weight:800">${p.score}</td></tr>
            </tbody>
          </table>
        </div>

        <div class="end-card">
          <h3>全场积分榜 Top 10</h3>
          <table class="sb-table">
            <thead><tr><th>#</th><th>呼号</th><th>阵营</th><th>K / D</th><th>得分</th></tr></thead>
            <tbody>
              ${top10.map((s: Soldier, i: number) => `
                <tr class="${s.isPlayer ? 'me' : ''}">
                  <td>${i + 1}</td>
                  <td>${s.name}</td>
                  <td style="font-size:11px;color:${FACTIONS[s.team].color}">${FACTIONS[s.team].name}</td>
                  <td>${s.kills} / ${s.deaths}</td>
                  <td style="color:#fbbf24;font-weight:700">${s.score}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="end-actions">
        <button id="end-again" class="primary-btn">再来一局</button>
        <button id="end-gunsmith" class="accent-btn">军械库改装</button>
        <button id="end-menu">返回主菜单</button>
      </div>
    `;

    this.root.querySelector('#end-again')?.addEventListener('click', () => { this.hide(); this.onPlayAgain?.(); });
    this.root.querySelector('#end-menu')?.addEventListener('click', () => { this.hide(); this.onMainMenu?.(); });
    this.root.querySelector('#end-gunsmith')?.addEventListener('click', () => { this.hide(); this.onOpenGunsmith?.(); });
    void CLASSES;
  }

  hide(): void {
    this.isOpen = false;
    this.root.classList.add('hidden');
  }
}
