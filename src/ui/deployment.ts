import { CLASSES, CLASS_LIST, FACTIONS, MODE_INFO } from '../config/balance';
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

    this.root.innerHTML = `
      <div class="dp-topbar">
        <div>
          <h2>战术部署 · ${s.map.name}</h2>
          <div style="font-size:12.5px;color:#94a3b8;margin-top:3px">
            模式：${s.mode!.modeId === 'breakthrough' ? '突破战线（攻防）' : s.mode!.modeId === 'conquest' ? '全面征服（占领）' : '全面冲突（团队死斗）'}
             ｜ 我方阵营：<b style="color:${FACTIONS[s.playerTeam].color}">${FACTIONS[s.playerTeam].name}</b>
            ${s.mode!.modeId === 'breakthrough' ? ` ｜ 当前战线：<b style="color:#fbbf24">${'ABCD'[(s.mode as any).sectorIndex]} 区</b>` : ''}
          </div>
        </div>
        <div style="display:flex;gap:8px">
          <button id="dp-gunsmith" class="accent-btn">${icon('wrench', 14)}<span>军械库改装</span></button>
          <button id="dp-back">返回主菜单</button>
        </div>
      </div>

      <div class="dp-body">
        <div class="dp-col">
          <div class="section-label">兵种选择</div>
          <div class="dp-class-tabs">
            ${CLASS_LIST.map((c) => `<button class="dp-cls ${c.id === this.selectedClass ? 'active' : ''}" data-cls="${c.id}" title="${c.description}">${icon(c.icon, 18)}<span>${c.name}</span></button>`).join('')}
          </div>

          <div class="weapon-card-box">
            <div style="font-size:10.5px;color:#94a3b8">主武器 · ${cls.allowedPrimary.join('/')}</div>
            <h4>${getWeaponDef(lo.primary.weaponId).name}</h4>
            <div class="wc-meta">伤害 ${pStats.damageNear} / RPM ${pStats.rpm} / 弹匣 ${pStats.magSize} / 换弹 ${pStats.reloadTime}s</div>
            <div class="attach-mini-list">
              ${Object.values(lo.primary.attachments).filter((id) => id && !id.includes('std') && !id.includes('none') && id !== 'optic_iron' && id !== 'ammo_std').map((id) => `<span>${getAttachment(id)?.short ?? ''}</span>`).join('')}
            </div>
            <div style="margin-top:8px">
              <select id="dp-primary-select" style="width:100%;font-size:12px;padding:5px">
                ${allowedPrimaries.map((w) => `<option value="${w.id}" ${lo.primary.weaponId === w.id ? 'selected' : ''}>${w.name}（${w.category} · ${w.tag}）</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="weapon-card-box">
            <div style="font-size:10.5px;color:#94a3b8">副武器 · 全兵种手枪通用</div>
            <h4>${getWeaponDef(lo.secondary.weaponId).name}</h4>
            <div class="wc-meta">伤害 ${sStats.damageNear} / RPM ${sStats.rpm} / 弹匣 ${sStats.magSize}</div>
            <select id="dp-secondary-select" style="width:100%;font-size:12px;padding:5px;margin-top:6px">
              ${weaponsByCategory('HG').map((w) => `<option value="${w.id}" ${lo.secondary.weaponId === w.id ? 'selected' : ''}>${w.name}（${w.tag}）</option>`).join('')}
            </select>
          </div>

          <div style="font-size:11.5px;color:#94a3b8;line-height:1.65;background:rgba(56,189,248,0.06);padding:9px;border-radius:5px">
            <b style="color:#7dd3fc">${cls.name}专属（X 键）</b>：${cls.specialDesc}
          </div>
        </div>

        <div class="dp-col dp-map-wrap" style="background:transparent;border:none;padding:0">
          <canvas id="deploy-map-canvas" width="760" height="760"></canvas>
          <div class="dp-map-hint">点击地图上的绿色/蓝色光环或队友标记选择部署点 · 实时战术俯瞰</div>
        </div>

        <div class="dp-col">
          <div class="section-label">选择部署位置（${this.options.length}）</div>
          <div class="spawn-list" id="dp-spawn-list">
            ${this.renderSpawnListItems()}
          </div>
          <button id="dp-deploy-btn" class="primary-btn deploy-btn">部署入场</button>
          <div style="font-size:11px;color:#94a3b8;margin-top:8px;text-align:center">部署后自动进行空降镜头并锁定鼠标</div>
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
    return this.options.map((o) => `
      <div class="spawn-item ${o.id === this.selectedSpawnId ? 'selected' : ''}" data-sid="${o.id}">
        <h5>${icon(o.type === 'base' ? 'base' : o.type === 'point' ? 'flag' : 'users', 14)}<span>${o.label}</span></h5>
        <span>${o.sublabel}</span>
      </div>
    `).join('');
  }

  private bindSpawnListClicks(container: ParentNode): void {
    container.querySelectorAll('.spawn-item').forEach((el) => {
      el.addEventListener('click', () => {
        this.selectedSpawnId = (el as HTMLElement).dataset.sid!;
        container.querySelectorAll('.spawn-item').forEach((sib) => {
          sib.classList.toggle('selected', (sib as HTMLElement).dataset.sid === this.selectedSpawnId);
        });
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
        const label = this.root.querySelector('.dp-col .section-label');
        if (label && label.textContent?.startsWith('选择部署位置')) label.textContent = `选择部署位置（${this.options.length}）`;
      }
    }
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
        const col = ps.owner === 0 ? '#38bdf8' : ps.owner === 1 ? '#ff6b3d' : '#94a3b8';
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
      ctx.fillStyle = '#38bdf8';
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
      ctx.fillStyle = v.team === s.playerTeam ? '#60a5fa' : '#ef4444';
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
      ctx.strokeStyle = sel ? '#fbbf24' : o.type === 'squad' ? '#a78bfa' : '#4ade80';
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

    // Compass N
    ctx.fillStyle = '#fbbf24';
    ctx.font = 'bold 15px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('N', 16, 26);
    ctx.beginPath(); ctx.moveTo(36, 15); ctx.lineTo(39.5, 23); ctx.lineTo(32.5, 23); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px sans-serif';
    ctx.fillText(s.map.name, 47, 25);
  }
}
