import * as THREE from 'three';
import type { WeaponBuild, ComputedStats, SlotId } from '../combat/types';
import { ALL_SLOTS, SLOT_LABELS, SLOT_ICONS } from '../combat/types';
import { WEAPONS, getWeaponDef, CATEGORY_LABELS, weaponsByCategory } from '../combat/weapons';
import { SKINS, getAttachmentsForSlot, getAttachment, isAttachmentAllowed } from '../combat/attachments';
import { computeStats, createDefaultBuild, applyTemplate, GUNSMITH_TEMPLATES, classAllowsWeapon, sanitizeBuild } from '../combat/gunsmith/pipeline';
import { encodeBuildCode, decodeBuildCode } from '../combat/gunsmith/codes';
import { getCustomPresets, saveCustomPreset, deleteCustomPreset, saveAllClassLoadouts, MAX_CUSTOM_PRESETS } from '../combat/gunsmith/presets';
import type { AllLoadouts } from '../combat/gunsmith/presets';
import { buildGunModel, disposeGunModel } from '../weapons3d/gunModel';
import { icon } from './icons';

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}
import { CLASSES, CLASS_LIST } from '../config/balance';
import type { ClassId } from '../core/settings';
import type { WeaponCategory } from '../config/balance';
import { audio } from '../audio/audioEngine';
import { clamp } from '../core/math';

export type GunsmithReturnTo = 'menu' | 'deploy' | 'range';

export class GunsmithUI {
  root: HTMLDivElement;
  isOpen = false;
  returnTo: GunsmithReturnTo = 'menu';

  private loadouts: AllLoadouts;
  editingClass: ClassId = 'assault';
  editingSlotType: 'primary' | 'secondary' = 'primary';
  selectedSlot: SlotId = 'optic';
  private catFilter: WeaponCategory | 'ALL' = 'ALL';
  private build: WeaponBuild = createDefaultBuild('M4A1');
  private hoverBuild: WeaponBuild | null = null;
  private codeBarOpen = false;
  private presetBarOpen = false;

  // 3D preview scene
  private pScene = new THREE.Scene();
  private pCamera = new THREE.PerspectiveCamera(38, 1.6, 0.01, 30);
  private turntable = new THREE.Group();
  private gunModel: THREE.Group | null = null;
  private gunKey = '';
  private rotY = 1.28;
  private rotX = 0.12;
  private camDist = 1.7;
  private fitSpan = 0.9;
  private fitHeight = 0.3;
  private lastViewAspect = 0;
  private autoRotate = true;
  private dragging = false;
  private dragMoved = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private raycaster = new THREE.Raycaster();

  onClose?: () => void;
  onGoRange?: () => void;
  onBuildApplied?: (classId: ClassId, primary: WeaponBuild, secondary: WeaponBuild) => void;
  onToast?: (text: string, kind?: 'info' | 'warn' | 'good') => void;

  constructor(rootContainer: HTMLElement, loadouts: AllLoadouts) {
    this.loadouts = loadouts;
    this.root = document.createElement('div');
    this.root.className = 'screen gunsmith-screen hidden';
    rootContainer.appendChild(this.root);

    this.buildPreviewScene();
  }

  private buildPreviewScene(): void {
    this.pScene.background = new THREE.Color(0x111c29);
    const hemi = new THREE.HemisphereLight(0xd8e8ff, 0x475261, 2.55);
    this.pScene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff3df, 2.7);
    key.position.set(2, 3.5, 3);
    this.pScene.add(key);
    const rim = new THREE.DirectionalLight(0x5bbcff, 2.3);
    rim.position.set(-3, 1.8, -2.5);
    this.pScene.add(rim);
    const fill = new THREE.DirectionalLight(0xdceeff, 1.75);
    fill.position.set(0, 0.8, 4);
    this.pScene.add(fill);

    // Studio floor & turntable disc
    const discGeo = new THREE.CylinderGeometry(0.85, 0.92, 0.06, 48);
    const discMat = new THREE.MeshStandardMaterial({ color: 0x1e2b3a, roughness: 0.45, metalness: 0.55 });
    const disc = new THREE.Mesh(discGeo, discMat);
    disc.position.set(0, -0.23, -0.18);
    this.pScene.add(disc);

    const ringGeo = new THREE.RingGeometry(0.86, 0.88, 64);
    ringGeo.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0x5bbcff, transparent: true, opacity: 0.55 }));
    ring.position.set(0, -0.198, -0.18);
    this.pScene.add(ring);

    this.turntable.position.set(0, -0.05, 0);
    this.pScene.add(this.turntable);
  }

  open(opts: { returnTo: GunsmithReturnTo; classId?: ClassId; slotType?: 'primary' | 'secondary' }): void {
    this.returnTo = opts.returnTo;
    if (opts.classId) this.editingClass = opts.classId;
    this.editingSlotType = opts.slotType ?? this.editingSlotType;
    this.build = this.cloneBuild(this.loadouts[this.editingClass][this.editingSlotType]);
    this.build = sanitizeBuild(this.build, this.editingClass);
    this.hoverBuild = null;
    this.codeBarOpen = false;
    this.presetBarOpen = false;
    this.isOpen = true;
    this.root.classList.remove('hidden');
    this.renderDOM();
  }

  close(notify = true): void {
    this.isOpen = false;
    this.root.classList.add('hidden');
    this.unbindPointerEvents();
    if (notify && this.onClose) this.onClose();
  }

  private cloneBuild(b: WeaponBuild): WeaponBuild {
    return { weaponId: b.weaponId, attachments: { ...b.attachments }, skin: b.skin };
  }

  private persistBuild(): void {
    this.build = sanitizeBuild(this.build, this.editingClass);
    this.loadouts[this.editingClass][this.editingSlotType] = this.cloneBuild(this.build);
    saveAllClassLoadouts(this.loadouts);
    if (this.onBuildApplied) {
      this.onBuildApplied(this.editingClass, this.loadouts[this.editingClass].primary, this.loadouts[this.editingClass].secondary);
    }
  }

  private unbindPointerEvents(): void {
    // Listeners attached to #gs-viewport are discarded when innerHTML rebuilds; nothing extra required.
  }

  private pickGunPart(e: PointerEvent, vp: HTMLElement): void {
    if (!this.gunModel) return;
    const rect = vp.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.pCamera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.pCamera);
    const hits = this.raycaster.intersectObject(this.turntable, true);
    for (const h of hits) {
      let obj: THREE.Object3D | null = h.object;
      while (obj) {
        if (obj.userData && obj.userData.slot && ALL_SLOTS.includes(obj.userData.slot as SlotId)) {
          this.selectedSlot = obj.userData.slot as SlotId;
          this.hoverBuild = null;
          this.renderDOM();
          this.onToast?.(`已选中槽位：${SLOT_LABELS[this.selectedSlot]}`, 'info');
          return;
        }
        obj = obj.parent;
      }
    }
  }

  update(dt: number): void {
    if (!this.isOpen) return;
    if (this.autoRotate && !this.dragging) this.rotY += dt * 0.38;
    this.turntable.rotation.set(this.rotX, this.rotY, 0, 'YXZ');
    this.pCamera.position.set(0, 0.1, this.camDist);
    this.pCamera.lookAt(0, -0.03, 0);
  }

  renderToRenderer(renderer: THREE.WebGLRenderer): void {
    if (!this.isOpen) return;
    const vp = this.root.querySelector('#gs-viewport') as HTMLElement | null;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));

    const curTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(curTarget);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
    renderer.setClearColor(0x111c29, 1);
    renderer.clear(true, true, true);

    const glX = rect.left;
    const glY = window.innerHeight - rect.bottom;
    renderer.setScissor(glX, glY, w, h);
    renderer.setScissorTest(true);
    renderer.setViewport(glX, glY, w, h);

    this.pCamera.aspect = w / h;
    this.pCamera.updateProjectionMatrix();

    const key = JSON.stringify(this.build) + '_' + this.editingClass;
    let modelRebuilt = false;
    if (key !== this.gunKey) {
      modelRebuilt = true;
      this.gunKey = key;
      if (this.gunModel) {
        this.turntable.remove(this.gunModel);
        disposeGunModel(this.gunModel);
      }
      this.gunModel = buildGunModel(this.build, false, this.editingClass);
      // Center the actual geometry bounding box on the turntable pivot so long barrels/stocks do not swing off-screen.
      const bounds = new THREE.Box3().setFromObject(this.gunModel);
      const size = bounds.getSize(new THREE.Vector3());
      const center = bounds.getCenter(new THREE.Vector3());
      this.fitSpan = Math.max(size.x, size.z, 0.4);
      this.fitHeight = Math.max(size.y, 0.2);
      this.gunModel.position.sub(center);
      this.gunModel.position.y += 0.05;
      this.turntable.add(this.gunModel);
    }

    if (modelRebuilt || Math.abs(this.pCamera.aspect - this.lastViewAspect) > 0.04) {
      this.lastViewAspect = this.pCamera.aspect;
      const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.pCamera.fov * 0.5));
      const distW = (this.fitSpan * 0.5) / (tanHalfFov * this.pCamera.aspect) * 1.48;
      const distH = (this.fitHeight * 0.5) / tanHalfFov * 2.5;
      this.camDist = clamp(Math.max(1.5, distW, distH), 1.5, 4.2);
    }

    renderer.render(this.pScene, this.pCamera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
  }

  private renderDOM(): void {
    const cls = CLASSES[this.editingClass];
    const def = getWeaponDef(this.build.weaponId);
    const stats = computeStats(this.build, this.editingClass);
    const cmpStats = this.hoverBuild ? computeStats(this.hoverBuild, this.editingClass) : stats;
    const isHovering = !!this.hoverBuild;

    const backLabel = this.returnTo === 'menu' ? '返回主菜单' : this.returnTo === 'deploy' ? '返回部署界面' : '返回靶场 (Tab)';
    const curAttName = (slot: SlotId) => getAttachment(this.build.attachments[slot])?.short ?? '—';

    const slotsHtml = ALL_SLOTS.map((slot) => `
      <div class="gs-slot-chip ${this.selectedSlot === slot ? 'selected' : ''}" data-slot="${slot}" title="${SLOT_LABELS[slot]}：${getAttachment(this.build.attachments[slot])?.name ?? ''}">
        <div class="si">${icon(SLOT_ICONS[slot], 17)}</div>
        <div class="sl">${slot === 'ammo' ? '弹药' : SLOT_LABELS[slot].slice(0, 2)}</div>
        <div class="sv">${curAttName(slot)}</div>
      </div>
    `).join('');

    const weapons = weaponsByCategory(this.catFilter);
    const wListHtml = weapons.map((w) => {
      const isSel = w.id === this.build.weaponId;
      const isEquippedAny = this.loadouts[this.editingClass].primary.weaponId === w.id || this.loadouts[this.editingClass].secondary.weaponId === w.id;
      const allowed = isAttachmentWeaponAllowedForClass(w.id, this.editingClass);
      return `
        <div class="gs-wcard ${isSel ? 'selected' : ''}" data-wid="${w.id}" title="${w.desc}">
          <div class="row1"><span class="name">${w.name}</span><span class="cat">${w.category}</span></div>
          <div class="row2"><span>${w.caliber} · ${w.rpm} RPM</span><span class="wtag">${w.tag}</span></div>
          <div class="row2"><span class="${isEquippedAny ? 'eq-state' : ''}">${isEquippedAny ? '当前兵种已装备' : !allowed ? `非${cls.name}主武器类` : '点击装备并改装'}</span></div>
        </div>`;
    }).join('');

    const attOptions = getAttachmentsForSlot(this.selectedSlot, def, this.editingClass);
    const attCardsHtml = attOptions.map((a) => {
      const eq = this.build.attachments[this.selectedSlot] === a.id;
      const pros = a.pros.map((p) => `<span class="pro">${icon('chevron-up', 11)}${p}</span>`).join('');
      const cons = a.cons.map((c) => `<span class="con">${icon('chevron-down', 11)}${c}</span>`).join('');
      return `
        <div class="gs-acard ${eq ? 'equipped' : ''}" data-aid="${a.id}">
          <div class="at-name"><span>${a.name}</span>${eq ? `<span class="eq-badge">${icon('check', 11)}已装备</span>` : ''}</div>
          <div class="at-desc">${a.desc}</div>
          <div class="at-mods">${pros || cons ? pros + cons : '<span class="neutral-mods">原厂基准属性</span>'}</div>
        </div>`;
    }).join('');

    const barDefs: { key: keyof ComputedStats['bars']; label: string }[] = [
      { key: 'damage', label: '伤害' }, { key: 'range', label: '射程' }, { key: 'recoil', label: '后坐控制' },
      { key: 'handling', label: '开镜操控' }, { key: 'hipfire', label: '腰射精度' }, { key: 'capacity', label: '续航弹量' },
      { key: 'stealth', label: '隐蔽性' },
    ];
    const barsHtml = barDefs.map(({ key, label }) => {
      const baseV = stats.bars[key];
      const newV = cmpStats.bars[key];
      const diff = newV - baseV;
      const minV = Math.min(baseV, newV), maxV = Math.max(baseV, newV);
      const segLeft = minV, segW = Math.max(0.5, maxV - minV);
      const segColor = diff > 0 ? '#63d7a3' : diff < 0 ? '#ff6b57' : 'transparent';
      const valColor = diff > 0 ? 'up' : diff < 0 ? 'down' : '';
      return `
        <div class="stat-bar-row">
          <span>${label}</span>
          <div class="stat-track">
            <div class="stat-fill-cur" style="width:${baseV}%"></div>
            <div class="stat-fill-new" data-seg="${key}" style="left:${segLeft}%;width:${segW}%;background:${segColor}"></div>
          </div>
          <span class="stat-val ${valColor}" data-barval="${key}">${newV}</span>
        </div>`;
    }).join('');

    const ttkCells = cmpStats.ttkMs.map((t) => `<td><b>${t.ms}ms</b><span>(${t.shots}枪)</span></td>`).join('');
    const ttkHead = cmpStats.ttkMs.map((t) => `<th>${t.dist}m</th>`).join('');

    const skinsHtml = SKINS.map((s) => {
      const bg = s.pattern === 'camo' ? `linear-gradient(135deg, ${s.baseColor} 55%, ${s.accentColor} 56%)` : s.pattern === 'stripe' ? `repeating-linear-gradient(-35deg, ${s.baseColor} 0 7px, ${s.accentColor} 7px 11px)` : `linear-gradient(135deg, ${s.baseColor}, ${s.accentColor})`;
      return `<div class="skin-swatch ${this.build.skin === s.id ? 'selected' : ''}" data-skin="${s.id}" style="background:${bg}" title="${s.name}"></div>`;
    }).join('');
    const activeSkinName = SKINS.find((s) => s.id === this.build.skin)?.name ?? '';

    const presets = getCustomPresets(this.build.weaponId);
    const presetsHtml = presets.map((p, i) => `
      <div class="gs-preset-chip">
        <button data-preset-idx="${i}" title="点击读取此方案"><b>0${i + 1}</b> ${escapeHtml(p.name)}</button>
        <button data-del-preset="${i}" class="preset-del" title="删除此方案" aria-label="删除此方案">${icon('x', 12)}</button>
      </div>
    `).join('');

    const code = encodeBuildCode(this.build);
    const templatesHtml = GUNSMITH_TEMPLATES.map((t) => `<button data-tpl="${t.id}" title="${t.desc}">${t.name}</button>`).join('');

    this.root.innerHTML = `
      <div class="gs-header">
        <div class="gs-header-left">
          <button id="gs-back" class="gs-back-btn">${icon('arrow-left', 14)}<span>${backLabel}</span></button>
          <div class="gs-brand"><small>ARMORY // LOADOUT</small><h2>军械库</h2></div>
          <div class="gs-class-tabs">
            ${CLASS_LIST.map((c) => `<button class="gs-cls-btn ${c.id === this.editingClass ? 'active' : ''}" data-cls="${c.id}" title="${c.description}">${icon(c.icon, 14)}<span>${c.name}</span></button>`).join('')}
          </div>
          <div class="gs-slot-switch">
            <button class="gs-slt-btn ${this.editingSlotType === 'primary' ? 'active' : ''}" data-slt="primary">主武器</button>
            <button class="gs-slt-btn ${this.editingSlotType === 'secondary' ? 'active' : ''}" data-slt="secondary">副武器</button>
          </div>
        </div>
        <div class="gs-header-actions">
          <button id="gs-toggle-code" class="${this.codeBarOpen ? 'active' : ''}" aria-expanded="${this.codeBarOpen}">改枪码 分享/导入</button>
          <button id="gs-toggle-presets" class="${this.presetBarOpen ? 'active' : ''}" aria-expanded="${this.presetBarOpen}">自定义方案 <b class="gs-count">${presets.length}/${MAX_CUSTOM_PRESETS}</b></button>
          <button id="gs-autorotate" class="${this.autoRotate ? 'active' : ''}">${icon('radar', 13)}<span>自动旋转</span></button>
          <button id="gs-gorange" class="primary-btn">${icon('target', 14)}<span>前往靶场试枪</span></button>
        </div>
      </div>

      <div id="gs-code-bar" class="preset-pop code-bar ${this.codeBarOpen ? '' : 'hidden'}">
        <span class="pop-kicker">BUILD CODE // 改枪码</span>
        <input type="text" id="gs-code-out" readonly value="${code}" aria-label="当前改枪码" />
        <button id="gs-copy-code">复制代码</button>
        <span class="pop-sep"></span>
        <input type="text" id="gs-code-in" placeholder="粘贴 WZ-... 改枪码" aria-label="输入改枪码" />
        <button id="gs-import-code" class="accent-btn">导入改装</button>
      </div>

      <div id="gs-preset-bar" class="preset-pop preset-bar ${this.presetBarOpen ? '' : 'hidden'}">
        <span class="pop-kicker">${this.build.weaponId} // 方案库</span>
        <input type="text" id="gs-preset-name" placeholder="方案名（如：满配中距流）" />
        <button id="gs-save-preset" class="primary-btn">保存新方案</button>
        <div class="preset-list-wrap">
          ${presetsHtml || '<span class="preset-empty">暂无自定义方案 · 最多可保存 5 套并自动本地存储</span>'}
        </div>
      </div>

      <div class="gs-main">
        <div class="gs-left">
          <div class="gs-panel-kicker"><span>WEAPON ARCHIVE</span><b>${WEAPONS.length} / 全解锁</b></div>
          <div class="gs-cat-filter">
            ${(Object.keys(CATEGORY_LABELS) as (WeaponCategory | 'ALL')[]).map((cat) => `<button class="gs-cat-btn ${this.catFilter === cat ? 'active' : ''}" data-cat="${cat}">${cat === 'ALL' ? '全部' : cat}</button>`).join('')}
          </div>
          <div class="gs-list-meta">当前显示：${CATEGORY_LABELS[this.catFilter]}</div>
          <div class="gs-weapon-list">${wListHtml}</div>
        </div>

        <div class="gs-center">
          <div class="gs-slots-bar">${slotsHtml}</div>
          <div id="gs-viewport">
            <div class="gs-viewport-overlay">
              <div class="gs-view-code">WEAPON MODEL // ${def.category}</div>
              <h3>${def.name}</h3>
              <div class="gs-view-class">${cls.name} · ${this.editingSlotType === 'primary' ? '主武器' : '副武器'}</div>
              <p>${def.caliber} ｜ ${def.tag} ｜ 涂装：${activeSkinName}</p>
              <p class="gs-view-desc">${def.desc}</p>
            </div>
            <div class="gs-viewport-badge"><span class="dot"></span>3D 实时装配预览</div>
            <div class="gs-viewport-hint">拖拽旋转 · 滚轮缩放 · 点击枪身配件直接切换改装槽位</div>
          </div>
          <div class="gs-skins-bar">
            <span class="bar-label">涂装</span>
            <div class="skin-swatches">${skinsHtml}</div>
            <span class="gs-active-skin">${activeSkinName}</span>
          </div>
          <div class="gs-templates">
            <span class="bar-label">流派模板</span>
            <div class="template-list">${templatesHtml}</div>
          </div>
        </div>

        <div class="gs-right">
          <div class="gs-right-top">
            <div class="gs-attach-head">
              <h4>${icon(SLOT_ICONS[this.selectedSlot], 15)}<span>${SLOT_LABELS[this.selectedSlot]}</span></h4>
              <span class="gs-attach-meta">${attOptions.length} 件可选 · 悬停预览对比</span>
            </div>
            <div class="gs-att-cards" id="gs-att-list">${attCardsHtml}</div>
          </div>
          <div class="gs-stats-panel">
            <div class="gs-stats-head">
              <b>7 维性能矩阵</b>
              <span id="stat-cmp-hint" class="cmp-hint ${isHovering ? 'active' : ''}">${isHovering ? '悬停预览 vs 当前配装' : '当前配装基准'}</span>
            </div>
            ${barsHtml}
            <div class="hardcore-grid">
              <div class="hc-item"><span>射速 RPM</span><b id="hc-rpm">${cmpStats.rpm}</b></div>
              <div class="hc-item"><span>弹匣 / 备弹</span><b id="hc-mag">${cmpStats.magSize} / ${cmpStats.reserveAmmo}</b></div>
              <div class="hc-item"><span>换弹时间</span><b id="hc-reload">${cmpStats.reloadTime}s</b></div>
              <div class="hc-item"><span>开镜耗时</span><b id="hc-ads">${cmpStats.adsTime}ms</b></div>
              <div class="hc-item"><span>近/远伤害</span><b id="hc-dmg">${cmpStats.damageNear} / ${cmpStats.damageFar}</b></div>
              <div class="hc-item"><span>爆头倍率</span><b id="hc-hs">×${cmpStats.headshotMult}</b></div>
              <div class="hc-item"><span>有效射程</span><b id="hc-range">${cmpStats.rangeNear}~${cmpStats.rangeFar}m</b></div>
              <div class="hc-item"><span>枪声暴露</span><b id="hc-noise" class="${cmpStats.suppressed ? 'suppressed' : ''}">${cmpStats.noiseRadius}m</b></div>
            </div>
            <div class="gs-ttk-label">理论 TTK <span>对 100 HP 目标 · 毫秒 / 命中弹数</span></div>
            <table class="ttk-table">
              <thead><tr>${ttkHead}</tr></thead>
              <tbody><tr id="ttk-row">${ttkCells}</tr></tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    this.bindDOMEvents();
    // Re-bind viewport pointer events because innerHTML replaced #gs-viewport
    this.bindPointerEventsFresh();
  }

  private bindPointerEventsFresh(): void {
    const vp = this.root.querySelector('#gs-viewport') as HTMLElement | null;
    if (!vp) return;
    vp.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.dragMoved = 0;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      vp.setPointerCapture(e.pointerId);
    });
    vp.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.dragMoved += Math.abs(dx) + Math.abs(dy);
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.rotY += dx * 0.009;
      this.rotX = Math.max(-0.65, Math.min(0.65, this.rotX + dy * 0.006));
    });
    vp.addEventListener('pointerup', (e) => {
      if (this.dragging && this.dragMoved < 6) this.pickGunPart(e, vp);
      this.dragging = false;
    });
    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.camDist = Math.max(0.65, Math.min(2.6, this.camDist + e.deltaY * 0.0008));
    }, { passive: false });
  }

  private renderPreservingScroll(): void {
    const attList = this.root.querySelector('#gs-att-list') as HTMLElement | null;
    const wList = this.root.querySelector('.gs-weapon-list') as HTMLElement | null;
    const stPanel = this.root.querySelector('.gs-stats-panel') as HTMLElement | null;
    const s1 = attList?.scrollTop ?? 0, s2 = wList?.scrollTop ?? 0, s3 = stPanel?.scrollTop ?? 0;
    this.renderDOM();
    const n1 = this.root.querySelector('#gs-att-list') as HTMLElement | null;
    const n2 = this.root.querySelector('.gs-weapon-list') as HTMLElement | null;
    const n3 = this.root.querySelector('.gs-stats-panel') as HTMLElement | null;
    if (n1) n1.scrollTop = s1;
    if (n2) n2.scrollTop = s2;
    if (n3) n3.scrollTop = s3;
  }

  private syncPopBars(): void {
    const sync = (barId: string, btnId: string, open: boolean) => {
      this.root.querySelector(barId)?.classList.toggle('hidden', !open);
      const btn = this.root.querySelector(btnId);
      btn?.classList.toggle('active', open);
      btn?.setAttribute('aria-expanded', `${open}`);
    };
    sync('#gs-code-bar', '#gs-toggle-code', this.codeBarOpen);
    sync('#gs-preset-bar', '#gs-toggle-presets', this.presetBarOpen);
  }

  private bindDOMEvents(): void {
    const q = (sel: string) => this.root.querySelector(sel) as HTMLElement | null;
    q('#gs-back')?.addEventListener('click', () => {
      audio.playFootstep('concrete');
      this.close();
    });
    q('#gs-gorange')?.addEventListener('click', () => {
      if (this.returnTo === 'range') {
        this.close();
      } else {
        this.isOpen = false;
        this.root.classList.add('hidden');
        this.onGoRange?.();
      }
    });
    q('#gs-autorotate')?.addEventListener('click', () => {
      this.autoRotate = !this.autoRotate;
      q('#gs-autorotate')!.classList.toggle('active', this.autoRotate);
    });
    q('#gs-toggle-code')?.addEventListener('click', () => {
      this.codeBarOpen = !this.codeBarOpen;
      if (this.codeBarOpen) this.presetBarOpen = false;
      this.syncPopBars();
    });
    q('#gs-toggle-presets')?.addEventListener('click', () => {
      this.presetBarOpen = !this.presetBarOpen;
      if (this.presetBarOpen) this.codeBarOpen = false;
      this.syncPopBars();
    });

    this.root.querySelectorAll('.gs-cls-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.editingClass = (btn as HTMLElement).dataset.cls as ClassId;
        // Choose primary or secondary sensibly
        this.build = this.cloneBuild(this.loadouts[this.editingClass][this.editingSlotType]);
        if (!classAllowsWeapon(this.editingClass, this.build.weaponId, this.editingSlotType === 'secondary')) {
          this.editingSlotType = 'primary';
          this.build = this.cloneBuild(this.loadouts[this.editingClass].primary);
        }
        this.build = sanitizeBuild(this.build, this.editingClass);
        this.hoverBuild = null;
        this.persistBuild();
        this.renderDOM();
      });
    });

    this.root.querySelectorAll('.gs-slt-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.editingSlotType = (btn as HTMLElement).dataset.slt as 'primary' | 'secondary';
        this.build = this.cloneBuild(this.loadouts[this.editingClass][this.editingSlotType]);
        this.build = sanitizeBuild(this.build, this.editingClass);
        this.hoverBuild = null;
        this.renderDOM();
      });
    });

    this.root.querySelectorAll('.gs-cat-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.catFilter = (btn as HTMLElement).dataset.cat as WeaponCategory | 'ALL';
        this.renderDOM();
      });
    });

    this.root.querySelectorAll('.gs-wcard').forEach((card) => {
      card.addEventListener('click', () => {
        const wid = (card as HTMLElement).dataset.wid!;
        this.selectWeapon(wid);
      });
    });

    this.root.querySelectorAll('.gs-slot-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        this.selectedSlot = (chip as HTMLElement).dataset.slot as SlotId;
        this.hoverBuild = null;
        this.renderDOM();
      });
    });

    this.root.querySelectorAll('.gs-acard').forEach((card) => {
      const aid = (card as HTMLElement).dataset.aid!;
      card.addEventListener('mouseenter', () => {
        const next = this.cloneBuild(this.build);
        next.attachments[this.selectedSlot] = aid;
        this.hoverBuild = next;
        this.updateStatsPanelOnly();
      });
      card.addEventListener('mouseleave', () => {
        this.hoverBuild = null;
        this.updateStatsPanelOnly();
      });
      card.addEventListener('click', () => {
        this.build.attachments[this.selectedSlot] = aid;
        this.build = sanitizeBuild(this.build, this.editingClass);
        this.hoverBuild = null;
        this.persistBuild();
        audio.playFootstep('metal');
        this.renderPreservingScroll();
      });
    });

    this.root.querySelectorAll('.skin-swatch').forEach((sw) => {
      sw.addEventListener('click', () => {
        this.build.skin = (sw as HTMLElement).dataset.skin!;
        this.persistBuild();
        this.renderDOM();
      });
    });

    this.root.querySelectorAll('[data-tpl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = (btn as HTMLElement).dataset.tpl!;
        this.build = applyTemplate(this.build, tid, this.editingClass);
        this.persistBuild();
        audio.playHitmarker(false, false);
        this.renderDOM();
        this.onToast?.('已套用改装流派模板（可继续微调）', 'good');
      });
    });

    // Code import/export
    q('#gs-copy-code')?.addEventListener('click', async () => {
      const inp = q('#gs-code-out') as HTMLInputElement;
      try {
        await navigator.clipboard.writeText(inp.value);
        this.onToast?.('改枪码已复制到剪贴板！', 'good');
      } catch {
        inp.select();
        this.onToast?.('已选中改枪码，请按 Ctrl+C 复制', 'info');
      }
    });
    q('#gs-import-code')?.addEventListener('click', () => {
      const inp = q('#gs-code-in') as HTMLInputElement;
      const res = decodeBuildCode(inp.value, this.editingClass);
      if (!res.ok || !res.build) {
        this.onToast?.(res.error ?? '改枪码导入失败', 'warn');
        return;
      }
      const nextWeapon = res.build.weaponId;
      // Auto switch primary/secondary or class to accommodate imported gun
      if (classAllowsWeapon(this.editingClass, nextWeapon, this.editingSlotType === 'secondary')) {
        // fits current slot type
      } else if (classAllowsWeapon(this.editingClass, nextWeapon, false)) {
        this.editingSlotType = 'primary';
      } else if (getWeaponDef(nextWeapon).category === 'HG') {
        this.editingSlotType = 'secondary';
      } else {
        // Find a class that supports it
        const found = CLASS_LIST.find((c) => classAllowsWeapon(c.id, nextWeapon, false));
        if (found) {
          this.editingClass = found.id;
          this.editingSlotType = 'primary';
        }
      }
      res.build = sanitizeBuild(res.build, this.editingClass);
      this.build = res.build;
      this.persistBuild();
      this.codeBarOpen = true;
      this.presetBarOpen = false;
      this.renderDOM();
      this.onToast?.(`改枪码导入成功！已复刻 ${getWeaponDef(nextWeapon).name} 改装`, 'good');
    });

    // Presets save/load/delete
    q('#gs-save-preset')?.addEventListener('click', () => {
      const nameInp = q('#gs-preset-name') as HTMLInputElement;
      const res = saveCustomPreset(this.build.weaponId, nameInp.value, this.build);
      this.onToast?.(res.msg, res.ok ? 'good' : 'warn');
      if (res.ok) {
        this.presetBarOpen = true;
        this.codeBarOpen = false;
        this.renderDOM();
      }
    });
    this.root.querySelectorAll('[data-preset-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number((btn as HTMLElement).dataset.presetIdx);
        const list = getCustomPresets(this.build.weaponId);
        if (list[idx]) {
          try {
            const nextBuild = sanitizeBuild(list[idx].build, this.editingClass);
            if (!classAllowsWeapon(this.editingClass, nextBuild.weaponId, this.editingSlotType === 'secondary')) {
              this.onToast?.('该方案枪械不适用于当前兵种/武器栏位', 'warn');
              return;
            }
            this.build = nextBuild;
            this.persistBuild();
            this.presetBarOpen = true;
            this.codeBarOpen = false;
            this.renderDOM();
            this.onToast?.(`已读取方案「${list[idx].name}」`, 'good');
          } catch {
            this.onToast?.('方案数据已损坏或枪械不存在，无法读取', 'warn');
          }
        }
      });
    });
    this.root.querySelectorAll('[data-del-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number((btn as HTMLElement).dataset.delPreset);
        deleteCustomPreset(this.build.weaponId, idx);
        this.presetBarOpen = true;
        this.codeBarOpen = false;
        this.renderDOM();
      });
    });
  }

  private updateStatsPanelOnly(): void {
    const baseStats = computeStats(this.build, this.editingClass);
    const cmpStats = this.hoverBuild ? computeStats(this.hoverBuild, this.editingClass) : baseStats;
    const keys: (keyof ComputedStats['bars'])[] = ['damage', 'range', 'recoil', 'handling', 'hipfire', 'capacity', 'stealth'];
    for (const key of keys) {
      const baseV = baseStats.bars[key];
      const newV = cmpStats.bars[key];
      const diff = newV - baseV;
      const seg = this.root.querySelector(`[data-seg="${key}"]`) as HTMLElement | null;
      if (seg) {
        seg.style.left = `${Math.min(baseV, newV)}%`;
        seg.style.width = `${diff === 0 ? 0 : Math.max(0.5, Math.abs(newV - baseV))}%`;
        seg.style.background = diff > 0 ? '#63d7a3' : diff < 0 ? '#ff6b57' : 'transparent';
      }
      const valEl = this.root.querySelector(`[data-barval="${key}"]`) as HTMLElement | null;
      if (valEl) {
        valEl.textContent = `${newV}`;
        valEl.className = `stat-val ${diff > 0 ? 'up' : diff < 0 ? 'down' : ''}`;
      }
    }
    const setText = (id: string, txt: string) => { const el = this.root.querySelector(id) as HTMLElement | null; if (el) el.textContent = txt; };
    setText('#hc-rpm', `${cmpStats.rpm}`);
    setText('#hc-mag', `${cmpStats.magSize} / ${cmpStats.reserveAmmo}`);
    setText('#hc-reload', `${cmpStats.reloadTime}s`);
    setText('#hc-ads', `${cmpStats.adsTime}ms`);
    setText('#hc-dmg', `${cmpStats.damageNear} / ${cmpStats.damageFar}`);
    setText('#hc-hs', `×${cmpStats.headshotMult}`);
    setText('#hc-range', `${cmpStats.rangeNear}~${cmpStats.rangeFar}m`);
    setText('#hc-noise', `${cmpStats.noiseRadius}m`);
    const noise = this.root.querySelector('#hc-noise') as HTMLElement | null;
    if (noise) noise.classList.toggle('suppressed', cmpStats.suppressed);
    const hint = this.root.querySelector('#stat-cmp-hint') as HTMLElement | null;
    if (hint) {
      hint.textContent = this.hoverBuild ? '预览悬停配件 vs 当前配装' : '当前配装属性';
      hint.classList.toggle('active', !!this.hoverBuild);
    }
    const ttkRow = this.root.querySelector('#ttk-row') as HTMLElement | null;
    if (ttkRow) {
      ttkRow.innerHTML = cmpStats.ttkMs.map((t) => `<td><b>${t.ms}ms</b><span>(${t.shots}枪)</span></td>`).join('');
    }
  }

  private selectWeapon(wid: string): void {
    const def = getWeaponDef(wid);
    // Decide primary vs secondary
    if (def.category === 'HG') {
      if (this.editingSlotType === 'primary' && !classAllowsWeapon(this.editingClass, wid, false)) {
        this.editingSlotType = 'secondary';
      } else if (this.editingSlotType === 'primary' && classAllowsWeapon(this.editingClass, wid, false)) {
        // Recon can equip HG as primary — keep current selection
      } else if (this.editingSlotType === 'secondary') {
        // stay secondary
      }
    } else {
      if (!classAllowsWeapon(this.editingClass, wid, false)) {
        // Find compatible class for this weapon category
        const compatible = CLASS_LIST.find((c) => c.allowedPrimary.includes(def.category));
        if (compatible) {
          this.editingClass = compatible.id;
          this.onToast?.(`该枪型需要「${compatible.name}」兵种使用，已自动切换兵种`, 'info');
        }
      }
      this.editingSlotType = 'primary';
    }

    // Preserve skin & similar attachments where allowed for better UX
    const nextBuild = createDefaultBuild(wid, this.build.skin);
    nextBuild.skin = this.build.skin;
    // Carry over some common attachments if allowed
    const carrySlots: SlotId[] = ['muzzle', 'optic', 'grip', 'stock', 'tactical'];
    for (const s of carrySlots) {
      const cand = this.build.attachments[s];
      const opts = getAttachmentsForSlot(s, def, this.editingClass);
      if (opts.some((o) => o.id === cand)) nextBuild.attachments[s] = cand;
    }
    this.build = sanitizeBuild(nextBuild, this.editingClass);
    this.hoverBuild = null;
    this.persistBuild();
    this.renderDOM();
  }
}

function isAttachmentWeaponAllowedForClass(weaponId: string, classId: ClassId): boolean {
  return classAllowsWeapon(classId, weaponId, false) || classAllowsWeapon(classId, weaponId, true);
}
