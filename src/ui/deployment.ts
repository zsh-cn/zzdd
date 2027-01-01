import { CLASSES, CLASS_LIST, FACTIONS, teamUIColor } from '../config/balance';
import type { ClassId } from '../core/settings';
import { getAttachment } from '../combat/attachments';
import { computeStats } from '../combat/gunsmith/pipeline';
import type { ClassLoadout } from '../combat/gunsmith/presets';
import { getWeaponDef, weaponsByCategory } from '../combat/weapons';
import { classAllowsWeapon, createDefaultBuild } from '../combat/gunsmith/pipeline';
import { saveAllClassLoadouts } from '../combat/gunsmith/presets';
import type { AllLoadouts } from '../combat/gunsmith/presets';
import type { BattleSession } from '../game';
import type { SpawnOption } from '../modes/baseMode';
import type { WorldMapData } from '../world/maps';
import { icon } from './icons';

export class DeploymentUI {
  root: HTMLDivElement;
  isOpen = false;
  private selectedClass: ClassId = 'assault';
  private selectedSpawnId = '';
  private options: SpawnOption[] = [];
  private loadouts: AllLoadouts;
  private session: BattleSession | null = null;
  private bgCanvas: HTMLCanvasElement | null = null;
  private mapCanvas: HTMLCanvasElement | null = null;
  private lastLiveRefresh = 0;

  onDeploy?: (classId: ClassId, spawnOptionId: string) => void;
  onOpenGunsmith?: () => void;
  onBackToMenu?: () => void;
  onPreviewSpawn?: (x: number, z: number) => void;

  constructor(rootContainer: HTMLElement, loadouts: AllLoadouts) {
    this.loadouts = loadouts;
    this.root = document.createElement('div');
    this.root.className = 'screen deploy-screen hidden';
    rootContainer.appendChild(this.root);
  }

  open(session: BattleSession, initialClass: ClassId, keepSpawnId?: string): void {
    this.session = session;
    this.selectedClass = initialClass;
    this.isOpen = true;
    this.root.classList.remove('hidden');
    this.options = this.getOptions(session);
    const keep = keepSpawnId && this.options.some((o) => o.id === keepSpawnId);
    this.selectedSpawnId = keep ? keepSpawnId! : (this.options[0]?.id ?? '');
    this.lastLiveRefresh = performance.now();
    this.buildStaticMapBackground(session.map);
    this.renderDOM();
    this.drawMapLive();
  }

  close(): void {
    this.isOpen = false;
    this.root.classList.add('hidden');
  }

  getSelectedClassId(): ClassId { return this.selectedClass; }
  getSelectedSpawnId(): string { return this.selectedSpawnId; }

  private getOptions(session: BattleSession): SpawnOption[] {
    const m = session.mode;
    if (!m) return [];
    if ((m as any).getSpawnOptionsForTeam) {
      return (m as any).getSpawnOptionsForTeam(session.playerTeam);
    }
    return m.getSpawnOptions();
  }

  private buildStaticMapBackground(map: WorldMapData): void {
    const size = 760;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const ctx = c.getContext('2d')!;
    const half = 355;
    const scale = size / (half * 2);
    const toPx = (wx: number, wz: number): [number, number] => [(wx + half) * scale, (wz + half) * scale];

    // Background by theme
    if (map.theme === 'snow') { ctx.fillStyle = '#273645'; ctx.fillRect(0, 0, size, size); }
    else if (map.theme === 'desert') { ctx.fillStyle = '#2e2820'; ctx.fillRect(0, 0, size, size); }
    else { ctx.fillStyle = '#1e2730'; ctx.fillRect(0, 0, size, size); }

    // Grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= size; i += size / 14) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, size); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(size, i); ctx.stroke();
    }

    // Features (roads are not in features2D, draw base roads first)
    ctx.strokeStyle = map.theme === 'snow' ? 'rgba(180, 200, 220, 0.12)' : 'rgba(120, 130, 140, 0.16)';
    ctx.lineWidth = 12 * scale * 0.7;
    ctx.beginPath(); ctx.moveTo(...toPx(0, -340)); ctx.lineTo(...toPx(0, 340)); ctx.stroke();

    for (const f of map.features2D) {
      ctx.fillStyle = f.color;
      if (f.kind === 'rect') {
        const [px, pz] = toPx(f.x, f.z);
        const w = (f.w ?? 4) * scale, d = (f.d ?? 4) * scale;
        ctx.save();
        ctx.translate(px, pz);
        if (f.rot) ctx.rotate(-f.rot);
        ctx.fillRect(-w / 2, -d / 2, w, d);
        ctx.restore();
      } else {
        const [px, pz] = toPx(f.x, f.z);
        ctx.beginPath(); ctx.arc(px, pz, (f.r ?? 4) * scale, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Map boundary for TDM
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.25)';
    ctx.setLineDash([6, 6]);
    const [bx1, bz1] = toPx(map.tdmBounds.minX, map.tdmBounds.minZ);
    const [bx2, bz2] = toPx(map.tdmBounds.maxX, map.tdmBounds.maxZ);
    ctx.strokeRect(bx1, bz1, bx2 - bx1, bz2 - bz1);
    ctx.setLineDash([]);

    this.bgCanvas = c;
  }

  renderDOM(): void {
    if (!this.session || !this.modeSessionActive()) return;
    const s = this.session;
    const cls = CLASSES[this.selectedClass];
    const lo = this.loadouts[this.selectedClass];
    const pStats = computeStats(lo.primary, this.selectedClass);
    const sStats = computeStats(lo.secondary, this.selectedClass);

    const allowedPrimaries = weaponsByCategory('ALL').filter((w) => cls.allowedPrimary.includes(w.category));

    const tk = this.ticketSnapshot(s);
    this.root.innerHTML = `
      <div class="dp-topbar">
        <div class="dp-title-block">
          <div class="dp-kicker">DEPLOYMENT // 战术部署</div>
          <h2>${s.map.name}</h2>
          <div class="dp-meta">
            <span>${s.mode!.modeId === 'breakthrough' ? '突破战线' : s.mode!.modeId === 'conquest' ? '全面征服' : '全面冲突'}</span>
            <span>我方 <b>${FACTIONS[s.playerTeam].name}</b></span>
            ${s.mode!.modeId === 'breakthrough' ? `<span>战线 <b class="warn">${'ABCD'[(s.mode as any).sectorIndex]} 区</b></span>` : ''}
          </div>
        </div>
        <div class="dp-ticket-summary">
          <div class="dp-ts friendly"><span id="dp-tk-my-role">${tk.myRole}</span><b id="dp-tk-my">${tk.myVal}</b></div>
          <div class="dp-ts-time"><b id="dp-timer">${tk.time}</b><span>剩余时间</span></div>
          <div class="dp-ts enemy"><b id="dp-tk-en">${tk.enVal}</b><span id="dp-tk-en-role">${tk.enRole}</span></div>
        </div>
        <div class="dp-top-actions">
          <button id="dp-gunsmith" class="accent-btn">${icon('wrench', 14)}<span>军械库改装</span></button>
          <button id="dp-back">返回主菜单</button>
        </div>
      </div>

      <div class="dp-body">
        <div class="dp-col dp-loadout-col">
          <div class="section-label"><span>兵种配置</span><small>SQUAD KIT</small></div>
          <div class="dp-class-tabs">
            ${CLASS_LIST.map((c) => `<button class="dp-cls ${c.id === this.selectedClass ? 'active' : ''}" data-cls="${c.id}" title="${c.description}">${icon(c.icon, 18)}<span>${c.name}</span></button>`).join('')}
          </div>

          <div class="weapon-card-box">
            <div class="wc-kicker"><span>主武器</span><b>${cls.allowedPrimary.join(' / ')}</b></div>
            <h4>${getWeaponDef(lo.primary.weaponId).name}</h4>
            <div class="wc-stats"><div><span>伤害</span><b>${pStats.damageNear}</b></div><div><span>RPM</span><b>${pStats.rpm}</b></div><div><span>弹匣</span><b>${pStats.magSize}</b></div><div><span>换弹</span><b>${pStats.reloadTime}s</b></div></div>
            <div class="attach-mini-list">
              ${Object.values(lo.primary.attachments).filter((id) => id && !id.includes('std') && !id.includes('none') && id !== 'optic_iron' && id !== 'ammo_std').map((id) => `<span>${getAttachment(id)?.short ?? ''}</span>`).join('')}
            </div>
            <select id="dp-primary-select" class="wc-select">
              ${allowedPrimaries.map((w) => `<option value="${w.id}" ${lo.primary.weaponId === w.id ? 'selected' : ''}>${w.name}（${w.category} · ${w.tag}）</option>`).join('')}
            </select>
          </div>

          <div class="weapon-card-box">
            <div class="wc-kicker"><span>副武器 · 全兵种通用</span><b>HG</b></div>
            <h4>${getWeaponDef(lo.secondary.weaponId).name}</h4>
            <div class="wc-stats compact"><div><span>伤害</span><b>${sStats.damageNear}</b></div><div><span>RPM</span><b>${sStats.rpm}</b></div><div><span>弹匣</span><b>${sStats.magSize}</b></div></div>
            <select id="dp-secondary-select" class="wc-select">
              ${weaponsByCategory('HG').map((w) => `<option value="${w.id}" ${lo.secondary.weaponId === w.id ? 'selected' : ''}>${w.name}（${w.tag}）</option>`).join('')}
            </select>
          </div>

          <div class="dp-special-box">
            <div class="dps-title">${icon(cls.icon, 14)}<b>${cls.name}专属</b><kbd>X</kbd></div>
            <p>${cls.specialDesc}</p>
          </div>
        </div>

        <div class="dp-col dp-map-wrap">
          <div class="dp-map-tag">${icon('radar', 13)}<span>实时战术俯瞰</span><b>${s.map.name}</b><i class="dp-map-north">N ↑</i></div>
          <canvas id="deploy-map-canvas" width="760" height="760"></canvas>
          <div class="dp-map-hint">左键点击蓝色光环选点 · 右键地图就近部署 · 金色光环为当前选点</div>
        </div>

        <div class="dp-col dp-spawn-col">
          <div class="section-label" id="dp-spawn-count-label"><span>部署位置（${this.options.length}）</span><small>SPAWN POINTS</small></div>
          <div class="spawn-list" id="dp-spawn-list">
            ${this.renderSpawnListItems()}
          </div>
          <button id="dp-deploy-btn" class="primary-btn deploy-btn">${icon('play', 14)}<span>部署入场</span></button>
          <div class="dp-deploy-note">确认位置与兵种后入场 · 自动锁定鼠标</div>
        </div>
      </div>
    `;

    this.mapCanvas = this.root.querySelector('#deploy-map-canvas') as HTMLCanvasElement;
    this.mapCanvas.addEventListener('click', (e) => this.onMapClick(e));
    this.mapCanvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const pt = this.eventToWorld(e);
      this.selectNearestSpawnTo(pt.x, pt.z);
    });

    this.root.querySelectorAll('.dp-cls').forEach((b) => {
      b.addEventListener('click', () => {
        this.selectedClass = (b as HTMLElement).dataset.cls as ClassId;
        this.renderDOM();
      });
    });
    this.root.querySelector('#dp-primary-select')?.addEventListener('change', (e) => {
      const wid = (e.target as HTMLSelectElement).value;
      this.loadouts[this.selectedClass].primary = createDefaultBuild(wid, this.loadouts[this.selectedClass].primary.skin);
      saveAllClassLoadouts(this.loadouts);
      if (this.session) this.session.applyClassToPlayer(this.selectedClass);
      this.renderDOM();
    });
    this.root.querySelector('#dp-secondary-select')?.addEventListener('change', (e) => {
      const wid = (e.target as HTMLSelectElement).value;
      this.loadouts[this.selectedClass].secondary = createDefaultBuild(wid, this.loadouts[this.selectedClass].secondary.skin);
      saveAllClassLoadouts(this.loadouts);
      if (this.session) this.session.applyClassToPlayer(this.selectedClass);
      this.renderDOM();
    });
    this.bindSpawnListClicks(this.root);
    this.root.querySelector('#dp-gunsmith')?.addEventListener('click', () => this.onOpenGunsmith?.());
    this.root.querySelector('#dp-back')?.addEventListener('click', () => this.onBackToMenu?.());
    this.root.querySelector('#dp-deploy-btn')?.addEventListener('click', () => this.triggerDeploy());
  }

  private modeSessionActive(): boolean {
    return !!this.session && this.session.mode !== null;
  }

  private triggerDeploy(): void {
    if (!this.session) return;
    // Apply current selected class builds before deploying
    this.session.applyClassToPlayer(this.selectedClass);
    this.onDeploy?.(this.selectedClass, this.selectedSpawnId);
  }

  deploySelected(): void {
    this.triggerDeploy();
  }

  private eventToWorld(e: MouseEvent): { x: number; z: number } {
    const canvas = this.mapCanvas!;
    const rect = canvas.getBoundingClientRect();
    const u = (e.clientX - rect.left) / rect.width;
    const v = (e.clientY - rect.top) / rect.height;
    const half = 355;
    return { x: (u * 2 - 1) * half, z: (v * 2 - 1) * half };
  }

  private onMapClick(e: MouseEvent): void {
    const pt = this.eventToWorld(e);
    this.selectNearestSpawnTo(pt.x, pt.z);
  }

  private selectNearestSpawnTo(wx: number, wz: number): void {
    let bestId = '';
    let bestD = Infinity;
    // Prefer clicking exact capture points first
    for (const o of this.options) {
      let d = Math.hypot(o.x - wx, o.z - wz);
      if (o.type === 'point') d *= 0.65; // bias toward clicking points
      if (d < bestD) { bestD = d; bestId = o.id; }
    }
    if (bestId && bestD < 95) {
      this.selectedSpawnId = bestId;
      // Update list highlight without full rebuild
      this.root.querySelectorAll('.spawn-item').forEach((el) => {
        el.classList.toggle('selected', (el as HTMLElement).dataset.sid === this.selectedSpawnId);
      });
    }
  }

  private renderSpawnListItems(): string {
    return this.options.map((o, i) => `
      <div class="spawn-item ${o.id === this.selectedSpawnId ? 'selected' : ''}" data-sid="${o.id}" tabindex="0" role="button">
        <h5><span class="sp-index">${String(i + 1).padStart(2, '0')}</span>${icon(o.type === 'base' ? 'base' : o.type === 'point' ? 'flag' : 'users', 13)}<span>${o.label}</span></h5>
        <span>${o.sublabel}</span>
      </div>
    `).join('');
  }

  private ticketSnapshot(s: BattleSession): { myVal: string; enVal: string; myRole: string; enRole: string; time: string } {
    const m = s.mode!;
    const enemy = s.playerTeam === 0 ? 1 : 0;
    const isBt = m.modeId === 'breakthrough';
    const atk = isBt ? ((m as any).attackerTeam as number) : -1;
    const fmt = (team: number) => (isBt && team !== atk) ? '∞' : `${Math.max(0, Math.ceil(m.teamTickets[team]))}`;
    const secs = Math.max(0, Math.floor(m.timeRemaining));
    return {
      myVal: fmt(s.playerTeam), enVal: fmt(enemy),
      myRole: isBt ? (s.playerTeam === atk ? '进攻兵力' : '防守兵力') : (m.ticketsAreKills ? '我方击杀' : '我方兵力'),
      enRole: isBt ? (enemy === atk ? '进攻兵力' : '防守兵力') : (m.ticketsAreKills ? '敌方击杀' : '敌方兵力'),
      time: `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`,
    };
  }

  private bindSpawnListClicks(container: ParentNode): void {
    container.querySelectorAll('.spawn-item').forEach((el) => {
      const choose = () => {
        this.selectedSpawnId = (el as HTMLElement).dataset.sid!;
        container.querySelectorAll('.spawn-item').forEach((sib) => {
          sib.classList.toggle('selected', (sib as HTMLElement).dataset.sid === this.selectedSpawnId);
        });
      };
      el.addEventListener('click', choose);
      el.addEventListener('keydown', (ev) => {
        const e = ev as KeyboardEvent;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); }
      });
    });
  }

  updateLive(): void {
    if (!this.isOpen || !this.session) return;
    if (!this.mapCanvas) return;
    // Refresh deployable points periodically as sectors/flags/team states change live
    const nowMs = performance.now();
    if (nowMs - this.lastLiveRefresh > 1200) {
      this.lastLiveRefresh = nowMs;
      const next = this.getOptions(this.session);
      const nextSig = next.map((o) => o.id).join(',');
      const prevSig = this.options.map((o) => o.id).join(',');
      this.options = next;
      if (!next.some((o) => o.id === this.selectedSpawnId)) {
        this.selectedSpawnId = next[0]?.id ?? '';
      }
      if (nextSig !== prevSig) {
        const listEl = this.root.querySelector('#dp-spawn-list') as HTMLElement | null;
        if (listEl) {
          listEl.innerHTML = this.renderSpawnListItems();
          this.bindSpawnListClicks(listEl);
        }
        const label = this.root.querySelector('#dp-spawn-count-label span');
        if (label) label.textContent = `部署位置（${this.options.length}）`;
      }
    }
    const tk = this.ticketSnapshot(this.session);
    const set = (id: string, val: string) => { const el = this.root.querySelector(id); if (el && el.textContent !== val) el.textContent = val; };
    set('#dp-tk-my', tk.myVal); set('#dp-tk-en', tk.enVal); set('#dp-timer', tk.time);
    set('#dp-tk-my-role', tk.myRole); set('#dp-tk-en-role', tk.enRole);
    this.drawMapLive();
  }

  private drawMapLive(): void {
    const s = this.session!;
    const canvas = this.mapCanvas!;
    const ctx = canvas.getContext('2d')!;
    const size = canvas.width;
    if (this.bgCanvas) ctx.drawImage(this.bgCanvas, 0, 0);
    else { ctx.fillStyle = '#1e2730'; ctx.fillRect(0, 0, size, size); }

    const half = 355;
    const scale = size / (half * 2);
    const toPx = (wx: number, wz: number): [number, number] => [(wx + half) * scale, (wz + half) * scale];

    // Points (mode points)
    if (s.mode) {
      for (const ps of s.mode.points) {
        const [px, pz] = toPx(ps.def.x, ps.def.z);
        const r = ps.def.radius * scale;
        const col = ps.owner === -1 ? '#cbd5e1' : teamUIColor(ps.owner as 0 | 1, s.playerTeam);
        ctx.fillStyle = ps.locked ? 'rgba(120,130,140,0.08)' : `${col}22`;
        ctx.strokeStyle = ps.contested ? (Math.floor(Date.now() / 300) % 2 === 0 ? '#ffffff' : col) : col;
        ctx.lineWidth = ps.locked ? 1.5 : 2.5;
        ctx.beginPath(); ctx.arc(px, pz, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = ps.locked ? 'rgba(160,170,180,0.5)' : col;
        ctx.font = `bold ${ps.def.label.length > 1 ? 17 : 22}px sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(ps.def.label, px, pz + 1);
        if (ps.locked) {
          const bx = px + r * 0.72, by = pz - r * 0.72;
          ctx.fillStyle = '#1f2a36';
          ctx.beginPath(); ctx.arc(bx, by, 7.5, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(bx, by - 1.8, 2.4, Math.PI, 0); ctx.stroke();
          ctx.strokeRect(bx - 3.4, by - 1.8, 6.8, 5.2);
        }
      }

      // Breakthrough front line indicator
      if (s.mode.modeId === 'breakthrough') {
        const secIdx = (s.mode as any).sectorIndex as number;
        const sec = s.map.sectors[secIdx];
        if (sec) {
          const pz = ((sec.pointIndices[0] !== undefined ? s.map.breakthroughPoints[sec.pointIndices[0]].z : 0) + half) * scale;
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
          ctx.setLineDash([10, 8]);
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(0, pz); ctx.lineTo(size, pz); ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    // Friendly soldiers blue dots
    for (const sol of s.soldiers) {
      if (!sol.alive || sol.isPlayer || sol.team !== s.playerTeam) continue;
      const [px, pz] = toPx(sol.pos.x, sol.pos.z);
      ctx.fillStyle = '#5bbcff';
      ctx.beginPath(); ctx.arc(px, pz, 3.2, 0, Math.PI * 2); ctx.fill();
    }

    // Spotted enemy dots (scan revealed, gunshot blips, or close to friendly units)
    const blipKeys = new Set<string>();
    for (const b of s.gunshotBlips) {
      const age = s.now - b.time;
      if (age > 2.5) continue;
      const [px, pz] = toPx(b.x, b.z);
      ctx.fillStyle = `rgba(255, 100, 60, ${1 - age / 2.5})`;
      ctx.beginPath(); ctx.arc(px, pz, 4, 0, Math.PI * 2); ctx.fill();
      blipKeys.add(`${Math.round(b.x / 25)},${Math.round(b.z / 25)}`);
    }
    for (const sol of s.soldiers) {
      if (!sol.alive || sol.team === s.playerTeam) continue;
      const scanned = sol.scanRevealUntil > s.now;
      // Reveal enemies near any friendly or in gunshot blip grid
      let nearAlly = false;
      for (const ally of s.soldiers) {
        if (ally.team === s.playerTeam && ally.alive && Math.hypot(ally.pos.x - sol.pos.x, ally.pos.z - sol.pos.z) < 55) { nearAlly = true; break; }
      }
      const key = `${Math.round(sol.pos.x / 25)},${Math.round(sol.pos.z / 25)}`;
      if (scanned || nearAlly || blipKeys.has(key)) {
        const [px, pz] = toPx(sol.pos.x, sol.pos.z);
        ctx.fillStyle = scanned ? '#fbbf24' : '#ff5a36';
        ctx.beginPath(); ctx.arc(px, pz, scanned ? 4.5 : 3.2, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Vehicles icons (circle+cross = heli, white-rimmed = fixed AA gun, square = ground vehicle)
    for (const v of s.vehicles) {
      if (!v.alive) continue;
      const [px, pz] = toPx(v.pos.x, v.pos.z);
      ctx.fillStyle = teamUIColor(v.team, s.playerTeam);
      if (v.isAircraft) {
        ctx.beginPath(); ctx.arc(px, pz, 5.5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(px - 6, pz); ctx.lineTo(px + 6, pz); ctx.moveTo(px, pz - 6); ctx.lineTo(px, pz + 6); ctx.stroke();
      } else {
        ctx.fillRect(px - 4, pz - 4, 8, 8);
        ctx.strokeStyle = v.isStatic ? '#f8fafc' : '#0f172a';
        ctx.strokeRect(px - 4, pz - 4, 8, 8);
      }
    }

    // Spawn options halos (draw before player spawn selection on top)
    for (const o of this.options) {
      const [px, pz] = toPx(o.x, o.z);
      const sel = o.id === this.selectedSpawnId;
      ctx.strokeStyle = sel ? '#f6bd4b' : o.type === 'squad' ? '#63d7a3' : '#5bbcff';
      ctx.lineWidth = sel ? 3.5 : 2;
      ctx.beginPath(); ctx.arc(px, pz, sel ? 14 : 9, 0, Math.PI * 2); ctx.stroke();
      if (sel) {
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath(); ctx.arc(px, pz, 5, 0, Math.PI * 2); ctx.fill();
        // Label tag
        ctx.font = 'bold 13px sans-serif';
        ctx.fillStyle = 'rgba(10,16,24,0.85)';
        ctx.fillRect(px + 12, pz - 24, o.label.length * 13 + 12, 22);
        ctx.fillStyle = '#fde68a';
        ctx.textAlign = 'left';
        ctx.fillText(o.label, px + 18, pz - 9);
      }
    }

  }
}
