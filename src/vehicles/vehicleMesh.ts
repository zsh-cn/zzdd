import * as THREE from 'three';
import type { TeamId } from '../config/balance';

export type VehicleType = 'mbt' | 'ifv' | 'aa' | 'heli' | 'aa_gun';

const armorMats = new Map<TeamId, THREE.MeshStandardMaterial>();
const trackMat = new THREE.MeshStandardMaterial({ color: 0x222528, roughness: 0.9, metalness: 0.3 });
const wheelMat = new THREE.MeshStandardMaterial({ color: 0x2d3136, roughness: 0.85, metalness: 0.35 });
const detailMat = new THREE.MeshStandardMaterial({ color: 0x3a424c, roughness: 0.6, metalness: 0.5 });
const glassMat = new THREE.MeshStandardMaterial({ color: 0x2c6478, roughness: 0.14, metalness: 0.65 });
const bladeMat = new THREE.MeshStandardMaterial({ color: 0x262a2f, roughness: 0.65, metalness: 0.4 });
const concreteMat = new THREE.MeshStandardMaterial({ color: 0x6d7379, roughness: 0.92, metalness: 0.05 });
const sandbagMat = new THREE.MeshStandardMaterial({ color: 0x9b8c69, roughness: 1 });
const crateMat = new THREE.MeshStandardMaterial({ color: 0x4f5b3c, roughness: 0.85 });
for (const m of [trackMat, wheelMat, detailMat, glassMat, bladeMat, concreteMat, sandbagMat, crateMat]) m.userData.shared = true;

function getArmorMat(team: TeamId): THREE.MeshStandardMaterial {
  let m = armorMats.get(team);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color: team === 0 ? 0x56687a : 0xa88b56, roughness: 0.68, metalness: 0.35 });
    m.userData.shared = true;
    armorMats.set(team, m);
  }
  return m;
}

function box(parent: THREE.Object3D, w: number, h: number, l: number, x: number, y: number, z: number, mat: THREE.Material, rx = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), mat);
  m.position.set(x, y, z);
  m.rotation.x = rx;
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function cylX(parent: THREE.Object3D, r: number, w: number, x: number, y: number, z: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 12), mat);
  m.rotation.z = Math.PI / 2;
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function cylZ(parent: THREE.Object3D, r: number, l: number, x: number, y: number, z: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, l, 12), mat);
  m.rotation.x = Math.PI / 2;
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  return m;
}

function cylY(parent: THREE.Object3D, rTop: number, rBot: number, h: number, x: number, y: number, z: number, mat: THREE.Material, segs = 12): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, segs), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

export class VehicleMesh {
  root = new THREE.Group();
  turretGroup = new THREE.Group();
  barrelGroup = new THREE.Group();
  barrelTip = new THREE.Object3D();
  barrelTipLeft = new THREE.Object3D();
  barrelTipRight = new THREE.Object3D();
  coaxTip = new THREE.Object3D();
  podTipLeft: THREE.Object3D | null = null;
  podTipRight: THREE.Object3D | null = null;
  rotorMain: THREE.Object3D | null = null;
  rotorTail: THREE.Object3D | null = null;
  muzzleFlash: THREE.Mesh;
  wreckFireLight: THREE.PointLight;

  constructor(type: VehicleType, team: TeamId) {
    const armor = getArmorMat(team);
    const teamAccent = new THREE.MeshBasicMaterial({ color: team === 0 ? 0x38bdf8 : 0xfb923c });
    this.root.rotation.order = 'YXZ';

    if (type === 'mbt') {
      // Tracks left/right
      for (const side of [-1, 1]) {
        box(this.root, 0.78, 0.92, 7.3, side * 1.62, 0.52, 0, trackMat);
        for (let i = 0; i < 6; i++) {
          cylX(this.root, 0.4, 0.82, side * 1.64, 0.44, -2.8 + i * 1.12, wheelMat);
        }
        // Side skirt armor
        box(this.root, 0.14, 0.62, 6.8, side * 1.98, 1.12, 0, armor);
      }
      // Lower hull & sloped upper glacis
      box(this.root, 2.9, 0.78, 7.2, 0, 1.12, 0, armor);
      box(this.root, 3.2, 0.55, 2.6, 0, 1.55, -2.3, armor, -0.38); // sloped front glacis
      box(this.root, 3.1, 0.3, 2.2, 0, 1.62, 2.4, detailMat); // engine deck grille
      // Headlights & team stripe
      box(this.root, 0.32, 0.18, 0.1, -1.1, 1.48, -3.58, new THREE.MeshBasicMaterial({ color: 0xfff1c2 }));
      box(this.root, 0.32, 0.18, 0.1, 1.1, 1.48, -3.58, new THREE.MeshBasicMaterial({ color: 0xfff1c2 }));

      // Turret
      this.turretGroup.position.set(0, 2.15, 0.25);
      this.root.add(this.turretGroup);
      box(this.turretGroup, 2.6, 0.72, 3.5, 0, 0.2, 0, armor);
      box(this.turretGroup, 2.2, 0.45, 1.3, 0, 0.62, -0.3, armor); // top bustle/cheek
      box(this.turretGroup, 0.9, 0.32, 1.0, 0.6, 0.92, 0.2, armor); // commander cupola
      box(this.turretGroup, 0.5, 0.16, 0.08, 0.6, 0.96, -0.32, glassMat); // optics sight block
      box(this.turretGroup, 0.5, 0.28, 0.5, -0.72, 0.7, -0.75, detailMat); // gunner sight
      // Smoke launcher pods on sides
      for (const s of [-1, 1]) {
        box(this.turretGroup, 0.42, 0.28, 0.55, s * 1.42, 0.1, -0.8, detailMat);
      }
      // Main gun barrel (5.4m long, local -Z)
      this.barrelGroup.position.set(0, 0.18, -1.65);
      this.turretGroup.add(this.barrelGroup);
      box(this.barrelGroup, 0.6, 0.56, 0.8, 0, 0, -0.2, armor); // mantlet
      cylZ(this.barrelGroup, 0.115, 4.8, 0, 0, -2.6, detailMat);
      cylZ(this.barrelGroup, 0.155, 0.75, 0, 0, -2.2, detailMat); // bore evacuator
      box(this.barrelGroup, 0.32, 0.22, 0.42, 0, 0, -4.95, trackMat); // muzzle brake
      this.barrelTip.position.set(0, 0, -5.2);
      this.barrelGroup.add(this.barrelTip);
      this.coaxTip.position.set(0.85, 0.32, -1.85);
      this.turretGroup.add(this.coaxTip);
    } else if (type === 'ifv') {
      // IFV 8x8 wheeled hull
      box(this.root, 3.1, 1.25, 6.8, 0, 1.25, 0, armor);
      box(this.root, 2.8, 0.65, 1.8, 0, 1.65, -2.7, armor, -0.35);
      box(this.root, 3.2, 0.32, 6.4, 0, 1.9, 0, armor);
      for (const side of [-1, 1]) {
        for (let i = 0; i < 4; i++) {
          cylX(this.root, 0.62, 0.5, side * 1.65, 0.62, -2.45 + i * 1.62, wheelMat);
        }
      }
      // Turret with 30mm autocannon + ATGM pods
      this.turretGroup.position.set(0, 2.05, -0.2);
      this.root.add(this.turretGroup);
      box(this.turretGroup, 1.9, 0.75, 2.4, 0, 0.35, 0, armor);
      box(this.turretGroup, 1.3, 0.25, 1.2, 0, 0.82, 0.2, detailMat);
      box(this.turretGroup, 0.36, 0.42, 1.5, -1.05, 0.4, 0.2, detailMat); // ATGM pod
      box(this.turretGroup, 0.36, 0.42, 1.5, 1.05, 0.4, 0.2, detailMat);
      this.barrelGroup.position.set(0, 0.4, -1.15);
      this.turretGroup.add(this.barrelGroup);
      box(this.barrelGroup, 0.46, 0.44, 0.5, 0, 0, -0.1, detailMat);
      cylZ(this.barrelGroup, 0.075, 3.4, 0, 0, -1.85, detailMat);
      this.barrelTip.position.set(0, 0, -3.6);
      this.barrelGroup.add(this.barrelTip);
      this.coaxTip.position.set(0.6, 0.45, -1.3);
      this.turretGroup.add(this.coaxTip);
    } else if (type === 'aa') {
      // Tracked self-propelled AA (弹炮合一防空车): tracked hull + radar turret + twin 25mm + SAM pods
      for (const side of [-1, 1]) {
        box(this.root, 0.72, 0.88, 6.7, side * 1.58, 0.5, 0, trackMat);
        for (let i = 0; i < 6; i++) {
          cylX(this.root, 0.38, 0.76, side * 1.6, 0.42, -2.55 + i * 1.02, wheelMat);
        }
        box(this.root, 0.12, 0.55, 6.2, side * 1.92, 1.05, 0, armor);
      }
      box(this.root, 2.85, 1.0, 6.6, 0, 1.12, 0, armor);
      box(this.root, 3.0, 0.5, 2.2, 0, 1.5, -2.2, armor, -0.34);
      box(this.root, 2.8, 0.28, 2.1, 0, 1.72, 2.2, detailMat);
      box(this.root, 0.9, 0.1, 0.08, 0, 1.55, -3.3, teamAccent);

      this.turretGroup.position.set(0, 1.88, -0.05);
      this.root.add(this.turretGroup);
      box(this.turretGroup, 2.25, 0.88, 2.65, 0, 0.42, 0.1, armor);
      box(this.turretGroup, 2.05, 0.52, 0.7, 0, 0.35, -1.25, armor, -0.38);
      // Tracking/search radar antenna on rear turret roof
      box(this.turretGroup, 0.2, 0.38, 0.2, 0, 0.98, 1.12, detailMat);
      box(this.turretGroup, 1.65, 0.42, 0.12, 0, 1.28, 1.12, detailMat, -0.18);
      box(this.turretGroup, 1.35, 0.06, 0.05, 0, 1.3, 1.05, teamAccent, -0.18);
      // Optical tracker ball
      box(this.turretGroup, 0.38, 0.36, 0.38, -0.65, 0.98, -0.75, glassMat);

      // 4 ready-to-fire SAM canisters (2x2 per side box pod) on turret flanks
      for (const s of [-1, 1]) {
        const pod = box(this.turretGroup, 0.56, 0.58, 1.85, s * 1.4, 0.46, -0.1, detailMat, -0.1);
        void pod;
        for (const ox of [-0.13, 0.13]) {
          for (const oy of [-0.13, 0.13]) {
            box(this.turretGroup, 0.2, 0.2, 0.06, s * 1.4 + ox, 0.46 + oy, -1.04, trackMat);
          }
        }
      }
      this.podTipLeft = new THREE.Object3D();
      this.podTipLeft.position.set(-1.4, 0.66, -1.1);
      this.turretGroup.add(this.podTipLeft);
      this.podTipRight = new THREE.Object3D();
      this.podTipRight.position.set(1.4, 0.66, -1.1);
      this.turretGroup.add(this.podTipRight);

      // Twin 25mm AA barrels
      this.barrelGroup.position.set(0, 0.46, -1.32);
      this.turretGroup.add(this.barrelGroup);
      box(this.barrelGroup, 0.85, 0.42, 0.62, 0, 0, -0.12, detailMat);
      for (const s of [-1, 1]) {
        cylZ(this.barrelGroup, 0.06, 3.7, s * 0.26, 0, -2.05, detailMat);
        cylZ(this.barrelGroup, 0.092, 0.55, s * 0.26, 0, -3.45, trackMat); // perforated flash suppressor
        box(this.barrelGroup, 0.16, 0.2, 0.32, s * 0.26, 0, -3.95, trackMat); // muzzle brake
      }
      this.barrelTip.position.set(0, 0, -4.12);
      this.barrelGroup.add(this.barrelTip);
      this.barrelTipLeft.position.set(-0.26, 0, -4.12);
      this.barrelGroup.add(this.barrelTipLeft);
      this.barrelTipRight.position.set(0.26, 0, -4.12);
      this.barrelGroup.add(this.barrelTipRight);
      this.coaxTip.position.set(0, 0.15, -3.9);
      this.barrelGroup.add(this.coaxTip);
    } else if (type === 'aa_gun') {
      // Stationary twin 57mm AA emplacement: concrete octagon pad, sandbag arc, shield, twin barrels, missile rail
      cylY(this.root, 2.75, 3.05, 0.32, 0, 0.16, 0, concreteMat, 8);
      cylY(this.root, 0.48, 0.66, 1.05, 0, 0.82, 0, detailMat, 10);
      cylY(this.root, 0.95, 0.95, 0.18, 0, 1.38, 0, detailMat, 12);

      // Sandbag arc with rear entry left open (angles measured in XZ)
      for (let i = 0; i < 11; i++) {
        const a = -Math.PI * 0.12 + (i / 10) * Math.PI * 1.24;
        const bx = Math.cos(a) * 3.35, bz = Math.sin(a) * 3.35;
        const lower = box(this.root, 0.95, 0.5, 0.62, bx, 0.3, bz, sandbagMat);
        lower.rotation.y = -a + Math.PI / 2;
        const upper = box(this.root, 0.88, 0.46, 0.58, bx, 0.75, bz, sandbagMat);
        upper.rotation.y = -a + Math.PI / 2 + 0.06;
      }
      // Ammo crates beside gun
      box(this.root, 0.85, 0.45, 0.55, -1.85, 0.55, 1.25, crateMat);
      box(this.root, 0.8, 0.42, 0.5, -1.65, 0.98, 1.3, crateMat).rotation.y = 0.25;

      this.turretGroup.position.set(0, 1.5, 0);
      this.root.add(this.turretGroup);
      box(this.turretGroup, 1.3, 0.36, 1.55, 0, 0.16, 0.12, detailMat); // cradle base
      // Side gun shields angled outward (center stays open for sightline & barrels)
      const lShield = box(this.turretGroup, 0.08, 1.12, 2.3, -1.12, 0.68, -0.38, armor);
      lShield.rotation.y = 0.2;
      const rShield = box(this.turretGroup, 0.08, 1.12, 2.3, 1.12, 0.68, -0.38, armor);
      rShield.rotation.y = -0.2;
      box(this.turretGroup, 1.15, 0.26, 0.07, 0, 0.2, -1.5, armor); // low front lip only
      box(this.turretGroup, 0.55, 0.08, 0.5, 0, 0.02, 1.45, trackMat); // gunner seat
      box(this.turretGroup, 0.55, 0.45, 0.07, 0, 0.28, 1.72, trackMat); // backrest

      // Single ready SAM tube rail on left side of mount
      box(this.turretGroup, 0.34, 0.34, 1.65, -1.32, 0.55, -0.3, crateMat, -0.05);
      this.podTipLeft = new THREE.Object3D();
      this.podTipLeft.position.set(-1.32, 0.62, -1.15);
      this.turretGroup.add(this.podTipLeft);
      this.podTipRight = new THREE.Object3D();
      this.podTipRight.position.set(1.32, 0.62, -1.15);
      this.turretGroup.add(this.podTipRight);
      box(this.turretGroup, 0.34, 0.34, 1.65, 1.32, 0.55, -0.3, crateMat, -0.05); // matching right pod

      this.barrelGroup.position.set(0, 0.62, 0);
      this.turretGroup.add(this.barrelGroup);
      for (const s of [-1, 1]) {
        box(this.barrelGroup, 0.3, 0.34, 0.9, s * 0.28, 0, 0.12, detailMat); // breech
        cylZ(this.barrelGroup, 0.074, 4.25, s * 0.28, 0, -2.5, detailMat); // long barrel
        cylZ(this.barrelGroup, 0.1, 1.4, s * 0.28, 0.11, -1.2, trackMat); // recoil cylinder above? placed slightly above
        box(this.barrelGroup, 0.22, 0.18, 0.42, s * 0.28, 0, -4.65, trackMat); // muzzle brake
      }
      box(this.barrelGroup, 0.14, 0.18, 2.4, 0, -0.2, -0.6, detailMat); // recoil recuperator below
      this.barrelTip.position.set(0, 0, -4.88);
      this.barrelGroup.add(this.barrelTip);
      this.barrelTipLeft.position.set(-0.28, 0, -4.88);
      this.barrelGroup.add(this.barrelTipLeft);
      this.barrelTipRight.position.set(0.28, 0, -4.88);
      this.barrelGroup.add(this.barrelTipRight);
      this.coaxTip.position.set(0, 0, -4.88);
      this.barrelGroup.add(this.coaxTip);
    } else {
      // ── Armed Attack Helicopter (local -Z nose; y=0 at skid bottom) ──
      // Landing skids & struts
      for (const s of [-1, 1]) {
        box(this.root, 0.15, 0.14, 5.1, s * 1.28, 0.07, -0.25, trackMat);
        box(this.root, 0.15, 0.14, 0.85, s * 1.28, 0.26, -3.1, trackMat, -0.55); // upturned front tip
        box(this.root, 0.11, 0.68, 0.12, s * 1.15, 0.46, -1.55, detailMat);
        box(this.root, 0.11, 0.68, 0.12, s * 1.15, 0.46, 1.2, detailMat);
      }
      box(this.root, 2.5, 0.1, 0.12, 0, 0.72, -1.55, detailMat);
      box(this.root, 2.5, 0.1, 0.12, 0, 0.72, 1.2, detailMat);

      // Armored fuselage & stepped tandem cockpit canopy
      box(this.root, 1.95, 0.72, 5.0, 0, 1.02, -0.2, armor); // belly
      box(this.root, 2.2, 1.48, 4.5, 0, 1.95, -0.25, armor); // main cabin
      // Angular nose radome below canopy + sloped cockpit glass with armor roof frames
      box(this.root, 1.5, 0.72, 1.45, 0, 1.18, -3.35, armor, -0.22);
      box(this.root, 1.66, 0.92, 1.75, 0, 1.98, -2.72, glassMat, -0.38); // sloped front canopy glass
      box(this.root, 0.12, 1.0, 1.85, -0.86, 1.98, -2.72, armor, -0.38); // canopy side frame L
      box(this.root, 0.12, 1.0, 1.85, 0.86, 1.98, -2.72, armor, -0.38); // canopy side frame R
      box(this.root, 1.44, 0.8, 1.25, 0, 2.38, -1.45, glassMat, -0.2); // raised rear gunner canopy
      box(this.root, 1.66, 0.24, 1.65, 0, 2.72, -1.42, armor, -0.12); // canopy roof frame
      box(this.root, 0.1, 0.14, 4.2, -1.12, 2.45, -0.3, teamAccent); // team recognition stripe L
      box(this.root, 0.1, 0.14, 4.2, 1.12, 2.45, -0.3, teamAccent); // team recognition stripe R

      // Engine nacelles & exhausts
      box(this.root, 1.62, 0.68, 2.85, 0, 2.92, 0.65, detailMat);
      for (const s of [-1, 1]) {
        box(this.root, 0.46, 0.36, 0.85, s * 0.98, 2.92, 1.45, trackMat);
      }

      // Tail boom, stabilizers and fin
      box(this.root, 0.74, 0.7, 5.4, 0, 2.34, 4.25, armor);
      box(this.root, 0.52, 0.5, 2.3, 0, 2.44, 6.85, armor);
      box(this.root, 0.16, 2.15, 1.15, 0, 3.15, 7.55, armor, -0.2); // vertical fin
      box(this.root, 2.65, 0.1, 0.65, 0, 2.4, 6.4, armor); // horizontal stabilizer

      // Stub wings + rocket pods
      for (const s of [-1, 1]) {
        box(this.root, 2.05, 0.14, 1.35, s * 1.95, 1.88, 0.05, armor);
        box(this.root, 0.08, 0.45, 1.25, s * 2.98, 1.88, 0.05, detailMat); // wingtip fence
        cylZ(this.root, 0.37, 1.95, s * 2.12, 1.46, 0.0, detailMat); // 19-tube rocket pod
        cylZ(this.root, 0.31, 0.06, s * 2.12, 1.46, -0.99, trackMat); // pod front face
      }
      this.podTipLeft = new THREE.Object3D();
      this.podTipLeft.position.set(-2.12, 1.46, -1.15);
      this.root.add(this.podTipLeft);
      this.podTipRight = new THREE.Object3D();
      this.podTipRight.position.set(2.12, 1.46, -1.15);
      this.root.add(this.podTipRight);

      // Chin gun turret (30mm chain gun + optical turret ball)
      this.turretGroup.position.set(0, 1.08, -3.55);
      this.root.add(this.turretGroup);
      box(this.turretGroup, 0.68, 0.56, 0.72, 0, -0.06, 0, detailMat);
      box(this.turretGroup, 0.34, 0.3, 0.34, -0.42, 0.12, -0.12, glassMat);
      this.barrelGroup.position.set(0, -0.08, -0.3);
      this.turretGroup.add(this.barrelGroup);
      box(this.barrelGroup, 0.28, 0.26, 0.5, 0, 0, -0.1, trackMat);
      cylZ(this.barrelGroup, 0.055, 1.55, 0, 0, -0.95, detailMat);
      this.barrelTip.position.set(0, 0, -1.78);
      this.barrelGroup.add(this.barrelTip);
      this.barrelTipLeft.position.copy(this.barrelTip.position);
      this.barrelGroup.add(this.barrelTipLeft);
      this.barrelTipRight.position.copy(this.barrelTip.position);
      this.barrelGroup.add(this.barrelTipRight);
      this.coaxTip.position.copy(this.barrelTip.position);
      this.barrelGroup.add(this.coaxTip);

      // Main rotor mast + 4-blade rotor + subtle motion blur disc
      cylY(this.root, 0.14, 0.18, 0.75, 0, 3.48, 0.3, detailMat, 10);
      const rotorMain = new THREE.Group();
      rotorMain.position.set(0, 3.88, 0.3);
      this.root.add(rotorMain);
      box(rotorMain, 0.42, 0.2, 0.42, 0, 0, 0, detailMat);
      for (let i = 0; i < 4; i++) {
        const pivot = new THREE.Group();
        pivot.rotation.y = (i * Math.PI) / 2;
        box(pivot, 0.36, 0.045, 5.75, 0, 0, 2.95, bladeMat);
        rotorMain.add(pivot);
      }
      const blurGeo = new THREE.CircleGeometry(5.85, 36);
      blurGeo.rotateX(-Math.PI / 2);
      const blurMat = new THREE.MeshBasicMaterial({ color: 0x1f2937, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide });
      const blurDisc = new THREE.Mesh(blurGeo, blurMat);
      blurDisc.position.y = 0.01;
      rotorMain.add(blurDisc);
      this.rotorMain = rotorMain;

      // Tail rotor (cross blades in YZ plane rotating around X)
      const rotorTail = new THREE.Group();
      rotorTail.position.set(-0.38, 2.9, 7.7);
      this.root.add(rotorTail);
      box(rotorTail, 0.05, 2.15, 0.22, 0, 0, 0, bladeMat);
      box(rotorTail, 0.05, 0.22, 2.15, 0, 0, 0, bladeMat);
      this.rotorTail = rotorTail;
    }

    // Twin-barrel types add barrelTipLeft/Right above; for single-barrel hulls sync them to barrelTip
    if (type === 'mbt' || type === 'ifv') {
      this.barrelTipLeft.position.copy(this.barrelTip.position);
      this.barrelTipRight.position.copy(this.barrelTip.position);
      this.barrelGroup.add(this.barrelTipLeft);
      this.barrelGroup.add(this.barrelTipRight);
    }

    // Muzzle flash visual (parented to barrelGroup so it can sit on whichever barrel just fired)
    this.muzzleFlash = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.7, 0),
      new THREE.MeshBasicMaterial({ color: 0xffc966, transparent: true, opacity: 0.92 })
    );
    this.muzzleFlash.scale.set(1, 1, 2.5);
    this.muzzleFlash.visible = false;
    this.muzzleFlash.position.copy(this.barrelTip.position);
    this.barrelGroup.add(this.muzzleFlash);

    this.wreckFireLight = new THREE.PointLight(0xff6a1a, 0, 25, 2);
    this.wreckFireLight.position.set(0, type === 'heli' ? 2.4 : 3, 0);
    this.root.add(this.wreckFireLight);
  }

  setWreckAppearance(isWreck: boolean, type: VehicleType): void {
    if (isWreck) {
      this.muzzleFlash.visible = false;
      if (type !== 'heli') this.turretGroup.rotation.x = 0.12;
      if (this.rotorMain) this.rotorMain.visible = false; // rotor breaks off on destruction
    } else {
      this.turretGroup.rotation.x = 0;
      if (this.rotorMain) this.rotorMain.visible = true;
      this.root.rotation.z = 0;
      this.root.traverse((o) => {
        if (o instanceof THREE.Mesh && !(o.material instanceof THREE.MeshBasicMaterial)) {
          o.material.opacity = 1;
        }
      });
    }
  }
}
