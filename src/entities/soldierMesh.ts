import * as THREE from 'three';
import { FACTIONS } from '../config/balance';
import type { TeamId } from '../config/balance';
import { buildGunModel, disposeGunModel } from '../weapons3d/gunModel';
import { createDefaultBuild } from '../combat/gunsmith/pipeline';
import type { WeaponBuild } from '../combat/types';
import { makeNameplateTexture } from '../world/textures';

interface TeamMats {
  uniform: THREE.MeshStandardMaterial;
  vest: THREE.MeshStandardMaterial;
  skin: THREE.MeshStandardMaterial;
  helmet: THREE.MeshStandardMaterial;
  visor: THREE.MeshStandardMaterial;
  boot: THREE.MeshStandardMaterial;
  armband: THREE.MeshStandardMaterial;
}

const teamMats = new Map<TeamId, TeamMats>();

function getTeamMats(team: TeamId): TeamMats {
  let m = teamMats.get(team);
  if (!m) {
    const f = FACTIONS[team];
    m = {
      uniform: new THREE.MeshStandardMaterial({ color: f.uniformColor, roughness: 0.88 }),
      vest: new THREE.MeshStandardMaterial({ color: f.vestColor, roughness: 0.85 }),
      skin: new THREE.MeshStandardMaterial({ color: 0xc79b76, roughness: 0.8 }),
      helmet: new THREE.MeshStandardMaterial({ color: team === 0 ? 0x465463 : 0x8f7444, roughness: 0.72 }),
      visor: new THREE.MeshStandardMaterial({ color: 0x141a20, roughness: 0.2, metalness: 0.8 }),
      boot: new THREE.MeshStandardMaterial({ color: 0x26282b, roughness: 0.9 }),
      armband: new THREE.MeshStandardMaterial({ color: team === 0 ? 0x38bdf8 : 0xff7a2a, emissive: team === 0 ? 0x0c3355 : 0x551c00, roughness: 0.6 }),
    };
    teamMats.set(team, m);
  }
  return m;
}

const boxGeo = new THREE.BoxGeometry(1, 1, 1);

function part(parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(boxGeo, mat);
  m.scale.set(w, h, d);
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  return m;
}

export class SoldierMesh {
  root = new THREE.Group();
  body = new THREE.Group(); // pitch/stance lean pivot
  headGroup = new THREE.Group();
  leftArm = new THREE.Group();
  rightArm = new THREE.Group();
  leftLeg = new THREE.Group();
  rightLeg = new THREE.Group();
  gunMount = new THREE.Group();
  gunModel: THREE.Group;
  muzzleFlash: THREE.Mesh;
  nameplate: THREE.Sprite;
  scanMarker: THREE.Mesh;
  private mats: TeamMats;
  private gunKey = '';
  private flashTimer = 0;
  private walkPhase = Math.random() * 10;

  constructor(team: TeamId, name: string, primaryBuild: WeaponBuild) {
    this.mats = getTeamMats(team);
    this.root.add(this.body);

    // Torso at hip height ~0.92m
    part(this.body, 0.46, 0.54, 0.27, 0, 1.18, 0, this.mats.uniform);
    part(this.body, 0.5, 0.42, 0.32, 0, 1.2, -0.01, this.mats.vest); // tactical plate carrier
    // Pouches on vest front (-Z is forward)
    part(this.body, 0.11, 0.15, 0.06, -0.13, 1.14, -0.18, this.mats.vest);
    part(this.body, 0.11, 0.15, 0.06, 0, 1.14, -0.18, this.mats.vest);
    part(this.body, 0.11, 0.15, 0.06, 0.13, 1.14, -0.18, this.mats.vest);
    // Backpack
    part(this.body, 0.36, 0.4, 0.18, 0, 1.22, 0.21, this.mats.vest);
    // Belt
    part(this.body, 0.48, 0.08, 0.3, 0, 0.92, 0, this.mats.boot);

    // Head & helmet
    this.headGroup.position.set(0, 1.5, 0);
    this.body.add(this.headGroup);
    part(this.headGroup, 0.24, 0.26, 0.25, 0, 0.12, 0, this.mats.skin);
    part(this.headGroup, 0.285, 0.16, 0.3, 0, 0.21, 0.01, this.mats.helmet); // helmet dome
    part(this.headGroup, 0.29, 0.04, 0.12, 0, 0.15, -0.12, this.mats.helmet); // helmet brim
    part(this.headGroup, 0.22, 0.08, 0.03, 0, 0.15, -0.13, this.mats.visor); // goggles

    // Legs (pivot at hip y=0.9)
    this.leftLeg.position.set(-0.12, 0.9, 0);
    this.rightLeg.position.set(0.12, 0.9, 0);
    this.body.add(this.leftLeg, this.rightLeg);
    part(this.leftLeg, 0.19, 0.86, 0.21, 0, -0.43, 0, this.mats.uniform);
    part(this.leftLeg, 0.2, 0.12, 0.28, 0, -0.84, -0.03, this.mats.boot);
    part(this.rightLeg, 0.19, 0.86, 0.21, 0, -0.43, 0, this.mats.uniform);
    part(this.rightLeg, 0.2, 0.12, 0.28, 0, -0.84, -0.03, this.mats.boot);

    // Arms (pivot at shoulders)
    this.leftArm.position.set(-0.29, 1.4, 0);
    this.rightArm.position.set(0.29, 1.4, 0);
    this.body.add(this.leftArm, this.rightArm);
    part(this.leftArm, 0.16, 0.62, 0.17, 0, -0.28, 0, this.mats.uniform);
    part(this.rightArm, 0.16, 0.62, 0.17, 0, -0.28, 0, this.mats.uniform);
    // Hands at sleeve ends so the weapon reads as held, not floating
    part(this.leftArm, 0.12, 0.11, 0.13, 0, -0.61, 0, this.mats.skin);
    part(this.rightArm, 0.12, 0.11, 0.13, 0, -0.61, 0, this.mats.skin);
    // Team armbands for recognition
    part(this.leftArm, 0.17, 0.08, 0.18, 0, -0.12, 0, this.mats.armband);
    part(this.rightArm, 0.17, 0.08, 0.18, 0, -0.12, 0, this.mats.armband);

    // Weapon mount (held forward in front of chest)
    this.gunMount.position.set(0.14, 1.24, -0.3);
    this.body.add(this.gunMount);
    this.gunModel = buildGunModel(primaryBuild, false);
    this.gunMount.add(this.gunModel);
    this.gunKey = this.gunKeyOf(primaryBuild);

    // Muzzle flash mesh at muzzle tip
    const muzzleLocal = (this.gunModel.userData.muzzleLocal as THREE.Vector3) ?? new THREE.Vector3(0, 0.03, -0.7);
    this.muzzleFlash = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.13, 0),
      new THREE.MeshBasicMaterial({ color: 0xffd25a, transparent: true, opacity: 0.9 })
    );
    this.muzzleFlash.position.copy(muzzleLocal);
    this.muzzleFlash.scale.set(1, 1, 2.4);
    this.muzzleFlash.visible = false;
    this.gunModel.add(this.muzzleFlash);

    // Nameplate sprite
    const npMat = new THREE.SpriteMaterial({ map: makeNameplateTexture(name, '#7dd3fc'), transparent: true, depthTest: true });
    this.nameplate = new THREE.Sprite(npMat);
    this.nameplate.scale.set(2.4, 0.6, 1);
    this.nameplate.position.set(0, 2.25, 0);
    this.nameplate.visible = false;
    this.root.add(this.nameplate);

    // Recon scan marker (visible through walls briefly when scanned)
    const smGeo = new THREE.OctahedronGeometry(0.24, 0);
    this.scanMarker = new THREE.Mesh(smGeo, new THREE.MeshBasicMaterial({ color: 0xff3b30, depthTest: false, transparent: true, opacity: 0.9 }));
    this.scanMarker.position.set(0, 2.65, 0);
    this.scanMarker.visible = false;
    this.scanMarker.renderOrder = 20;
    this.root.add(this.scanMarker);
  }

  private gunKeyOf(b: WeaponBuild): string {
    return JSON.stringify(b);
  }

  setWeapon(build: WeaponBuild): void {
    const key = this.gunKeyOf(build);
    if (key === this.gunKey) return;
    this.gunKey = key;
    // Detach shared muzzleFlash before disposing old gun model materials/geometries
    this.muzzleFlash.removeFromParent();
    this.gunMount.remove(this.gunModel);
    disposeGunModel(this.gunModel);
    this.gunModel = buildGunModel(build, false);
    this.gunMount.add(this.gunModel);
    const muzzleLocal = (this.gunModel.userData.muzzleLocal as THREE.Vector3) ?? new THREE.Vector3(0, 0.03, -0.7);
    this.muzzleFlash.position.copy(muzzleLocal);
    this.gunModel.add(this.muzzleFlash);
  }

  dispose(): void {
    this.muzzleFlash.removeFromParent();
    disposeGunModel(this.gunModel);
    this.muzzleFlash.geometry.dispose();
    (this.muzzleFlash.material as THREE.Material).dispose();
    const npMat = this.nameplate.material as THREE.SpriteMaterial;
    npMat.map?.dispose();
    npMat.dispose();
    this.scanMarker.geometry.dispose();
    (this.scanMarker.material as THREE.Material).dispose();
    this.root.removeFromParent();
  }

  flashMuzzle(): void {
    this.flashTimer = 0.055;
    this.muzzleFlash.visible = true;
    this.muzzleFlash.rotation.z = Math.random() * Math.PI;
  }

  updateAnim(dt: number, speed2D: number, stance: 'stand' | 'crouch' | 'prone', pitch: number, alive: boolean, deathElapsed: number, time: number, isSprinting: boolean): void {
    if (!alive) {
      // Fall forward onto the ground (-Z), lying flat on top of terrain instead of sinking through it.
      const fall = Math.min(1, deathElapsed * 3.2);
      this.body.rotation.x = -fall * (Math.PI * 0.47);
      this.body.rotation.z = 0;
      this.body.position.y = fall * 0.2;
      this.leftArm.rotation.set(0.25 * fall, 0, 0.5 * fall);
      this.rightArm.rotation.set(0.4 * fall, 0, -0.45 * fall);
      this.leftLeg.rotation.x = 0;
      this.rightLeg.rotation.x = 0;
      this.headGroup.rotation.x = 0;
      this.nameplate.visible = false;
      this.scanMarker.visible = false;
      this.muzzleFlash.visible = false;
      this.flashTimer = 0;
      return;
    }

    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      if (this.flashTimer <= 0) this.muzzleFlash.visible = false;
    }

    // Stance height offsets. Local forward is -Z, so leaning forward onto stomach requires negative X rotation.
    const crouch = stance === 'crouch' ? 1 : 0;
    const prone = stance === 'prone' ? 1 : 0;
    this.body.position.y = -crouch * 0.4 + prone * 0.14;
    this.body.rotation.x = prone ? -Math.PI * 0.45 : crouch * 0.12;
    this.body.rotation.z = 0;

    // Walk cycle
    const speedFactor = Math.min(1.4, speed2D / 5);
    this.walkPhase += dt * speed2D * 2.1;
    const swing = Math.sin(this.walkPhase) * 0.65 * Math.min(1, speedFactor) * (prone ? 0.25 : 1);
    // Crouch bends legs forward so boots stay on the ground instead of sinking below the lowered body pivot.
    this.leftLeg.rotation.x = swing + crouch * 0.95;
    this.rightLeg.rotation.x = -swing + crouch * 0.75;

    // Aiming arm pose: R_x(+angle) swings hanging arms (-Y) forward toward -Z.
    // rotation.z positive brings left arm inward (+X); negative brings right arm inward (-X).
    this.rightArm.rotation.x = 1.2 + pitch * 0.65;
    this.rightArm.rotation.z = -0.26;
    this.leftArm.rotation.x = 1.3 + pitch * 0.65;
    this.leftArm.rotation.z = 0.46;
    this.headGroup.rotation.x = pitch * 0.55;

    if (prone) {
      this.leftLeg.rotation.x = 0.05;
      this.rightLeg.rotation.x = -0.05;
      // Compensate for body lying flat so arms & gun still point horizontally forward along -Z.
      this.rightArm.rotation.x = 3.0 + pitch * 0.4;
      this.leftArm.rotation.x = 3.06 + pitch * 0.4;
      this.rightArm.rotation.z = -0.22;
      this.leftArm.rotation.z = 0.34;
    }

    // Gun mount pitch & sprint tilt (compensate body pitch so muzzle follows world aim pitch)
    this.gunMount.position.y = prone ? 1.32 : crouch ? 1.16 : 1.24;
    this.gunMount.rotation.set(pitch - this.body.rotation.x, 0, 0);
    if (isSprinting) {
      this.gunMount.rotation.x += 0.32;
      this.gunMount.rotation.y = 0.42;
      this.gunMount.position.z = -0.24;
    } else {
      this.gunMount.rotation.y = 0;
      this.gunMount.position.z = prone ? -0.2 : -0.32;
    }

    // Scan marker bob
    if (this.scanMarker.visible) {
      this.scanMarker.rotation.y = time * 4;
      this.scanMarker.position.y = 2.6 + Math.sin(time * 6) * 0.12;
    }
  }
}
