import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CollisionWorld } from './collision';
import type { BoxCollider, ColliderMaterial } from './collision';
import { WaypointGraph } from './waypoint';
import { fbm2D, RNG, lerp, clamp } from '../core/math';
import { getSurfaceTexture, getBoxMaterial, getClockTexture, makePointLetterTexture } from './textures';
import type { MapId } from '../config/balance';

export interface PointDef {
  id: string; // 'A', 'B'... or 'A1','A2'
  label: string;
  name: string;
  x: number;
  z: number;
  radius: number;
  sector: number; // 0..3 for breakthrough, -1 for conquest
}

export interface SectorDef {
  index: number;
  name: string; // A, B, C, D
  label: string;
  pointIndices: number[]; // indices into breakthroughPoints
  attackerSpawn: { x: number; z: number };
  defenderSpawn: { x: number; z: number };
}

export interface VehiclePad {
  team: 0 | 1;
  type: 'mbt' | 'ifv' | 'aa' | 'heli' | 'aa_gun';
  x: number;
  z: number;
  yaw: number;
  aiPatrol?: boolean;
}

export interface MapFeature2D {
  kind: 'rect' | 'circle';
  x: number; z: number;
  w?: number; d?: number;
  r?: number;
  rot?: number;
  color: string;
}

export interface PointFlagVisual {
  pointRef: PointDef;
  group: THREE.Group;
  cloth: THREE.Mesh;
  sprite: THREE.Sprite;
  ring: THREE.Mesh;
  lastOwnerKey: string;
  flagMat: THREE.MeshStandardMaterial;
}

export interface RangeTargetSpot {
  x: number; z: number;
  kind: 'paper' | 'moving' | 'dummy' | 'barrel' | 'penetration';
  moveRange?: number;
  moveSpeed?: number;
  label?: string;
}

export interface WorldMapData {
  id: MapId | 'range';
  name: string;
  theme: 'city' | 'desert' | 'snow' | 'range';
  weatherKey: string;
  group: THREE.Group;
  collision: CollisionWorld;
  waypoints: WaypointGraph;
  heightAt: (x: number, z: number) => number;
  size: number; // 700
  bases: [{ x: number; z: number; name: string }, { x: number; z: number; name: string }];
  breakthroughPoints: PointDef[];
  sectors: SectorDef[];
  conquestPoints: PointDef[];
  tdmBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  vehiclePads: VehiclePad[];
  aaSpots: { x: number; z: number }[];
  supplySpots: { x: number; z: number }[];
  smokeColumns: { x: number; y: number; z: number }[];
  /** Interior ground->2nd-floor stairways for traversal verification and navigation helpers. */
  stairways: { x: number; zBottom: number; zTop: number; yGround: number; yTop: number }[];
  features2D: MapFeature2D[];
  flags: PointFlagVisual[];
  rangeTargets: RangeTargetSpot[];
  ownedGeometries: THREE.BufferGeometry[];
  ownedMaterials: THREE.Material[];
  dispose: () => void;
}

// ── Geometry batching helpers ────────────────────────────────────────────────

function scaleBoxUVs(geo: THREE.BoxGeometry, w: number, h: number, d: number): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  // BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z (4 vertices each)
  const dims: [number, number][] = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let face = 0; face < 6; face++) {
    const [du, dv] = dims[face];
    for (let k = 0; k < 4; k++) {
      const idx = face * 4 + k;
      uv.setXY(idx, uv.getX(idx) * (du / 4), uv.getY(idx) * (dv / 4));
    }
  }
  return geo;
}

const MAT_KEYS: Record<string, { surface: string; color: number; roughness: number }> = {
  concrete: { surface: 'concrete', color: 0xffffff, roughness: 0.92 },
  concreteDark: { surface: 'concreteDark', color: 0xffffff, roughness: 0.95 },
  brick: { surface: 'brick', color: 0xffffff, roughness: 0.9 },
  brickTan: { surface: 'brick', color: 0xd9c39a, roughness: 0.9 },
  metal: { surface: 'metal', color: 0xd8dde2, roughness: 0.6 },
  metalDark: { surface: 'metalDark', color: 0xffffff, roughness: 0.7 },
  rust: { surface: 'metal', color: 0xb06942, roughness: 0.8 },
  tankWhite: { surface: 'metal', color: 0xe6e2d5, roughness: 0.55 },
  tankGreen: { surface: 'metal', color: 0x6c7b63, roughness: 0.6 },
  craneYellow: { surface: 'metal', color: 0xe0a72e, roughness: 0.6 },
  wood: { surface: 'wood', color: 0xffffff, roughness: 0.88 },
  sandbag: { surface: 'sandbag', color: 0xffffff, roughness: 1 },
  rubble: { surface: 'concreteDark', color: 0x8c857a, roughness: 1 },
  asphalt: { surface: 'concreteDark', color: 0x4a4c4e, roughness: 0.95 },
  foliage: { surface: 'concrete', color: 0x4c6240, roughness: 1 },
  snowRoof: { surface: 'concrete', color: 0xdce6ef, roughness: 0.9 },
};

interface PointFlagRuntime {
  flag: PointFlagVisual;
}

export function createFlagVisual(point: PointDef, groundY: number, parent: THREE.Group, ownedGeos: THREE.BufferGeometry[], ownedMats: THREE.Material[]): PointFlagVisual {
  const group = new THREE.Group();
  group.position.set(point.x, groundY, point.z);

  // Flagpole slightly offset so center of capture zone is clear for vehicles
  const poleOffX = 4.5;
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 11.5, 8);
  poleGeo.translate(poleOffX, 5.75, 0);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xb8bfc6, metalness: 0.7, roughness: 0.4 });
  const pole = new THREE.Mesh(poleGeo, poleMat);
  pole.castShadow = true;
  group.add(pole);
  ownedGeos.push(poleGeo);
  ownedMats.push(poleMat);

  const flagGeo = new THREE.PlaneGeometry(3.4, 1.9, 4, 2);
  flagGeo.translate(poleOffX + 1.7, 9.9, 0);
  const flagMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, side: THREE.DoubleSide, roughness: 0.8 });
  const cloth = new THREE.Mesh(flagGeo, flagMat);
  group.add(cloth);
  ownedGeos.push(flagGeo);
  ownedMats.push(flagMat);

  const spriteMat = new THREE.SpriteMaterial({ map: makePointLetterTexture(point.label, '#9aa0a6'), transparent: true, depthTest: true });
  const sprite = new THREE.Sprite(spriteMat);
  sprite.position.set(0, 15, 0);
  sprite.scale.set(9, 9, 1);
  group.add(sprite);
  ownedMats.push(spriteMat);

  const ringGeo = new THREE.RingGeometry(point.radius - 0.45, point.radius, 64);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x9aa0a6, transparent: true, opacity: 0.32, depthWrite: false });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.y = 0.12;
  group.add(ring);
  ownedGeos.push(ringGeo);
  ownedMats.push(ringMat);

  parent.add(group);
  return { pointRef: point, group, cloth, sprite, ring, lastOwnerKey: '', flagMat };
}

export function updateFlagVisual(fv: PointFlagVisual, owner: number, contested: boolean, progress01: number, time: number, viewerTeam = 0): void {
  // Use player-relative friendly/enemy identification colors (matches minimap), not faction colors.
  const colorHex = owner < 0 ? '#b5bcc4' : owner === viewerTeam ? '#38bdf8' : '#ff6b3d';
  const key = `${owner}_${contested}_${viewerTeam}`;
  if (fv.lastOwnerKey !== key) {
    fv.lastOwnerKey = key;
    fv.flagMat.color.set(colorHex);
    const ringMat = fv.ring.material as THREE.MeshBasicMaterial;
    ringMat.color.set(colorHex);
    const old = fv.sprite.material.map;
    fv.sprite.material.map = makePointLetterTexture(fv.pointRef.label, colorHex, contested);
    fv.sprite.material.needsUpdate = true;
    old?.dispose();
  }
  // Wave flag cloth
  fv.cloth.rotation.y = Math.sin(time * 2.4 + fv.pointRef.x) * 0.28 + 0.15;
  fv.cloth.scale.y = 1 + Math.sin(time * 5 + fv.pointRef.z) * 0.035;
  // Pulse scale when being captured
  const pulse = contested || (owner < 0 && progress01 > 0) ? 1 + Math.sin(time * 6) * 0.08 : 1;
  fv.sprite.scale.set(9 * pulse, 9 * pulse, 1);
}

// ── Main Map Builder ─────────────────────────────────────────────────────────

interface FlatSpot { x: number; z: number; rIn: number; rOut: number; h: number }

class MapBuilder {
  group = new THREE.Group();
  collision = new CollisionWorld();
  waypoints = new WaypointGraph();
  features2D: MapFeature2D[] = [];
  smokeColumns: { x: number; y: number; z: number }[] = [];
  stairways: { x: number; zBottom: number; zTop: number; yGround: number; yTop: number }[] = [];
  rangeTargets: RangeTargetSpot[] = [];
  ownedGeometries: THREE.BufferGeometry[] = [];
  ownedMaterials: THREE.Material[] = [];

  buckets = new Map<string, THREE.BufferGeometry[]>();
  private instancedBuckets = new Map<string, { geo: THREE.BufferGeometry; mat: THREE.Material; matrices: THREE.Matrix4[]; colors: THREE.Color[] }>();

  flatSpots: FlatSpot[] = [];
  baseAmp = 2.2;
  baseFreq = 0.006;
  seed = 42;
  terrainBaseColor = new THREE.Color(0x676b61);
  terrainAccentColor = new THREE.Color(0x4f5c44);
  roads: { x1: number; z1: number; x2: number; z2: number; width: number }[] = [];
  private heightFn: (x: number, z: number) => number;

  constructor(seed: number, baseAmp: number, baseFreq: number, baseColor: number, accentColor: number) {
    this.seed = seed;
    this.baseAmp = baseAmp;
    this.baseFreq = baseFreq;
    this.terrainBaseColor.set(baseColor);
    this.terrainAccentColor.set(accentColor);
    this.heightFn = (x, z) => this.computeHeight(x, z);
    this.collision.terrainHeight = this.heightFn;
  }

  rawHeight(x: number, z: number): number {
    if (this.baseAmp <= 0.001) return 0;
    let h = fbm2D(x * this.baseFreq, z * this.baseFreq, 3, this.seed) * this.baseAmp;
    // Add larger gentle rolling hills for desert
    if (this.baseAmp > 5) h += fbm2D(x * 0.0025, z * 0.0025, 2, this.seed + 9) * 7;
    return h;
  }

  computeHeight(x: number, z: number): number {
    let h = this.rawHeight(x, z);
    for (let i = 0; i < this.flatSpots.length; i++) {
      const s = this.flatSpots[i];
      const dx = x - s.x, dz = z - s.z;
      if (Math.abs(dx) > s.rOut || Math.abs(dz) > s.rOut) continue;
      const d = Math.hypot(dx, dz);
      if (d >= s.rOut) continue;
      const w = d <= s.rIn ? 0 : (() => { const t = (d - s.rIn) / (s.rOut - s.rIn); return t * t * (3 - 2 * t); })();
      h = s.h * (1 - w) + h * w;
    }
    return h;
  }

  addFlatSpot(x: number, z: number, rIn: number, rOut: number): void {
    this.flatSpots.push({ x, z, rIn, rOut, h: 0 }); // h computed after all spots placed
  }

  finalizeFlatSpots(): void {
    // Compute target heights from raw height at centers so slopes blend naturally
    for (const s of this.flatSpots) {
      s.h = this.rawHeight(s.x, s.z);
    }
  }

  buildTerrain(waterLevel?: number): void {
    const size = 740;
    const seg = 185;
    const geo = new THREE.PlaneGeometry(size, size, seg, seg);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      let h = this.computeHeight(x, z);
      // Gun range (seed 5): the concrete shooting slab top is at y = 0. Sink the terrain directly
      // beneath the slab so the two surfaces are never coplanar (prevents green/concrete z-fighting).
      // Perimeter walls and berms sit right over the slab edges and hide the 4m blend band.
      if (this.seed === 5 && Math.abs(x) <= 38 && z >= -243 && z <= 13) h -= 0.2;
      pos.setY(i, h);
      const n = fbm2D(x * 0.03, z * 0.03, 2, this.seed + 5) * 0.5 + 0.5;
      c.copy(this.terrainBaseColor).lerp(this.terrainAccentColor, n * 0.7);
      if (waterLevel !== undefined && h < waterLevel + 0.6) {
        c.lerp(new THREE.Color(0x9bb5c9), 0.5);
      }
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const detail = getSurfaceTexture('groundDetail');
    const tex = detail.clone();
    tex.needsUpdate = true;
    tex.repeat.set(90, 90);
    const mat = new THREE.MeshStandardMaterial({ map: tex, vertexColors: true, roughness: 1, metalness: 0 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.ownedGeometries.push(geo);
    this.ownedMaterials.push(mat);

    // Road ribbons
    const roadCanvas = document.createElement('canvas');
    roadCanvas.width = 128; roadCanvas.height = 256;
    const rctx = roadCanvas.getContext('2d')!;
    rctx.fillStyle = this.seed === 77 ? '#9a958b' : this.seed === 303 ? '#7c8894' : '#44474a';
    rctx.fillRect(0, 0, 128, 256);
    rctx.fillStyle = 'rgba(230,220,170,0.55)';
    rctx.fillRect(62, 10, 4, 90);
    rctx.fillRect(62, 140, 4, 90);
    rctx.fillStyle = 'rgba(255,255,255,0.25)';
    rctx.fillRect(4, 0, 3, 256);
    rctx.fillRect(121, 0, 3, 256);
    const roadTex = new THREE.CanvasTexture(roadCanvas);
    roadTex.wrapS = THREE.RepeatWrapping; roadTex.wrapT = THREE.RepeatWrapping;
    roadTex.colorSpace = THREE.SRGBColorSpace;
    const roadMat = new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.95 });
    this.ownedMaterials.push(roadMat);

    for (const r of this.roads) {
      const len = Math.hypot(r.x2 - r.x1, r.z2 - r.z1);
      const steps = Math.max(4, Math.ceil(len / 8));
      const rGeo = new THREE.PlaneGeometry(r.width, len, 1, steps);
      rGeo.rotateX(-Math.PI / 2);
      const uv = rGeo.getAttribute('uv') as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * (len / 12));
      const p = rGeo.getAttribute('position') as THREE.BufferAttribute;
      const angle = Math.atan2(r.x2 - r.x1, r.z2 - r.z1);
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const mx = (r.x1 + r.x2) * 0.5, mz = (r.z1 + r.z2) * 0.5;
      for (let i = 0; i < p.count; i++) {
        const lx = p.getX(i), lz = p.getZ(i);
        // rotate (lx, lz) by angle: world forward (sin, cos)
        const wx = mx + lx * cos + lz * sin;
        const wz = mz - lx * sin + lz * cos;
        p.setXYZ(i, wx, this.computeHeight(wx, wz) + 0.09, wz);
      }
      rGeo.computeVertexNormals();
      const rm = new THREE.Mesh(rGeo, roadMat);
      rm.receiveShadow = true;
      this.group.add(rm);
      this.ownedGeometries.push(rGeo);
    }

    if (waterLevel !== undefined) {
      const wGeo = new THREE.PlaneGeometry(2200, 2200);
      wGeo.rotateX(-Math.PI / 2);
      const wMat = new THREE.MeshStandardMaterial({ color: 0x39586c, roughness: 0.22, metalness: 0.55, transparent: true, opacity: 0.94 });
      const wm = new THREE.Mesh(wGeo, wMat);
      wm.position.y = waterLevel;
      this.group.add(wm);
      this.ownedGeometries.push(wGeo);
      this.ownedMaterials.push(wMat);
    } else {
      const skirtGeo = new THREE.PlaneGeometry(2400, 2400);
      skirtGeo.rotateX(-Math.PI / 2);
      const skirtMat = new THREE.MeshStandardMaterial({ color: this.terrainBaseColor.clone().multiplyScalar(0.85), roughness: 1 });
      const sm = new THREE.Mesh(skirtGeo, skirtMat);
      sm.position.y = -4.5;
      this.group.add(sm);
      this.ownedGeometries.push(skirtGeo);
      this.ownedMaterials.push(skirtMat);
    }
  }

  addBox(
    matKey: string, cx: number, yBottom: number, cz: number, w: number, h: number, d: number,
    opts: {
      collide?: boolean; rotY?: number; material?: ColliderMaterial; penetrable?: number;
      blocksMove?: boolean; blocksSight?: boolean; hp?: number; footprint?: boolean; fpColor?: string;
    } = {}
  ): BoxCollider | null {
    const geo = new THREE.BoxGeometry(w, h, d);
    scaleBoxUVs(geo, w, h, d);
    if (opts.rotY) geo.rotateY(opts.rotY);
    geo.translate(cx, yBottom + h / 2, cz);
    let arr = this.buckets.get(matKey);
    if (!arr) { arr = []; this.buckets.set(matKey, arr); }
    arr.push(geo);

    let col: BoxCollider | null = null;
    if (opts.collide !== false) {
      const rot = opts.rotY ?? 0;
      const cos = Math.abs(Math.cos(rot)), sin = Math.abs(Math.sin(rot));
      const ew = w * cos + d * sin;
      const ed = w * sin + d * cos;
      col = this.collision.addBox(cx, yBottom, cz, ew, h, ed, {
        material: opts.material ?? 'concrete',
        penetrable: opts.penetrable ?? 0,
        blocksMove: opts.blocksMove ?? true,
        blocksSight: opts.blocksSight ?? true,
        hp: opts.hp,
      });
    }
    if (opts.footprint) {
      this.features2D.push({ kind: 'rect', x: cx, z: cz, w, d, rot: opts.rotY ?? 0, color: opts.fpColor ?? 'rgba(210,218,225,0.55)' });
    }
    return col;
  }

  addCylinder(
    matKey: string, cx: number, yBottom: number, cz: number, rTop: number, rBot: number, h: number, segs = 16,
    opts: { collide?: boolean; material?: ColliderMaterial; footprint?: boolean } = {}
  ): BoxCollider | null {
    const geo = new THREE.CylinderGeometry(rTop, rBot, h, segs);
    geo.translate(cx, yBottom + h / 2, cz);
    let arr = this.buckets.get(matKey);
    if (!arr) { arr = []; this.buckets.set(matKey, arr); }
    arr.push(geo);
    if (opts.collide !== false) {
      const r = Math.max(rTop, rBot);
      if (opts.footprint) this.features2D.push({ kind: 'circle', x: cx, z: cz, r, color: 'rgba(210,218,225,0.5)' });
      return this.collision.addCylinder(cx, yBottom, cz, r, h, { material: opts.material ?? 'metal' });
    }
    return null;
  }

  addInstancedItem(kind: string, geoFactory: () => THREE.BufferGeometry, matFactory: () => THREE.Material, matrix: THREE.Matrix4, color?: number, customGeo?: THREE.BufferGeometry, customMat?: THREE.Material): void {
    let entry = this.instancedBuckets.get(kind);
    if (!entry) {
      entry = { geo: customGeo ?? geoFactory(), mat: customMat ?? matFactory(), matrices: [], colors: [] };
      this.instancedBuckets.set(kind, entry);
    }
    entry.matrices.push(matrix.clone());
    entry.colors.push(color !== undefined ? new THREE.Color(color) : new THREE.Color(0xffffff));
  }

  /**
   * Builds an enterable multi-story ruined building with doorway gaps on ground floor,
   * window openings on upper floors, floor slabs, roof parapet and optional interior stairs.
   */
  addBuilding(
    cx: number, cz: number, w: number, d: number, floors: number,
    opts: { matKey?: string; seed?: number; stairs?: boolean; ruined?: boolean } = {}
  ): void {
    const rng = new RNG(opts.seed ?? Math.floor(cx * 13 + cz * 7 + 9999));
    const matKey = opts.matKey ?? 'concrete';
    const gy = this.computeHeight(cx, cz);
    const fh = 3.4;
    const wallT = 0.38;
    const ruin = opts.ruined ?? true;

    // Stair layout (used both for carving the 2nd-floor stairwell opening and building the steps).
    // All multi-story buildings support climbing to the 2nd floor by default.
    const stairsEnabled = (opts.stairs ?? true) && floors >= 2;
    const stepCount = 11;
    const stepRun = 0.5;
    const stepDepth = 0.56;
    const stepH = fh / stepCount; // ~0.309m per step, well within 0.55m step-up limit
    const stairW = 2.2;
    const zFirst = cz - ((stepCount - 1) * stepRun) / 2;
    const zTop = zFirst + (stepCount - 1) * stepRun;
    // Choose an interior stair X position whose approach & climb lane is clear of pre-existing solid colliders
    // (e.g. oil tanks/bund walls placed before refinery halls). Falls back to default offset if all overlap.
    const stairCandidates = [cx + w * 0.28, cx - w * 0.28, cx + w * 0.14, cx - w * 0.14, cx];
    let stairX = stairCandidates[0];
    const corridorClearAt = (sx: number) => {
      const x0 = sx - stairW * 0.5 - 0.35, x1 = sx + stairW * 0.5 + 0.35;
      const z0 = zFirst - stepDepth * 0.5 - 3.4, z1 = zTop + stepDepth * 0.5 + 2.0;
      const yLo = gy + 0.15, yHi = gy + fh - 0.36;
      for (const col of this.collision.colliders) {
        if (!col.enabled || !col.blocksMove) continue;
        if (col.maxY <= yLo || col.minY >= yHi || col.maxX <= x0 || col.minX >= x1 || col.maxZ <= z0 || col.minZ >= z1) continue;
        return false;
      }
      return true;
    };
    if (stairsEnabled) {
      for (const cand of stairCandidates) {
        if (Math.abs(cand - cx) > w * 0.5 - 1.7) continue; // keep inside inner wall face
        stairX = cand;
        if (corridorClearAt(cand)) break;
      }
    }
    // Stairwell cutout rectangle in the 2nd-floor slab (open above steps + small step-off margin)
    const holeX0 = stairX - stairW * 0.5 - 0.2, holeX1 = stairX + stairW * 0.5 + 0.2;
    const holeZ0 = zFirst - stepDepth * 0.5 - 0.2, holeZ1 = zTop + stepDepth * 0.5 + 0.25;

    // Interior floor / roof slabs. Inset by 0.25m per side so outer slab faces sit inside the wall thickness
    // (never coplanar with exterior wall faces -> eliminates z-fighting flicker bands on buildings).
    const slabW = w - 0.5, slabD = d - 0.5;
    for (let f = 1; f <= floors; f++) {
      const y = gy + f * fh - 0.32;
      const isRoof = f === floors;
      const slabKey = isRoof && this.seed === 303 ? 'snowRoof' : 'concreteDark';
      if (f === 1 && stairsEnabled) {
        const sx0 = cx - slabW / 2, sx1 = cx + slabW / 2;
        const sz0 = cz - slabD / 2, sz1 = cz + slabD / 2;
        const hx0 = Math.max(sx0, holeX0), hx1 = Math.min(sx1, holeX1);
        const hz0 = Math.max(sz0, holeZ0), hz1 = Math.min(sz1, holeZ1);
        // West & east strips full depth
        if (hx0 > sx0 + 0.05) this.addBox(slabKey, (sx0 + hx0) / 2, y, cz, hx0 - sx0, 0.32, slabD, { material: 'concrete' });
        if (sx1 > hx1 + 0.05) this.addBox(slabKey, (hx1 + sx1) / 2, y, cz, sx1 - hx1, 0.32, slabD, { material: 'concrete' });
        // Middle strips north/south of the stairwell opening
        if (hz0 > sz0 + 0.05) this.addBox(slabKey, (hx0 + hx1) / 2, y, (sz0 + hz0) / 2, hx1 - hx0, 0.32, hz0 - sz0, { material: 'concrete' });
        if (sz1 > hz1 + 0.05) this.addBox(slabKey, (hx0 + hx1) / 2, y, (hz1 + sz1) / 2, hx1 - hx0, 0.32, sz1 - hz1, { material: 'concrete' });
      } else {
        this.addBox(slabKey, cx, y, cz, slabW, 0.32, slabD, { material: 'concrete' });
      }
    }
    // Ground foundation slab (visual only, no move block so player walks on ground smoothly)
    this.addBox('concreteDark', cx, gy - 0.35, cz, w + 0.3, 0.4, d + 0.3, { collide: false });
    this.features2D.push({ kind: 'rect', x: cx, z: cz, w, d, color: 'rgba(185,195,205,0.42)' });

    // Helper to build a wall with openings along an axis
    const buildWall = (side: 'N' | 'S' | 'E' | 'W', floor: number) => {
      const y0 = gy + floor * fh;
      const isGround = floor === 0;
      const len = side === 'N' || side === 'S' ? w : d;
      const fixed = side === 'N' ? cz - d / 2 + wallT / 2 : side === 'S' ? cz + d / 2 - wallT / 2 : side === 'W' ? cx - w / 2 + wallT / 2 : cx + w / 2 - wallT / 2;
      const axisX = side === 'N' || side === 'S';

      const addSeg = (uStart: number, uEnd: number, hBottomOff: number, hTopOff: number) => {
        const segLen = uEnd - uStart;
        if (segLen <= 0.12 || hTopOff - hBottomOff <= 0.1) return;
        let hh = hTopOff - hBottomOff;
        if (ruin && floor === floors - 1 && rng.chance(0.18)) hh *= 0.72; // jagged ruined parapet/wall top
        const uc = (uStart + uEnd) / 2 - len / 2;
        const wx = axisX ? cx + uc : fixed;
        const wz = axisX ? fixed : cz + uc;
        this.addBox(matKey, wx, y0 + hBottomOff, wz, axisX ? segLen : wallT, hh, axisX ? wallT : segLen, {
          material: 'concrete', penetrable: 0,
        });
      };

      if (isGround) {
        // Two doors (or one door + wider gap) per wall so bots never get trapped and flow smoothly
        const doorHalf = 1.45;
        const door1C = len * 0.28;
        const door2C = len * 0.72;
        addSeg(0, door1C - doorHalf, 0, fh);
        addSeg(door1C + doorHalf, door2C - doorHalf, 0, fh);
        addSeg(door2C + doorHalf, len, 0, fh);
        // Lintels above doors (top sits below slab bottom to avoid overlapping coplanar volumes)
        addSeg(door1C - doorHalf, door1C + doorHalf, 2.65, fh - 0.33);
        addSeg(door2C - doorHalf, door2C + doorHalf, 2.65, fh - 0.33);
      } else {
        // 2 or 3 windows with sills (sill height 1.05m -> crouch cover, stand shoot over)
        const winCount = len > 13 ? 3 : 2;
        const span = len / winCount;
        for (let i = 0; i < winCount; i++) {
          const wc = span * i + span / 2;
          const ww = 1.95;
          addSeg(span * i, wc - ww / 2, 0, fh);
          if (i === winCount - 1) addSeg(wc + ww / 2, len, 0, fh);
          addSeg(wc - ww / 2, wc + ww / 2, 0, 1.05);
          addSeg(wc - ww / 2, wc + ww / 2, 2.3, fh - 0.33);
        }
      }
    };

    for (let f = 0; f < floors; f++) {
      buildWall('N', f); buildWall('S', f); buildWall('E', f); buildWall('W', f);
      // Interior pillars (kept clear of staircase footprint so they never block climbing)
      if (w >= 12 && d >= 12) {
        for (const px of [-w * 0.24, w * 0.24]) {
          for (const pz of [-d * 0.24, d * 0.24]) {
            const pillarX = cx + px;
            if (stairsEnabled && Math.abs(pillarX - stairX) < 2.1) continue;
            this.addBox('concreteDark', pillarX, gy + f * fh, cz + pz, 0.55, fh - 0.32, 0.55, {});
          }
        }
      }
    }

    // Interior staircase for access to the 2nd floor: climbs from gy to gy+fh (exact 2nd-floor slab top),
    // exiting straight onto the solid slab landing beyond holeZ1.
    if (stairsEnabled) {
      // Anchor the bottom riser to actual approach terrain height (terrain is not perfectly flat under every building),
      // then climb evenly to the exact 2nd-floor slab top (gy + fh).
      const approachY = this.computeHeight(stairX, zFirst - 1.2);
      const approachBase = Math.min(approachY, gy);
      const stepBottom = approachBase - 0.6;
      const nSteps = 12;
      const rise = ((gy + fh) - approachBase) / nSteps;
      for (let s = 0; s < nSteps; s++) {
        const top = approachBase + rise * (s + 1);
        const zc = zFirst + s * (zTop - zFirst) / (nSteps - 1);
        this.addBox('concreteDark', stairX, stepBottom, zc, stairW, top - stepBottom, stepDepth, { material: 'concrete' });
      }
      this.stairways.push({ x: stairX, zBottom: zFirst - stepDepth * 0.5, zTop: holeZ1, yGround: gy, yTop: gy + fh });
    }

    // Interior cover crates / rubble (never spawned on or in front of the staircase)
    const rubbleCount = rng.int(2, 4);
    for (let i = 0; i < rubbleCount; i++) {
      const rx = cx + rng.range(-w * 0.32, w * 0.32);
      const rz = cz + rng.range(-d * 0.32, d * 0.32);
      if (stairsEnabled && Math.abs(rx - stairX) < stairW * 0.5 + 1.3 && rz > holeZ0 - 2.2 && rz < holeZ1 + 3.5) continue;
      this.addBox('rubble', rx, gy, rz, rng.range(1.2, 2.4), rng.range(0.6, 1.15), rng.range(1.0, 2.0), {
        material: 'rock', rotY: rng.range(0, Math.PI),
      });
    }
  }

  /** True if a prop footprint (cx,cz) with half-extents (hw,hd) intrudes on an interior staircase + approach lane. */
  isInStairCorridor(x: number, z: number, margin = 1.2): boolean {
    for (const st of this.stairways) {
      const x0 = st.x - 1.45 - margin, x1 = st.x + 1.45 + margin;
      const z0 = st.zBottom - 3.4 - margin * 0.5, z1 = st.zTop + 2.4 + margin * 0.5;
      if (x > x0 && x < x1 && z > z0 && z < z1) return true;
    }
    return false;
  }

  addSandbagLine(cx: number, cz: number, length: number, rotY = 0): void {
    if (this.isInStairCorridor(cx, cz, 2.0)) return;
    const gy = this.computeHeight(cx, cz);
    this.addBox('sandbag', cx, gy, cz, length, 1.12, 0.75, {
      rotY, material: 'sandbag', penetrable: 0.45,
    });
  }

  addJerseyBarrier(cx: number, cz: number, rotY = 0): void {
    if (this.isInStairCorridor(cx, cz, 2.0)) return;
    const gy = this.computeHeight(cx, cz);
    this.addBox('concrete', cx, gy, cz, 3.2, 1.08, 0.62, { rotY, material: 'concrete', penetrable: 0 });
  }

  addBarrel(cx: number, cz: number, color = 0x8f3d28): void {
    if (this.isInStairCorridor(cx, cz, 1.0)) return;
    const gy = this.computeHeight(cx, cz);
    const mat = new THREE.Matrix4().makeTranslation(cx, gy + 0.55, cz);
    this.addInstancedItem(
      'barrel',
      () => new THREE.CylinderGeometry(0.4, 0.4, 1.1, 10),
      () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65, metalness: 0.4 }),
      mat, color
    );
    this.collision.addCylinder(cx, gy, cz, 0.42, 1.1, { material: 'metal', penetrable: 0.5 });
  }

  addWreckCar(cx: number, cz: number, rotY: number, withSmoke: boolean): void {
    if (this.isInStairCorridor(cx, cz, 3.0)) return;
    const gy = this.computeHeight(cx, cz);
    this.addBox('metalDark', cx, gy, cz, 4.6, 1.1, 2.0, { rotY, material: 'metal' });
    this.addBox('rust', cx - Math.sin(rotY) * 0.2, gy + 1.1, cz - Math.cos(rotY) * 0.2, 2.5, 0.75, 1.8, { rotY, material: 'metal' });
    if (withSmoke) {
      this.smokeColumns.push({ x: cx, y: gy + 1.5, z: cz });
    }
  }

  addTree(cx: number, cz: number, snowy = false): void {
    if (this.isInStairCorridor(cx, cz, 1.5)) return;
    const gy = this.computeHeight(cx, cz);
    const scale = 0.85 + (Math.abs(Math.sin(cx * 7 + cz)) % 0.5);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(cx, gy, cz), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale));
    this.addInstancedItem(
      'trunk',
      () => { const g = new THREE.CylinderGeometry(0.18, 0.32, 4.2, 6); g.translate(0, 2.1, 0); return g; },
      () => new THREE.MeshStandardMaterial({ color: 0x4e3d2c, roughness: 1 }),
      m
    );
    const crownY = snowy ? 4.4 : 5.2;
    const mc = new THREE.Matrix4().compose(new THREE.Vector3(cx, gy + crownY, cz), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale));
    this.addInstancedItem(
      snowy ? 'snowCrown' : 'crown',
      () => { const g = new THREE.ConeGeometry(snowy ? 2.4 : 2.8, snowy ? 5.5 : 4.6, 7); return g; },
      () => new THREE.MeshStandardMaterial({ color: snowy ? 0xdde7ef : 0x465c3c, roughness: 1 }),
      mc,
      snowy ? undefined : [0x465c3c, 0x3e5234, 0x546846][Math.abs(Math.floor(cx + cz)) % 3]
    );
    this.collision.addCylinder(cx, gy, cz, 0.34 * scale, 4.2, { material: 'wood' });
  }

  addUtilityPole(cx: number, cz: number): void {
    const gy = this.computeHeight(cx, cz);
    const m = new THREE.Matrix4().makeTranslation(cx, gy, cz);
    this.addInstancedItem(
      'pole',
      () => { const g = new THREE.CylinderGeometry(0.11, 0.16, 9, 6); g.translate(0, 4.5, 0); return g; },
      () => new THREE.MeshStandardMaterial({ color: 0x5b5348, roughness: 1 }),
      m
    );
  }

  addContainerStack(cx: number, cz: number, levels: number, rot90: boolean, rng: RNG): void {
    if (this.isInStairCorridor(cx, cz, 4.0)) return;
    const colors = [0x9e3b32, 0x2e608c, 0x3c7852, 0xc2882d, 0x6b747e, 0x8c4f2a, 0x3d8a8c];
    const w = rot90 ? 6.06 : 2.44;
    const d = rot90 ? 2.44 : 6.06;
    const h = 2.6;
    for (let l = 0; l < levels; l++) {
      const gy = this.computeHeight(cx, cz) + l * h;
      const color = colors[rng.int(0, colors.length - 1)];
      const matrix = new THREE.Matrix4().makeTranslation(cx, gy + h / 2, cz);
      this.addInstancedItem(
        'container',
        () => new THREE.BoxGeometry(1, 1, 1),
        () => new THREE.MeshStandardMaterial({ map: getSurfaceTexture('container'), roughness: 0.62, metalness: 0.35 }),
        new THREE.Matrix4().compose(new THREE.Vector3(cx, gy + h / 2, cz), new THREE.Quaternion(), new THREE.Vector3(w, h, d)),
        color
      );
      void matrix;
      this.collision.addBox(cx, gy, cz, w, h, d, { material: 'metal', penetrable: 0 });
    }
    this.features2D.push({ kind: 'rect', x: cx, z: cz, w, d, color: 'rgba(150,165,185,0.6)' });
  }

  finalizeStatics(): void {
    // Merge buckets by material key
    for (const [key, geos] of this.buckets) {
      if (geos.length === 0) continue;
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      const spec = MAT_KEYS[key] ?? MAT_KEYS.concrete;
      const mat = getBoxMaterial(spec.surface, spec.color, spec.roughness);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.ownedGeometries.push(merged);
    }
    this.buckets.clear();

    // Build instanced meshes
    for (const [, entry] of this.instancedBuckets) {
      const count = entry.matrices.length;
      if (count === 0) continue;
      const im = new THREE.InstancedMesh(entry.geo, entry.mat, count);
      for (let i = 0; i < count; i++) {
        im.setMatrixAt(i, entry.matrices[i]);
        im.setColorAt(i, entry.colors[i]);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.castShadow = true;
      im.receiveShadow = true;
      this.group.add(im);
      this.ownedGeometries.push(entry.geo);
      // Only dispose materials we created fresh here
      this.ownedMaterials.push(entry.mat);
    }
    this.instancedBuckets.clear();
    this.collision.finalizeIndex();
  }
}

// ── Layout helper for flag point arrays ──────────────────────────────────────

function makeBreakthroughPoints(layout: { x: number; z: number }[], names: string[]): PointDef[] {
  const labels = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'D1', 'D2'];
  return layout.map((p, i) => ({
    id: labels[i],
    label: labels[i],
    name: names[i] ?? labels[i],
    x: p.x, z: p.z,
    radius: 17,
    sector: Math.floor(i / 2),
  }));
}

function makeSectors(bp: PointDef[], attackerAdvZ: number[], defenderAdvZ: number[]): SectorDef[] {
  const names = ['A', 'B', 'C', 'D'];
  return names.map((n, i) => ({
    index: i,
    name: n,
    label: `${n} 区`,
    pointIndices: [i * 2, i * 2 + 1],
    attackerSpawn: { x: bp[i * 2].x * 0.35, z: attackerAdvZ[i] },
    defenderSpawn: { x: bp[i * 2 + 1].x * 0.35, z: defenderAdvZ[i] },
  }));
}

// ═════════════════════════════════════════════════════════════════════════════
// MAP 1: 碎城防线 — 东欧工业城废墟
// ═════════════════════════════════════════════════════════════════════════════

/** Non-colliding concrete helipad with yellow H marking and perimeter lights. */
function addHelipadVisual(b: MapBuilder, x: number, z: number): void {
  const gy = b.computeHeight(x, z);
  b.addCylinder('concreteDark', x, gy - 0.96, z, 8.6, 8.9, 1.0, 8, { collide: false });
  b.addBox('craneYellow', x - 1.6, gy + 0.04, z, 0.85, 0.035, 5.2, { collide: false });
  b.addBox('craneYellow', x + 1.6, gy + 0.04, z, 0.85, 0.035, 5.2, { collide: false });
  b.addBox('craneYellow', x, gy + 0.04, z, 3.2, 0.035, 0.85, { collide: false });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    b.addBox('craneYellow', x + Math.cos(a) * 7.6, gy + 0.04, z + Math.sin(a) * 7.6, 0.6, 0.12, 0.6, { collide: false });
  }
  b.features2D.push({ kind: 'circle', x, z, r: 9.2, color: 'rgba(56,189,248,0.2)' });
}

const HELI_SPOTS = [
  { x: -64, z: -276 }, { x: -92, z: -276 },
  { x: -64, z: 276 }, { x: -92, z: 276 },
];

function addHelipadFlatSpots(b: MapBuilder): void {
  for (const h of HELI_SPOTS) b.addFlatSpot(h.x, h.z, 14, 26);
}

function buildHelipadVisuals(b: MapBuilder): void {
  for (const h of HELI_SPOTS) addHelipadVisual(b, h.x, h.z);
}

function makeFullVehiclePads(mbtX: number, ifvX: number): VehiclePad[] {
  const out: VehiclePad[] = [];
  for (const t of [0, 1] as const) {
    const north = t === 0;
    const yaw = north ? Math.PI : 0; // face battlefield center (+Z from north, -Z from south)
    const z0 = north ? -282 : 282;
    const z1 = north ? -276 : 276;
    // AI patrol armor first so legacy "first MBT/IFV per team" lookups find AI-driven patrols
    out.push({ team: t, type: 'mbt', x: mbtX, z: z0, yaw, aiPatrol: true });
    out.push({ team: t, type: 'ifv', x: ifvX, z: z0, yaw, aiPatrol: true });
    // Player-reserved parked ground vehicles: 1 MBT + 1 IFV
    out.push({ team: t, type: 'mbt', x: mbtX + 74, z: z1, yaw, aiPatrol: false }); // 46 (or 42)
    out.push({ team: t, type: 'ifv', x: mbtX - 18, z: z1, yaw, aiPatrol: false }); // -46 (or -50)
    // Self-propelled AA: 1 player-reserved parked SPAA + 1 AI-patrol SPAA per team
    out.push({ team: t, type: 'aa', x: ifvX + 34, z: z0, yaw, aiPatrol: false }); // 62 (or 66)
    out.push({ team: t, type: 'aa', x: ifvX + 50, z: z0, yaw, aiPatrol: true }); // 78 (or 82)
    // Player helipad (-64, parked for player), AI patrol helicopter (-92, AI pilot flies out)
    out.push({ team: t, type: 'heli', x: -64, z: north ? -276 : 276, yaw, aiPatrol: false });
    out.push({ team: t, type: 'heli', x: -92, z: north ? -276 : 276, yaw, aiPatrol: true });
  }
  return out;
}

// One fixed AA emplacement per side (north base approach, mirrored south)
const AA_SPOTS_DEFAULT = [
  { x: 16, z: -258 },
  { x: -16, z: 258 },
];

export function buildCityMap(): WorldMapData {
  const b = new MapBuilder(11, 2.3, 0.0055, 0x60645c, 0x4c5844);
  b.roads = [
    { x1: 0, z1: -340, x2: 0, z2: 340, width: 14 },
    { x1: -42, z1: -340, x2: -42, z2: 340, width: 9 },
    { x1: 46, z1: -340, x2: 46, z2: 340, width: 9 },
    { x1: -320, z1: -130, x2: 320, z2: -130, width: 10 },
    { x1: -320, z1: -40, x2: 320, z2: -40, width: 12 },
    { x1: -320, z1: 50, x2: 320, z2: 50, width: 10 },
    { x1: -320, z1: 140, x2: 320, z2: 140, width: 12 },
    { x1: -320, z1: 0, x2: 320, z2: 0, width: 9 },
  ];

  const bpLayout = [
    { x: -52, z: -128 }, { x: 56, z: -128 },
    { x: -62, z: -38 }, { x: 64, z: -36 },
    { x: -54, z: 54 }, { x: 58, z: 52 },
    { x: -58, z: 142 }, { x: 56, z: 142 },
  ];
  const bpNames = ['北站货场', '红楼车间', '钟楼广场', '百货废墟', '工业锅炉房', '中央市场', '南城门楼', '钢铁厂前区'];
  const bp = makeBreakthroughPoints(bpLayout, bpNames);
  const sectors = makeSectors(bp, [-238, -135, -38, 56], [-172, -82, 12, 102]);

  const cqLayout = [
    { x: -112, z: -105 }, { x: 116, z: -102 },
    { x: -4, z: -34 }, { x: -108, z: 112 }, { x: 112, z: 108 },
  ];
  const cqNames = ['西仓储站', '东机械厂', '钟楼广场', '西南车库', '东南电厂'];
  const cq = cqLayout.map((p, i) => ({ id: 'ABCDE'[i], label: 'ABCDE'[i], name: cqNames[i], x: p.x, z: p.z, radius: 18, sector: -1 }));

  // Flatten around capture points, bases, roads and buildings
  for (const p of [...bp, ...cq]) b.addFlatSpot(p.x, p.z, 26, 44);
  b.addFlatSpot(0, -285, 45, 68);
  b.addFlatSpot(0, 285, 45, 68);
  b.addFlatSpot(-52, -128, 30, 50); b.addFlatSpot(56, -128, 30, 50);
  addHelipadFlatSpots(b);

  // Define building positions (kept off main road & point centers)
  const buildings: { x: number; z: number; w: number; d: number; f: number; mat: string; stairs?: boolean }[] = [
    // Sector A surroundings
    { x: -86, z: -138, w: 18, d: 22, f: 2, mat: 'brick' },
    { x: -88, z: -95, w: 16, d: 20, f: 3, mat: 'concrete', stairs: true },
    { x: 90, z: -140, w: 20, d: 18, f: 2, mat: 'brickTan' },
    { x: 92, z: -98, w: 16, d: 24, f: 3, mat: 'concrete' },
    { x: -24, z: -168, w: 18, d: 16, f: 2, mat: 'concrete' },
    { x: 26, z: -170, w: 20, d: 16, f: 3, mat: 'brick' },
    // Sector B
    { x: -96, z: -56, w: 20, d: 20, f: 3, mat: 'brick', stairs: true },
    { x: -96, z: -12, w: 18, d: 20, f: 2, mat: 'concrete' },
    { x: 98, z: -56, w: 22, d: 18, f: 2, mat: 'concreteDark' },
    { x: 98, z: -10, w: 18, d: 22, f: 3, mat: 'brickTan' },
    { x: -22, z: -72, w: 16, d: 16, f: 3, mat: 'concrete' },
    { x: 24, z: -6, w: 18, d: 16, f: 2, mat: 'brick' },
    // Sector C
    { x: -90, z: 32, w: 20, d: 20, f: 2, mat: 'concreteDark' },
    { x: -96, z: 82, w: 18, d: 22, f: 3, mat: 'brick' },
    { x: 92, z: 32, w: 20, d: 20, f: 3, mat: 'brickTan', stairs: true },
    { x: 94, z: 82, w: 20, d: 20, f: 2, mat: 'concrete' },
    { x: -22, z: 22, w: 16, d: 16, f: 2, mat: 'brick' },
    { x: 26, z: 84, w: 18, d: 18, f: 3, mat: 'concrete' },
    // Sector D
    { x: -92, z: 124, w: 20, d: 18, f: 2, mat: 'concrete' },
    { x: -90, z: 172, w: 22, d: 20, f: 3, mat: 'brick' },
    { x: 90, z: 124, w: 18, d: 20, f: 2, mat: 'brickTan' },
    { x: 92, z: 172, w: 22, d: 20, f: 3, mat: 'concrete', stairs: true },
    { x: -22, z: 184, w: 18, d: 18, f: 2, mat: 'concreteDark' },
    { x: 26, z: 186, w: 18, d: 18, f: 3, mat: 'brick' },
    // Outer districts (conquest flank routes)
    { x: -125, z: -118, w: 24, d: 20, f: 2, mat: 'concreteDark' },
    { x: -132, z: -72, w: 20, d: 24, f: 3, mat: 'brick' },
    { x: 125, z: -116, w: 24, d: 20, f: 2, mat: 'brickTan' },
    { x: 134, z: -68, w: 20, d: 24, f: 3, mat: 'concrete' },
    { x: -126, z: 105, w: 24, d: 20, f: 2, mat: 'brick' },
    { x: -130, z: 154, w: 20, d: 22, f: 2, mat: 'concreteDark' },
    { x: 126, z: 102, w: 24, d: 20, f: 3, mat: 'concrete' },
    { x: 130, z: 152, w: 20, d: 22, f: 2, mat: 'brick' },
    // North & South approach blocks
    { x: -72, z: -218, w: 22, d: 20, f: 3, mat: 'concrete' },
    { x: 76, z: -218, w: 22, d: 20, f: 2, mat: 'brick' },
    { x: -74, z: 224, w: 22, d: 20, f: 3, mat: 'brick' },
    { x: 76, z: 222, w: 22, d: 20, f: 2, mat: 'concreteDark' },
    { x: -170, z: 0, w: 26, d: 22, f: 2, mat: 'concreteDark' },
    { x: 170, z: 0, w: 26, d: 22, f: 2, mat: 'brickTan' },
  ];

  b.finalizeFlatSpots();
  b.buildTerrain();

  for (const bd of buildings) {
    b.addBuilding(bd.x, bd.z, bd.w, bd.d, bd.f, { matKey: bd.mat, stairs: bd.stairs, seed: Math.floor(bd.x * 31 + bd.z * 17) });
  }

  // ── Landmark 1: Central Clock Tower (钟楼) ──
  const tx = 0, tz = -36;
  const tgy = b.computeHeight(tx, tz);
  // Tower shaft (12m x 12m base plinth, 9x9 brick shaft up to 38m)
  b.addBox('concreteDark', tx, tgy, tz, 12, 2.5, 12, { material: 'concrete' });
  b.addBox('brick', tx, tgy + 2.5, tz, 8.8, 34, 8.8, { material: 'concrete' });
  b.addBox('concreteDark', tx, tgy + 36.5, tz, 10.4, 1.2, 10.4, { material: 'concrete' });
  b.addBox('brickTan', tx, tgy + 37.7, tz, 8.8, 9.5, 8.8, { material: 'concrete' });
  b.addBox('concreteDark', tx, tgy + 47.2, tz, 10, 0.8, 10, { material: 'concrete' });
  // Spire cone
  b.addCylinder('metalDark', tx, tgy + 48, tz, 0.4, 6.4, 15, 4, { collide: false });
  const clockTex = getClockTexture();
  const clockMat = new THREE.MeshBasicMaterial({ map: clockTex });
  b.ownedMaterials.push(clockMat);
  const clockGeo = new THREE.PlaneGeometry(5.5, 5.5);
  b.ownedGeometries.push(clockGeo);
  for (let side = 0; side < 4; side++) {
    const cm = new THREE.Mesh(clockGeo, clockMat);
    const a = (side * Math.PI) / 2;
    cm.position.set(tx + Math.sin(a) * 4.46, tgy + 42.5, tz + Math.cos(a) * 4.46);
    cm.rotation.y = a;
    b.group.add(cm);
  }
  // Plaza monument ring & fountain basin around tower
  b.addCylinder('concrete', tx, tgy - 0.1, tz, 13, 13.5, 0.7, 24, { material: 'concrete' });
  b.smokeColumns.push({ x: tx - 16, y: b.computeHeight(tx - 16, tz + 14) + 1, z: tz + 14 });

  // ── Landmark 2: Broken Overpass Bridge (断桥公路, east-west along z = 8) ──
  const deckY = 8.2;
  // West half deck (x -230..-14), East half deck (x 16..230)
  for (const half of [{ c: -122, l: 216 }, { c: 123, l: 214 }]) {
    b.addBox('concrete', half.c, deckY, 8, half.l, 1.3, 11, { material: 'concrete', blocksMove: true });
    // Side guardrails (low 1m walls)
    b.addBox('concreteDark', half.c, deckY + 1.3, 8 - 5.2, half.l, 1.0, 0.5, { material: 'concrete' });
    b.addBox('concreteDark', half.c, deckY + 1.3, 8 + 5.2, half.l, 1.0, 0.5, { material: 'concrete' });
  }
  // Bridge piers (avoid main roads)
  for (let x = -220; x <= 220; x += 32) {
    if (Math.abs(x) < 24) continue;
    b.addBox('concreteDark', x, b.computeHeight(x, 8) - 0.5, 8, 3.2, deckY - b.computeHeight(x, 8) + 0.5, 8.5, { material: 'concrete' });
  }
  // Collapsed center span ramp on ground + rubble mound under gap
  b.addBox('rubble', -6, b.computeHeight(-6, 8) - 0.3, 8, 10, 2.2, 10, { material: 'rock', rotY: 0.2 });

  // ── Culvert tunnel segments near C sector (涵洞侧路) ──
  for (const cx of [-30, 30]) {
    const cz = 118;
    const gy = b.computeHeight(cx, cz);
    b.addBox('concreteDark', cx - 3.2, gy, cz, 1.0, 4.0, 34, {});
    b.addBox('concreteDark', cx + 3.2, gy, cz, 1.0, 4.0, 34, {});
    b.addBox('concreteDark', cx, gy + 4.0, cz, 7.4, 0.8, 34, {});
  }

  // ── Cover around capture points (sandbags, barriers, barrels, wrecks) ──
  const rng = new RNG(20261);
  for (const p of [...bp, ...cq]) {
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + 0.35;
      const r = p.radius * 0.72;
      const bx = p.x + Math.cos(a) * r;
      const bz = p.z + Math.sin(a) * r;
      if (i % 2 === 0) b.addSandbagLine(bx, bz, 5.2, -a + Math.PI / 2);
      else b.addJerseyBarrier(bx, bz, -a + Math.PI / 2);
    }
    b.addBarrel(p.x + 10, p.z - 9);
    b.addBarrel(p.x + 11.1, p.z - 8.2, 0x35566e);
    b.addWreckCar(p.x - 13, p.z + 11, rng.range(0, 3), rng.chance(0.45));
  }

  // Road barriers & craters & scattered wrecks
  for (let z = -250; z <= 250; z += 46) {
    b.addJerseyBarrier(-9, z + 6, 0);
    b.addJerseyBarrier(11, z - 5, 0);
    b.addBarrel(-11, z + 10);
  }
  for (let i = 0; i < 22; i++) {
    const wx = rng.range(-240, 240);
    const wz = rng.range(-240, 240);
    if (Math.abs(wx) < 18) continue;
    b.addWreckCar(wx, wz, rng.range(0, Math.PI), i % 4 === 0);
  }
  // Landmark black smoke columns on skyline
  for (const s of [{ x: -140, z: -200 }, { x: 155, z: -40 }, { x: -165, z: 170 }, { x: 148, z: 195 }, { x: 18, z: -90 }]) {
    b.smokeColumns.push({ x: s.x, y: b.computeHeight(s.x, s.z) + 2, z: s.z });
  }

  // Trees & utility poles along avenues
  for (let z = -310; z <= 310; z += 22) {
    if (Math.abs(z) < 22) continue;
    b.addTree(-21, z, false);
    b.addTree(23, z + 8, false);
    if (z % 44 === 0) { b.addUtilityPole(-52, z); b.addUtilityPole(55, z); }
  }
  for (let i = 0; i < 90; i++) {
    const tx2 = rng.range(-320, 320), tz2 = rng.range(-320, 320);
    if (Math.abs(tx2) < 155 && Math.abs(tz2) < 210) continue;
    b.addTree(tx2, tz2, false);
  }

  // Perimeter berm walls to give clear boundary
  const lim = 336;
  b.addBox('concreteDark', 0, -1, -lim, lim * 2 + 4, 3.2, 2, { material: 'concrete' });
  b.addBox('concreteDark', 0, -1, lim, lim * 2 + 4, 3.2, 2, { material: 'concrete' });
  b.addBox('concreteDark', -lim, -1, 0, 2, 3.2, lim * 2, { material: 'concrete' });
  b.addBox('concreteDark', lim, -1, 0, 2, 3.2, lim * 2, { material: 'concrete' });

  buildHelipadVisuals(b);
  b.finalizeStatics();

  // Waypoint graph (halfExtent 305)
  const extraPts = [...bp, ...cq].map((p) => ({ x: p.x, z: p.z }));
  b.waypoints.build(b.collision, 305, 11, extraPts);

  const vehiclePads: VehiclePad[] = makeFullVehiclePads(-28, 28);
  const aaSpots = AA_SPOTS_DEFAULT.map((p) => ({ ...p }));

  const supplySpots = bp.concat(cq).map((p) => ({ x: p.x + 6.5, z: p.z - 6.5 }));

  const dispose = () => {
    for (const g of b.ownedGeometries) g.dispose();
    for (const m of b.ownedMaterials) m.dispose();
  };

  return {
    id: 'city', name: '碎城防线', theme: 'city', weatherKey: 'city',
    group: b.group, collision: b.collision, waypoints: b.waypoints, heightAt: (x, z) => b.computeHeight(x, z), size: 700,
    bases: [{ x: 0, z: -292, name: '北境主基地' }, { x: 0, z: 292, name: '南境主基地' }],
    breakthroughPoints: bp,
    sectors,
    conquestPoints: cq,
    tdmBounds: { minX: -140, maxX: 140, minZ: -145, maxZ: 145 },
    vehiclePads, aaSpots, supplySpots, smokeColumns: b.smokeColumns, stairways: b.stairways, features2D: b.features2D,
    flags: [], rangeTargets: [], // flags assembled dynamically per mode to avoid duplicates
    ownedGeometries: b.ownedGeometries, ownedMaterials: b.ownedMaterials, dispose,
  };
}

// Note: flags need to be assembled per mode (breakthrough vs conquest use different point sets).
// Let's store prototype positions on WorldMapData via helper attachFlags(mapData, points).

export function attachFlagsToMap(map: WorldMapData, points: PointDef[]): PointFlagVisual[] {
  const flagsGroup = new THREE.Group();
  map.group.add(flagsGroup);
  const visuals = points.map((p) => createFlagVisual(p, map.heightAt(p.x, p.z), flagsGroup, map.ownedGeometries, map.ownedMaterials));
  map.flags = visuals;
  return visuals;
}

// ═════════════════════════════════════════════════════════════════════════════
// MAP 2: 赤沙油田 — 中东荒漠炼油厂
// ═════════════════════════════════════════════════════════════════════════════

export function buildDesertMap(): WorldMapData {
  const b = new MapBuilder(77, 5.5, 0.0042, 0xbe9f72, 0xa88c62);
  b.roads = [
    { x1: 0, z1: -340, x2: 0, z2: 340, width: 13 },
    { x1: -120, z1: -340, x2: -120, z2: 340, width: 10 },
    { x1: 120, z1: -340, x2: 120, z2: 340, width: 10 },
    { x1: -320, z1: -110, x2: 320, z2: -110, width: 11 },
    { x1: -320, z1: 0, x2: 320, z2: 0, width: 12 },
    { x1: -320, z1: 115, x2: 320, z2: 115, width: 11 },
  ];

  const bpLayout = [
    { x: -58, z: -115 }, { x: 58, z: -115 },
    { x: -64, z: -10 }, { x: 64, z: -8 },
    { x: -56, z: 96 }, { x: 58, z: 96 },
    { x: -52, z: 194 }, { x: 54, z: 194 },
  ];
  const bpNames = ['一号储罐区', '二号储罐区', '西炼油塔', '东炼油塔', '泵站车间', '输油总站', '炼化控制楼', '南装油站台'];
  const bp = makeBreakthroughPoints(bpLayout, bpNames);
  const sectors = makeSectors(bp, [-230, -120, -10, 96], [-160, -64, 44, 146]);

  const cqLayout = [
    { x: -124, z: -104 }, { x: 124, z: -104 },
    { x: 0, z: 4 }, { x: -122, z: 116 }, { x: 124, z: 116 },
  ];
  const cqNames = ['西北罐区', '东北炼塔', '中央管廊广场', '西南泵站', '东南油库'];
  const cq = cqLayout.map((p, i) => ({ id: 'ABCDE'[i], label: 'ABCDE'[i], name: cqNames[i], x: p.x, z: p.z, radius: 18, sector: -1 }));

  for (const p of [...bp, ...cq]) b.addFlatSpot(p.x, p.z, 34, 58);
  for (const p of [{ x: -58, z: -232 }, { x: 58, z: -232 }, { x: -62, z: 232 }, { x: 62, z: 232 }]) b.addFlatSpot(p.x, p.z, 18, 30);
  b.addFlatSpot(0, -285, 50, 72);
  b.addFlatSpot(0, 285, 50, 72);
  b.addFlatSpot(-120, 0, 160, 185);
  b.addFlatSpot(120, 0, 160, 185);
  addHelipadFlatSpots(b);
  b.finalizeFlatSpots();
  b.buildTerrain();

  const rng = new RNG(31077);

  // Giant oil storage tanks (储油罐群)
  const tankPositions: [number, number][] = [
    [-62, -128], [-94, -128], [-62, -158], [-94, -158],
    [62, -128], [94, -128], [62, -158], [94, -158],
    [-128, -96], [-128, -126],
    [128, -96], [128, -126],
    [-124, 124], [-156, 124], [-124, 156], [-156, 156],
    [124, 124], [156, 124], [124, 156], [156, 156],
    [-62, 62], [-94, 62],
    // Near-base approach oil tank clusters so refinery skyline is visible right from deployment
    [-58, -232], [58, -232], [-62, 232], [62, 232],
  ];
  for (const [tx, tz] of tankPositions) {
    const gy = b.computeHeight(tx, tz);
    // Concrete containment ring / bund wall (low circular square bund with gap)
    b.addBox('concrete', tx, gy, tz, 30, 1.1, 1.0, { material: 'concrete' }); // north wall behind? place bund segments offset
    const lastGeoRemoved = true; void lastGeoRemoved;
    // Large cylindrical oil tank
    b.addCylinder('tankWhite', tx, gy, tz, 10.5, 10.8, 12.5, 24, { material: 'metal', footprint: true });
    b.addCylinder('tankWhite', tx, gy + 12.5, tz, 1.2, 10.5, 2.2, 24, { collide: false });
    // Stair railings / ladder pipe on side
    b.addBox('metalDark', tx + 10.8, gy, tz, 0.6, 12.6, 1.2, { collide: false });
  }

  // Refinery distillation towers & pipe rack bridges (炼油塔与管道架桥)
  for (const side of [-1, 1]) {
    for (let z = -70; z <= 60; z += 26) {
      const tx = side * 64 + (z % 52 === 0 ? -10 : 10);
      const gy = b.computeHeight(tx, z);
      b.addCylinder('metal', tx, gy, z, 2.1, 2.5, 26, 14, { material: 'metal', footprint: true });
      // Platforms at intervals
      b.addCylinder('rust', tx, gy + 8, z, 3.2, 3.2, 0.4, 12, { collide: false });
      b.addCylinder('rust', tx, gy + 18, z, 3.2, 3.2, 0.4, 12, { collide: false });
      b.smokeColumns.push({ x: tx, y: gy + 26, z: z }); // refinery flare stacks!
    }
    // Long elevated pipe rack running north-south
    for (let z = -190; z <= 200; z += 14) {
      const px = side * 38;
      const gy = b.computeHeight(px, z);
      b.addBox('metalDark', px, gy, z, 0.8, 6.2, 0.8, { material: 'metal' });
    }
    for (let pipe = -2; pipe <= 2; pipe++) {
      const px = side * 38 + pipe * 1.3;
      // Elevated long pipes at y+4.5 (walk underneath freely)
      const segs = 26;
      for (let s = 0; s < segs; s++) {
        const z1 = -195 + s * 15;
        const z2 = z1 + 15;
        const mx = px, mz = (z1 + z2) / 2;
        const gy = b.computeHeight(mx, mz) + 4.5 + pipe * 0.15;
        const geo = new THREE.CylinderGeometry(0.38, 0.38, 15.2, 8);
        geo.rotateX(Math.PI / 2);
        geo.translate(mx, gy, mz);
        // Use addCylinder-like push into rust/metal bucket via manual
        const arr = (b as any).buckets.get('rust') ?? [];
        arr.push(geo);
        (b as any).buckets.set('rust', arr);
      }
    }
  }

  // Refinery halls & pump stations (low industrial buildings)
  const halls: [number, number, number, number, number][] = [
    [-170, -30, 26, 30, 2], [170, -30, 26, 30, 2],
    [-170, 50, 24, 28, 2], [170, 50, 24, 28, 2],
    [-46, -12, 20, 22, 2], [46, -12, 20, 22, 2],
    [-44, 96, 22, 20, 2], [46, 96, 22, 20, 2],
    [-46, 194, 24, 22, 2], [48, 194, 24, 22, 2],
    [-48, -115, 18, 20, 2], [48, -115, 18, 20, 2],
    [-48, 232, 22, 20, 2], [48, 232, 22, 20, 2],
    [-88, 228, 20, 18, 1], [88, 228, 20, 18, 1],
    [-88, -232, 20, 18, 1], [88, -232, 20, 18, 1],
  ];
  for (const [hx, hz, hw, hd, hf] of halls) {
    b.addBuilding(hx, hz, hw, hd, hf, { matKey: 'brickTan', ruined: true, seed: Math.floor(hx * 13 + hz) });
  }

  // Checkpoint watchtowers & concrete barriers along desert highway
  for (let z = -260; z <= 260; z += 40) {
    b.addJerseyBarrier(-10, z, 0);
    b.addJerseyBarrier(10, z + 12, 0);
    if (z % 80 === 0) {
      b.addBox('sandbag', -18, b.computeHeight(-18, z), z, 6, 1.15, 1, { material: 'sandbag', penetrable: 0.4 });
      b.addBarrel(-14, z + 2);
    }
  }

  // Oil pumpjacks (抽油机 silhouettes) scattered in desert flats
  for (let i = 0; i < 16; i++) {
    const px = (i % 2 === 0 ? -1 : 1) * rng.range(180, 280);
    const pz = rng.range(-260, 260);
    if (b.isInStairCorridor(px, pz, 5.5)) continue;
    const gy = b.computeHeight(px, pz);
    b.addBox('metalDark', px, gy, pz, 5, 0.8, 3, {});
    b.addBox('rust', px - 1.2, gy + 0.8, pz, 0.5, 6, 0.5, { rotY: 0.2 });
    b.addBox('rust', px + 1.2, gy + 0.8, pz, 0.5, 6, 0.5, { rotY: -0.2 });
    b.addBox('metalDark', px, gy + 6.2, pz, 8.5, 0.6, 1.1, { rotY: 0.1 });
  }

  // Wrecks, barrels, rocks (InstancedMesh rocks via tree-like custom bucket)
  for (let i = 0; i < 30; i++) {
    const wx = rng.range(-270, 270), wz = rng.range(-270, 270);
    if (Math.abs(wx) < 22) continue;
    b.addWreckCar(wx, wz, rng.range(0, Math.PI), i % 5 === 0);
  }
  for (let i = 0; i < 80; i++) {
    const rx = rng.range(-330, 330), rz = rng.range(-330, 330);
    const gy = b.computeHeight(rx, rz);
    const s = rng.range(1.2, 4.2);
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(rx, gy - 0.2, rz),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rng.range(0, 1), rng.range(0, 3), 0)),
      new THREE.Vector3(s, s * 0.65, s)
    );
    b.addInstancedItem('rock', () => new THREE.DodecahedronGeometry(1, 0), () => new THREE.MeshStandardMaterial({ color: 0x9d8258, roughness: 1 }), m);
    if (s > 2.2 && !b.isInStairCorridor(rx, rz, s * 0.8)) b.collision.addCylinder(rx, gy - 0.2, rz, s * 0.7, s * 0.5, { material: 'rock' });
  }

  for (const p of [...bp, ...cq]) {
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.6;
      b.addSandbagLine(p.x + Math.cos(a) * 12, p.z + Math.sin(a) * 12, 5, -a + Math.PI / 2);
    }
    b.addBarrel(p.x - 8, p.z + 9);
    b.addBarrel(p.x - 9, p.z + 9.6, 0xb08a32);
  }

  b.smokeColumns.push({ x: -20, y: b.computeHeight(-20, 40) + 1, z: 40 });
  b.smokeColumns.push({ x: 150, y: b.computeHeight(150, -180) + 1, z: -180 });

  const lim = 336;
  b.addBox('sandbag', 0, -1, -lim, lim * 2 + 4, 3.5, 2.5, { material: 'sandbag' });
  b.addBox('sandbag', 0, -1, lim, lim * 2 + 4, 3.5, 2.5, { material: 'sandbag' });
  b.addBox('sandbag', -lim, -1, 0, 2.5, 3.5, lim * 2, { material: 'sandbag' });
  b.addBox('sandbag', lim, -1, 0, 2.5, 3.5, lim * 2, { material: 'sandbag' });

  buildHelipadVisuals(b);
  b.finalizeStatics();
  b.waypoints.build(b.collision, 305, 12, [...bp, ...cq].map((p) => ({ x: p.x, z: p.z })));

  const vehiclePads: VehiclePad[] = makeFullVehiclePads(-32, 32);
  const aaSpots = AA_SPOTS_DEFAULT.map((p) => ({ ...p }));
  const supplySpots = bp.concat(cq).map((p) => ({ x: p.x + 7, z: p.z - 7 }));

  const dispose = () => {
    for (const g of b.ownedGeometries) g.dispose();
    for (const m of b.ownedMaterials) m.dispose();
  };

  return {
    id: 'desert', name: '赤沙油田', theme: 'desert', weatherKey: 'desert',
    group: b.group, collision: b.collision, waypoints: b.waypoints, heightAt: (x, z) => b.computeHeight(x, z), size: 700,
    bases: [{ x: 0, z: -290, name: '北侧集结营地' }, { x: 0, z: 290, name: '南侧炼化基地' }],
    breakthroughPoints: bp, sectors, conquestPoints: cq,
    tdmBounds: { minX: -125, maxX: 125, minZ: -125, maxZ: 125 },
    vehiclePads, aaSpots, supplySpots, smokeColumns: b.smokeColumns, stairways: b.stairways, features2D: b.features2D,
    flags: [], rangeTargets: [],
    ownedGeometries: b.ownedGeometries, ownedMaterials: b.ownedMaterials, dispose,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// MAP 3: 寒港风暴 — 北欧雪雾港口
// ═════════════════════════════════════════════════════════════════════════════

export function buildSnowMap(): WorldMapData {
  const b = new MapBuilder(303, 2.0, 0.006, 0xd7e2ec, 0x9eb2c4);
  b.roads = [
    { x1: 0, z1: -340, x2: 0, z2: 340, width: 14 },
    { x1: -115, z1: -340, x2: -115, z2: 340, width: 10 },
    { x1: 108, z1: -340, x2: 108, z2: 340, width: 12 },
    { x1: -320, z1: -120, x2: 300, z2: -120, width: 10 },
    { x1: -320, z1: 0, x2: 300, z2: 0, width: 12 },
    { x1: -320, z1: 120, x2: 300, z2: 120, width: 10 },
  ];

  const bpLayout = [
    { x: -48, z: -120 }, { x: 52, z: -120 },
    { x: -52, z: -12 }, { x: 54, z: -10 },
    { x: -46, z: 92 }, { x: 50, z: 92 },
    { x: -48, z: 186 }, { x: 52, z: 186 },
  ];
  const bpNames = ['西集装箱堆场', '东港吊机区', '一号仓库', '海关检验场', '冷链货场', '二号码头仓库', '北联检大楼', '南货栈'];
  const bp = makeBreakthroughPoints(bpLayout, bpNames);
  const sectors = makeSectors(bp, [-232, -124, -12, 96], [-166, -66, 42, 138]);

  const cqLayout = [
    { x: -110, z: -108 }, { x: 82, z: -114 },
    { x: 0, z: 0 }, { x: -108, z: 112 }, { x: 84, z: 116 },
  ];
  const cqNames = ['西箱区堆场', '港吊集装箱区', '中央货站', '西联仓库', '东冷库'];
  const cq = cqLayout.map((p, i) => ({ id: 'ABCDE'[i], label: 'ABCDE'[i], name: cqNames[i], x: p.x, z: p.z, radius: 18, sector: -1 }));

  for (const p of [...bp, ...cq]) b.addFlatSpot(p.x, p.z, 32, 52);
  b.addFlatSpot(0, -285, 50, 72);
  b.addFlatSpot(0, 285, 50, 72);
  b.addFlatSpot(0, 0, 155, 175);
  addHelipadFlatSpots(b);
  b.finalizeFlatSpots();
  b.buildTerrain(-1.9);

  const rng = new RNG(99103);

  // Container yard mazes (InstancedMesh boxes with per-instance colors)
  // Rows spaced so 4m wide lanes exist between containers for infantry & IFV passage
  const yardBlocks = [
    { x0: -96, x1: -34, z0: -160, z1: -86 },
    { x0: 26, x1: 88, z0: -160, z1: -86 },
    { x0: -98, x1: -26, z0: -56, z1: 48 },
    { x0: 26, x1: 92, z0: 36, z1: 138 },
    { x0: -86, x1: -20, z0: 150, z1: 226 },
  ];
  for (const yard of yardBlocks) {
    let colIdx = 0;
    for (let x = yard.x0; x <= yard.x1; x += 8.2) {
      let rowIdx = 0;
      for (let z = yard.z0; z <= yard.z1; z += 7.4) {
        // Leave deliberate cross-lanes for flanking & A* flow
        if ((rowIdx % 4 === 2) || (colIdx % 3 === 1 && rowIdx % 3 === 0)) { rowIdx++; continue; }
        const levels = rng.int(1, 3);
        b.addContainerStack(x, z, levels, rng.chance(0.5), rng);
        rowIdx++;
      }
      colIdx++;
    }
  }

  // Harbor warehouses (联排仓库厂房 — tall wide hangars with wide doorways)
  const warehouses: [number, number, number, number][] = [
    [-145, -110, 28, 36], [-145, -48, 28, 36], [-145, 16, 28, 36], [-145, 80, 28, 36], [-145, 144, 28, 36],
    [55, -62, 24, 30], [-56, 62, 24, 30], [58, 210, 26, 32], [-58, -214, 26, 30], [58, -214, 26, 30],
    [4, 46, 22, 20], [-4, -58, 22, 20],
  ];
  for (const [wx, wz, ww, wd] of warehouses) {
    b.addBuilding(wx, wz, ww, wd, 2, { matKey: 'metalDark', ruined: false, stairs: true, seed: Math.floor(wx * 9 + wz * 3) });
  }

  // Harbor Cranes (港口吊机 — massive yellow portal cranes along quay at x = 128..150)
  for (const cz of [-155, -55, 45, 145]) {
    const cx = 128;
    const gy = b.computeHeight(cx, cz);
    // 4 legs
    for (const lx of [-9, 9]) {
      for (const lz of [-8, 8]) {
        b.addBox('craneYellow', cx + lx, gy, cz + lz, 1.6, 30, 1.6, { material: 'metal' });
      }
    }
    // Portal beams
    b.addBox('craneYellow', cx, gy + 28, cz - 8, 22, 2.2, 1.8, { material: 'metal' });
    b.addBox('craneYellow', cx, gy + 28, cz + 8, 22, 2.2, 1.8, { material: 'metal' });
    b.addBox('craneYellow', cx - 9, gy + 28, cz, 1.8, 2.2, 18, { material: 'metal' });
    b.addBox('craneYellow', cx + 9, gy + 28, cz, 1.8, 2.2, 18, { material: 'metal' });
    // Boom jib extending east over water and west counterweight
    b.addBox('craneYellow', cx + 22, gy + 32, cz, 76, 2.4, 3.2, { material: 'metal', blocksMove: true });
    b.addBox('craneYellow', cx, gy + 38, cz, 2, 6, 2, { collide: false });
    // Hanging spreader cable & container hook
    b.addBox('metalDark', cx + 42, gy + 10, cz, 0.2, 22, 0.2, { collide: false });
    b.addBox('craneYellow', cx + 42, gy + 9, cz, 6, 1.2, 2.5, { collide: false });
  }

  // Cargo ship silhouette moored offshore at x = 205
  const shipX = 212, shipZ = 20;
  b.addBox('metalDark', shipX, -2.2, shipZ, 28, 9, 150, { collide: false });
  b.addBox('rust', shipX, 6.8, shipZ, 26.5, 1.2, 148, { collide: false });
  // Ship superstructure bridge tower
  b.addBox('tankWhite', shipX, 8, shipZ + 54, 22, 18, 14, { collide: false });
  b.addBox('metalDark', shipX, 26, shipZ + 54, 18, 3, 10, { collide: false });
  b.smokeColumns.push({ x: shipX, y: 29, z: shipZ + 52 });
  // Deck containers on ship
  for (let z = shipZ - 62; z < shipZ + 36; z += 13) {
    b.addBox(z % 26 === 0 ? 'rust' : 'tankGreen', shipX, 8, z, 20, 5, 11, { collide: false });
  }

  // Iced quay edge concrete barriers & bollards near water boundary (x ~ 168)
  for (let z = -320; z <= 320; z += 24) {
    b.addJerseyBarrier(162, z, Math.PI / 2);
  }

  // Wrecks & snow-covered barrels & sandbag lines at points
  for (const p of [...bp, ...cq]) {
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.2;
      b.addSandbagLine(p.x + Math.cos(a) * 12, p.z + Math.sin(a) * 12, 5.2, -a + Math.PI / 2);
    }
    b.addBarrel(p.x + 9, p.z + 8, 0x3d6b8a);
    b.addWreckCar(p.x - 10, p.z - 9, rng.range(0, 3), rng.chance(0.5));
  }

  for (let i = 0; i < 55; i++) {
    const tx = rng.range(-310, -165);
    const tz = rng.range(-310, 310);
    b.addTree(tx, tz, true);
  }
  for (let i = 0; i < 20; i++) {
    const tx = rng.range(-310, 310), tz = rng.range(-310, -240);
    if (Math.abs(tx) < 45) continue;
    b.addTree(tx, tz, true);
  }

  b.smokeColumns.push({ x: -60, y: b.computeHeight(-60, 10) + 2, z: 10 });
  b.smokeColumns.push({ x: 40, y: b.computeHeight(40, -40) + 2, z: -40 });
  b.smokeColumns.push({ x: -120, y: b.computeHeight(-120, 190) + 2, z: 190 });

  // Perimeter walls
  const lim = 336;
  b.addBox('metalDark', 0, -1, -lim, lim * 2 + 4, 4, 2, {});
  b.addBox('metalDark', 0, -1, lim, lim * 2 + 4, 4, 2, {});
  b.addBox('metalDark', -lim, -1, 0, 2, 4, lim * 2, {});
  b.addBox('concreteDark', 170, -2, 0, 3, 5, lim * 2, {}); // dock edge sea wall

  buildHelipadVisuals(b);
  b.finalizeStatics();
  b.waypoints.build(b.collision, 285, 11, [...bp, ...cq].map((p) => ({ x: p.x, z: p.z })));

  const vehiclePads: VehiclePad[] = makeFullVehiclePads(-32, 32);
  const aaSpots = AA_SPOTS_DEFAULT.map((p) => ({ ...p }));
  const supplySpots = bp.concat(cq).map((p) => ({ x: p.x + 7, z: p.z - 7 }));

  const dispose = () => {
    for (const g of b.ownedGeometries) g.dispose();
    for (const m of b.ownedMaterials) m.dispose();
  };

  return {
    id: 'snow', name: '寒港风暴', theme: 'snow', weatherKey: 'snow',
    group: b.group, collision: b.collision, waypoints: b.waypoints, heightAt: (x, z) => b.computeHeight(x, z), size: 700,
    bases: [{ x: 0, z: -290, name: '北侧冰封营地' }, { x: 0, z: 290, name: '南侧港口枢纽' }],
    breakthroughPoints: bp, sectors, conquestPoints: cq,
    tdmBounds: { minX: -112, maxX: 118, minZ: -118, maxZ: 118 },
    vehiclePads, aaSpots, supplySpots, smokeColumns: b.smokeColumns, stairways: b.stairways, features2D: b.features2D,
    flags: [], rangeTargets: [],
    ownedGeometries: b.ownedGeometries, ownedMaterials: b.ownedMaterials, dispose,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// GUN RANGE: 靶场试枪场景
// ═════════════════════════════════════════════════════════════════════════════

export function buildRangeMap(): WorldMapData {
  const b = new MapBuilder(5, 0, 0.01, 0x5d6b4c, 0x4e5c41);
  b.baseAmp = 0;
  b.roads = [];
  b.finalizeFlatSpots();
  b.buildTerrain();
  b.collision.boundsHalfSize = 270;

  // Concrete shooting floor slab (visual + ground height 0)
  b.addBox('concrete', 0, -0.3, -115, 76, 0.3, 256, { collide: false });

  // Covered firing canopy high overhead (z from +6 to -6) leaving forward sky open
  b.addBox('metal', 0, 9.2, 1.5, 68, 0.4, 9, { collide: false });
  for (const px of [-32, -16, 16, 32]) {
    for (const pz of [5.5, -2.5]) {
      b.addBox('concreteDark', px, 0, pz, 0.6, 9.2, 0.6, {});
    }
  }

  // Shooting bench table at spawn (player stands at z=0, table at z=-2.2 — low 1.05m cover)
  b.addBox('wood', 0, 0, -3.0, 14, 1.02, 1.1, { material: 'wood', penetrable: 0.5 });
  b.addBox('wood', -20, 0, -3.0, 10, 1.02, 1.1, { material: 'wood', penetrable: 0.5 });
  b.addBox('wood', 20, 0, -3.0, 10, 1.02, 1.1, { material: 'wood', penetrable: 0.5 });

  // Side range walls / earth berms
  b.addBox('concreteDark', -38, 0, -115, 2, 9, 258, {});
  b.addBox('concreteDark', 38, 0, -115, 2, 9, 258, {});
  b.addBox('concreteDark', 0, 0, 12, 78, 9, 2, {});
  b.addBox('concreteDark', 0, 0, -242, 78, 14, 3, {});

  // Distance marker signs every 25m along both side walls
  const signMatCache: THREE.Material[] = [];
  b.ownedMaterials.push(...signMatCache);
  for (const dist of [25, 50, 100, 150, 200]) {
    const z = -dist;
    const c = document.createElement('canvas');
    c.width = 256; c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#1e293b'; ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 8; ctx.strokeRect(4, 4, 248, 120);
    ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 72px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(`${dist}m`, 128, 68);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex });
    b.ownedMaterials.push(mat);
    const geo = new THREE.PlaneGeometry(4.5, 2.25);
    b.ownedGeometries.push(geo);
    const s1 = new THREE.Mesh(geo, mat);
    s1.position.set(-36.9, 3.2, z);
    s1.rotation.y = Math.PI / 2;
    b.group.add(s1);
    const s2 = new THREE.Mesh(geo, mat);
    s2.position.set(36.9, 3.2, z);
    s2.rotation.y = -Math.PI / 2;
    b.group.add(s2);
  }

  // Lane divider baffles along side poles (light crossbars high up, don't block sky)
  for (let z = -30; z >= -210; z -= 60) {
    b.addBox('concrete', 0, 11.5, z, 72, 0.4, 0.8, { collide: false });
  }

  // Range target placements: 25 / 50 / 100 / 200m + moving rails + armored dummies + barrels + penetration wall
  const rt: RangeTargetSpot[] = [
    { x: -10, z: -25, kind: 'paper', label: '25m 固定靶' },
    { x: 0, z: -25, kind: 'paper', label: '25m 主靶' },
    { x: 10, z: -25, kind: 'paper', label: '25m 固定靶' },
    { x: -16, z: -50, kind: 'paper', label: '50m 固定靶' },
    { x: 0, z: -50, kind: 'paper', label: '50m 主靶' },
    { x: 16, z: -50, kind: 'paper', label: '50m 固定靶' },
    { x: -14, z: -100, kind: 'paper', label: '100m 固定靶' },
    { x: 2, z: -100, kind: 'paper', label: '100m 主靶' },
    { x: 14, z: -100, kind: 'dummy', label: '100m 装甲假人' },
    { x: -12, z: -200, kind: 'paper', label: '200m 远射靶' },
    { x: 8, z: -200, kind: 'paper', label: '200m 远射靶' },
    // Moving targets on rails
    { x: -8, z: -38, kind: 'moving', moveRange: 9, moveSpeed: 3.2, label: '50m 横向移动靶' },
    { x: 8, z: -78, kind: 'moving', moveRange: 12, moveSpeed: 4.2, label: '80m 快速移动靶' },
    { x: 0, z: -132, kind: 'moving', moveRange: 16, moveSpeed: 3.6, label: '130m 移动靶' },
    // Armored dummies (close/mid range armor test)
    { x: -8, z: -40, kind: 'dummy', label: '40m 装甲假人' },
    { x: 6, z: -42, kind: 'dummy', label: '42m 装甲假人' },
    { x: -6, z: -75, kind: 'dummy', label: '75m 装甲假人' },
    // Explosive barrels
    { x: -3, z: -30, kind: 'barrel', label: '爆炸油桶' },
    { x: 12, z: -58, kind: 'barrel', label: '爆炸油桶' },
    { x: -16, z: -88, kind: 'barrel', label: '爆炸油桶' },
  ];

  // Penetration test barrier (wooden fence + sandbag wall to shoot through at targets behind it)
  b.addBox('wood', 22, 0, -32, 10, 2.2, 0.25, { material: 'wood', penetrable: 0.9 });
  rt.push({ x: 22, z: -45, kind: 'paper', label: '木板后穿透测试靶' });
  b.addBox('sandbag', -26, 0, -32, 9, 1.5, 0.8, { material: 'sandbag', penetrable: 0.55 });
  rt.push({ x: -26, z: -46, kind: 'dummy', label: '沙袋后穿透假人' });

  // Sandbag cover piles & rocks along berm foot
  for (let z = -20; z >= -220; z -= 18) {
    b.addBarrel(-34, z);
    b.addBarrel(34, z - 5, 0x2d4a6e);
  }

  b.finalizeStatics();
  // Build simple straight-lane waypoints for completeness
  b.waypoints.build(b.collision, 30, 10, []);

  const dispose = () => {
    for (const g of b.ownedGeometries) g.dispose();
    for (const m of b.ownedMaterials) m.dispose();
  };

  return {
    id: 'range', name: '靶场试枪场', theme: 'range', weatherKey: 'range',
    group: b.group, collision: b.collision, waypoints: b.waypoints, heightAt: () => 0, size: 500,
    bases: [{ x: 0, z: 0, name: '射击位' }, { x: 0, z: -235, name: '远端靶壕' }],
    breakthroughPoints: [], sectors: [], conquestPoints: [],
    tdmBounds: { minX: -36, maxX: 36, minZ: -240, maxZ: 10 },
    vehiclePads: [], aaSpots: [], supplySpots: [], smokeColumns: [], stairways: [], features2D: b.features2D,
    flags: [], rangeTargets: rt,
    ownedGeometries: b.ownedGeometries, ownedMaterials: b.ownedMaterials, dispose,
  };
}

export function buildMapById(id: MapId | 'range'): WorldMapData {
  switch (id) {
    case 'desert': return buildDesertMap();
    case 'snow': return buildSnowMap();
    case 'range': return buildRangeMap();
    default: return buildCityMap();
  }
}
