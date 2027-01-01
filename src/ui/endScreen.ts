import type { BattleSession } from '../game';
import { FACTIONS, teamUIColor } from '../config/balance';
import type { Soldier } from '../entities/soldier';
import { icon } from './icons';
import type { MeritMatchSummary } from '../core/merit';
import { audio } from '../audio/audioEngine';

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

  show(session: BattleSession, winner: number, reason: string, meritSummary?: MeritMatchSummary | null): void {
    this.isOpen = true;
    this.root.className = 'screen end-screen hidden';

    const p = session.player;
    const myTeam = p.team;
    const isDraw = winner === -1;
    const isVictory = winner === myTeam;
    const bannerText = isDraw ? '战 局 平 局' : isVictory ? '胜 利' : '战 败';
    const bannerColor = isDraw ? '#dce6f0' : isVictory ? '#5bbcff' : '#ff704d';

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
    const modeLabel = m?.modeId === 'breakthrough' ? '突破战线' : m?.modeId === 'tdm' ? '全面冲突' : '全面征服';
    const sLabel0 = m?.modeId === 'conquest' || m?.modeId === 'tdm' ? scoreLabel0.replace(t0, '我方') : scoreLabel0;
    const sLabel1 = m?.modeId === 'conquest' || m?.modeId === 'tdm' ? scoreLabel1.replace(t1, '敌方') : scoreLabel1;
    const isSimpleScore = m?.modeId === 'conquest' || m?.modeId === 'tdm';
    const v0 = isSimpleScore ? valOfTeam(myTeam) : val0;
    const v1 = m?.modeId === 'conquest' || m?.modeId === 'tdm' ? valOfTeam(myTeam === 0 ? 1 : 0) : val1;
    function valOfTeam(team: number): string {
      if (!m) return '—';
      return m.modeId === 'tdm' ? `${(m as any).teamKills[team]}` : `${Math.max(0, Math.ceil(m.teamTickets[team]))}`;
    }

    const ms = meritSummary ?? null;
    if (ms && ms.promoted) window.setTimeout(() => audio.playPromote(), 350);
    const meritBanner = ms ? (() => {
      const r = ms.rankAfter;
      const pct = r.nextMerit > 0 ? Math.round(r.progress01 * 100) : 100;
      return `
        <div class="merit-summary-banner ${ms.promoted ? 'promoted' : ''}" style="--merit-color:${r.color}">
          <div class="msb-left">
            <span class="msb-shield">${icon(ms.promoted ? 'crown' : 'shield', 26)}</span>
            <div>
              <div class="msb-kicker">${ms.promoted ? '功勋晋升 · RANK UP' : '功勋结算 · MERIT EARNED'}</div>
              <div class="msb-rank" style="color:${r.color}">${ms.afterName}${ms.promoted ? ` <small>（由 ${ms.beforeName} 晋升）</small>` : ''}</div>
            </div>
          </div>
          <div class="msb-mid">
            <div class="msb-track"><i style="width:${pct}%"></i></div>
            <div class="msb-sub"><span>当前功勋 ${ms.afterMerit}</span><span>${r.nextMerit > 0 ? `下一段位 ${r.nextMerit}` : '已达最高段位'}</span></div>
          </div>
          <div class="msb-gain">+${ms.earned}<small>功勋</small></div>
        </div>`;
    })() : '';

    this.root.className = `screen end-screen ${isDraw ? 'draw' : isVictory ? 'victory' : 'defeat'}`;
    this.root.innerHTML = `
      <div class="end-report">
        <div class="end-kicker">AFTER ACTION REPORT // 战后结算 · ${modeLabel} · ${session.map.name}</div>
        <div class="end-banner" style="--result-color:${bannerColor}">
          <div class="end-banner-rule"></div>
          <h1 style="color:${bannerColor}">${bannerText}</h1>
          <div class="end-banner-rule"></div>
          <p>${reason}</p>
        </div>

        <div class="end-score-cards">
          <div class="end-score-box friendly"><div class="esc-tag">${isSimpleScore ? `我方阵营 · ${FACTIONS[myTeam].name}` : '战线推进统计'}</div><div class="n" style="color:#5bbcff">${v0}</div><div class="esc-label">${sLabel0}</div></div>
          <div class="end-score-box enemy"><div class="esc-tag">${isSimpleScore ? `敌方阵营 · ${FACTIONS[myTeam === 0 ? 1 : 0].name}` : '进攻方剩余兵力'}</div><div class="n" style="color:#ff704d">${v1}</div><div class="esc-label">${sLabel1}</div></div>
        </div>
        ${meritBanner}

        <div class="mvp-row">
          <div class="mvp-card mvp-main"><div class="t">${icon('crown', 13)}全场最佳 MVP</div><div class="n">${overallMVP?.name ?? '—'}</div><div class="s">${overallMVP?.score ?? 0} 分</div></div>
          <div class="mvp-card"><div class="t">${icon('scope', 13)}最佳狙击手</div><div class="n">${bestSniper?.name ?? '—'}</div><div class="s">爆头 ${bestSniper?.headshots ?? 0} 次</div></div>
          <div class="mvp-card"><div class="t">${icon('armor', 13)}装甲杀手</div><div class="n">${bestArmor?.name ?? '—'}</div><div class="s">摧毁载具 ${bestArmor?.vehicleKills ?? 0} 辆</div></div>
          <div class="mvp-card"><div class="t">${icon('flag', 13)}占点先锋</div><div class="n">${bestCap?.name ?? '—'}</div><div class="s">占领据点 ${bestCap?.captures ?? 0} 次</div></div>
        </div>

        <div class="end-grid">
          <div class="end-card">
            <div class="end-card-head"><h3>个人战斗表现</h3><span class="end-rank">${p.rankName} · ${p.score} 分</span></div>
            <div class="end-stat-grid">
              <div class="end-stat primary"><span>总得分</span><b>${p.score}</b></div>
              <div class="end-stat"><span>K / D</span><b>${kd}</b></div>
              <div class="end-stat"><span>击杀</span><b>${p.kills}</b></div>
              <div class="end-stat"><span>阵亡</span><b>${p.deaths}</b></div>
              <div class="end-stat"><span>爆头 / 助攻</span><b>${p.headshots} / ${p.assists}</b></div>
              <div class="end-stat"><span>占领据点</span><b>${p.captures}</b></div>
              <div class="end-stat"><span>摧毁载具</span><b>${p.vehicleKills}</b></div>
              <div class="end-stat"><span>工事 / 补给</span><b>${p.buildCount} / ${p.resupplies}</b></div>
            </div>
          </div>

          <div class="end-card">
            <div class="end-card-head"><h3>全场积分榜 Top 10</h3><span class="end-card-meta">按战术贡献得分排序</span></div>
            <table class="sb-table end-top-table">
              <thead><tr><th>#</th><th>呼号</th><th>阵营</th><th class="num">K / D</th><th class="num">得分</th></tr></thead>
              <tbody>
                ${top10.map((s: Soldier, i: number) => `
                  <tr class="${s.isPlayer ? 'me' : ''}">
                    <td class="rank-num">${String(i + 1).padStart(2, '0')}</td>
                    <td class="name">${s.name}</td>
                    <td class="end-team" style="color:${teamUIColor(s.team, myTeam)}">${s.team === myTeam ? '我方' : '敌方'}</td>
                    <td class="num">${s.kills} / ${s.deaths}</td>
                    <td class="num score">${s.score}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="end-actions">
          <button id="end-again" class="primary-btn">${icon('play', 14)}<span>再来一局</span></button>
          <button id="end-gunsmith" class="accent-btn">${icon('wrench', 14)}<span>军械库改装</span></button>
          <button id="end-menu">${icon('arrow-left', 14)}<span>返回主菜单</span></button>
        </div>
      </div>
    `;

    this.root.querySelector('#end-again')?.addEventListener('click', () => { this.hide(); this.onPlayAgain?.(); });
    this.root.querySelector('#end-menu')?.addEventListener('click', () => { this.hide(); this.onMainMenu?.(); });
    this.root.querySelector('#end-gunsmith')?.addEventListener('click', () => { this.hide(); this.onOpenGunsmith?.(); });
  }

  hide(): void {
    this.isOpen = false;
    this.root.classList.add('hidden');
  }
}
