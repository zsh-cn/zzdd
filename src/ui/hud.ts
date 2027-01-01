import * as THREE from 'three';
import type { Vehicle } from '../vehicles/vehicle';
import type { BattleSession, KillFeedEntry } from '../game';
import { CLASSES, FACTIONS } from '../config/balance';
import type { WorldMapData } from '../world/maps';
import { clamp, lerp, DEG2RAD, wrapAngle } from '../core/math';
import { icon } from './icons';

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
  private killsSinceStart = 0;
  private projVec = new THREE.Vector3();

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

      <div class="minimap-panel" id="hud-minimap-box">
        <canvas id="minimap-canvas" width="212" height="212"></canvas>
        <div class="minimap-caption" id="minimap-cap">碎城防线</div>
      </div>

      <canvas id="compass-canvas" class="compass-bar" width="380" height="28"></canvas>

      <div class="hud-top-center" id="hud-top-box">
        <div class="tickets-bar">
          <div class="tk-num" id="tk-num-0" style="color:#38bdf8">800</div>
          <div class="tk-bars">
            <div class="tk-track"><div class="tk-fill" id="tk-bar-0" style="background:#38bdf8;width:50%"></div></div>
            <div class="tk-track"><div class="tk-fill" id="tk-bar-1" style="background:#ff6b3d;width:50%"></div></div>
          </div>
          <div class="tk-num" id="tk-num-1" style="color:#ff6b3d">800</div>
          <div class="timer-box"><div class="t" id="hud-timer">20:00</div><div class="lbl" id="hud-timer-lbl">剩余时间</div></div>
        </div>
        <div class="mode-goal-line" id="mode-goal">全面征服</div>
        <div class="sector-strip hidden" id="sector-strip"></div>
        <div class="capture-status-strip hidden" id="capture-box">
          <div class="capture-squares" id="top-point-strip"></div>
          <div class="infantry-cap-bar hidden" id="infantry-cap-bar">
            <div class="ic-head"><span id="ic-label">A · 正在占领</span><b id="ic-pct">0%</b></div>
            <div class="ic-track"><i id="ic-fill" style="width:0%"></i></div>
          </div>
        </div>
      </div>

      <div class="killfeed" id="killfeed"></div>

      <div class="banner-center" id="hud-banner" style="opacity:0">
        <h2 id="banner-title">已占领 A 点</h2>
        <p id="banner-sub">副标题</p>
      </div>

      <div class="center-crosshair" id="crosshair">
        <div class="ch-line" id="ch-t" style="width:2px;height:9px;left:-1px"></div>
        <div class="ch-line" id="ch-b" style="width:2px;height:9px;left:-1px"></div>
        <div class="ch-line" id="ch-l" style="width:9px;height:2px;top:-1px"></div>
        <div class="ch-line" id="ch-r" style="width:9px;height:2px;top:-1px"></div>
        <div id="ch-dot" style="position:absolute;width:3px;height:3px;background:#fff;left:-1.5px;top:-1.5px;border-radius:50%"></div>
      </div>

      <div class="hitmarker" id="hitmarker"><div></div><div></div><div></div><div></div></div>

      <svg id="damage-arc-svg" viewBox="0 0 340 340">
        <path id="dmg-arc-path" d="M 170 42 A 128 128 0 0 1 170 42" fill="none" stroke="rgba(239,68,68,0.9)" stroke-width="12" stroke-linecap="round" opacity="0"/>
      </svg>

      <div class="score-popup-wrap" id="score-wrap"></div>
      <div class="radio-log" id="radio-log"></div>
      <div class="prompt-bar" id="prompt-bar"></div>
      <div class="toast-stack" id="toast-stack"></div>
      <div class="lock-hint hidden" id="lock-hint">点击画面锁定鼠标 ｜ ESC 暂停菜单 ｜ Tab 计分板</div>

      <div class="hud-bl" id="hud-bl">
        <div class="hp-row">
          <span class="hp-num" id="hp-num">100</span>
          <span class="stance-tag" id="stance-tag">立姿</span>
        </div>
        <div class="hp-track"><div class="hp-fill" id="hp-fill" style="width:100%"></div></div>
        <div class="gadget-mini-row" style="font-size:11px;margin-top:3px">
          <span id="medkit-label" style="color:#4ade80">[H] 急救包 ×2</span>
          <span id="hp-regen-label" style="color:#86efac"></span>
        </div>
        <div class="gadget-mini-row"><span id="build-label">建造点 [B]</span><span id="build-val">100</span></div>
        <div class="build-bar-track"><div id="build-fill" style="height:100%;background:#38bdf8;width:100%"></div></div>
        <div class="gadget-mini-row" style="margin-top:6px;color:#fbbf24"><span id="cls-spec-label">兵种专属</span></div>
      </div>

      <div class="hud-br" id="hud-br">
        <div class="wep-name-line"><span id="wep-name">M4A1</span><span class="firemode-tag" id="wep-mode">全自动</span></div>
        <div class="ammo-big" id="ammo-big">30 <span>/ 180</span></div>
        <div class="equip-row">
          <span class="equip-chip" id="eq-frag">G 手雷 ×3</span>
          <span class="equip-chip" id="eq-tac">4 烟雾 ×2</span>
          <span class="equip-chip ready" id="eq-spec">[X] 专属装备</span>
        </div>
      </div>

      <div id="air-lock-box" class="hidden" style="position:absolute;top:35%;left:50%;transform:translate(-50%,-50%);font-size:12px;font-weight:700;letter-spacing:0.5px;color:#fbbf24;text-shadow:0 0 4px #000,0 0 8px #000;padding:3px 10px;border-radius:4px;background:rgba(8,13,20,0.45);pointer-events:none;white-space:nowrap"></div>
      <div class="capture-bar-box hidden" id="veh-panel" style="bottom:108px;width:360px">
        <div style="display:flex;justify-content:space-between;font-size:12px">
          <b id="veh-name">主战坦克 MBT</b>
          <span id="veh-speed">0 km/h</span>
        </div>
        <div class="tk-track" style="height:6px;margin:5px 0"><div class="tk-fill" id="veh-hp-bar" style="background:#4ade80;width:100%"></div></div>
        <div id="veh-repair-info" style="font-size:11px;min-height:14px;margin:2px 0;color:#86efac"></div>
        <div class="tk-track" style="height:4px"><div class="tk-fill" id="veh-reload-bar" style="background:#fbbf24;width:100%"></div></div>
        <div style="display:flex;justify-content:space-between;font-size:11px;margin-top:6px;color:#cbd5e1">
          <span id="veh-wep1">[1] 主炮 HE</span><span id="veh-wep2">[2] 机枪 150</span><span id="veh-smoke">[C] 烟幕×2</span>
        </div>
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
      'hud-vig-dmg', 'hud-vig-supp', 'minimap-canvas', 'minimap-cap', 'compass-canvas', 'tk-num-0', 'tk-num-1',
      'tk-bar-0', 'tk-bar-1', 'hud-timer', 'hud-timer-lbl', 'mode-goal', 'sector-strip', 'killfeed', 'hud-banner',
      'banner-title', 'banner-sub', 'crosshair', 'ch-t', 'ch-b', 'ch-l', 'ch-r', 'ch-dot', 'hitmarker', 'dmg-arc-path',
      'capture-box', 'top-point-strip', 'infantry-cap-bar', 'ic-label', 'ic-pct', 'ic-fill', 'score-wrap', 'radio-log', 'prompt-bar', 'toast-stack',
      'lock-hint', 'hp-num', 'stance-tag', 'hp-fill', 'medkit-label', 'hp-regen-label', 'build-label', 'build-val', 'build-fill', 'cls-spec-label',
      'wep-name', 'wep-mode', 'ammo-big', 'eq-frag', 'eq-tac', 'eq-spec', 'veh-panel', 'veh-name', 'veh-speed',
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
    const kCol = e.killerTeam === 0 ? '#7dd3fc' : '#fdba74';
    const vCol = e.victimTeam === 0 ? '#7dd3fc' : '#fdba74';
    item.innerHTML = `<span class="kf-name" style="color:${kCol}">${e.killerName}</span><span class="kf-weapon">${icon(e.isVehicleDestroy ? 'blast' : 'skull', 13)}<span>[${e.weapon}${e.headshot ? ' · 爆头' : ''}]</span></span><span class="kf-name" style="color:${vCol}">${e.victimName}</span>`;
    wrap.appendChild(item);
    while (wrap.children.length > 6) wrap.removeChild(wrap.firstChild!);
    window.setTimeout(() => { item.style.opacity = '0'; item.style.transition = 'opacity 0.4s'; window.setTimeout(() => item.remove(), 420); }, 6500);
  }

  pushRadio(text: string, friendly: boolean): void {
    const wrap = this.el['radio-log'];
    const item = document.createElement('div');
    item.className = 'radio-item';
    item.style.borderLeftColor = friendly ? '#38bdf8' : '#f59e0b';
    item.innerHTML = `<span class="radio-tag" style="color:${friendly ? '#7dd3fc' : '#fbbf24'}">${icon('radio', 13)}无线电</span><span class="radio-text">${text}</span>`;
    wrap.appendChild(item);
    while (wrap.children.length > 3) wrap.removeChild(wrap.firstChild!);
    window.setTimeout(() => { item.remove(); }, 6500);
  }

  pushScorePopup(points: number, label: string): void {
    const wrap = this.el['score-wrap'];
    const d = document.createElement('div');
    d.className = 'score-pop';
    d.textContent = `+${points}  ${label}`;
    wrap.appendChild(d);
    while (wrap.children.length > 4) wrap.removeChild(wrap.firstChild!);
    window.setTimeout(() => d.remove(), 1550);
  }

  pushToast(text: string, kind: 'info' | 'warn' | 'good' = 'info'): void {
    const wrap = this.el['toast-stack'];
    const d = document.createElement('div');
    d.className = 'toast-msg';
    d.style.borderLeftColor = kind === 'good' ? '#4ade80' : kind === 'warn' ? '#f87171' : '#38bdf8';
    d.textContent = text;
    wrap.appendChild(d);
    while (wrap.children.length > 4) wrap.removeChild(wrap.firstChild!);
    window.setTimeout(() => d.remove(), 3200);
  }

  showBanner(title: string, sub: string, duration = 3.2): void {
    (this.el['banner-title'] as HTMLElement).textContent = title;
    (this.el['banner-sub'] as HTMLElement).textContent = sub;
    this.el['hud-banner'].style.opacity = '1';
    this.bannerTimer = duration;
  }

  showHitmarker(headshot: boolean, killed: boolean): void {
    this.hitTimer = 0.18;
    const hm = this.el.hitmarker;
    hm.style.opacity = '1';
    hm.querySelectorAll('div').forEach((d) => {
      (d as HTMLElement).style.background = killed ? (headshot ? '#fbbf24' : '#ff4444') : headshot ? '#fbbf24' : '#ffffff';
    });
  }

  showDamageFlash(dmg: number): void {
    this.damageVigTimer = Math.min(0.5, 0.18 + dmg * 0.004);
  }

  showDamageArc(angleRad: number): void {
    this.damageArcTimer = 1.2;
    // angleRad = 0 ahead, positive right? From game: worldAngle - playerHeading where north = 0, east(+X) = +pi/2 -> positive angle means attacker is to the right!
    const deg = angleRad / DEG2RAD;
    const r = 128, cx = 170, cy = 170;
    const halfSpan = 24;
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

    // High-frequency visual elements (crosshair / hitmarkers / floating numbers)
    if (this.hitTimer > 0) {
      this.hitTimer -= dt;
      if (this.hitTimer <= 0) this.el.hitmarker.style.opacity = '0';
    }
    if (this.damageVigTimer > 0) {
      this.damageVigTimer -= dt;
      this.el['hud-vig-dmg'].style.opacity = `${clamp(this.damageVigTimer * 3, 0, 0.95)}`;
    } else {
      this.el['hud-vig-dmg'].style.opacity = '0';
    }
    this.el['hud-vig-supp'].style.opacity = `${clamp(p.suppression * 0.85, 0, 0.85)}`;

    if (this.damageArcTimer > 0) {
      this.damageArcTimer -= dt;
      if (this.damageArcTimer <= 0) (this.el['dmg-arc-path'] as unknown as SVGPathElement).setAttribute('opacity', '0');
    }

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.el['hud-banner'].style.opacity = '0';
    }

    // Floating damage numbers projection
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

    // Dynamic crosshair: suppressed when aiming through a non-iron primary optic so the optic's own clean reticle shows.
    const stats = p.currentStats();
    const opticOwnReticle = p.slotIndex === 0 && stats.opticStyle !== 'iron' && p.adsAmount > 0.72;
    const showCH = !session.scopeOverlayActive && !opticOwnReticle && (session.state === 'playing' || session.state === 'range' || session.state === 'deploying') && p.alive && !scoreboardOpen;
    this.el.crosshair.style.display = showCH ? 'block' : 'none';
    if (showCH) {
      const baseSpread = p.vehicle ? 1.2 : lerp(stats.spreadHip, stats.spreadAds, p.adsAmount);
      const fov = session.camera.fov;
      const pxPerRad = (window.innerHeight * 0.5) / Math.tan((fov * 0.5) * DEG2RAD);
      const gap = p.vehicle ? 12 : clamp(Math.tan(baseSpread * DEG2RAD) * pxPerRad, 3, 75);
      this.el['ch-t'].style.top = `${-gap - 9}px`;
      this.el['ch-b'].style.top = `${gap}px`;
      this.el['ch-l'].style.left = `${-gap - 9}px`;
      this.el['ch-r'].style.left = `${gap}px`;
      (this.el['ch-t'] as HTMLElement).style.opacity = '0.92';
      (this.el['ch-b'] as HTMLElement).style.opacity = '0.92';
      (this.el['ch-l'] as HTMLElement).style.opacity = '0.92';
      (this.el['ch-r'] as HTMLElement).style.opacity = '0.92';
    }

    // Scope overlay
    this.el['scope-overlay'].classList.toggle('hidden', !session.scopeOverlayActive);
    if (session.scopeOverlayActive) {
      this.el['scope-info'].textContent = session.player.vehicle
        ? `${session.scopeZoomText} · N 变倍`
        : `${session.scopeZoomText} · 按住 Shift 屏息 · N 变倍`;
      (this.el['scope-info'] as HTMLElement).style.bottom = session.player.vehicle ? '30%' : '22%';
    }

    // Air defense SAM lock / incoming missile warning indicator
    const alb = this.el['air-lock-box'];
    let albText = '', albColor = '#fbbf24';
    if (session.state === 'playing' && p.alive && p.vehicle) {
      const v = p.vehicle;
      if (v.isAircraft) {
        const incoming = session.projectiles.active.some((pr) => pr.kind === 'sam' && pr.homingTargetId === v.id);
        const dxPad = v.pos.x - v.pad.x, dzPad = v.pos.z - v.pad.z;
        const rHome = session.HELI_HOME_AIRSPACE_RADIUS;
        const inHomeZone = dxPad * dxPad + dzPad * dzPad < rHome * rHome;
        if (incoming) {
          albText = `⚠ 防空导弹来袭！按 [C] 投放热诱弹 ${v.smokeCooldown > 0 ? `(${v.smokeCooldown.toFixed(0)}s冷却)` : ''} ⚠`;
          albColor = Math.floor(performance.now() / 200) % 2 === 0 ? '#ff4d2e' : '#fca5a5';
        } else if (session.isAircraftInHomeAirspace(v)) {
          albText = '◆ 己方基地空域保护中（开火或飞出保护圈后解除）';
          albColor = '#38bdf8';
        } else if (inHomeZone) {
          albText = `◇ 基地空域保护暂歇 · 停火 ${session.HELI_HOME_FIRE_GRACE} 秒后恢复`;
          albColor = '#fde68a';
        } else if (v.aaThreatUntil > session.now) {
          albText = `⚠ 被敌方防空阵地瞄准（约 ${Math.round(v.aaThreatDist)}m）— 机动规避 / 按 [C] 热诱弹`;
          albColor = Math.floor(performance.now() / 400) % 2 === 0 ? '#fbbf24' : '#fde68a';
        }
      } else if ((v.type === 'aa' || v.type === 'aa_gun') && v.weaponMode === 1) {
        if (v.lockedTargetId !== null) {
          albText = '◆ 已锁定敌方直升机 — 左键发射防空导弹 ◆';
          albColor = '#4ade80';
        } else if (v.mainReload > 0 && v.reloadWeaponMode === 1) {
          albText = `防空导弹装填中 ${v.mainReload.toFixed(1)}s`;
          albColor = '#94a3b8';
        } else {
          albText = '◇ 防空导弹：准星对准直升机附近自动锁定（点击发射）';
          albColor = '#fde68a';
        }
      }
    }
    if (albText) {
      alb.classList.remove('hidden');
      if (alb.textContent !== albText) alb.textContent = albText;
      alb.style.color = albColor;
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
    this.el['hud-bl'].style.display = isRange ? 'none' : 'block';
    if (isRange) this.el['capture-box'].classList.add('hidden');

    if (isRange) {
      const rs = session.getRangeStats();
      (this.el['rs-shots'] as HTMLElement).textContent = `${rs.shotsFired}`;
      (this.el['rs-acc'] as HTMLElement).textContent = `${rs.accuracy.toFixed(1)}%`;
      (this.el['rs-hs'] as HTMLElement).textContent = `${rs.headshotRate.toFixed(1)}%`;
      (this.el['rs-dps'] as HTMLElement).textContent = `${Math.round(rs.dpsNow)}`;
      (this.el['rs-peak'] as HTMLElement).textContent = `${Math.round(rs.peakDps)}`;
      (this.el['rs-avg'] as HTMLElement).textContent = `${rs.avgDamagePerHit.toFixed(1)}`;
      (this.el['rs-dist'] as HTMLElement).textContent = rs.lastHitDist > 0 ? `${rs.lastHitDist.toFixed(1)} m` : '—';
      (this.el['rs-ttk'] as HTMLElement).textContent = rs.lastTTKMs > 0 ? `${rs.lastTTKMs} ms` : '—';
      (this.el['rs-killinfo'] as HTMLElement).textContent = rs.lastKillInfo || '瞄准靶纸/假人开火测试散布与伤害';
    } else {
      this.updateBattleWidgets(session);
    }

    // Common weapon & ammo widget
    if (p.vehicle) {
      const v = p.vehicle;
      (this.el['wep-name'] as HTMLElement).textContent = v.armorName;
      const modeLabel = v.type === 'mbt' ? '120mm 滑膛炮' : v.type === 'ifv' ? '30mm 机炮'
        : v.type === 'heli' ? (v.weaponMode === 0 ? '30mm 航空机炮' : '70mm 火箭巢')
        : v.type === 'aa' ? (v.weaponMode === 0 ? '双联25mm高射炮' : '近程防空导弹')
        : (v.weaponMode === 0 ? '双联57mm近炸高炮' : '近程防空导弹');
      (this.el['wep-mode'] as HTMLElement).textContent = modeLabel;
      let ammoText: string;
      if (v.weaponMode === 0) {
        ammoText = v.type === 'mbt'
          ? (v.mainReload > 0 ? `装填 ${v.mainReload.toFixed(1)}s` : '主炮就绪')
          : (v.mainReload > 0 && v.reloadWeaponMode === 0 ? `装填 ${v.mainReload.toFixed(1)}s` : `${v.beltAmmo} <span>发</span>`);
      } else {
        if (v.type === 'heli' || v.type === 'aa' || v.type === 'aa_gun') {
          const unit = v.type === 'heli' ? '火箭' : '导弹';
          ammoText = v.mainReload > 0 && v.reloadWeaponMode === 1
            ? `<span style="font-size:24px;color:#fbbf24">装填 ${v.mainReload.toFixed(1)}s</span>`
            : `${v.coaxMag} <span>${unit}</span>`;
        } else {
          ammoText = `${v.coaxMag} <span>机枪</span>`;
        }
      }
      (this.el['ammo-big'] as HTMLElement).innerHTML = ammoText;
    } else if (p.slotIndex === 2) {
      (this.el['wep-name'] as HTMLElement).textContent = p.classId === 'engineer' ? 'PF-98 反坦克火箭筒' : '榴弹发射器 (40mm)';
      (this.el['wep-mode'] as HTMLElement).textContent = p.reloading ? '装填中' : '爆炸溅射';
      (this.el['ammo-big'] as HTMLElement).innerHTML = `${p.specialLoaded} <span>/ ${p.specialAmmoPool}</span>`;
    } else {
      (this.el['wep-name'] as HTMLElement).textContent = p.currentStats().def.name;
      const fmLabels: Record<string, string> = { auto: '全自动', semi: '半自动', bolt: '栓动', pump: '泵动' };
      (this.el['wep-mode'] as HTMLElement).textContent = p.reloading ? '换弹中...' : fmLabels[p.currentStats().fireMode] ?? '';
      (this.el['ammo-big'] as HTMLElement).innerHTML = p.reloading
        ? `<span style="font-size:26px;color:#fbbf24">装填 ${(p.reloadTimer).toFixed(1)}s</span>`
        : `${p.currentMag()} <span>/ ${p.currentReserve()}</span>`;
    }

    // Bottom-right chips
    (this.el['eq-frag'] as HTMLElement).textContent = `G 手雷 ×${p.fragCount}`;
    (this.el['eq-tac'] as HTMLElement).textContent = p.classId === 'engineer' ? `4 地雷 ×${p.tacCount}` : `4 烟雾 ×${p.tacCount}`;
    const cls = CLASSES[p.classId];
    const specReady = cls.id === 'assault' || cls.id === 'engineer' ? true : p.abilityCooldown <= 0;
    (this.el['eq-spec'] as HTMLElement).textContent = `[X] ${cls.specialName}${specReady ? '' : ` (${p.abilityCooldown.toFixed(0)}s)`}`;
    (this.el['eq-spec'] as HTMLElement).classList.toggle('ready', specReady);

    // Prompts (E vehicle / F repair / H medkit / crate hints)
    const prompts: string[] = [];
    if (p.vehicle) {
      const v = p.vehicle;
      if (v.isAircraft) {
        prompts.push('[W/S] 前后推力 · [A/D] 平移 · [Space] 爬升 · [Ctrl] 下降 · 鼠标转向');
        prompts.push('[1] 机炮 / [2] 火箭巢 · [C] 热诱弹 · [V] 视角 · [E] 跳伞');
      } else if (v.type === 'aa' || v.type === 'aa_gun') {
        prompts.push(v.isStatic ? '[E] 离开炮位 ｜ [V] 视角 ｜ [N] 变倍 ｜ [R] 装填' : '[E] 下车 ｜ [V] 视角 ｜ [N] 变倍 ｜ [R] 装填 · [C] 烟幕');
      } else {
        prompts.push('[E] 下车 ｜ [V] 切换第三人称/光学镜 ｜ [R] 切换弹种');
      }
      if (v.hp < v.maxHp && v.repairRate <= 0 && vehicleSinceHit(session, v) < 5) {
        prompts.push(`装甲受损：受击/脱战冷却中（${Math.max(0, 5 - vehicleSinceHit(session, v)).toFixed(1)}s 后自动维修）`);
      }
      if (v.hp < v.maxHp) prompts.push(`按住 [F] 主动应急维修（当前 ${v.repairRate > 0 ? '+' + Math.round(v.repairRate) + '/s' : '待命'}）`);
    } else {
      if (session.nearVehicle) {
        const nv = session.nearVehicle;
        prompts.push(`[E] 驾驶 ${nv.armorName}（装甲 ${Math.round(nv.hp / nv.maxHp * 100)}%）`);
      }
      const ammoSt = session.ammoSupply.findNearbyStation(p.pos, session.AMMO_STATION_RADIUS);
      if (ammoSt) {
        const cd = session.ammoSupply.getStationCooldownLeft(ammoSt, p.id, session.now, session.AMMO_STATION_COOLDOWN);
        prompts.push(cd > 0 ? `弹药补给箱冷却中（${Math.ceil(cd)}s）` : '[E] 弹药补给（直接补满全部弹药与投掷物）');
      }
      if (session.repairingVehicle && session.playerRepairRate > 0) {
        prompts.push(`${icon('wrench', 13)}<span>正在维修 ${session.repairingVehicle.armorName} +${Math.round(session.playerRepairRate)}/s</span>`);
      } else if (session.nearVehicle && session.nearVehicle.hp < session.nearVehicle.maxHp) {
        const nv = session.nearVehicle;
        const sinceHit = vehicleSinceHit(session, nv);
        prompts.push(p.classId === 'engineer'
          ? (sinceHit < 2 ? `友车受损：受击保护中（${(2 - sinceHit).toFixed(1)}s 后可维修）` : `${icon('wrench', 13)}<span>靠近自动维修中 · 按住 [F] 加速抢修</span>`)
          : (sinceHit < 2 ? '友车受损：受击保护中，稍候可抢修' : '[按住 F] 应急维修友方载具（工程兵更快）'));
      } else if (p.hp < p.maxHp && (p.hpRegenActive || p.medkitHealPool > 0)) {
        prompts.push(`生命恢复中（${p.stance !== 'stand' ? '蹲/卧姿态回血更快' : '脱战自动回血'}）`);
      }
    }
    if (session.mode?.modeId === 'tdm' && session.outOfBoundsTimer > 1.2) {
      prompts.push(`${icon('alert', 13, 'danger')}<span>你已离开交战区域！请立即返回（${Math.max(0, 6 - session.outOfBoundsTimer).toFixed(1)}s）</span>`);
    }
    if (!p.alive && session.state === 'playing') prompts.length = 0;
    const pb = this.el['prompt-bar'];
    if (pb.dataset.last !== prompts.join('|')) {
      pb.dataset.last = prompts.join('|');
      pb.innerHTML = prompts.map((t) => `<div class="prompt-pill">${t}</div>`).join('');
    }
  }

  private updateBattleWidgets(s: BattleSession): void {
    const p = s.player;
    // HP & build
    (this.el['hp-num'] as HTMLElement).textContent = `${Math.max(0, Math.ceil(p.hp))}`;
    (this.el['hp-fill'] as HTMLElement).style.width = `${clamp(p.hp, 0, 100)}%`;
    (this.el['hp-fill'] as HTMLElement).style.background = p.hp < 35 ? '#ef4444' : p.hp < 65 ? '#f59e0b' : '#e2e8f0';
    (this.el['stance-tag'] as HTMLElement).textContent = p.vehicle ? '载具内' : p.stance === 'stand' ? '立姿' : p.stance === 'crouch' ? '蹲伏' : '卧姿';
    const medkitEl = this.el['medkit-label'] as HTMLElement;
    medkitEl.textContent = p.medkitCooldown > 0 && p.hp < p.maxHp ? `[H] 急救包冷却 ${Math.ceil(p.medkitCooldown)}s` : `[H] 急救包 ×${p.medkitCharges}`;
    medkitEl.style.color = p.medkitCharges <= 0 ? '#94a3b8' : '#4ade80';
    const regenEl = this.el['hp-regen-label'] as HTMLElement;
    if (p.medkitHealPool > 0) regenEl.textContent = '急救恢复中…';
    else if (p.hpRegenActive) regenEl.textContent = `自动回血 +${Math.round(p.hpRegenRate)}/s`;
    else regenEl.textContent = '';
    (this.el['build-val'] as HTMLElement).textContent = `${Math.floor(p.buildPoints)}`;
    (this.el['build-fill'] as HTMLElement).style.width = `${p.buildPoints}%`;
    (this.el['cls-spec-label'] as HTMLElement).textContent = `军衔：${p.rankName} · 得分 ${p.score}`;

    // Tickets & timer
    const m = s.mode;
    if (m) {
      const t0 = Math.ceil(m.teamTickets[0]), t1 = Math.ceil(m.teamTickets[1]);
      if (m.modeId === 'breakthrough') {
        const atk = (m as any).attackerTeam as number;
        const def = atk === 0 ? 1 : 0;
        (this.el['tk-num-0'] as HTMLElement).textContent = `${Math.ceil(m.teamTickets[atk])}`;
        (this.el['tk-num-1'] as HTMLElement).textContent = '∞';
        (this.el['tk-num-0'] as HTMLElement).style.color = atk === 0 ? '#38bdf8' : '#ff6b3d';
        (this.el['tk-num-1'] as HTMLElement).style.color = def === 0 ? '#38bdf8' : '#ff6b3d';
        (this.el['tk-bar-0'] as HTMLElement).style.width = `${clamp(m.teamTickets[atk] / 340 * 100, 2, 100)}%`;
        (this.el['tk-bar-0'] as HTMLElement).style.background = atk === 0 ? '#38bdf8' : '#ff6b3d';
        (this.el['tk-bar-1'] as HTMLElement).style.width = '100%';
        (this.el['tk-bar-1'] as HTMLElement).style.background = def === 0 ? '#38bdf8' : '#ff6b3d';
      } else {
        const c0 = t0;
        (this.el['tk-num-0'] as HTMLElement).textContent = `${c0}`;
        (this.el['tk-num-1'] as HTMLElement).textContent = `${t1}`;
        (this.el['tk-num-0'] as HTMLElement).style.color = '#38bdf8';
        (this.el['tk-num-1'] as HTMLElement).style.color = '#ff6b3d';
        const denom = m.ticketsAreKills ? (m as any).targetKills || 100 : 800;
        (this.el['tk-bar-0'] as HTMLElement).style.width = `${clamp(c0 / denom * 100, 2, 100)}%`;
        (this.el['tk-bar-1'] as HTMLElement).style.width = `${clamp(t1 / denom * 100, 2, 100)}%`;
        (this.el['tk-bar-0'] as HTMLElement).style.background = '#38bdf8';
        (this.el['tk-bar-1'] as HTMLElement).style.background = '#ff6b3d';
      }

      const secs = Math.max(0, Math.floor(m.timeRemaining));
      (this.el['hud-timer'] as HTMLElement).textContent = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
      (this.el['hud-timer-lbl'] as HTMLElement).textContent = m.overtime ? '加时激战！' : '剩余时间';

      (this.el['mode-goal'] as HTMLElement).textContent = m.getModeDisplayGoal();

      // Breakthrough sector strip
      if (m.modeId === 'breakthrough') {
        (this.el['sector-strip'] as HTMLElement).classList.remove('hidden');
        const curSec = (m as any).sectorIndex as number;
        const html = m.points.map((ps, i) => {
          if (i % 2 !== 0) return '';
          const secName = 'ABCD'[ps.sectorIndex];
          const pair = [m.points[i], m.points[i + 1]];
          const active = ps.sectorIndex === curSec;
          return `<div class="sector-node ${active ? 'active' : ''}" style="opacity:${ps.sectorIndex > curSec ? 0.5 : 1}">
            <b>${secName}</b>
            ${pair.map((pt) => `<span class="sector-pt" style="color:${pt.owner === 0 ? '#38bdf8' : pt.owner === 1 ? '#ff6b3d' : '#cbd5e1'}">${pt.def.label}${pt.locked ? icon('lock', 11) : ''}</span>`).join('')}
          </div>`;
        }).join('');
        if ((this.el['sector-strip'] as HTMLElement).dataset.last !== html) {
          (this.el['sector-strip'] as HTMLElement).dataset.last = html;
          (this.el['sector-strip'] as HTMLElement).innerHTML = html;
        }
      } else {
        (this.el['sector-strip'] as HTMLElement).classList.add('hidden');
      }
      // Compact capture status squares + infantry in-zone progress indicator.
      const pointsForStrip = m.points.length <= 5 ? m.points : m.points.filter((pt: any) => !pt.locked).slice(0, 5);
      const zonePt = (!p.vehicle && p.alive)
        ? m.points.find((pt: any) => !pt.locked && Math.hypot(pt.def.x - p.pos.x, pt.def.z - p.pos.z) <= pt.def.radius)
        : null;
      const capBox = this.el['capture-box'];
      const infBar = this.el['infantry-cap-bar'];
      if (pointsForStrip.length > 0 && p.alive && !s.rangeMode) {
        capBox.classList.remove('hidden');
        const squaresHtml = pointsForStrip.map((pt: any) => {
          const ownerCol = pt.owner === 0 ? '#38bdf8' : pt.owner === 1 ? '#ff6b3d' : '#cbd5e1';
          // Show progress toward capture (fills 0->100 during neutralization too, never drains backwards).
          const rawProg = pt.owner !== -1 && pt.owner !== pt.capTeam ? 100 - pt.capAmount : pt.capAmount;
          const prog = clamp(rawProg, 0, 100);
          const barCol = pt.contested ? '#f87171' : (pt.capTeam === 0 ? '#38bdf8' : pt.capTeam === 1 ? '#ff6b3d' : '#cbd5e1');
          const borderCol = pt.contested ? '#f87171' : ownerCol;
          const showPct = pt.contested || (prog > 0.4 && prog < 99.6);
          const cls = 'cap-square' + (pt.contested ? ' contested' : '') + (pt.locked ? ' locked' : '') + (zonePt === pt ? ' in-zone' : '');
          return `<div class="${cls}" style="border-color:${borderCol}" title="${pt.def.label} 占领进度 ${Math.round(prog)}%">
            <span class="cap-sq-fill" style="height:${prog.toFixed(1)}%;background:${barCol}"></span>
            <span class="cap-sq-label" style="color:${ownerCol};font-size:${showPct ? 11 : 13}px;margin-bottom:0">${pt.def.label}</span>
            ${showPct ? `<span class="cap-sq-pct">${Math.round(prog)}%</span>` : ''}
            <span class="cap-sq-track"><i style="width:${prog.toFixed(1)}%;background:${barCol}"></i></span>
          </div>`;
        }).join('');
        const stripEl = this.el['top-point-strip'];
        if (stripEl.dataset.last !== squaresHtml) {
          stripEl.dataset.last = squaresHtml;
          stripEl.innerHTML = squaresHtml;
        }

        // Infantry-only slim capture progress readout while standing on foot inside a capture zone.
        if (zonePt) {
          infBar.classList.remove('hidden');
          let progI = 0, statusI = '', colI = '#38bdf8';
          if (zonePt.owner === p.team) {
            progI = clamp(zonePt.capAmount, 0, 100);
            statusI = zonePt.contested ? '争夺中 · 据点受袭' : zonePt.capAmount < 99.5 ? '恢复己方控制' : '己方已控制';
            colI = zonePt.contested ? '#f87171' : '#38bdf8';
          } else if (zonePt.owner !== -1) {
            progI = clamp(100 - zonePt.capAmount, 0, 100);
            statusI = zonePt.contested ? '争夺中 · 压制暂停' : '压制敌军进度';
            colI = zonePt.contested ? '#f87171' : '#38bdf8';
          } else if (zonePt.capTeam !== p.team && zonePt.capAmount > 0.5) {
            progI = clamp(100 - zonePt.capAmount, 0, 100);
            statusI = zonePt.contested ? '争夺中 · 进度暂停' : '清除敌方进度';
            colI = zonePt.contested ? '#f87171' : '#fbbf24';
          } else {
            progI = clamp(zonePt.capAmount, 0, 100);
            statusI = zonePt.contested ? '争夺中 · 进度暂停' : '正在占领';
            colI = zonePt.contested ? '#f87171' : '#38bdf8';
          }
          this.el['ic-label'].textContent = `${zonePt.def.label} · ${statusI}`;
          this.el['ic-pct'].textContent = `${Math.round(progI)}%`;
          const fillEl = this.el['ic-fill'];
          fillEl.style.width = `${progI.toFixed(1)}%`;
          fillEl.style.background = colI;
        } else {
          infBar.classList.add('hidden');
        }
      } else {
        capBox.classList.add('hidden');
        infBar.classList.add('hidden');
      }
      // Keep compass and pointer-lock hint neatly below the compact strip.
      const compassTop = Math.max(108, this.el['hud-top-box'].offsetHeight + 14);
      (this.el['compass-canvas'] as HTMLElement).style.top = `${compassTop}px`;
      this.el['lock-hint'].style.top = `${compassTop + 32}px`;
    }

    // Vehicle panel
    const vp = this.el['veh-panel'];
    if (p.vehicle) {
      vp.classList.remove('hidden');
      const v = p.vehicle;
      (this.el['veh-name'] as HTMLElement).textContent = v.armorName;
      const agl = Math.max(0, Math.round(v.pos.y - s.map.heightAt(v.pos.x, v.pos.z)));
      (this.el['veh-speed'] as HTMLElement).textContent = v.isAircraft
        ? `${Math.round(Math.hypot(v.velAir.x, v.velAir.z) * 3.6)} km/h · 高 ${agl}m`
        : v.isStatic ? '固定炮位' : `${Math.round(Math.abs(v.speed) * 3.6)} km/h`;
      (this.el['veh-hp-bar'] as HTMLElement).style.width = `${clamp(v.hp / v.maxHp * 100, 0, 100)}%`;
      (this.el['veh-hp-bar'] as HTMLElement).style.background = v.repairRate > 0 ? '#4ade80' : v.hp / v.maxHp < 0.3 ? '#ef4444' : v.hp / v.maxHp < 0.6 ? '#f59e0b' : '#38bdf8';
      const vri = this.el['veh-repair-info'] as HTMLElement;
      if (v.repairRate > 0) { vri.textContent = `维修中 +${Math.round(v.repairRate)} HP/s`; vri.style.color = '#4ade80'; }
      else if (v.hp < v.maxHp) {
        const sh = Math.max(0, s.now - v.lastDamageTime);
        vri.textContent = sh < 2 ? `刚受击：${(2 - sh).toFixed(1)}s 后可维修` : '按住 [F] 应急维修 · 减速停车可自动回血';
        vri.style.color = '#fbbf24';
      } else { vri.textContent = '装甲完好'; vri.style.color = '#64748b'; }
      const showReload = v.mainReload > 0 && (v.weaponMode === 0 ? v.reloadWeaponMode === 0 : v.reloadWeaponMode === 1 || v.type === 'mbt');
      const rl = showReload ? (1 - v.mainReload / v.mainReloadDuration) * 100 : 100;
      (this.el['veh-reload-bar'] as HTMLElement).style.width = `${clamp(rl, 0, 100)}%`;
      (this.el['veh-wep1'] as HTMLElement).style.color = v.weaponMode === 0 ? '#fbbf24' : '#cbd5e1';
      (this.el['veh-wep1'] as HTMLElement).textContent = v.type === 'mbt' ? `[1] 主炮 ${v.heMode ? 'HE' : 'AP'}`
        : v.type === 'ifv' ? `[1] 30mm机炮 (${v.beltAmmo})`
        : v.type === 'heli' ? `[1] 机炮 (${v.beltAmmo})`
        : v.type === 'aa' ? `[1] 25mm (${v.beltAmmo})` : `[1] 57mm (${v.beltAmmo})`;
      (this.el['veh-wep2'] as HTMLElement).style.color = v.weaponMode === 1 ? '#fbbf24' : '#cbd5e1';
      (this.el['veh-wep2'] as HTMLElement).textContent = (v.type === 'mbt' || v.type === 'ifv') ? `[2] 机枪 ${v.coaxMag}`
        : v.type === 'heli' ? `[2] 火箭 ${v.coaxMag}` : `[2] 导弹 ${v.coaxMag}`;
      (this.el['veh-smoke'] as HTMLElement).textContent = v.isAircraft
        ? (v.smokeCooldown > 0 ? `[C] 热诱 ${v.smokeCooldown.toFixed(0)}s` : '[C] 热诱弹就绪')
        : `[C] 烟幕×${v.smokeCharges}`;
    } else {
      vp.classList.add('hidden');
    }

    this.drawMinimap(s);
    this.drawCompass(s);
    (this.el['minimap-cap'] as HTMLElement).textContent = `${s.map.name} · 蓝友红敌 · 黄标弹药`;
  }

  private drawMinimap(s: BattleSession): void {
    const ctx = this.minimapCtx;
    const w = 212, h = 212, cx = w / 2, cy = h / 2;
    const p = s.player;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    // Rounded-square radar viewport (corners masked by canvas border-radius)
    ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    ctx.fillStyle = '#16212d';
    ctx.fillRect(0, 0, w, h);

    // Draw cached map background scaled & translated around player
    const scale = 0.95; // px per meter
    const bgHalf = this.mapBgHalf;
    const mapPx = s.player.pos.x + bgHalf, mapPz = s.player.pos.z + bgHalf;
    if (this.mapBgCanvas) {
      const bgScale = this.mapBgCanvas.width / (bgHalf * 2);
      const srcHalfPx = 108 / scale * bgScale;
      ctx.drawImage(this.mapBgCanvas, mapPx - srcHalfPx, mapPz - srcHalfPx, srcHalfPx * 2, srcHalfPx * 2, cx - 108, cy - 108, 216, 216);
    }

    // Smoke zones visual
    for (const sm of s.fx.smokeZones) {
      const sx = cx + (sm.x - p.pos.x) * scale, sy = cy + (sm.z - p.pos.z) * scale;
      ctx.fillStyle = 'rgba(226,232,240,0.3)';
      ctx.beginPath(); ctx.arc(sx, sy, sm.radius * scale, 0, Math.PI * 2); ctx.fill();
    }

    // Capture points
    if (s.mode) {
      for (const ps of s.mode.points) {
        let dx = (ps.def.x - p.pos.x) * scale, dz = (ps.def.z - p.pos.z) * scale;
        const d = Math.hypot(dx, dz);
        let clamped = false;
        if (d > 92) { dx = (dx / d) * 92; dz = (dz / d) * 92; clamped = true; }
        const px = cx + dx, py = cy + dz;
        const col = ps.owner === -1 ? '#cbd5e1' : ps.owner === p.team ? '#38bdf8' : '#ff6b3d';
        ctx.fillStyle = clamped ? 'rgba(10,16,24,0.85)' : `${col}30`;
        ctx.strokeStyle = ps.contested ? (Math.floor(performance.now() / 250) % 2 === 0 ? '#ffffff' : col) : col;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(px, py, ps.locked ? 6 : 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = ps.locked ? '#64748b' : col;
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(ps.locked ? '·' : ps.def.label, px, py + 0.5);
      }
    }

    // Teammates
    for (const sol of s.soldiers) {
      if (!sol.alive || sol.isPlayer || sol.team !== p.team) continue;
      const dx = (sol.pos.x - p.pos.x) * scale, dz = (sol.pos.z - p.pos.z) * scale;
      if (dx * dx + dz * dz > 102 * 102) continue;
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath(); ctx.arc(cx + dx, cy + dz, 2.6, 0, Math.PI * 2); ctx.fill();
    }

    // Enemies visible on radar: gunshot blips, scanned enemies, or close to friendly squad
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
      if (dx * dx + dz * dz > 102 * 102) continue;
      ctx.fillStyle = scanned ? '#fbbf24' : '#ff4d2e';
      ctx.beginPath(); ctx.arc(cx + dx, cy + dz, scanned ? 4 : 3, 0, Math.PI * 2); ctx.fill();
    }

    // Vehicles icons (circle+cross = helicopter, white-rimmed square = fixed AA, square = ground armor)
    for (const v of s.vehicles) {
      if (!v.alive) continue;
      const dx = (v.pos.x - p.pos.x) * scale, dz = (v.pos.z - p.pos.z) * scale;
      if (dx * dx + dz * dz > 105 * 105) continue;
      const px = cx + dx, py = cy + dz;
      const col = v.team === p.team ? '#60a5fa' : '#ef4444';
      ctx.fillStyle = col;
      if (v.isAircraft) {
        ctx.beginPath(); ctx.arc(px, py, 4.2, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(px - 4.5, py); ctx.lineTo(px + 4.5, py); ctx.moveTo(px, py - 4.5); ctx.lineTo(px, py + 4.5); ctx.stroke();
      } else {
        ctx.fillRect(px - 3, py - 3, 6, 6);
        if (v.isStatic) {
          ctx.strokeStyle = '#f8fafc'; ctx.lineWidth = 1.2;
          ctx.strokeRect(px - 3.5, py - 3.5, 7, 7);
        }
      }
    }

    // Ammo resupply station markers (amber squares)
    for (const st of s.ammoSupply.stations) {
      const dx = (st.pos.x - p.pos.x) * scale, dz = (st.pos.z - p.pos.z) * scale;
      if (dx * dx + dz * dz > 102 * 102) continue;
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(cx + dx - 3, cy + dz - 3, 6, 6);
      ctx.strokeStyle = '#1f2937';
      ctx.lineWidth = 1;
      ctx.strokeRect(cx + dx - 3, cy + dz - 3, 6, 6);
    }

    ctx.restore();

    // View cone & player triangle in center (forward is -Z when yaw = 0)
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-p.yaw); // canvas rotation positive clockwise: player yaw positive turns left (-X); rotate canvas by -yaw? check: yaw=0 -> north up (0,-1); yaw=PI/2 (facing -X west) -> canvas rotate -PI/2 rotates (0,-1) to (-1,0)? canvas rotate(θ): x'=x cosθ - y sinθ; for (0,-1), θ=-PI/2: x' = -(-1)*sin(-PI/2) = -1 -> (-1,0) west! correct!
    const grad = ctx.createRadialGradient(0, 0, 5, 0, 0, 60);
    grad.addColorStop(0, 'rgba(255,255,255,0.24)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, 60, -Math.PI * 0.82, -Math.PI * 0.18); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fbbf24';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -7); ctx.lineTo(5, 6); ctx.lineTo(0, 3); ctx.lineTo(-5, 6); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  private drawCompass(s: BattleSession): void {
    const ctx = this.compassCtx;
    ctx.clearRect(0, 0, 380, 28);
    ctx.fillStyle = 'rgba(8, 13, 20, 0.42)';
    ctx.fillRect(0, 0, 380, 28);

    // Heading: camYaw = 0 -> facing North (-Z). Bearing degrees: bearing = (-camYaw / DEG2RAD) % 360
    const headingDeg = ((-s.camYaw / DEG2RAD) % 360 + 360) % 360;
    const degPerPx = 110 / 380;
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';

    const labels: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (let deg = 0; deg < 360; deg += 15) {
      let diff = deg - headingDeg;
      while (diff > 180) diff -= 360;
      while (diff < -180) diff += 360;
      if (Math.abs(diff) > 55) continue;
      const x = 190 + diff / degPerPx;
      ctx.fillStyle = labels[deg] ? '#fbbf24' : 'rgba(226,232,240,0.55)';
      if (labels[deg]) ctx.fillText(labels[deg], x, 11);
      else ctx.fillRect(x - 0.5, 14, 1, 5);
    }

    // Point markers on compass
    if (s.mode) {
      for (const ps of s.mode.points) {
        if (ps.locked) continue;
        const dx = ps.def.x - s.player.pos.x, dz = ps.def.z - s.player.pos.z;
        const bearing = (Math.atan2(dx, -dz) / DEG2RAD + 360) % 360;
        let diff = bearing - headingDeg;
        while (diff > 180) diff -= 360;
        while (diff < -180) diff += 360;
        if (Math.abs(diff) > 52) continue;
        const x = 190 + diff / degPerPx;
        ctx.fillStyle = ps.owner === -1 ? '#e2e8f0' : ps.owner === s.playerTeam ? '#38bdf8' : '#ff6b3d';
        ctx.font = 'bold 10px sans-serif';
        ctx.fillText(ps.def.label, x, 25);
      }
    }
  }
}
