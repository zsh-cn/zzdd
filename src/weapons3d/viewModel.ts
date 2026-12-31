import * as THREE from 'three';
import type { WeaponBuild, ComputedStats } from '../combat/types';
import { buildGunModel, disposeGunModel } from './gunModel';
import type { Soldier } from '../entities/soldier';
import { clamp, damp, lerp } from '../core/math';

export class ViewModelController {
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  rig = new THREE.Group();
  gun: THREE.Group | null = null;
  stats: ComputedStats | null = null;

  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private muzzleFlashMesh: THREE.Mesh;
  private muzzleLight: THREE.PointLight;

  private flashTimer = 0;
  private kickZ = 0;
  private kickRotX = 0;
  private swayX = 0;
  private swayY = 0;
  private bobPhase = 0;
  private actionTimer = 0; // bolt / pump cycle timer
  private actionDuration = 0.6;
  private baseMagY = 0;
  private keyTag = '';
  private lastBuildRef: WeaponBuild | null = null;
  private lastBuildSlot = -1;

  // Separate RPG / GL model groups for special slot 2
  private specialModel: THREE.Group;
  private specialKind: 'rpg' | 'gl' = 'rpg';
  private currentWeaponTag = '';
  private lastMuzzleStyle = 'none';
  private flashOffset = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(62, aspect, 0.01, 25);
    this.scene.add(this.camera);
    this.hemi = new THREE.HemisphereLight(0xdde8f5, 0x46423b, 1.25);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff1d8, 2.0);
    this.sun.position.set(1.5, 3, 1.5);
    this.scene.add(this.sun);

    this.rig.position.set(0.17, -0.16, -0.36);
    this.scene.add(this.rig);

    this.muzzleFlashMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.075, 0),
      new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.95 })
    );
    this.muzzleFlashMesh.scale.set(1, 1, 2.2);
    this.muzzleFlashMesh.visible = false;
    this.scene.add(this.muzzleFlashMesh);

    this.muzzleLight = new THREE.PointLight(0xffb347, 0, 3);
    this.scene.add(this.muzzleLight);

    this.specialModel = this.buildSpecialModel('rpg');
    this.specialKind = 'rpg';
  }

  dispose(): void {
    this.clearRig();
    disposeGunModel(this.specialModel);
    if (this.specialModel.parent) this.specialModel.parent.remove(this.specialModel);
    this.muzzleFlashMesh.geometry.dispose();
    (this.muzzleFlashMesh.material as THREE.Material).dispose();
    this.scene.clear();
  }

  setLighting(skyColor: number, groundColor: number, sunColor: number): void {
    this.hemi.color.set(skyColor);
    this.hemi.groundColor.set(groundColor);
    this.sun.color.set(sunColor);
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setWeapon(build: WeaponBuild, classId: any, slotIndex: number): void {
    if (slotIndex === 2) {
      const kind: 'rpg' | 'gl' = classId === 'engineer' ? 'rpg' : 'gl';
      const tag = `special_${kind}_${build.weaponId}`;
      if (this.specialKind !== kind) {
        if (this.specialModel.parent) this.specialModel.parent.remove(this.specialModel);
        disposeGunModel(this.specialModel);
        this.specialModel = this.buildSpecialModel(kind);
        this.specialKind = kind;
      }
      // Only rebuild rig membership when switching INTO slot 2 or after rig was cleared
      if (this.currentWeaponTag !== tag || this.rig.children.length !== 1 || this.rig.children[0] !== this.specialModel) {
        this.clearRig();
        this.rig.add(this.specialModel);
        this.currentWeaponTag = tag;
        this.keyTag = tag;
      }
      this.gun = this.specialModel;
      this.stats = null;
      this.lastBuildRef = null;
      this.lastBuildSlot = 2;
      return;
    }

    if (build === this.lastBuildRef && slotIndex === this.lastBuildSlot && this.gun && this.gun !== this.specialModel && this.gun.parent === this.rig) {
      return;
    }
    const tag = `${slotIndex}_${JSON.stringify(build)}`;
    if (tag === this.keyTag && this.gun && this.gun !== this.specialModel && this.gun.parent === this.rig) {
      this.lastBuildRef = build;
      this.lastBuildSlot = slotIndex;
      return;
    }
    this.lastBuildRef = build;
    this.lastBuildSlot = slotIndex;
    this.keyTag = tag;
    this.currentWeaponTag = tag;
    this.clearRig();
    this.gun = buildGunModel(build, true, classId);
    this.rig.add(this.gun);
    const mag = this.gun.userData.magGroup as THREE.Group | undefined;
    this.baseMagY = mag ? mag.position.y : 0;
  }

  private clearRig(): void {
    while (this.rig.children.length > 0) {
      const child = this.rig.children[0];
      if (child !== this.specialModel) disposeGunModel(child as THREE.Group);
      this.rig.remove(child);
    }
    this.gun = null;
    this.stats = null;
  }

  private buildSpecialModel(kind: 'rpg' | 'gl'): THREE.Group {
    const g = new THREE.Group();
    const tubeMat = new THREE.MeshStandardMaterial({ color: kind === 'rpg' ? 0x586346 : 0x3f4852, roughness: 0.6, metalness: 0.45 });
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a5330, roughness: 0.85 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x25282c, roughness: 0.45, metalness: 0.7 });

    if (kind === 'rpg') {
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.86, 12), tubeMat);
      tube.rotation.x = Math.PI / 2;
      g.add(tube);
      // Warhead cone protruding front
      const warhead = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.32, 12), new THREE.MeshStandardMaterial({ color: 0x3d4732, roughness: 0.55, metalness: 0.4 }));
      warhead.rotation.x = -Math.PI / 2;
      warhead.position.set(0, 0, -0.55);
      g.add(warhead);
      const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.054, 0.28, 10), woodMat);
      sleeve.rotation.x = Math.PI / 2;
      sleeve.position.set(0, 0, 0.06);
      g.add(sleeve);
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.12, 0.05), ironMat);
      grip.position.set(0, -0.08, 0.05);
      g.add(grip);
      // Open ring sight on a thin side stalk (never a solid block in the sightline)
      const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.034, 0.012), ironMat);
      stalk.position.set(-0.05, 0.044, -0.1);
      g.add(stalk);
      const sight = new THREE.Mesh(new THREE.TorusGeometry(0.016, 0.0025, 8, 20), ironMat);
      sight.position.set(-0.05, 0.078, -0.1);
      g.add(sight);
      g.userData.sightLocal = new THREE.Vector3(-0.05, 0.078, -0.1);
      g.userData.muzzleLocal = new THREE.Vector3(0, 0, -0.72);
    } else {
      // Standalone grenade launcher tube + drum
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.55, 12), tubeMat);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.z = -0.08;
      g.add(barrel);
      const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.09, 0.24), ironMat);
      receiver.position.set(0, -0.01, 0.2);
      g.add(receiver);
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, 0.08, 12), woodMat);
      drum.rotation.z = Math.PI / 2;
      drum.position.set(0, -0.09, 0.08);
      g.add(drum);
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.1, 0.042), woodMat);
      grip.position.set(0, -0.07, 0.28);
      grip.rotation.x = -0.25;
      g.add(grip);
      const sight = new THREE.Mesh(new THREE.TorusGeometry(0.016, 0.003, 6, 12), ironMat);
      sight.position.set(0, 0.05, 0.16);
      g.add(sight);
      g.userData.sightLocal = new THREE.Vector3(0, 0.05, 0.16);
      g.userData.muzzleLocal = new THREE.Vector3(0, 0, -0.37);
    }
    return g;
  }

  resetAimPose(): void {
    this.kickZ = 0;
    this.kickRotX = 0;
    this.swayX = 0;
    this.swayY = 0;
    this.rig.visible = true;
    const hipX = 0.16, hipY = -0.155, hipZ = -0.54;
    this.rig.position.set(hipX, hipY, hipZ);
    this.rig.rotation.set(-0.015, 0, 0);
  }

  onFired(soldier: Soldier, stats: ComputedStats | null): void {
    this.kickZ = Math.min(0.14, this.kickZ + (stats ? stats.recoilV * 0.022 : 0.035));
    this.kickRotX = Math.min(0.32, this.kickRotX + (stats ? stats.recoilV * 0.028 : 0.04));
    this.flashTimer = 0.05;
    this.lastMuzzleStyle = stats?.muzzleStyle ?? 'none';
    const isFlashHider = stats?.muzzleStyle === 'flash';
    const suppressed = stats?.suppressed;
    if (this.gun) {
      const ml = this.gun.userData.muzzleLocal as THREE.Vector3;
      if (ml) {
        this.muzzleFlashMesh.position.copy(this.rig.position).add(ml);
        this.muzzleFlashMesh.scale.setScalar(suppressed ? 0.35 : isFlashHider ? 0.45 : 1);
        this.muzzleFlashMesh.scale.z *= 2.2;
      }
    }
    if (stats?.fireMode === 'bolt' || stats?.fireMode === 'pump') {
      this.actionDuration = clamp(60 / stats.rpm, 0.4, 1.6);
      this.actionTimer = this.actionDuration;
    }
  }

  getMuzzleWorldOffsetInMainScene(camera: THREE.Camera): THREE.Vector3 {
    // Approximate muzzle world position for FX/spawn of shells in main scene
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const camPos = new THREE.Vector3();
    camera.getWorldPosition(camPos);
    const out = camPos.clone().addScaledVector(forward, 0.55).addScaledVector(right, 0.14 * (1 - (this.gun ? 1 : 0))).addScaledVector(up, -0.12);
    return out;
  }

  update(dt: number, soldier: Soldier, mouseDX: number, mouseDY: number, scopeOverlayActive: boolean): void {
    const ads = soldier.adsAmount;
    const adsEase = ads * ads * (3 - 2 * ads);

    // Weapon slot 2 special model stats null handling
    if (!this.gun && soldier.slotIndex !== 2) return;

    // Sway from mouse input
    this.swayX = damp(this.swayX, clamp(-mouseDX * 0.0007, -0.035, 0.035), 12, dt);
    this.swayY = damp(this.swayY, clamp(mouseDY * 0.0007, -0.035, 0.035), 12, dt);

    // Bob from horizontal movement
    const speed = Math.hypot(soldier.vel.x, soldier.vel.z);
    const bobAmp = clamp(speed / 6, 0, 1.4) * (1 - adsEase * 0.88) * (soldier.grounded ? 1 : 0.15);
    this.bobPhase += dt * (soldier.isSprinting ? 15 : 10);
    const bobX = Math.cos(this.bobPhase * 0.5) * 0.012 * bobAmp;
    const bobY = Math.abs(Math.sin(this.bobPhase * 0.5)) * 0.016 * bobAmp;

    this.kickZ = damp(this.kickZ, 0, 14, dt);
    this.kickRotX = damp(this.kickRotX, 0, 14, dt);

    // Base positions (keep stock rear ~20cm in front of eye so stock doesn't loom into near plane)
    let hipX = 0.16, hipY = -0.155, hipZ = -0.54;
    if (soldier.slotIndex === 1) { hipX = 0.14; hipY = -0.13; hipZ = -0.38; }
    if (soldier.slotIndex === 2) { hipX = 0.155; hipY = -0.145; hipZ = -0.46; }

    let adsX = 0, adsY = -0.05, adsZ = -0.2;
    const sightLocal = this.gun ? (this.gun.userData.sightLocal as THREE.Vector3) : undefined;
    if (sightLocal) {
      const eyeRelief = (this.gun?.userData.adsEyeRelief as number | undefined) ?? 0.15;
      adsX = -sightLocal.x;
      adsY = -sightLocal.y;
      adsZ = -eyeRelief - sightLocal.z;
    }

    // Scope overlay handling: hide 3D gun when looking through high magnification scope
    this.rig.visible = !scopeOverlayActive;

    const pX = lerp(hipX, adsX, adsEase) + this.swayX * (1 - adsEase * 0.8) + bobX;
    const pY = lerp(hipY, adsY, adsEase) + this.swayY * (1 - adsEase * 0.8) - bobY - (soldier.stance === 'prone' ? 0.015 : 0);
    const pZ = lerp(hipZ, adsZ, adsEase) + this.kickZ;

    let rotX = this.kickRotX + (1 - adsEase) * -0.015;
    let rotY = this.swayX * 0.6 * (1 - adsEase);
    let rotZ = this.swayX * 0.4 * (1 - adsEase);

    // Sprint pose
    if (soldier.isSprinting) {
      const sp = 1 - adsEase;
      rotX += 0.32 * sp;
      rotY += 0.48 * sp;
      rotZ += 0.22 * sp;
    }

    // Reload pose + magazine removal animation
    if (soldier.reloading) {
      const t = 1 - clamp(soldier.reloadTimer / Math.max(0.01, soldier.reloadDuration), 0, 1);
      const wave = Math.sin(Math.PI * t);
      rotX -= 0.34 * wave;
      rotZ += 0.52 * wave;
      rotY += 0.24 * wave;
      if (this.gun && this.gun.userData.magGroup) {
        const mag = this.gun.userData.magGroup as THREE.Group;
        let drop = 0;
        if (t < 0.35) drop = (t / 0.35) * 0.19;
        else if (t < 0.55) drop = 0.19 + Math.sin((t - 0.35) * 40) * 0.01; // out of hand
        else if (t < 0.88) drop = 0.19 * (1 - (t - 0.55) / 0.33);
        mag.position.y = this.baseMagY - drop;
      }
    } else if (this.gun && this.gun.userData.magGroup) {
      (this.gun.userData.magGroup as THREE.Group).position.y = this.baseMagY;
    }

    // Bolt / pump cycle animation
    if (this.actionTimer > 0) {
      this.actionTimer = Math.max(0, this.actionTimer - dt);
      const at = 1 - this.actionTimer / this.actionDuration;
      if (at > 0.2 && at < 0.8) {
        const ph = Math.sin(((at - 0.2) / 0.6) * Math.PI);
        rotZ += ph * 0.2;
        rotX += ph * 0.08;
        if (this.gun) {
          const bolt = this.gun.userData.boltHandle as THREE.Mesh | undefined;
          if (bolt) bolt.position.z += 0; // handled via group slide below
          this.rig.position.z += 0;
        }
      }
      if (this.gun && this.gun.userData.boltHandle) {
        const bolt = this.gun.userData.boltHandle as THREE.Mesh;
        const ph = at > 0.2 && at < 0.8 ? Math.sin(((at - 0.2) / 0.6) * Math.PI) : 0;
        bolt.position.z = bolt.userData.baseZ !== undefined ? bolt.userData.baseZ + ph * 0.065 : (bolt.userData.baseZ = bolt.position.z, bolt.position.z);
      }
      if (this.gun && this.gun.userData.pumpGroup) {
        const pump = this.gun.userData.pumpGroup as THREE.Group;
        const ph = at > 0.2 && at < 0.8 ? Math.sin(((at - 0.2) / 0.6) * Math.PI) : 0;
        pump.position.z = pump.userData.baseZ !== undefined ? pump.userData.baseZ + ph * 0.08 : (pump.userData.baseZ = pump.position.z, pump.position.z);
      }
    }

    // Switch weapon dip
    let switchDipY = 0;
    if (soldier.switchCooldown > 0) {
      const s = clamp(soldier.switchCooldown / 0.5, 0, 1);
      rotX -= s * 0.7;
      switchDipY = -s * 0.15;
    }

    this.rig.position.set(pX, pY + switchDipY, pZ);
    this.rig.rotation.set(rotX, rotY, rotZ);

    // Muzzle flash visibility (suppressed weapons have minimal flash, flash hiders reduced flash)
    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      const isFlashHider = this.lastMuzzleStyle === 'flash';
      const show = this.flashTimer > 0 && !isFlashHider && !scopeOverlayActive && !soldier.reloading;
      this.muzzleFlashMesh.visible = show && !soldier.isSprinting;
      this.muzzleFlashMesh.position.copy(this.rig.position).add(this.flashOffset.set(0, 0.02, -0.45).applyEuler(this.rig.rotation));
      this.muzzleLight.position.copy(this.muzzleFlashMesh.position);
      this.muzzleLight.intensity = this.muzzleFlashMesh.visible ? 2.2 : 0;
    } else {
      this.muzzleFlashMesh.visible = false;
      this.muzzleLight.intensity = 0;
    }
  }
}
