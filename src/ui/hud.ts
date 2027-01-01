import * as THREE from 'three';
import type { Vehicle } from '../vehicles/vehicle';
import type { BattleSession, KillFeedEntry } from '../game';
import { CLASSES, teamUIColor } from '../config/balance';
import type { WorldMapData } from '../world/maps';
import { clamp, lerp, DEG2RAD } from '../core/math';
import { icon } from './icons';

const FRIENDLY = '#5bbcff';
const ENEMY = '#ff704d';
const WARN = '#f6bd4b';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

function setHtml(el: HTMLElement, html: string): void {
  if (el.dataset.lastHtml !== html) {
    el.dataset.lastHtml = html;
    el.innerHTML = html;
  }
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function vehicleSinceHit(s: BattleSession, v: Vehicle): number {
  return Math.max(0, s.now - v.lastDamageTime);
}

interface FloatItem {
  el: HTMLDivElement;
  active: boolean;
  wx: number; wy: number; wz: number;
  age: number; life: number;
}

export class HUD {
  root: HTMLDivElement;
  visible = false;
  private minimapCtx: CanvasRenderingContext2D;
  private compassCtx: CanvasRenderingContext2D;
  private mapBgCanvas: HTMLCanvasElement | null = null;
  private mapBgHalf = 355;

  private floats: FloatItem[] = [];
  private hitTimer = 0;
  private damageVigTimer = 0;
  private damageArcTimer = 0;
  private bannerTimer = 0;
  private lastHudUpdate = 0;
  private projVec = new THREE.Vector3();
  private compassTop = 118;
  private playerTeam: 0 | 1 = 0;

  // Cached DOM refs
  private el!: Record<string, HTMLElement>;

  constructor(rootContainer: HTMLElement, floatLayer: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hud-root hidden';
    rootContainer.appendChild(this.root);
    this.buildSkeleton();

    floatLayer.innerHTML = '';
    for (let i = 0; i < 48; i++) {
      const d = document.createElement('div');
      d.className = 'float-dmg';
      d.style.display = 'none';
      floatLayer.appendChild(d);
      this.floats.push({ el: d, active: false, wx: 0, wy: 0, wz: 0, age: 0, life: 0.9 });
    }

    this.minimapCtx = (this.el['minimap-canvas'] as HTMLCanvasElement).getContext('2d')!;
    this.compassCtx = (this.el['compass-canvas'] as HTMLCanvasElement).getContext('2d')!;
  }

  private buildSkeleton(): void {
    this.root.innerHTML = `
      <div class="vignette-damage" id="hud-vig-dmg"></div>
      <div class="vignette-suppress" id="hud-vig-supp"></div>

      <div class="hud-top-center" id="hud-top-box">
        <div class="tickets-bar" id="tickets-bar">
          <div class="tk-side friendly">
            <span class="tk-role" id="tk-role-0">我方</span>
            <span class="tk-num" id="tk-num-0">800</span>
            <div class="tk-track"><div class="tk-fill" id="tk-bar-0" style="width:100%"></div></div>
          </div>
          <div class="timer-box"><div class="t" id="hud-timer">20:00</div><div class="lbl" id="hud-timer-lbl">征服</div></div>
          <div class="tk-side enemy">
            <span class="tk-role" id="tk-role-1">敌方</span>
            <span class="tk-num" id="tk-num-1">800</span>
            <div class="tk-track"><div class="tk-fill" id="tk-bar-1" style="width:100%"></div></div>
          </div>
        </div>
        <div class="mode-goal-line"><span class="goal-pip"></span><span id="mode-goal">全面征服 · 控制多数据点</span><b id="mode-control" class="mode-control"></b></div>
        <div class="sector-strip hidden" id="sector-strip"></div>
        <div class="capture-status-strip hidden" id="capture-box">
          <div class="capture-squares" id="top-point-strip"></div>
          <div class="infantry-cap-bar hidden" id="infantry-cap-bar">
            <div class="ic-head"><span id="ic-label">A · 正在占领</span><b id="ic-pct">0%</b></div>
            <div class="ic-track"><i id="ic-fill" style="width:0%"></i></div>
          </div>
        </div>
      </div>
      <canvas id="compass-canvas" class="compass-bar" width="440" height="32"></canvas>
      <div id="air-lock-box" class="air-lock-box hidden"></div>

      <div class="minimap-panel" id="hud-minimap-box">
        <div class="minimap-topline"><span>${icon('radar', 12)} 战术雷达</span><b>N</b></div>
        <canvas id="minimap-canvas" width="224" height="224"></canvas>
        <div class="minimap-caption"><span id="minimap-cap">碎城防线</span><span class="mm-range">140m</span></div>
      </div>

      <div class="killfeed" id="killfeed"></div>

      <div class="banner-center" id="hud-banner" style="opacity:0">
        <h2 id="banner-title">已占领 A 点</h2>
        <p id="banner-sub">副标题</p>
      </div>

      <div class="center-crosshair" id="crosshair">
        <div class="ch-line" id="ch-t" style="width:2px;height:8px;left:-1px"></div>
        <div class="ch-line" id="ch-b" style="width:2px;height:8px;left:-1px"></div>
        <div class="ch-line" id="ch-l" style="width:8px;height:2px;top:-1px"></div>
        <div class="ch-line" id="ch-r" style="width:8px;height:2px;top:-1px"></div>
        <div id="ch-dot"></div>
      </div>

      <div class="hitmarker" id="hitmarker"><div></div><div></div><div></div><div></div></div>

      <svg id="damage-arc-svg" viewBox="0 0 340 340">
        <path id="dmg-arc-path" d="M 170 42 A 128 128 0 0 1 170 42" fill="none" stroke="rgba(255,92,66,0.95)" stroke-width="10" stroke-linecap="butt" opacity="0"/>
      </svg>

      <div class="score-popup-wrap" id="score-wrap"></div>
      <div class="radio-log" id="radio-log"></div>
      <div class="prompt-bar" id="prompt-bar"></div>
      <div class="toast-stack" id="toast-stack"></div>
      <div class="lock-hint hidden" id="lock-hint">点击画面锁定鼠标 · <b>TAB</b> 计分板 · <b>ESC</b> 菜单</div>

      <div class="hud-bl" id="hud-bl">
        <div class="hp-row">
          <div class="hp-value-wrap"><span class="hp-cross">${icon('medical', 16)}</span><span class="hp-num" id="hp-num">100</span></div>
          <span class="stance-tag" id="stance-tag">站立</span>
        </div>
        <div class="hp-track"><div class="hp-fill" id="hp-fill" style="width:100%"></div><div class="hp-ticks"></div></div>
        <div class="gadget-mini-row medkit-row">
          <span id="medkit-label"><kbd>H</kbd> 急救包 ×2</span>
          <span id="hp-regen-label"></span>
        </div>
        <div class="build-row">
          <span id="build-label"><kbd>B</kbd> 工事</span>
          <div class="build-bar-track"><div id="build-fill"></div></div>
          <span id="build-val">100</span>
        </div>
        <div class="rank-line" id="cls-spec-label">列兵 · 0</div>
      </div>

      <div class="hud-br" id="hud-br">
        <div class="wep-name-line"><span id="wep-name">M4A1</span><span class="firemode-tag" id="wep-mode">全自动</span></div>
        <div class="ammo-row"><div class="ammo-big" id="ammo-big"></div><span class="ammo-status" id="ammo-status"></span></div>
        <div class="ammo-progress hidden" id="ammo-progress"><i id="ammo-progress-fill"></i></div>
        <div class="equip-row">
          <span class="equip-chip" id="eq-frag"><kbd>G</kbd><span>手雷</span><b>3</b></span>
          <span class="equip-chip" id="eq-tac"><kbd>4</kbd><span>烟雾</span><b>2</b></span>
        </div>
        <div class="weapon-slots" id="weapon-slots">
          <div class="wslot" id="ws-primary"></div>
          <div class="wslot" id="ws-secondary"></div>
          <div class="wslot wslot-special ready" id="eq-spec"></div>
        </div>
      </div>

      <div class="vehicle-panel hidden" id="veh-panel">
        <div class="veh-head"><span class="veh-title">${icon('armor', 15)}<b id="veh-name">主战坦克 MBT</b></span><span id="veh-speed">0 km/h</span></div>
        <div class="veh-hp-line"><span>装甲</span><div class="veh-hp-track"><div id="veh-hp-bar" style="width:100%"></div></div></div>
        <div class="veh-reload-line"><span>装填</span><div class="veh-reload-track"><i id="veh-reload-bar"></i></div></div>
        <div class="veh-repair-info" id="veh-repair-info">装甲完好</div>
        <div class="veh-weapons"><span id="veh-wep1">[1] 主炮 HE</span><span id="veh-wep2">[2] 机枪 150</span><span id="veh-smoke">[C] 烟幕×2</span></div>
      </div>

      <div class="scope-overlay hidden" id="scope-overlay">
        <div class="scope-black"></div>
        <svg class="scope-reticle" width="560" height="560" viewBox="0 0 560 560">
          <circle cx="280" cy="280" r="260" fill="none" stroke="rgba(0,0,0,0.85)" stroke-width="6"/>
          <line x1="20" y1="280" x2="540" y2="280" stroke="#111" stroke-width="2.2"/>
          <line x1="280" y1="20" x2="280" y2="540" stroke="#111" stroke-width="2.2"/>
          ${Array.from({ length: 9 }, (_, i) => (i - 4) * 36).filter((v) => v !== 0).map((off) => `
            <line x1="${280 + off}" y1="274" x2="${280 + off}" y2="286" stroke="#111" stroke-width="2"/>
            <circle cx="280" cy="${280 - off}" r="2.2" fill="#111"/>
          `).join('')}
          <circle cx="280" cy="280" r="3" fill="#d97706"/>
        </svg>
        <div class="scope-info" id="scope-info">6.0x · 按住 Shift 屏息</div>
      </div>

      <div class="death-overlay hidden" id="death-overlay">
        <h2>阵 亡</h2>
        <div class="death-card">
          <div style="font-size:13px;color:#94a3b8">击杀者</div>
          <div style="font-size:20px;font-weight:700;color:#fca5a5;margin:4px 0" id="death-killer">敌方猎手</div>
          <div style="font-size:13px;color:#cbd5e1;margin-bottom:12px" id="death-weapon">M4A1</div>
          <div style="font-size:12.5px;color:#fbbf24" id="death-timer-text">2.6 秒后打开重新部署界面...</div>
        </div>
      </div>

      <!-- Gun range specific panels -->
      <div class="range-panel hidden" id="range-panel">
        <h3>${icon('target', 15)}<span>靶场试枪统计</span></h3>
        <div class="rs-row"><span>射击次数（扳机）</span><b id="rs-shots">0</b></div>
        <div class="rs-row"><span>弹丸命中率</span><b id="rs-acc">0.0%</b></div>
        <div class="rs-row"><span>爆头占比</span><b id="rs-hs" class="gold">0.0%</b></div>
        <div class="rs-row"><span>实时 DPS (近3s)</span><b id="rs-dps">0</b></div>
        <div class="rs-row"><span>峰值 DPS (1s窗口)</span><b id="rs-peak" class="gold">0</b></div>
        <div class="rs-row"><span>平均单发伤害</span><b id="rs-avg">0</b></div>
        <div class="rs-row"><span>最近命中距离</span><b id="rs-dist">—</b></div>
        <div class="rs-row"><span>击倒实测 TTK</span><b id="rs-ttk" class="gold">—</b></div>
        <div style="margin-top:8px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.2);font-size:11.5px;color:#7dd3fc" id="rs-killinfo">瞄准靶纸/假人开火测试散布与伤害</div>
      </div>
      <div class="range-tips hidden" id="range-tips">
        <div class="range-tips-title">靶道指南 · 正前方由近及远</div>
        <div>• 25m / 50m / 100m / 200m 固定靶纸（弹孔留痕）</div>
        <div>• 38m / 78m / 132m 轨道横向移动靶</div>
        <div>• 40m / 42m / 100m 装甲假人（HP 150）</div>
        <div>• 红色油桶：射击引发爆炸溅射！</div>
        <div>• 两侧木板 / 沙袋后靶：测试穿甲弹穿透</div>
        <div class="range-keys">
          <kbd>Tab</kbd> 改装配件（实时生效）<br/>
          <kbd>P</kbd> 重置靶位与统计 ｜ <kbd>X</kbd> 兵种专属<br/>
          <kbd>ESC</kbd> 菜单（返回军械库 / 主菜单）
        </div>
      </div>
    `;

    const ids = [
      'hud-vig-dmg', 'hud-vig-supp', 'minimap-canvas', 'minimap-cap', 'compass-canvas', 'tickets-bar', 'tk-role-0', 'tk-role-1', 'tk-num-0', 'tk-num-1',
      'tk-bar-0', 'tk-bar-1', 'hud-timer', 'hud-timer-lbl', 'mode-goal', 'mode-control', 'sector-strip', 'killfeed', 'hud-banner',
      'banner-title', 'banner-sub', 'crosshair', 'ch-t', 'ch-b', 'ch-l', 'ch-r', 'ch-dot', 'hitmarker', 'dmg-arc-path',
      'capture-box', 'top-point-strip', 'infantry-cap-bar', 'ic-label', 'ic-pct', 'ic-fill', 'score-wrap', 'radio-log', 'prompt-bar', 'toast-stack',
      'lock-hint', 'hp-num', 'stance-tag', 'hp-fill', 'medkit-label', 'hp-regen-label', 'build-label', 'build-val', 'build-fill', 'cls-spec-label',
      'wep-name', 'wep-mode', 'ammo-big', 'ammo-status', 'ammo-progress', 'ammo-progress-fill', 'ws-primary', 'ws-secondary',
      'eq-frag', 'eq-tac', 'eq-spec', 'veh-panel', 'veh-name', 'veh-speed',
      'veh-hp-bar', 'veh-repair-info', 'veh-reload-bar', 'veh-wep1', 'veh-wep2', 'veh-smoke', 'scope-overlay', 'scope-info', 'air-lock-box',
      'death-overlay', 'death-killer', 'death-weapon', 'death-timer-text', 'range-panel', 'range-tips',
      'rs-shots', 'rs-acc', 'rs-hs', 'rs-dps', 'rs-peak', 'rs-avg', 'rs-dist', 'rs-ttk', 'rs-killinfo',
      'hud-top-box', 'hud-minimap-box', 'hud-bl', 'hud-br',
    ];
    this.el = {};
    for (const id of ids) this.el[id] = this.root.querySelector(`#${id}`) as HTMLElement;
  }

  show(): void { this.visible = true; this.root.classList.remove('hidden'); }
  hide(): void { this.visible = false; this.root.classList.add('hidden'); }

  hideDeathOverlay(): void {
    this.el['death-overlay']?.classList.add('hidden');
  }

  resetTransient(): void {
    this.el.killfeed.innerHTML = '';
    this.el['radio-log'].innerHTML = '';
    this.el['score-wrap'].innerHTML = '';
    this.el['toast-stack'].innerHTML = '';
    this.el['capture-box']?.classList.add('hidden');
    this.el['infantry-cap-bar']?.classList.add('hidden');
    this.el['hud-banner'].style.opacity = '0';
    this.bannerTimer = 0;
    this.hitTimer = 0;
    this.damageArcTimer = 0;
    this.el.hitmarker.style.opacity = '0';
    (this.el['dmg-arc-path'] as unknown as SVGPathElement).setAttribute('opacity', '0');
    this.hideDeathOverlay();
    this.root.classList.remove('low-hp', 'in-vehicle');
    for (const f of this.floats) { f.active = false; f.el.style.display = 'none'; }
  }

  buildMinimapBackground(map: WorldMapData): void {
    this.resetTransient();
    const size = 512;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const ctx = c.getContext('2d')!;
    const scale = size / (this.mapBgHalf * 2);
    ctx.fillStyle = map.theme === 'snow' ? '#283746' : map.theme === 'desert' ? '#332b20' : '#1c2632';
    ctx.fillRect(0, 0, size, size);

    for (const f of map.features2D) {
      ctx.fillStyle = f.color.replace(/[\d.]+\)$/, '0.32)');
      if (f.kind === 'rect') {
        const px = (f.x + this.mapBgHalf) * scale, pz = (f.z + this.mapBgHalf) * scale;
        ctx.save(); ctx.translate(px, pz); ctx.rotate(-(f.rot ?? 0));
        ctx.fillRect(-(f.w ?? 4) * scale / 2, -(f.d ?? 4) * scale / 2, (f.w ?? 4) * scale, (f.d ?? 4) * scale);
        ctx.restore();
      } else {
        ctx.beginPath(); ctx.arc((f.x + this.mapBgHalf) * scale, (f.z + this.mapBgHalf) * scale, (f.r ?? 4) * scale, 0, Math.PI * 2); ctx.fill();
      }
    }
    this.mapBgCanvas = c;
  }

  pushKillFeed(e: KillFeedEntry): void {
    const wrap = this.el.killfeed;
    const item = document.createElement('div');
    item.className = 'kf-item';
    const kCol = teamUIColor(e.killerTeam as 0 | 1, this.playerTeam);
    const vCol = teamUIColor(e.victimTeam as 0 | 1, this.playerTeam);
    item.innerHTML = `<span class="kf-name" style="color:${kCol}">${escapeHtml(e.killerName)}</span><span class="kf-weapon">${icon(e.isVehicleDestroy ? 'blast' : 'skull', 12)}<span>${escapeHtml(e.weapon)}</span>${e.headshot ? '<em>爆头</em>' : ''}</span><span class="kf-name" style="color:${vCol}">${escapeHtml(e.victimName)}</span>`;
    wrap.appendChild(item);
    while (wrap.children.length > 4) wrap.removeChild(wrap.firstChild!);
    window.setTimeout(() => { item.classList.add('fade-out'); window.setTimeout(() => item.remove(), 360); }, 5600);
  }

  pushRadio(text: string, friendly: boolean): void {
    const wrap = this.el['radio-log'];
    const item = document.createElement('div');
    item.className = `radio-item ${friendly ? 'friendly' : 'warn'}`;
    item.innerHTML = `<span class="radio-tag">${icon('radio', 12)}${friendly ? '友军' : '战情'}</span><span class="radio-text">${escapeHtml(text)}</span>`;
    wrap.appendChild(item);
    while (wrap.children.length > 2) wrap.removeChild(wrap.firstChild!);
    window.setTimeout(() => item.remove(), 5800);
  }

  pushScorePopup(points: number, label: string): void {
    const wrap = this.el['score-wrap'];
    const d = document.createElement('div');
    d.className = 'score-pop';
    d.innerHTML = `<b>+${points}</b><span>${escapeHtml(label)}</span>`;
    wrap.appendChild(d);
    while (wrap.children.length > 3) wrap.removeChild(wrap.firstChild!);
    window.setTimeout(() => d.remove(), 1450);
  }

  pushToast(text: string, kind: 'info' | 'warn' | 'good' = 'info'): void {
    const wrap = this.el['toast-stack'];
    const d = document.createElement('div');
    d.className = `toast-msg ${kind}`;
    d.textContent = text;
    wrap.appendChild(d);
    while (wrap.children.length > 3) wrap.removeChild(wrap.firstChild!);
    window.setTimeout(() => d.remove(), 3000);
  }

  showBanner(title: string, sub: string, duration = 3.2): void {
    setText(this.el['banner-title'], title);
    setText(this.el['banner-sub'], sub);
    this.el['hud-banner'].style.opacity = '1';
    this.bannerTimer = duration;
  }

  showHitmarker(headshot: boolean, killed: boolean): void {
    this.hitTimer = killed ? 0.28 : 0.16;
    const hm = this.el.hitmarker;
    hm.classList.toggle('kill', killed);
    hm.classList.toggle('headshot', headshot);
    hm.style.opacity = '1';
  }

  showDamageFlash(dmg: number): void {
    this.damageVigTimer = Math.min(0.5, 0.18 + dmg * 0.004);
  }

  showDamageArc(angleRad: number): void {
    this.damageArcTimer = 1.2;
    // angleRad = 0 ahead, positive right? From game: worldAngle - playerHeading where north = 0, east(+X) = +pi/2 -> positive angle means attacker is to the right!
    const deg = angleRad / DEG2RAD;
    const r = 128, cx = 170, cy = 170;
    const halfSpan = 20;
    const a0 = (deg - halfSpan - 90) * DEG2RAD; // SVG arc angles: 0 deg = +X; angle 0 (ahead) = top (-90 deg)
    const a1 = (deg + halfSpan - 90) * DEG2RAD;
    const x0 = cx + Math.cos(a0) * r, y0 = cy + Math.sin(a0) * r;
    const x1 = cx + Math.cos(a1) * r, y1 = cy + Math.sin(a1) * r;
    const path = this.el['dmg-arc-path'] as unknown as SVGPathElement;
    path.setAttribute('d', `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`);
    path.setAttribute('opacity', '0.95');
  }

  spawnDamageNumber(x: number, y: number, z: number, text: string, kind: 'dmg' | 'head' | 'armor' | 'heal'): void {
    let f = this.floats.find((it) => !it.active);
    if (!f) f = this.floats[0];
    f.active = true;
    f.wx = x; f.wy = y; f.wz = z;
    f.age = 0; f.life = kind === 'head' ? 1.05 : 0.8;
    f.el.className = `float-dmg ${kind}`;
    f.el.textContent = text;
    f.el.style.display = 'block';
  }

  update(dt: number, session: BattleSession, pointerLocked: boolean, scoreboardOpen: boolean): void {
    if (!this.visible) return;
    const p = session.player;
    this.playerTeam = session.playerTeam;
    this.root.style.setProperty('--hud-scale', `${session.settings.hudScale ?? 1}`);
    this.root.classList.toggle('low-hp', p.alive && !p.vehicle && !session.rangeMode && p.hp < 35);
    this.root.classList.toggle('in-vehicle', Boolean(p.vehicle) && !session.rangeMode);

    // High-frequency visual elements: immediate feedback is never throttled.
    if (this.hitTimer > 0) {
      this.hitTimer -= dt;
      if (this.hitTimer <= 0) this.el.hitmarker.style.opacity = '0';
    }
    if (this.damageVigTimer > 0) {
      this.damageVigTimer -= dt;
      this.el['hud-vig-dmg'].style.opacity = `${clamp(this.damageVigTimer * 1.7, 0, 0.62)}`;
    } else {
      this.el['hud-vig-dmg'].style.opacity = '0';
    }
    this.el['hud-vig-supp'].style.opacity = `${clamp(p.suppression * 0.65, 0, 0.62)}`;

    if (this.damageArcTimer > 0) {
      this.damageArcTimer = Math.max(0, this.damageArcTimer - dt);
      (this.el['dmg-arc-path'] as unknown as SVGPathElement).setAttribute('opacity', `${clamp(this.damageArcTimer / 1.2, 0, 1) * 0.95}`);
    }

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.el['hud-banner'].style.opacity = '0';
    }

    for (const f of this.floats) {
      if (!f.active) continue;
      f.age += dt;
      if (f.age >= f.life) { f.active = false; f.el.style.display = 'none'; continue; }
      this.projVec.set(f.wx, f.wy + f.age * 0.9, f.wz).project(session.camera);
      if (this.projVec.z > 1 || this.projVec.z < -1) { f.el.style.display = 'none'; continue; }
      const v = this.projVec;
      const sx = (v.x * 0.5 + 0.5) * window.innerWidth;
      const sy = (-v.y * 0.5 + 0.5) * window.innerHeight;
      f.el.style.display = 'block';
      f.el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
      f.el.style.opacity = `${1 - (f.age / f.life) * (f.age / f.life)}`;
    }

    // Dynamic crosshair: suppressed when the weapon's own optic reticle is clear.
    const stats = p.currentStats();
    const opticOwnReticle = p.slotIndex === 0 && stats.opticStyle !== 'iron' && p.adsAmount > 0.72;
    const showCH = !session.scopeOverlayActive && !opticOwnReticle && (session.state === 'playing' || session.state === 'range' || session.state === 'deploying') && p.alive && !scoreboardOpen;
    this.el.crosshair.style.display = showCH ? 'block' : 'none';
    if (showCH) {
      const baseSpread = p.vehicle ? 1.2 : lerp(stats.spreadHip, stats.spreadAds, p.adsAmount);
      const fov = session.camera.fov;
      const pxPerRad = (window.innerHeight * 0.5) / Math.tan((fov * 0.5) * DEG2RAD);
      const gap = p.vehicle ? 12 : clamp(Math.tan(baseSpread * DEG2RAD) * pxPerRad, 3, 75);
      this.el['ch-t'].style.top = `${-gap - 8}px`;
      this.el['ch-b'].style.top = `${gap}px`;
      this.el['ch-l'].style.left = `${-gap - 8}px`;
      this.el['ch-r'].style.left = `${gap}px`;
    }

    // Scope overlay
    this.el['scope-overlay'].classList.toggle('hidden', !session.scopeOverlayActive);
    if (session.scopeOverlayActive) {
      this.el['scope-info'].textContent = session.player.vehicle
        ? `${session.scopeZoomText} · N 变倍`
        : `${session.scopeZoomText} · 按住 Shift 屏息 · N 变倍`;
      (this.el['scope-info'] as HTMLElement).style.bottom = session.player.vehicle ? '30%' : '22%';
    }

    // Threat warnings stay high-contrast and above the central aiming cone.
    const alb = this.el['air-lock-box'];
    let albText = '', albTone = 'info', albIcon = 'shield';
    if (session.state === 'playing' && p.alive && p.vehicle && !scoreboardOpen) {
      const v = p.vehicle;
      if (v.isAircraft) {
        const incoming = session.projectiles.active.some((pr) => pr.kind === 'sam' && pr.homingTargetId === v.id);
        const dxPad = v.pos.x - v.pad.x, dzPad = v.pos.z - v.pad.z;
        const inHomeZone = dxPad * dxPad + dzPad * dzPad < session.HELI_HOME_AIRSPACE_RADIUS ** 2;
        if (incoming) {
          albText = `防空导弹来袭 · 按 C 投放热诱弹${v.smokeCooldown > 0 ? `（冷却 ${v.smokeCooldown.toFixed(0)}s）` : ''}`;
          albTone = 'critical'; albIcon = 'alert';
        } else if (session.isAircraftInHomeAirspace(v)) {
          albText = '己方基地空域保护中';
          albTone = 'info'; albIcon = 'shield';
        } else if (inHomeZone) {
          albText = `空域保护暂歇 · 停火 ${session.HELI_HOME_FIRE_GRACE} 秒恢复`;
          albTone = 'muted'; albIcon = 'shield';
        } else if (v.aaThreatUntil > session.now) {
          albText = `遭防空阵地瞄准（约 ${Math.round(v.aaThreatDist)}m）· 规避 / C 热诱弹`;
          albTone = 'warn'; albIcon = 'alert';
        }
      } else if ((v.type === 'aa' || v.type === 'aa_gun') && v.weaponMode === 1) {
        if (v.lockedTargetId !== null) {
          albText = '已锁定敌方直升机 · 左键发射导弹';
          albTone = 'good'; albIcon = 'target';
        } else if (v.mainReload > 0 && v.reloadWeaponMode === 1) {
          albText = `防空导弹装填中 ${v.mainReload.toFixed(1)}s`;
          albTone = 'muted'; albIcon = 'lock';
        }
      }
    }
    if (albText) {
      alb.classList.remove('hidden');
      alb.className = `air-lock-box tone-${albTone}`;
      setHtml(alb, `<span class="air-lock-icon">${icon(albIcon as any, 14)}</span><span>${escapeHtml(albText)}</span>`);
    } else {
      alb.classList.add('hidden');
    }

    // Death overlay
    const dead = session.state === 'dead' && !session.rangeMode;
    this.el['death-overlay'].classList.toggle('hidden', !dead);
    if (dead) {
      (this.el['death-killer'] as HTMLElement).textContent = session.killerInfo.name;
      (this.el['death-weapon'] as HTMLElement).textContent = `击杀武器：${session.killerInfo.weapon}`;
      (this.el['death-timer-text'] as HTMLElement).textContent = session.respawnDelay > 0 ? `${session.respawnDelay.toFixed(1)} 秒后打开重新部署界面...` : '正在打开部署界面...';
    }

    // Throttled DOM updates (~20 Hz)
    const nowMs = performance.now();
    if (nowMs - this.lastHudUpdate < 48) return;
    this.lastHudUpdate = nowMs;

    this.el['lock-hint'].classList.toggle('hidden', pointerLocked || session.rangeMode || session.state !== 'playing' || scoreboardOpen);

    // Range vs Battle panels
    const isRange = session.rangeMode;
    this.el['range-panel'].classList.toggle('hidden', !isRange);
    this.el['range-tips'].classList.toggle('hidden', !isRange);
    this.el['hud-top-box'].style.display = isRange ? 'none' : 'flex';
    this.el['hud-minimap-box'].style.display = isRange ? 'none' : 'block';
    (this.el['compass-canvas'] as HTMLElement).style.display = isRange ? 'none' : 'block';
    this.el['hud-bl'].style.display = isRange || p.vehicle ? 'none' : 'block';
    if (isRange) this.el['capture-box'].classList.add('hidden');

    if (isRange) {
      const rs = session.getRangeStats();
      setText(this.el['rs-shots'], `${rs.shotsFired}`);
      setText(this.el['rs-acc'], `${rs.accuracy.toFixed(1)}%`);
      setText(this.el['rs-hs'], `${rs.headshotRate.toFixed(1)}%`);
      setText(this.el['rs-dps'], `${Math.round(rs.dpsNow)}`);
      setText(this.el['rs-peak'], `${Math.round(rs.peakDps)}`);
      setText(this.el['rs-avg'], `${rs.avgDamagePerHit.toFixed(1)}`);
      setText(this.el['rs-dist'], rs.lastHitDist > 0 ? `${rs.lastHitDist.toFixed(1)} m` : '—');
      setText(this.el['rs-ttk'], rs.lastTTKMs > 0 ? `${rs.lastTTKMs} ms` : '—');
      setText(this.el['rs-killinfo'], rs.lastKillInfo || '瞄准靶纸/假人开火测试散布与伤害');
    } else {
      this.updateBattleWidgets(session);
    }

    this.updateWeaponWidget(session);
    this.updatePrompts(session);
  }

  private updateWeaponWidget(session: BattleSession): void {
    const p = session.player;
    const hudBr = this.el['hud-br'];
    const ammoBig = this.el['ammo-big'];
    const ammoStatus = this.el['ammo-status'];
    const progressWrap = this.el['ammo-progress'];
    const progressFill = this.el['ammo-progress-fill'];
    const fmLabels: Record<string, string> = { auto: '全自动', semi: '半自动', bolt: '栓动', pump: '泵动' };
    let mag = 0, magSize = 1, reloading = false, reloadLeft = 0, reloadDur = 1;

    if (p.vehicle) {
      const v = p.vehicle;
      const primaryShort = v.type === 'mbt' ? '主炮' : v.type === 'ifv' ? '机炮' : '高炮';
      const secondaryShort = v.type === 'mbt' || v.type === 'ifv' ? '机枪' : v.type === 'heli' ? '火箭' : '导弹';
      const activeName = v.weaponMode === 0
        ? (v.type === 'mbt' ? '120mm 主炮' : v.type === 'ifv' ? '30mm 机炮' : v.type === 'heli' ? '30mm 航空机炮' : v.type === 'aa' ? '双联25mm 高射炮' : '双联57mm 高射炮')
        : (v.type === 'mbt' || v.type === 'ifv' ? '同轴机枪' : v.type === 'heli' ? '70mm 火箭巢' : '近程防空导弹');
      setText(this.el['wep-name'], activeName);
      setText(this.el['wep-mode'], v.weaponMode === 0 && v.type === 'mbt' ? (v.heMode ? 'HE 高爆' : 'AP 穿甲') : v.weaponMode === 1 && (v.type === 'aa' || v.type === 'aa_gun') ? '自动寻的' : '车载');
      reloading = v.mainReload > 0 && (v.weaponMode === 0 ? v.reloadWeaponMode === 0 : v.reloadWeaponMode === 1 || v.type === 'mbt');
      reloadLeft = v.mainReload;
      reloadDur = Math.max(0.1, v.mainReloadDuration);
      if (v.weaponMode === 0) {
        mag = v.type === 'mbt' ? (reloading ? 0 : 1) : v.beltAmmo;
        magSize = v.type === 'mbt' ? 1 : Math.max(80, v.beltAmmo);
        setHtml(ammoBig, v.type === 'mbt'
          ? `<span class="ammo-mag vehicle-ready">${reloading ? '——' : '就绪'}</span>`
          : `<span class="ammo-mag">${mag}</span><span class="ammo-sep">/</span><span class="ammo-res">弹链</span>`);
      } else if (v.type === 'heli' || v.type === 'aa' || v.type === 'aa_gun') {
        mag = v.coaxMag; magSize = Math.max(16, v.coaxMag);
        setHtml(ammoBig, `<span class="ammo-mag">${mag}</span><span class="ammo-sep">×</span><span class="ammo-res">${v.type === 'heli' ? '火箭' : '导弹'}</span>`);
      } else {
        mag = v.coaxMag; magSize = Math.max(100, v.coaxMag);
        setHtml(ammoBig, `<span class="ammo-mag">${mag}</span><span class="ammo-res">机枪</span>`);
      }
      setText(ammoStatus, reloading ? `装填 ${reloadLeft.toFixed(1)}s` : v.weaponMode === 1 && (v.type === 'aa' || v.type === 'aa_gun') ? '导弹模式' : '');
      setHtml(this.el['ws-primary'], `<kbd>1</kbd><span>${primaryShort}</span>`);
      setHtml(this.el['ws-secondary'], `<kbd>2</kbd><span>${secondaryShort}</span>`);
      this.el['ws-primary'].classList.toggle('active', v.weaponMode === 0);
      this.el['ws-secondary'].classList.toggle('active', v.weaponMode === 1);
      setHtml(this.el['eq-spec'], `<kbd>C</kbd><span>${v.isAircraft ? '热诱' : '烟幕'}</span><b>${v.smokeCooldown > 0 ? `${Math.ceil(v.smokeCooldown)}s` : v.isAircraft ? '就绪' : `×${v.smokeCharges}`}</b>`);
      this.el['eq-spec'].classList.toggle('active', false);
      this.el['eq-spec'].classList.toggle('ready', v.smokeCooldown <= 0);
      hudBr.classList.add('vehicle-weapon');
    } else {
      hudBr.classList.remove('vehicle-weapon');
      reloading = p.reloading;
      reloadLeft = p.reloadTimer; reloadDur = Math.max(0.1, p.reloadDuration);
      const isLauncher = p.slotIndex === 2;
      if (isLauncher) {
        setText(this.el['wep-name'], p.classId === 'engineer' ? 'PF-98 反坦克火箭筒' : '40mm 榴弹发射器');
        setText(this.el['wep-mode'], p.reloading ? '装填中' : '爆炸溅射');
        mag = p.specialLoaded; magSize = Math.max(1, p.specialLoaded || 1);
        setHtml(ammoBig, `<span class="ammo-mag">${mag}</span><span class="ammo-sep">/</span><span class="ammo-res">${p.specialAmmoPool}</span>`);
      } else {
        const st = p.currentStats();
        setText(this.el['wep-name'], st.def.name);
        setText(this.el['wep-mode'], p.reloading ? '装填中' : (fmLabels[st.fireMode] ?? ''));
        mag = p.currentMag(); magSize = st.magSize;
        setHtml(ammoBig, `<span class="ammo-mag">${mag}</span><span class="ammo-sep">/</span><span class="ammo-res">${p.currentReserve()}</span>`);
      }
      setText(ammoStatus, reloading ? `${reloadLeft.toFixed(1)}s` : (!isLauncher && mag === 0 ? 'R 换弹' : ''));

      const primaryName = p.primaryStats.def.name;
      const secondaryName = p.secondaryStats.def.name;
      setHtml(this.el['ws-primary'], `<kbd>1</kbd><span>${escapeHtml(primaryName)}</span>`);
      setHtml(this.el['ws-secondary'], `<kbd>2</kbd><span>${escapeHtml(secondaryName)}</span>`);
      this.el['ws-primary'].classList.toggle('active', p.slotIndex === 0);
      this.el['ws-secondary'].classList.toggle('active', p.slotIndex === 1);

      const launcherClass = p.classId === 'assault' || p.classId === 'engineer';
      const shortSpec = p.classId === 'assault' ? '榴弹' : p.classId === 'engineer' ? '火箭' : p.classId === 'support' ? '补给箱' : '脉冲扫描';
      const specReady = launcherClass ? true : p.abilityCooldown <= 0;
      const rightState = launcherClass ? `${p.specialAmmoPool}` : specReady ? '就绪' : `${Math.ceil(p.abilityCooldown)}s`;
      setHtml(this.el['eq-spec'], `<kbd>X</kbd><span>${shortSpec}</span><b>${rightState}</b>`);
      this.el['eq-spec'].classList.toggle('active', launcherClass && p.slotIndex === 2);
      this.el['eq-spec'].classList.toggle('ready', !launcherClass && specReady);
    }

    hudBr.classList.toggle('reloading', reloading);
    hudBr.classList.toggle('low-ammo', !reloading && mag > 0 && mag / Math.max(1, magSize) <= 0.25 && !p.vehicle);
    hudBr.classList.toggle('empty-ammo', !reloading && mag <= 0 && !p.vehicle);
    ammoStatus.classList.toggle('visible', Boolean(ammoStatus.textContent));
    progressWrap.classList.toggle('hidden', !reloading);
    if (reloading) {
      progressFill.style.width = `${clamp((1 - reloadLeft / reloadDur) * 100, 2, 100)}%`;
    }

    setHtml(this.el['eq-frag'], `<kbd>G</kbd><span>手雷</span><b>${p.fragCount}</b>`);
    setHtml(this.el['eq-tac'], `<kbd>4</kbd><span>${p.classId === 'engineer' ? '地雷' : '烟雾'}</span><b>${p.tacCount}</b>`);
    this.el['eq-frag'].classList.toggle('depleted', p.fragCount <= 0);
    this.el['eq-tac'].classList.toggle('depleted', p.tacCount <= 0);
  }

  private updatePrompts(session: BattleSession): void {
    const p = session.player;
    const action: string[] = [];
    const hints: string[] = [];
    if (session.mode?.modeId === 'tdm' && session.outOfBoundsTimer > 1.2) {
      action.push(`<div class="prompt-pill danger">${icon('alert', 13)}<span>离开交战区域 · 返回倒计时 <b>${Math.max(0, 6 - session.outOfBoundsTimer).toFixed(1)}s</b></span></div>`);
    }
    if (p.vehicle && p.alive) {
      const v = p.vehicle;
      if (v.hp < v.maxHp * 0.55) {
        action.push(`<div class="prompt-pill ${v.repairRate > 0 ? 'good' : 'warn'}">${icon('wrench', 13)}<span>${v.repairRate > 0 ? `维修中 +${Math.round(v.repairRate)}/s` : `按住 <kbd>F</kbd> 应急维修`}</span></div>`);
      }
      if (v.isAircraft) {
        hints.push(`<div class="prompt-pill controls"><kbd>W/S</kbd>推进 <kbd>A/D</kbd>平移 <kbd>Space/Ctrl</kbd>升降 <span class="sep">·</span> <kbd>V</kbd>视角 <kbd>E</kbd>跳伞</div>`);
      } else if (v.type === 'aa' || v.type === 'aa_gun') {
        hints.push(`<div class="prompt-pill controls"><kbd>E</kbd>${v.isStatic ? '离开炮位' : '下车'} <kbd>V</kbd>视角 <kbd>N</kbd>变倍 <kbd>R</kbd>装填 <kbd>C</kbd>烟幕</div>`);
      } else {
        hints.push(`<div class="prompt-pill controls"><kbd>E</kbd>下车 <kbd>V</kbd>视角 <kbd>R</kbd>弹种 <kbd>F</kbd>维修 <kbd>C</kbd>烟幕</div>`);
      }
    } else if (p.alive) {
      const ammoSt = session.ammoSupply.findNearbyStation(p.pos, session.AMMO_STATION_RADIUS);
      if (ammoSt) {
        const cd = session.ammoSupply.getStationCooldownLeft(ammoSt, p.id, session.now, session.AMMO_STATION_COOLDOWN);
        action.push(cd > 0
          ? `<div class="prompt-pill muted"><span>弹药补给冷却 ${Math.ceil(cd)}s</span></div>`
          : `<div class="prompt-pill action"><kbd>E</kbd><span>弹药补给 · 补满弹药与投掷物</span></div>`);
      }
      if (session.nearVehicle) {
        const nv = session.nearVehicle;
        action.push(`<div class="prompt-pill action"><kbd>E</kbd><span>驾驶 ${escapeHtml(nv.armorName)} <em>${Math.round(nv.hp / nv.maxHp * 100)}%</em></span></div>`);
      }
      if (session.repairingVehicle && session.playerRepairRate > 0) {
        hints.push(`<div class="prompt-pill good">${icon('wrench', 13)}<span>维修中 +${Math.round(session.playerRepairRate)}/s</span></div>`);
      } else if (session.nearVehicle && session.nearVehicle.hp < session.nearVehicle.maxHp) {
        const nv = session.nearVehicle;
        const sinceHit = vehicleSinceHit(session, nv);
        hints.push(sinceHit < 2
          ? `<div class="prompt-pill muted"><span>装甲受击保护 · ${(2 - sinceHit).toFixed(1)}s 后可维修</span></div>`
          : `<div class="prompt-pill action">${icon('wrench', 13)}<span>${p.classId === 'engineer' ? '自动维修中 · ' : ''}按住 <kbd>F</kbd> ${p.classId === 'engineer' ? '加速抢修' : '应急维修'}</span></div>`);
      }
    }
    if (!p.alive && session.state === 'playing') { action.length = 0; hints.length = 0; }
    const html = [...action.slice(0, 2), ...hints.slice(0, 1)].join('');
    setHtml(this.el['prompt-bar'], html);
  }

  private updateBattleWidgets(s: BattleSession): void {
    const p = s.player;
    setText(this.el['hp-num'], `${Math.max(0, Math.ceil(p.hp))}`);
    this.el['hp-fill'].style.width = `${clamp(p.hp / Math.max(1, p.maxHp) * 100, 0, 100)}%`;
    this.el['hp-fill'].style.background = p.hp < 35 ? '#ff5f52' : p.hp < 65 ? WARN : '#eef7ff';
    setText(this.el['stance-tag'], p.stance === 'stand' ? '站立' : p.stance === 'crouch' ? '蹲伏' : '卧倒');
    const medkitEl = this.el['medkit-label'];
    const medkitLabel = p.medkitCooldown > 0 && p.hp < p.maxHp ? `冷却 ${Math.ceil(p.medkitCooldown)}s` : `急救包 ×${p.medkitCharges}`;
    setHtml(medkitEl, `<kbd>H</kbd> ${medkitLabel}`);
    medkitEl.classList.toggle('depleted', p.medkitCharges <= 0);
    medkitEl.classList.toggle('cooldown', p.medkitCooldown > 0 && p.hp < p.maxHp);
    const regenEl = this.el['hp-regen-label'];
    setText(regenEl, p.medkitHealPool > 0 ? '+急救恢复' : p.hpRegenActive ? `+${Math.round(p.hpRegenRate)}/s` : '');
    setText(this.el['build-val'], `${Math.floor(p.buildPoints)}`);
    this.el['build-fill'].style.width = `${clamp(p.buildPoints, 0, 100)}%`;
    setText(this.el['cls-spec-label'], `${p.rankName}  ·  ${p.score} 分`);

    const m = s.mode;
    if (m) {
      const friendlyTeam = s.playerTeam;
      const enemyTeam = (friendlyTeam === 0 ? 1 : 0) as 0 | 1;
      const isBt = m.modeId === 'breakthrough';
      const atk = isBt ? ((m as any).attackerTeam as 0 | 1) : -1;
      const denom = m.ticketsAreKills ? ((m as any).targetKills || 100) : isBt ? 340 : 800;
      const sides: [0 | 1, 0 | 1] = [friendlyTeam, enemyTeam];
      for (let i = 0; i < 2; i++) {
        const team = sides[i];
        const unlimited = isBt && team !== atk;
        const tickets = Math.ceil(m.teamTickets[team]);
        setText(this.el[`tk-role-${i}`], isBt ? (team === atk ? '进攻' : '防守') : (i === 0 ? '我方' : '敌方'));
        setText(this.el[`tk-num-${i}`], unlimited ? '∞' : `${tickets}`);
        this.el[`tk-bar-${i}`].style.width = `${unlimited ? 100 : clamp(tickets / denom * 100, 2, 100)}%`;
      }

      const secs = Math.max(0, Math.floor(m.timeRemaining));
      setText(this.el['hud-timer'], `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`);
      setText(this.el['hud-timer-lbl'], m.overtime ? '加时' : m.modeId === 'breakthrough' ? '突破' : m.modeId === 'conquest' ? '征服' : '死斗');
      this.el['tickets-bar'].classList.toggle('overtime', m.overtime);

      const friendlyOwned = m.points.filter((pt) => !pt.locked && pt.owner === friendlyTeam).length;
      const openCount = m.points.filter((pt) => !pt.locked).length;
      if (isBt) {
        const curSec = (m as any).sectorIndex as number;
        const role = s.playerTeam === atk ? '进攻' : '防守';
        setText(this.el['mode-goal'], `突破战线 · ${role} ${'ABCD'[curSec]} 区`);
        setText(this.el['mode-control'], `${curSec + 1}/4`);
      } else if (m.modeId === 'conquest') {
        setText(this.el['mode-goal'], '全面征服 · 控制多数据点');
        setText(this.el['mode-control'], `${friendlyOwned}/${openCount || m.points.length}`);
      } else {
        setText(this.el['mode-goal'], '全面冲突 · 歼灭敌军');
        setText(this.el['mode-control'], `${(m as any).targetKills ?? 100} 击杀获胜`);
      }

      if (isBt) {
        const curSec = (m as any).sectorIndex as number;
        this.el['sector-strip'].classList.remove('hidden');
        const html = [0, 2, 4, 6].map((idx) => {
          const ps = m.points[idx];
          if (!ps) return '';
          const secName = 'ABCD'[ps.sectorIndex];
          const pair = [m.points[idx], m.points[idx + 1]];
          const stateCls = ps.sectorIndex === curSec ? 'active' : ps.sectorIndex < curSec ? 'done' : 'future';
          return `<div class="sector-node ${stateCls}"><b>${secName}</b>${pair.map((pt) => `<span class="sector-pt ${pt.contested ? 'contested' : ''}" style="color:${pt.owner === -1 ? '#cbd5e1' : teamUIColor(pt.owner as 0 | 1, friendlyTeam)}">${pt.def.label}${pt.locked ? icon('lock', 10) : ''}</span>`).join('')}</div>`;
        }).join('');
        if (this.el['sector-strip'].dataset.last !== html) {
          this.el['sector-strip'].dataset.last = html;
          this.el['sector-strip'].innerHTML = html;
        }
      } else {
        this.el['sector-strip'].classList.add('hidden');
      }

      const curSec = isBt ? ((m as any).sectorIndex as number) : -1;
      const pointsForStrip = m.modeId === 'breakthrough'
        ? m.points.filter((pt) => !pt.locked && pt.sectorIndex === curSec)
        : m.points.slice(0, 5);
      const zonePt = p.alive
        ? m.points.find((pt) => !pt.locked && Math.hypot(pt.def.x - p.pos.x, pt.def.z - p.pos.z) <= pt.def.radius)
        : null;
      const capBox = this.el['capture-box'];
      const infBar = this.el['infantry-cap-bar'];
      if (pointsForStrip.length > 0 && p.alive && !s.rangeMode) {
        capBox.classList.remove('hidden');
        const squaresHtml = pointsForStrip.map((pt) => {
          const ownerCol = pt.owner === -1 ? '#d8e2ec' : teamUIColor(pt.owner as 0 | 1, friendlyTeam);
          const rawProg = pt.owner !== -1 && pt.owner !== pt.capTeam ? 100 - pt.capAmount : pt.capAmount;
          const prog = clamp(rawProg, 0, 100);
          const barCol = pt.contested ? '#ff6b57' : pt.capTeam === friendlyTeam ? FRIENDLY : pt.capTeam >= 0 ? teamUIColor(pt.capTeam as 0 | 1, friendlyTeam) : '#cbd5e1';
          const borderCol = pt.contested ? '#ff6b57' : ownerCol;
          const showPct = pt.contested || (prog > 0.4 && prog < 99.6);
          const cls = 'cap-square' + (pt.contested ? ' contested' : '') + (pt.locked ? ' locked' : '') + (zonePt === pt ? ' in-zone' : '');
          return `<div class="${cls}" style="border-color:${borderCol}" title="${pt.def.label} · ${Math.round(prog)}%">
            <span class="cap-sq-fill" style="height:${prog.toFixed(1)}%;background:${barCol}"></span>
            <span class="cap-sq-label" style="color:${ownerCol};font-size:${showPct ? '10px' : '12px'}">${pt.def.label}</span>
            ${showPct ? `<span class="cap-sq-pct">${Math.round(prog)}%</span>` : ''}
            <span class="cap-sq-track"><i style="width:${prog.toFixed(1)}%;background:${barCol}"></i></span>
          </div>`;
        }).join('');
        const stripEl = this.el['top-point-strip'];
        if (stripEl.dataset.last !== squaresHtml) {
          stripEl.dataset.last = squaresHtml;
          stripEl.innerHTML = squaresHtml;
        }

        if (zonePt) {
          infBar.classList.remove('hidden');
          let progI = 0, statusI = '', colI = FRIENDLY;
          if (zonePt.owner === p.team) {
            progI = clamp(zonePt.capAmount, 0, 100);
            statusI = zonePt.contested ? '争夺中 · 据点受袭' : zonePt.capAmount < 99.5 ? '恢复己方控制' : '己方已控制';
            colI = zonePt.contested ? '#ff6b57' : FRIENDLY;
          } else if (zonePt.owner !== -1) {
            progI = clamp(100 - zonePt.capAmount, 0, 100);
            statusI = zonePt.contested ? '争夺中 · 压制暂停' : '压制敌军进度';
            colI = zonePt.contested ? '#ff6b57' : FRIENDLY;
          } else if (zonePt.capTeam !== p.team && zonePt.capAmount > 0.5) {
            progI = clamp(100 - zonePt.capAmount, 0, 100);
            statusI = zonePt.contested ? '争夺中 · 进度暂停' : '清除敌方进度';
            colI = zonePt.contested ? '#ff6b57' : WARN;
          } else {
            progI = clamp(zonePt.capAmount, 0, 100);
            statusI = zonePt.contested ? '争夺中 · 进度暂停' : '正在占领';
            colI = zonePt.contested ? '#ff6b57' : FRIENDLY;
          }
          setText(this.el['ic-label'], `${zonePt.def.label} · ${statusI}`);
          setText(this.el['ic-pct'], `${Math.round(progI)}%`);
          this.el['ic-fill'].style.width = `${progI.toFixed(1)}%`;
          this.el['ic-fill'].style.background = colI;
          infBar.classList.toggle('contested', zonePt.contested);
        } else {
          infBar.classList.add('hidden');
        }
      } else {
        capBox.classList.add('hidden');
        infBar.classList.add('hidden');
      }

      const topRect = this.el['hud-top-box'].getBoundingClientRect();
      this.compassTop = Math.max(96, topRect.bottom + 7);
      this.el['compass-canvas'].style.top = `${this.compassTop}px`;
      this.root.style.setProperty('--compass-bottom', `${this.compassTop + 32}px`);
    }

    const vp = this.el['veh-panel'];
    if (p.vehicle) {
      vp.classList.remove('hidden');
      const v = p.vehicle;
      setText(this.el['veh-name'], v.armorName);
      const agl = Math.max(0, Math.round(v.pos.y - s.map.heightAt(v.pos.x, v.pos.z)));
      setText(this.el['veh-speed'], v.isAircraft
        ? `${Math.round(Math.hypot(v.velAir.x, v.velAir.z) * 3.6)} km/h · 高 ${agl}m`
        : v.isStatic ? '固定炮位' : `${Math.round(Math.abs(v.speed) * 3.6)} km/h`);
      const ratio = v.hp / Math.max(1, v.maxHp);
      this.el['veh-hp-bar'].style.width = `${clamp(ratio * 100, 0, 100)}%`;
      this.el['veh-hp-bar'].style.background = v.repairRate > 0 ? '#63d7a3' : ratio < 0.3 ? '#ff5f52' : ratio < 0.6 ? WARN : FRIENDLY;
      const vri = this.el['veh-repair-info'];
      if (v.repairRate > 0) { setText(vri, `维修 +${Math.round(v.repairRate)} HP/s`); vri.dataset.tone = 'good'; }
      else if (v.hp < v.maxHp) {
        const sh = Math.max(0, s.now - v.lastDamageTime);
        setText(vri, sh < 2 ? `受击保护 ${(2 - sh).toFixed(1)}s` : '按住 F 应急维修');
        vri.dataset.tone = 'warn';
      } else { setText(vri, '装甲完好'); vri.dataset.tone = 'ok'; }
      const showReload = v.mainReload > 0 && (v.weaponMode === 0 ? v.reloadWeaponMode === 0 : v.reloadWeaponMode === 1 || v.type === 'mbt');
      const rl = showReload ? (1 - v.mainReload / Math.max(0.1, v.mainReloadDuration)) * 100 : 100;
      this.el['veh-reload-bar'].style.width = `${clamp(rl, 0, 100)}%`;
      this.el['veh-wep1'].classList.toggle('active', v.weaponMode === 0);
      this.el['veh-wep2'].classList.toggle('active', v.weaponMode === 1);
      setText(this.el['veh-wep1'], v.type === 'mbt' ? `1 主炮 ${v.heMode ? 'HE' : 'AP'}`
        : v.type === 'ifv' ? `1 机炮 ${v.beltAmmo}`
        : v.type === 'heli' ? `1 机炮 ${v.beltAmmo}`
        : v.type === 'aa' ? `1 25mm ${v.beltAmmo}` : `1 57mm ${v.beltAmmo}`);
      setText(this.el['veh-wep2'], (v.type === 'mbt' || v.type === 'ifv') ? `2 机枪 ${v.coaxMag}`
        : v.type === 'heli' ? `2 火箭 ${v.coaxMag}` : `2 导弹 ${v.coaxMag}`);
      setText(this.el['veh-smoke'], v.isAircraft
        ? (v.smokeCooldown > 0 ? `C 热诱 ${v.smokeCooldown.toFixed(0)}s` : 'C 热诱就绪')
        : `C 烟幕×${v.smokeCharges}`);
    } else {
      vp.classList.add('hidden');
    }

    this.drawMinimap(s);
    this.drawCompass(s);
    setText(this.el['minimap-cap'], s.map.name);
  }

  private drawMinimap(s: BattleSession): void {
    const ctx = this.minimapCtx;
    const w = this.minimapCtx.canvas.width, h = this.minimapCtx.canvas.height;
    const cx = w / 2, cy = h / 2;
    const p = s.player;
    const scale = 0.8; // px per meter -> ~140m half-view
    const edgeR = w / 2 - 15;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    ctx.fillStyle = '#101b26';
    ctx.fillRect(0, 0, w, h);

    const bgHalf = this.mapBgHalf;
    if (this.mapBgCanvas) {
      const bgScale = this.mapBgCanvas.width / (bgHalf * 2);
      const srcHalfPx = (w / 2) / scale * bgScale;
      ctx.drawImage(this.mapBgCanvas, p.pos.x + bgHalf - srcHalfPx, p.pos.z + bgHalf - srcHalfPx, srcHalfPx * 2, srcHalfPx * 2, 0, 0, w, h);
    }

    // Fine tactical grid and 50m range ring.
    ctx.strokeStyle = 'rgba(190, 216, 236, 0.065)';
    ctx.lineWidth = 1;
    for (let g = (cx % 32); g < w; g += 32) { ctx.beginPath(); ctx.moveTo(g, 0); ctx.lineTo(g, h); ctx.stroke(); }
    for (let g = (cy % 32); g < h; g += 32) { ctx.beginPath(); ctx.moveTo(0, g); ctx.lineTo(w, g); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(210, 230, 245, 0.14)';
    ctx.beginPath(); ctx.arc(cx, cy, 50 * scale, 0, Math.PI * 2); ctx.stroke();

    if (s.mode?.modeId === 'tdm') {
      const b = s.map.tdmBounds;
      ctx.strokeStyle = 'rgba(255, 112, 77, 0.75)';
      ctx.setLineDash([5, 4]); ctx.lineWidth = 1.5;
      ctx.strokeRect(cx + (b.minX - p.pos.x) * scale, cy + (b.minZ - p.pos.z) * scale, (b.maxX - b.minX) * scale, (b.maxZ - b.minZ) * scale);
      ctx.setLineDash([]);
    }

    for (const sm of s.fx.smokeZones) {
      const sx = cx + (sm.x - p.pos.x) * scale, sy = cy + (sm.z - p.pos.z) * scale;
      ctx.fillStyle = 'rgba(220,230,240,0.24)';
      ctx.beginPath(); ctx.arc(sx, sy, sm.radius * scale, 0, Math.PI * 2); ctx.fill();
    }

    if (s.mode) {
      for (const ps of s.mode.points) {
        if (ps.locked) continue;
        let dx = (ps.def.x - p.pos.x) * scale, dz = (ps.def.z - p.pos.z) * scale;
        const d = Math.hypot(dx, dz);
        let clamped = false;
        if (d > edgeR) { dx = (dx / d) * edgeR; dz = (dz / d) * edgeR; clamped = true; }
        const px = cx + dx, py = cy + dz;
        const col = ps.owner === -1 ? '#dce6f0' : teamUIColor(ps.owner as 0 | 1, p.team);
        ctx.fillStyle = clamped ? 'rgba(9,17,26,0.92)' : 'rgba(9,17,26,0.78)';
        ctx.strokeStyle = ps.contested ? (Math.floor(performance.now() / 260) % 2 === 0 ? '#ffffff' : ENEMY) : col;
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(px, py, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = col;
        ctx.font = `700 ${ps.def.label.length > 1 ? 9 : 11}px Consolas, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(ps.def.label, px, py + 0.5);
      }
    }

    // Friendly chevrons point along movement/heading so squad flow reads instantly.
    for (const sol of s.soldiers) {
      if (!sol.alive || sol.isPlayer || sol.team !== p.team) continue;
      const dx = (sol.pos.x - p.pos.x) * scale, dz = (sol.pos.z - p.pos.z) * scale;
      if (dx * dx + dz * dz > (w / 2 - 8) ** 2) continue;
      ctx.save();
      ctx.translate(cx + dx, cy + dz); ctx.rotate(-sol.yaw);
      ctx.fillStyle = FRIENDLY;
      ctx.beginPath(); ctx.moveTo(0, -4); ctx.lineTo(3, 3); ctx.lineTo(0, 1.5); ctx.lineTo(-3, 3); ctx.closePath(); ctx.fill();
      ctx.restore();
    }

    // Enemy diamonds distinguish hostile shape from friendly chevrons (colorblind-safe).
    for (const sol of s.soldiers) {
      if (!sol.alive || sol.team === p.team) continue;
      const scanned = sol.scanRevealUntil > s.now;
      let nearAlly = Math.hypot(sol.pos.x - p.pos.x, sol.pos.z - p.pos.z) < 38;
      if (!nearAlly) {
        for (const ally of s.soldiers) {
          if (ally.alive && ally.team === p.team && Math.hypot(ally.pos.x - sol.pos.x, ally.pos.z - sol.pos.z) < 32) { nearAlly = true; break; }
        }
      }
      let inBlip = false;
      for (const b of s.gunshotBlips) {
        if (s.now - b.time < 2 && Math.hypot(b.x - sol.pos.x, b.z - sol.pos.z) < 14) { inBlip = true; break; }
      }
      if (!scanned && !nearAlly && !inBlip) continue;
      const dx = (sol.pos.x - p.pos.x) * scale, dz = (sol.pos.z - p.pos.z) * scale;
      if (dx * dx + dz * dz > (w / 2 - 8) ** 2) continue;
      const r = scanned ? 4.4 : 3.5;
      ctx.save(); ctx.translate(cx + dx, cy + dz); ctx.rotate(Math.PI / 4);
      ctx.fillStyle = scanned ? WARN : ENEMY;
      ctx.fillRect(-r, -r, r * 2, r * 2);
      if (scanned) { ctx.strokeStyle = '#fff3c4'; ctx.lineWidth = 1; ctx.strokeRect(-r - 1.5, -r - 1.5, r * 2 + 3, r * 2 + 3); }
      ctx.restore();
    }

    for (const v of s.vehicles) {
      if (!v.alive || v === p.vehicle) continue;
      const dx = (v.pos.x - p.pos.x) * scale, dz = (v.pos.z - p.pos.z) * scale;
      if (dx * dx + dz * dz > (w / 2 - 8) ** 2) continue;
      const px = cx + dx, py = cy + dz;
      const uncrewed = !v.driver && !v.playerControlled;
      ctx.fillStyle = uncrewed ? '#d8e2ee' : teamUIColor(v.team, p.team);
      if (uncrewed) {
        ctx.fillRect(px - 3.6, py - 3.6, 7.2, 7.2);
        ctx.strokeStyle = '#0b131c'; ctx.lineWidth = 1.2;
        ctx.strokeRect(px - 3.6, py - 3.6, 7.2, 7.2);
      } else if (v.isAircraft) {
        ctx.beginPath(); ctx.arc(px, py, 4.2, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#0b131c'; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(px - 4.5, py); ctx.lineTo(px + 4.5, py); ctx.moveTo(px, py - 4.5); ctx.lineTo(px, py + 4.5); ctx.stroke();
      } else {
        ctx.fillRect(px - 3.2, py - 3.2, 6.4, 6.4);
        if (v.isStatic) { ctx.strokeStyle = '#f8fafc'; ctx.lineWidth = 1; ctx.strokeRect(px - 4.4, py - 4.4, 8.8, 8.8); }
      }
    }

    for (const st of s.ammoSupply.stations) {
      const dx = (st.pos.x - p.pos.x) * scale, dz = (st.pos.z - p.pos.z) * scale;
      if (dx * dx + dz * dz > (w / 2 - 10) ** 2) continue;
      ctx.fillStyle = WARN;
      ctx.fillRect(cx + dx - 3, cy + dz - 3, 6, 6);
      ctx.strokeStyle = '#101b26'; ctx.lineWidth = 1;
      ctx.strokeRect(cx + dx - 3, cy + dz - 3, 6, 6);
    }
    ctx.restore();

    // Player cone and crisp white arrow.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-p.yaw);
    const grad = ctx.createRadialGradient(0, 0, 4, 0, 0, 68);
    grad.addColorStop(0, 'rgba(120,205,255,0.28)');
    grad.addColorStop(1, 'rgba(120,205,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, 68, -Math.PI * 0.8, -Math.PI * 0.2); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#07111c';
    ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.moveTo(0, -7.5); ctx.lineTo(5.5, 6); ctx.lineTo(0, 3); ctx.lineTo(-5.5, 6); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = 'rgba(150, 200, 235, 0.32)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(0.75, 0.75, w - 1.5, h - 1.5);
  }

  private drawCompass(s: BattleSession): void {
    const ctx = this.compassCtx;
    const w = ctx.canvas.width, h = ctx.canvas.height, mid = w / 2;
    ctx.clearRect(0, 0, w, h);
    const bg = ctx.createLinearGradient(0, 0, w, 0);
    bg.addColorStop(0, 'rgba(8,15,24,0)');
    bg.addColorStop(0.16, 'rgba(8,15,24,0.62)');
    bg.addColorStop(0.84, 'rgba(8,15,24,0.62)');
    bg.addColorStop(1, 'rgba(8,15,24,0)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(205, 228, 245, 0.2)';
    ctx.fillRect(24, 18.5, w - 48, 1);

    const headingDeg = ((-s.camYaw / DEG2RAD) % 360 + 360) % 360;
    const degPerPx = 110 / w;
    ctx.font = '700 10px Consolas, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const labels: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (let deg = 0; deg < 360; deg += 15) {
      let diff = deg - headingDeg;
      while (diff > 180) diff -= 360;
      while (diff < -180) diff += 360;
      if (Math.abs(diff) > 54) continue;
      const x = mid + diff / degPerPx;
      ctx.fillStyle = labels[deg] ? (deg === 0 ? FRIENDLY : '#eef6ff') : 'rgba(210,225,238,0.48)';
      if (labels[deg]) ctx.fillText(labels[deg], x, 10);
      else ctx.fillRect(x - 0.5, 13, 1, deg % 45 === 0 ? 5 : 3);
    }

    if (s.mode) {
      for (const ps of s.mode.points) {
        if (ps.locked) continue;
        const dx = ps.def.x - s.player.pos.x, dz = ps.def.z - s.player.pos.z;
        const bearing = (Math.atan2(dx, -dz) / DEG2RAD + 360) % 360;
        let diff = bearing - headingDeg;
        while (diff > 180) diff -= 360;
        while (diff < -180) diff += 360;
        const col = ps.contested ? ENEMY : ps.owner === -1 ? '#e4edf6' : teamUIColor(ps.owner as 0 | 1, s.playerTeam);
        if (Math.abs(diff) > 52) {
          const edgeX = diff < 0 ? 14 : w - 14;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.moveTo(edgeX + (diff < 0 ? -3 : 3), 25);
          ctx.lineTo(edgeX - (diff < 0 ? 2 : -2), 22);
          ctx.lineTo(edgeX - (diff < 0 ? 2 : -2), 28);
          ctx.closePath(); ctx.fill();
          continue;
        }
        const x = mid + diff / degPerPx;
        ctx.fillStyle = col;
        ctx.fillRect(x - 8, 21, 16, 10);
        ctx.fillStyle = '#0b1420';
        ctx.font = '700 8.5px Consolas, sans-serif';
        ctx.fillText(ps.def.label, x, 26.3);
      }
    }

    ctx.fillStyle = FRIENDLY;
    ctx.beginPath(); ctx.moveTo(mid, 0); ctx.lineTo(mid + 4.5, 5); ctx.lineTo(mid - 4.5, 5); ctx.closePath(); ctx.fill();
  }
}
