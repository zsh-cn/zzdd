import * as THREE from 'three';
import type { WeaponBuild } from '../combat/types';
import { computeStats } from '../combat/gunsmith/pipeline';
import { getSkinTexture } from '../world/textures';
import { SKIN_MAP } from '../combat/attachments';
import type { ComputedStats } from '../combat/types';

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitCyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
const unitCylLow = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);
const unitOpenCyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 24, 1, true);
const sharedUnitGeos = new Set<THREE.BufferGeometry>([unitBox, unitCyl, unitCylLow, unitOpenCyl]);

/** Disposes per-instance geometries and non-shared materials of a procedural gun model. */
export function disposeGunModel(root: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      if (o.geometry && !sharedUnitGeos.has(o.geometry) && !geos.has(o.geometry)) {
        geos.add(o.geometry);
        o.geometry.dispose();
      }
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of ms) {
        if (m && !m.userData.shared && !mats.has(m)) { mats.add(m); m.dispose(); }
      }
    }
  });
}

// Shared geometry helpers: local forward is -Z, up is +Y, right is +X
function box(parent: THREE.Object3D, w: number, h: number, l: number, x: number, y: number, z: number, mat: THREE.Material, slot?: string): THREE.Mesh {
  const m = new THREE.Mesh(unitBox, mat);
  m.scale.set(w, h, l);
  m.position.set(x, y, z);
  if (slot) m.userData.slot = slot;
  parent.add(m);
  return m;
}

function cylZ(parent: THREE.Object3D, r: number, len: number, x: number, y: number, z: number, mat: THREE.Material, slot?: string, low = false): THREE.Mesh {
  const m = new THREE.Mesh(low ? unitCylLow : unitCyl, mat);
  m.rotation.x = Math.PI / 2;
  m.scale.set(r * 2, len, r * 2);
  m.position.set(x, y, z);
  if (slot) m.userData.slot = slot;
  parent.add(m);
  return m;
}

/** Open-ended cylinder along Z (no end caps, so optics are genuinely hollow along the sightline). */
function openCylZ(parent: THREE.Object3D, r: number, len: number, x: number, y: number, z: number, mat: THREE.Material, slot?: string): THREE.Mesh {
  const m = new THREE.Mesh(unitOpenCyl, mat);
  m.rotation.x = Math.PI / 2;
  m.scale.set(r * 2, len, r * 2);
  m.position.set(x, y, z);
  if (slot) m.userData.slot = slot;
  parent.add(m);
  return m;
}

/**
 * Builds a real hollow optical tube: outer wall + inner matte wall + front/rear bezel rings.
 * Zero caps or opaque discs sit on the optical axis.
 */
function hollowTubeZ(parent: THREE.Object3D, rInner: number, rOuter: number, len: number, x: number, y: number, z: number, outerMat: THREE.Material, slot = 'optic'): void {
  openCylZ(parent, rOuter, len, x, y, z, outerMat, slot);
  const inner = openCylZ(parent, rInner, len, x, y, z, innerWallMat, slot);
  inner.userData.isInnerTube = true;
  const midR = (rInner + rOuter) * 0.5;
  const tubeR = (rOuter - rInner) * 0.5;
  for (const dz of [-len * 0.5, len * 0.5]) {
    const rim = new THREE.Mesh(new THREE.TorusGeometry(midR, tubeR, 8, 28), scopeBlackMat);
    rim.position.set(x, y, z + dz);
    rim.userData.slot = slot;
    parent.add(rim);
  }
}

/** Hollow conical bell (objective / ocular flare) with inner wall and lip ring, open at both ends. */
function hollowBellZ(parent: THREE.Object3D, rSmall: number, rBig: number, len: number, x: number, y: number, z: number, smallAtRear: boolean): void {
  // Local +Y of CylinderGeometry maps to -Z after rotation.x = +PI/2? Rotation X by PI/2 maps local +Y -> +Z.
  // So CylinderGeometry(radiusTop, radiusBottom, ...) has radiusTop toward +Z (rear, toward eye).
  const rTop = smallAtRear ? rSmall : rBig;
  const rBot = smallAtRear ? rBig : rSmall;
  const geo = new THREE.CylinderGeometry(rTop, rBot, len, 24, 1, true);
  const outer = new THREE.Mesh(geo, scopeBlackMat);
  outer.rotation.x = Math.PI / 2;
  outer.position.set(x, y, z);
  outer.userData.slot = 'optic';
  parent.add(outer);
  const innerGeo = new THREE.CylinderGeometry(rTop - 0.002, rBot - 0.002, len, 24, 1, true);
  const inner = new THREE.Mesh(innerGeo, innerWallMat);
  inner.rotation.x = Math.PI / 2;
  inner.position.set(x, y, z);
  inner.userData.slot = 'optic';
  parent.add(inner);
  const lipR = (smallAtRear ? rBig : rSmall) - 0.001;
  const lip = new THREE.Mesh(new THREE.TorusGeometry(lipR, 0.0016, 8, 28), scopeBlackMat);
  lip.position.set(x, y, z - len * 0.5);
  lip.userData.slot = 'optic';
  parent.add(lip);
}

let lensTexCache: Record<string, THREE.CanvasTexture> = {};

function getReticleTexture(style: string): THREE.CanvasTexture {
  if (lensTexCache[style]) return lensTexCache[style];
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);
  ctx.strokeStyle = style === 'holo' ? '#ff4d2e' : '#ff2a1a';
  ctx.fillStyle = '#ff2a1a';
  if (style === 'holo') {
    ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.arc(64, 64, 36, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(64, 14); ctx.lineTo(64, 28); ctx.moveTo(64, 100); ctx.lineTo(64, 114);
    ctx.moveTo(14, 64); ctx.lineTo(28, 64); ctx.moveTo(100, 64); ctx.lineTo(114, 64); ctx.stroke();
    ctx.beginPath(); ctx.arc(64, 64, 2.2, 0, Math.PI * 2); ctx.fill();
  } else if (style === 'chevron') {
    ctx.lineWidth = 3.8;
    ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(46, 52); ctx.lineTo(64, 71); ctx.lineTo(82, 52); ctx.stroke();
    ctx.fillRect(62.8, 71, 2.6, 10);
  } else {
    ctx.beginPath(); ctx.arc(64, 64, 3.2, 0, Math.PI * 2); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  lensTexCache[style] = tex;
  return tex;
}

const lensGlassMat = new THREE.MeshBasicMaterial({ color: 0x8fd8c8, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false });
const scopeBlackMat = new THREE.MeshStandardMaterial({ color: 0x1b1e22, roughness: 0.45, metalness: 0.65 });
const innerWallMat = new THREE.MeshStandardMaterial({ color: 0x14171b, roughness: 0.88, metalness: 0.2, side: THREE.BackSide });
lensGlassMat.userData.shared = true;
scopeBlackMat.userData.shared = true;
innerWallMat.userData.shared = true;

export interface GunModelUserData {
  slot: string;
  muzzleLocal: THREE.Vector3;
  sightLocal: THREE.Vector3;
  ejectLocal: THREE.Vector3;
  magGroup: THREE.Group;
  boltHandle?: THREE.Mesh;
  pumpGroup?: THREE.Group;
  laserBeam?: THREE.Mesh;
  laserDot?: THREE.Mesh;
  torchLight?: THREE.SpotLight;
  scopeGlass?: THREE.Mesh;
}

/**
 * Builds a modular 3D weapon from a WeaponBuild.
 * Barrel points along -Z. Scale ~ 1 unit = 1 meter.
 */
export function buildGunModel(build: WeaponBuild, forViewmodel = true, classId?: Parameters<typeof computeStats>[1]): THREE.Group {
  const stats = computeStats(build, classId);
  const def = stats.def;
  const cat = def.category;
  const skin = SKIN_MAP.get(build.skin) ?? SKIN_MAP.get('tactical_black')!;

  const skinTex = getSkinTexture(skin);
  const bodyMat = new THREE.MeshStandardMaterial({
    map: skin.pattern === 'plain' ? null : skinTex,
    color: skin.pattern === 'plain' ? skin.baseColor : 0xffffff,
    roughness: 0.62,
    metalness: 0.32,
  });
  const metalMat = new THREE.MeshStandardMaterial({ color: skin.metalColor, roughness: 0.4, metalness: 0.75 });
  const darkPoly = new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 0.78, metalness: 0.2 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6e4528, roughness: 0.8, metalness: 0.05 });

  const root = new THREE.Group();
  root.name = `gun_${def.id}`;
  root.userData.build = build;

  const isPistol = cat === 'HG';
  const isSR = cat === 'SR';
  const isLMG = cat === 'LMG';
  const isAK = def.id.includes('AK') || def.id === 'SKS';
  const isWoodClassic = (def.id === 'AK47' || def.id === 'SVD' || def.id === 'Mosin') && build.attachments.stock === 'stk_std';
  const bodyPrimary = isWoodClassic ? woodMat : bodyMat;
  const gripPrimary = isWoodClassic ? woodMat : darkPoly;

  // ── Receiver dimensions ──
  const recW = isPistol ? 0.034 : isLMG ? 0.072 : cat === 'SG' ? 0.054 : 0.052;
  const recH = isPistol ? 0.042 : isLMG ? 0.095 : 0.075;
  const recLen = isPistol ? 0.19 : isLMG ? 0.42 : isSR ? 0.52 : cat === 'SMG' ? 0.3 : 0.36;
  const recCenterZ = isPistol ? -0.04 : -0.05;
  const barrelY = isPistol ? 0.026 : 0.036;

  box(root, recW, recH, recLen, 0, 0, recCenterZ, bodyPrimary, 'optic');
  // Upper receiver / dust cover
  if (!isPistol) {
    box(root, recW * 0.92, 0.02, recLen * 0.95, 0, recH * 0.5 + 0.005, recCenterZ, metalMat, 'optic');
    // Rail ridges
    for (let z = recCenterZ + recLen * 0.4; z > recCenterZ - recLen * 0.45; z -= 0.022) {
      box(root, 0.022, 0.008, 0.01, 0, recH * 0.5 + 0.018, z, darkPoly);
    }
    // Ejection port on right side
    box(root, 0.006, 0.024, 0.065, recW * 0.5 + 0.001, 0.012, recCenterZ - 0.05, scopeBlackMat);
  }

  // ── Pistol grip & trigger guard ──
  const gripLen = isPistol ? 0.105 : 0.105;
  const gripTilt = stats.gripStyle === 'ergo' ? -0.3 : -0.22;
  const grip = box(root, isPistol ? 0.03 : 0.032, gripLen, isPistol ? 0.044 : 0.038, 0, -recH * 0.5 - gripLen * 0.38, recCenterZ + recLen * 0.34, gripPrimary, 'grip');
  grip.rotation.x = gripTilt;
  if (stats.gripStyle === 'skeleton') {
    box(root, 0.036, 0.05, 0.045, 0, -recH * 0.5 - 0.025, recCenterZ + recLen * 0.34, bodyMat, 'grip');
  }
  if (!isPistol) {
    box(root, 0.014, 0.006, 0.075, 0, -recH * 0.5 - 0.065, recCenterZ + recLen * 0.2, darkPoly);
  }

  // ── Handguard & Barrel ──
  let barrelLen = isPistol ? 0.075 : cat === 'SMG' ? 0.19 : isLMG ? 0.5 : isSR ? 0.62 : 0.38;
  const barrelId = build.attachments.barrel;
  if (barrelId === 'bar_longheavy' || barrelId === 'bar_sniper') barrelLen *= 1.26;
  else if (barrelId === 'bar_short') barrelLen *= 0.8;
  else if (barrelId === 'bar_micro') barrelLen *= 0.64;
  else if (barrelId === 'bar_carbon') barrelLen *= 1.05;

  const frontZ = recCenterZ - recLen * 0.5; // front face of receiver
  const hgLen = isPistol ? 0 : barrelLen * (isSR ? 0.48 : 0.62);
  if (!isPistol) {
    const hgCenterZ = frontZ - hgLen * 0.5;
    box(root, recW * 0.98, recH * 0.78, hgLen, 0, barrelY * 0.35, hgCenterZ, isAK && isWoodClassic ? woodMat : bodyMat, 'barrel');
    // Vent slots on handguard
    for (let z = hgCenterZ + hgLen * 0.4; z > hgCenterZ - hgLen * 0.45; z -= 0.035) {
      box(root, recW + 0.003, 0.014, 0.014, 0, barrelY * 0.35, z, scopeBlackMat);
    }
    // Low-profile gas block flush with handguard top so it never enters iron/optic sightlines
    box(root, 0.018, 0.022, 0.028, 0, barrelY - 0.009, frontZ - hgLen + 0.018, metalMat);
  }

  const barrelStartZ = isPistol ? frontZ : frontZ - barrelLen * (isSR ? 0.42 : 0.55);
  const barrelEndZ = isPistol ? frontZ - barrelLen : barrelStartZ - barrelLen * 0.85;
  const brRadius = isSR ? 0.011 : isLMG ? 0.011 : 0.009;
  cylZ(root, brRadius, Math.abs(barrelStartZ - barrelEndZ), 0, barrelY, (barrelStartZ + barrelEndZ) / 2, metalMat, 'barrel');

  if (cat === 'SG' && def.id === 'M870') {
    // Pump tube + pump group
    cylZ(root, 0.01, barrelLen * 0.7, 0, barrelY - 0.022, (barrelStartZ + barrelEndZ) * 0.5 + 0.04, metalMat);
    const pump = new THREE.Group();
    box(pump, 0.048, 0.034, 0.13, 0, barrelY - 0.018, frontZ - 0.1, gripPrimary, 'underbarrel');
    root.add(pump);
    root.userData.pumpGroup = pump;
  }

  // ── Muzzle device ──
  const muzzleGroup = new THREE.Group();
  root.add(muzzleGroup);
  let tipZ = barrelEndZ - 0.01;
  switch (stats.muzzleStyle) {
    case 'suppressor':
    case 'suppressorLong':
    case 'suppressorShort': {
      const sLen = stats.muzzleStyle === 'suppressorLong' ? 0.24 : stats.muzzleStyle === 'suppressorShort' ? 0.11 : 0.18;
      cylZ(muzzleGroup, 0.021, sLen, 0, barrelY, barrelEndZ - sLen * 0.5 + 0.01, scopeBlackMat, 'muzzle');
      tipZ = barrelEndZ - sLen + 0.01;
      break;
    }
    case 'brake': {
      box(muzzleGroup, 0.038, 0.03, 0.062, 0, barrelY, barrelEndZ - 0.025, metalMat, 'muzzle');
      box(muzzleGroup, 0.042, 0.018, 0.008, 0, barrelY, barrelEndZ - 0.025, scopeBlackMat, 'muzzle');
      tipZ = barrelEndZ - 0.058;
      break;
    }
    case 'comp': {
      box(muzzleGroup, 0.032, 0.03, 0.05, 0, barrelY, barrelEndZ - 0.02, metalMat, 'muzzle');
      box(muzzleGroup, 0.026, 0.006, 0.04, 0, barrelY + 0.016, barrelEndZ - 0.02, scopeBlackMat, 'muzzle');
      tipZ = barrelEndZ - 0.046;
      break;
    }
    case 'flash': {
      cylZ(muzzleGroup, 0.014, 0.048, 0, barrelY, barrelEndZ - 0.018, metalMat, 'muzzle');
      tipZ = barrelEndZ - 0.044;
      break;
    }
    default: {
      if (!isPistol) cylZ(muzzleGroup, 0.012, 0.025, 0, barrelY, barrelEndZ - 0.008, metalMat, 'muzzle');
      break;
    }
  }

  // ── Magazine ──
  const magGroup = new THREE.Group();
  magGroup.position.set(0, -recH * 0.5, recCenterZ - recLen * 0.16);
  magGroup.userData.slot = 'magazine';
  root.add(magGroup);
  const ratio = Math.max(0.8, Math.min(2.1, stats.magSize / def.magSize));
  if (isPistol) {
    box(magGroup, 0.026, 0.012 + (ratio - 1) * 0.12, 0.038, 0, -0.006 - (ratio - 1) * 0.06, 0, metalMat, 'magazine');
  } else if (stats.magStyle === 'drum') {
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.062, 16), bodyMat);
    drum.rotation.z = Math.PI / 2;
    drum.position.set(0, -0.068, -0.01);
    drum.userData.slot = 'magazine';
    magGroup.add(drum);
    box(magGroup, 0.03, 0.04, 0.05, 0, -0.02, 0, bodyMat, 'magazine');
  } else if (stats.magStyle === 'box' || isLMG) {
    box(magGroup, 0.085, 0.095, 0.115, 0.02, -0.048, 0, bodyMat, 'magazine');
    box(magGroup, 0.03, 0.01, 0.1, 0.02, -0.096, 0, metalMat, 'magazine');
  } else {
    const mLen = 0.15 * ratio;
    const curved = stats.magStyle === 'curved';
    const m1 = box(magGroup, 0.026, mLen * 0.55, 0.056, 0, -mLen * 0.27, 0, bodyPrimary, 'magazine');
    m1.rotation.x = 0.12;
    const m2 = box(magGroup, 0.025, mLen * 0.55, 0.05, 0, -mLen * 0.74, curved ? 0.022 : 0.008, bodyPrimary, 'magazine');
    m2.rotation.x = curved ? 0.38 : 0.16;
  }

  // ── Stock ──
  if (!isPistol) {
    const rearZ = recCenterZ + recLen * 0.5;
    switch (stats.stockStyle) {
      case 'none':
        cylZ(root, 0.015, 0.12, 0, 0.005, rearZ + 0.06, metalMat, 'stock');
        break;
      case 'skeleton':
        box(root, 0.014, 0.022, 0.2, 0.022, 0.01, rearZ + 0.1, metalMat, 'stock');
        box(root, 0.014, 0.022, 0.2, -0.022, 0.01, rearZ + 0.1, metalMat, 'stock');
        box(root, 0.046, 0.12, 0.024, 0, -0.025, rearZ + 0.2, bodyMat, 'stock');
        break;
      case 'heavy':
        box(root, 0.058, 0.13, 0.22, 0, -0.03, rearZ + 0.11, bodyMat, 'stock');
        box(root, 0.06, 0.13, 0.024, 0, -0.03, rearZ + 0.22, darkPoly, 'stock');
        break;
      case 'sniper':
        box(root, 0.056, 0.12, 0.24, 0, -0.025, rearZ + 0.12, bodyMat, 'stock');
        box(root, 0.06, 0.03, 0.14, 0, 0.04, rearZ + 0.13, darkPoly, 'stock'); // cheek riser
        break;
      case 'light':
        box(root, 0.038, 0.095, 0.2, 0, -0.03, rearZ + 0.1, darkPoly, 'stock');
        break;
      default:
        box(root, 0.046, 0.105, 0.21, 0, -0.032, rearZ + 0.105, bodyPrimary, 'stock');
        box(root, 0.048, 0.108, 0.02, 0, -0.032, rearZ + 0.21, darkPoly, 'stock');
    }
  }

  // ── Underbarrel ──
  const ubZ = frontZ - barrelLen * 0.28;
  if (stats.glTube || (build.attachments.underbarrel === 'ub_gp25')) {
    cylZ(root, 0.022, 0.26, 0, barrelY - 0.048, ubZ - 0.02, darkPoly, 'underbarrel');
    cylZ(root, 0.018, 0.265, 0, barrelY - 0.048, ubZ - 0.02, metalMat, 'underbarrel');
  } else if (build.attachments.underbarrel === 'ub_vert' || build.attachments.underbarrel === 'ub_heavy' || build.attachments.underbarrel === 'ub_skeleton') {
    const thick = build.attachments.underbarrel === 'ub_heavy' ? 0.032 : 0.024;
    box(root, thick, 0.11, thick * 1.2, 0, barrelY - recH * 0.5 - 0.07, ubZ, darkPoly, 'underbarrel');
  } else if (build.attachments.underbarrel === 'ub_angled' || build.attachments.underbarrel === 'ub_canted') {
    const ag = box(root, 0.026, 0.085, 0.042, 0, barrelY - recH * 0.5 - 0.04, ubZ, darkPoly, 'underbarrel');
    ag.rotation.x = 0.55;
  } else if (build.attachments.underbarrel === 'ub_handstop') {
    box(root, 0.028, 0.045, 0.03, 0, barrelY - recH * 0.5 - 0.028, ubZ, darkPoly, 'underbarrel');
  }
  if (stats.bipod) {
    for (const side of [-1, 1]) {
      const leg = box(root, 0.008, 0.11, 0.01, side * 0.036, barrelY - recH * 0.5 - 0.04, ubZ - 0.04, metalMat, 'underbarrel');
      leg.rotation.z = side * 0.25;
      leg.rotation.x = 0.45;
    }
  }

  // ── Tactical attachments ──
  if (stats.laser || build.attachments.tactical !== 'tac_none') {
    const tacId = build.attachments.tactical;
    if (tacId !== 'tac_none') {
      const hasLaser = tacId.includes('peq') || tacId.includes('ir') || tacId.includes('laser');
      if (hasLaser) {
        box(root, 0.03, 0.028, 0.062, -(recW * 0.5 + 0.016), barrelY, ubZ + 0.04, darkPoly, 'tactical');
        const dotCol = stats.laser === 'green' ? 0x39ff6a : 0xff2a2a;
        const lensM = new THREE.MeshBasicMaterial({ color: dotCol });
        box(root, 0.008, 0.008, 0.004, -(recW * 0.5 + 0.016), barrelY, ubZ + 0.009, lensM);
      }
      if (stats.flashlight || tacId === 'tac_sidelight') {
        const lx = recW * 0.5 + 0.022;
        cylZ(root, 0.014, 0.095, lx, barrelY, ubZ, darkPoly, 'tactical');
        cylZ(root, 0.012, 0.004, lx, barrelY, ubZ - 0.048, new THREE.MeshBasicMaterial({ color: 0xfff4c2 }), 'tactical');
      }
    }
  }

  // ── Optics ──
  const railY = recH * 0.5 + 0.024;
  const opticZ = recCenterZ + recLen * 0.18;
  let sightLocal = new THREE.Vector3(0, barrelY + 0.028, -0.02);
  let adsEyeRelief = 0.15; // distance from viewmodel camera to sight plane when fully ADS
  const ironRearZ = recCenterZ + recLen * 0.42;
  const ironFrontZ = isPistol ? frontZ - barrelLen * 0.8 : frontZ - hgLen - 0.004;

  // Reticle-only plane at eyepiece: transparent background, zero square tint border; objective glass handles lens sheen.
  const makeLensPlane = (w: number, h: number, x: number, y: number, z: number, reticleStyle: string, parent: THREE.Object3D = root) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    const retMat = new THREE.MeshBasicMaterial({ map: getReticleTexture(reticleStyle), transparent: true, depthWrite: false, side: THREE.DoubleSide });
    const ret = new THREE.Mesh(new THREE.PlaneGeometry(w, h), retMat);
    ret.position.z = 0;
    ret.renderOrder = 10;
    ret.userData.isReticle = true;
    ret.userData.reticleStyle = reticleStyle;
    g.add(ret);
    parent.add(g);
    return g;
  };

  switch (stats.opticStyle) {
    case 'iron': {
      // Rear peep ring with wide clear inner diameter (~22.6mm) + thin front post whose tip sits just below sight line.
      const sightY = isPistol ? barrelY + 0.016 : railY + 0.03; // rifle rear aperture sits 30mm above rail top so rail teeth never block aperture
      const postBaseY = isPistol ? recH * 0.5 : barrelY + 0.006;
      const postTopY = sightY - 0.0006;
      const postH = postTopY - postBaseY;
      box(root, 0.003, postH, 0.006, 0, postBaseY + postH * 0.5, ironFrontZ, darkPoly);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0166, 0.0018, 8, 28), darkPoly);
      ring.position.set(0, sightY, ironRearZ);
      ring.userData.slot = 'optic';
      root.add(ring);
      // Rear sight base tucked below inner ring bottom (inner bottom = sightY - 0.0148)
      box(root, 0.013, 0.01, 0.015, 0, sightY - 0.0202, ironRearZ, darkPoly);
      sightLocal = new THREE.Vector3(0, sightY, ironRearZ);
      adsEyeRelief = 0.16;
      break;
    }
    case 'reddot': {
      const og = new THREE.Group();
      og.userData.slot = 'optic';
      // Mount base sits strictly below the clear window bottom (railY + 0.018)
      box(og, 0.042, 0.017, 0.056, 0, railY + 0.0085, opticZ, scopeBlackMat, 'optic');
      // Open reflex window: hw = 0.021, hh = 0.021 around yC = railY + 0.039 -> clear span y in [railY+0.018, railY+0.06]
      const yC = railY + 0.039;
      box(og, 0.005, 0.046, 0.01, -0.0235, yC, opticZ - 0.01, scopeBlackMat, 'optic');
      box(og, 0.005, 0.046, 0.01, 0.0235, yC, opticZ - 0.01, scopeBlackMat, 'optic');
      box(og, 0.052, 0.005, 0.01, 0, yC + 0.0235, opticZ - 0.01, scopeBlackMat, 'optic');
      // Front tiny hood rim on sides (no crossbar above center)
      box(og, 0.004, 0.03, 0.005, -0.024, yC - 0.004, opticZ + 0.014, darkPoly, 'optic');
      box(og, 0.004, 0.03, 0.005, 0.024, yC - 0.004, opticZ + 0.014, darkPoly, 'optic');
      const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.044, 0.044), lensGlassMat);
      lens.position.set(0, yC, opticZ - 0.008);
      lens.renderOrder = 8;
      lens.userData.isLensGlass = true;
      og.add(lens);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.00062, 8, 8), new THREE.MeshBasicMaterial({ color: 0xff3320, depthWrite: false }));
      dot.position.set(0, yC, opticZ - 0.007);
      dot.renderOrder = 10;
      dot.userData.isReticle = true;
      dot.userData.reticleStyle = 'reddot_sphere';
      og.add(dot);
      root.add(og);
      sightLocal = new THREE.Vector3(0, yC, opticZ);
      adsEyeRelief = 0.14;
      break;
    }
    case 'holo': {
      const og = new THREE.Group();
      og.userData.slot = 'optic';
      // Real see-through window bezel built from 4 bars — NO solid back plate.
      const yC = railY + 0.043;
      const hw = 0.025, hh = 0.021, bar = 0.006;
      box(og, 0.052, 0.017, 0.076, 0, railY + 0.0085, opticZ, scopeBlackMat, 'optic'); // base top = railY+0.017 < window bottom (railY+0.022)
      for (const bz of [opticZ - 0.025, opticZ + 0.025]) {
        box(og, bar, hh * 2 + bar * 2, bar, -(hw + bar * 0.5), yC, bz, darkPoly, 'optic');
        box(og, bar, hh * 2 + bar * 2, bar, hw + bar * 0.5, yC, bz, darkPoly, 'optic');
        box(og, hw * 2 + bar * 2, bar, bar, 0, yC + hh + bar * 0.5, bz, darkPoly, 'optic');
        box(og, hw * 2 + bar * 2, bar, bar, 0, yC - hh - bar * 0.5, bz, darkPoly, 'optic');
      }
      // Hood side & top bridges connecting front/rear bezels (all outside clear window)
      box(og, bar, bar, 0.05, -(hw + bar * 0.5), yC + hh + bar * 0.5, opticZ, darkPoly, 'optic');
      box(og, bar, bar, 0.05, hw + bar * 0.5, yC + hh + bar * 0.5, opticZ, darkPoly, 'optic');
      box(og, bar, bar, 0.05, -(hw + bar * 0.5), yC - hh - bar * 0.5, opticZ, darkPoly, 'optic');
      box(og, bar, bar, 0.05, hw + bar * 0.5, yC - hh - bar * 0.5, opticZ, darkPoly, 'optic');
      box(og, 0.018, 0.003, 0.05, 0, yC + hh + bar + 0.0015, opticZ, darkPoly, 'optic');
      makeLensPlane(0.05, 0.042, 0, yC, opticZ + 0.024, 'holo', og);
      root.add(og);
      sightLocal = new THREE.Vector3(0, yC, opticZ + 0.028);
      adsEyeRelief = 0.14;
      break;
    }
    case 'reflex':
    case 'acog': {
      const og = new THREE.Group();
      og.userData.slot = 'optic';
      const isRef = stats.opticStyle === 'reflex';
      const len = isRef ? 0.07 : 0.105;
      const rInner = isRef ? 0.021 : 0.026;
      const rOuter = isRef ? 0.0245 : 0.03;
      const yC = isRef ? railY + 0.042 : railY + 0.048;
      const zC = isRef ? opticZ - 0.005 : opticZ - 0.01;
      box(og, 0.036, 0.014, len * 0.82, 0, railY + 0.007, zC, scopeBlackMat, 'optic'); // mount top = railY+0.014 < inner bottom
      hollowTubeZ(og, rInner, rOuter, len, 0, yC, zC, isRef ? darkPoly : bodyMat, 'optic');
      if (!isRef) {
        // Fiber optic strip on top of housing (above tube outer wall)
        box(og, 0.01, 0.005, len * 0.68, 0, yC + rOuter + 0.0025, zC, new THREE.MeshBasicMaterial({ color: 0xff8c2a }), 'optic');
      }
      // Clear objective sheen (transparent, NOT opaque teal metal) + reticle at eyepiece inside hollow tube
      const objGlass = new THREE.Mesh(new THREE.CircleGeometry(rInner * 0.96, 20), lensGlassMat);
      objGlass.position.set(0, yC, zC - len * 0.5 + 0.001);
      objGlass.renderOrder = 7;
      objGlass.userData.isLensGlass = true;
      og.add(objGlass);
      const retPlaneW = isRef ? 0.036 : 0.04;
      makeLensPlane(retPlaneW, retPlaneW, 0, yC, zC + len * 0.5 - 0.004, isRef ? 'dot' : 'chevron', og);
      root.add(og);
      sightLocal = new THREE.Vector3(0, yC, zC + len * 0.5 + 0.006);
      adsEyeRelief = isRef ? 0.135 : 0.105;
      break;
    }
    case 'scope':
    case 'scope8': {
      const og = new THREE.Group();
      og.userData.slot = 'optic';
      const len = stats.opticStyle === 'scope8' ? 0.3 : 0.23;
      const rInner = 0.022, rOuter = 0.025;
      const yC = railY + 0.043;
      const zC = opticZ - 0.01;
      // Mount rings below the tube channel
      for (const dz of [-0.055, 0.055]) {
        box(og, 0.028, 0.024, 0.018, 0, yC - rOuter - 0.008, zC + dz, scopeBlackMat, 'optic');
      }
      hollowTubeZ(og, rInner, rOuter, len, 0, yC, zC, scopeBlackMat, 'optic');
      // Hollow objective & ocular bells (no solid caps!)
      hollowBellZ(og, rOuter, 0.035, 0.065, 0, yC, zC - len * 0.5 - 0.03, true);
      hollowBellZ(og, 0.024, 0.029, 0.042, 0, yC, zC + len * 0.5 + 0.02, false);
      // Windage/elevation turrets strictly above tube outer wall (never intrude into optical channel)
      cylZ(og, 0.012, 0.022, 0, yC + rOuter + 0.01, zC, scopeBlackMat);
      box(og, 0.062, 0.01, 0.011, 0, yC + rOuter + 0.004, zC, scopeBlackMat);
      const glass = new THREE.Mesh(new THREE.CircleGeometry(0.033, 20), lensGlassMat);
      glass.position.set(0, yC, zC - len * 0.5 - 0.061);
      glass.renderOrder = 8;
      glass.userData.isLensGlass = true;
      og.add(glass);
      root.userData.scopeGlass = glass;
      root.add(og);
      sightLocal = new THREE.Vector3(0, yC, zC + len * 0.5 + 0.048);
      adsEyeRelief = 0.13;
      break;
    }
  }
  root.userData.adsEyeRelief = adsEyeRelief;
  root.userData.opticStyle = stats.opticStyle;

  // Bolt handle (animated on SR bolt-action)
  if (!isPistol) {
    const bolt = box(root, 0.036, 0.008, 0.01, recW * 0.5 + 0.016, 0.012, recCenterZ + 0.03, metalMat);
    bolt.userData.slot = undefined;
    root.userData.boltHandle = bolt;
  }

  // Viewmodel-only helpers: laser beam line + tactical flashlight
  if (forViewmodel) {
    if (stats.laser) {
      const col = stats.laser === 'green' ? 0x39ff6a : 0xff2222;
      const beamGeo = new THREE.CylinderGeometry(0.0006, 0.0006, 1, 4);
      beamGeo.translate(0, 0.5, 0);
      beamGeo.rotateX(-Math.PI / 2);
      const beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.28, depthWrite: false }));
      beam.position.set(-(recW * 0.5 + 0.016), barrelY, barrelEndZ);
      beam.scale.z = 25;
      beam.visible = false;
      root.add(beam);
      root.userData.laserBeam = beam;

      const dot = new THREE.Mesh(new THREE.CircleGeometry(0.03, 10), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.7, depthWrite: false }));
      dot.visible = false;
      root.userData.laserDot = dot;
    }
    if (stats.flashlight) {
      const light = new THREE.SpotLight(0xfff2d6, 18, 42, Math.PI / 7, 0.45, 1.4);
      light.position.set(recW * 0.5 + 0.022, barrelY, ubZ - 0.06);
      const target = new THREE.Object3D();
      target.position.set(recW * 0.5 + 0.022, barrelY, -10);
      root.add(target);
      light.target = target;
      light.visible = true;
      root.add(light);
      root.userData.torchLight = light;
    }
  }

  // Orient pistol lower so bore sits naturally
  const ud: GunModelUserData = {
    slot: 'optic',
    muzzleLocal: new THREE.Vector3(0, barrelY, tipZ - 0.01),
    sightLocal,
    ejectLocal: new THREE.Vector3(recW * 0.5 + 0.02, 0.015, recCenterZ - 0.04),
    magGroup,
    boltHandle: root.userData.boltHandle,
    pumpGroup: root.userData.pumpGroup,
    laserBeam: root.userData.laserBeam,
    torchLight: root.userData.torchLight,
  };
  Object.assign(root.userData, ud);
  return root;
}

export function computeGunStats(build: WeaponBuild, classId?: Parameters<typeof computeStats>[1]): ComputedStats {
  return computeStats(build, classId);
}
