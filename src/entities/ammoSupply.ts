import * as THREE from 'three';
import type { Soldier } from './soldier';

export interface AmmoStation {
  id: number;
  pos: THREE.Vector3;
  mesh: THREE.Group;
  ring: THREE.Mesh;
  lastUsedAt: Map<number, number>; // soldierId -> last resupply time (seconds)
}

interface AmmoPackItem {
  active: boolean;
  life: number;
  baseY: number;
  phase: number;
  checkAcc: number;
  mesh: THREE.Group;
  body: THREE.Mesh;
}

/**
 * Dedicated ammunition resupply system:
 * - Persistent map ammo stations (amber markers): press E nearby for an instant ammo refill with per-soldier cooldown.
 * - Dropped ammo packs on soldier death: pooled object pool, auto-picked up by soldiers nearby when low on ammo.
 */
export class AmmoSupplyManager {
  group = new THREE.Group();
  stations: AmmoStation[] = [];
  private packs: AmmoPackItem[] = [];
  private readonly MAX_PACKS = 48;
  private readonly PACK_LIFE = 26;
  private nextStationId = 1;

  // Shared geometries & materials (disposed once in dispose())
  private stationBoxGeo = new THREE.BoxGeometry(0.95, 0.48, 0.6);
  private stationLidGeo = new THREE.BoxGeometry(1.0, 0.08, 0.65);
  private stripeGeo = new THREE.BoxGeometry(0.97, 0.09, 0.62);
  private ringGeo = new THREE.RingGeometry(1.15, 1.38, 28);
  private packBoxGeo = new THREE.BoxGeometry(0.42, 0.24, 0.32);
  private packStripeGeo = new THREE.BoxGeometry(0.44, 0.07, 0.34);
  private sideCanGeo = new THREE.BoxGeometry(0.36, 0.3, 0.52);
  private postGeo = new THREE.CylinderGeometry(0.035, 0.045, 1.65, 6);
  private lampGeo = new THREE.BoxGeometry(0.2, 0.16, 0.2);

  private oliveMat = new THREE.MeshStandardMaterial({ color: 0x4b5738, roughness: 0.78, metalness: 0.25 });
  private lidMat = new THREE.MeshStandardMaterial({ color: 0x384229, roughness: 0.8, metalness: 0.3 });
  private amberMat = new THREE.MeshStandardMaterial({ color: 0xeab308, emissive: 0x4a3100, roughness: 0.5, metalness: 0.2 });
  private ringMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide });
  private lampMat = new THREE.MeshBasicMaterial({ color: 0xfcd34d });

  constructor(scene: THREE.Scene) {
    this.ringGeo.rotateX(-Math.PI / 2);
    scene.add(this.group);

    // Pre-allocate pack pool (zero runtime geometry/mesh allocation on kills)
    for (let i = 0; i < this.MAX_PACKS; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(this.packBoxGeo, this.oliveMat);
      body.position.y = 0.12;
      const stripe = new THREE.Mesh(this.packStripeGeo, this.amberMat);
      stripe.position.y = 0.17;
      g.add(body, stripe);
      g.visible = false;
      this.group.add(g);
      this.packs.push({ active: false, life: 0, baseY: 0, phase: Math.random() * Math.PI * 2, checkAcc: Math.random() * 0.2, mesh: g, body });
    }
  }

  addStation(x: number, z: number, groundY: number): AmmoStation {
    const mesh = new THREE.Group();
    const box = new THREE.Mesh(this.stationBoxGeo, this.oliveMat);
    box.position.y = 0.24;
    box.castShadow = true;
    box.receiveShadow = true;
    const lid = new THREE.Mesh(this.stationLidGeo, this.lidMat);
    lid.position.y = 0.51;
    const stripe = new THREE.Mesh(this.stripeGeo, this.amberMat);
    stripe.position.y = 0.3;
    // Two stacked side ammo cans so the station silhouette is clear from distance
    const canA = new THREE.Mesh(this.sideCanGeo, this.lidMat);
    canA.position.set(0.66, 0.15, 0.05);
    canA.castShadow = true;
    const canB = new THREE.Mesh(this.sideCanGeo, this.oliveMat);
    canB.position.set(0.64, 0.44, 0.08);
    canB.rotation.y = 0.16;
    // Marker post with bright amber lamp so the station is never visually lost among props
    const post = new THREE.Mesh(this.postGeo, this.lidMat);
    post.position.set(-0.62, 0.82, 0);
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(-0.62, 1.68, 0);
    const ring = new THREE.Mesh(this.ringGeo, this.ringMat);
    ring.position.y = 0.07;
    mesh.add(box, lid, stripe, canA, canB, post, lamp, ring);
    mesh.position.set(x, groundY, z);
    this.group.add(mesh);

    const st: AmmoStation = {
      id: this.nextStationId++,
      pos: new THREE.Vector3(x, groundY, z),
      mesh,
      ring,
      lastUsedAt: new Map(),
    };
    this.stations.push(st);
    return st;
  }

  findNearbyStation(pos: { x: number; z: number }, radius: number): AmmoStation | null {
    let best: AmmoStation | null = null;
    let bestD = radius;
    for (const st of this.stations) {
      const d = Math.hypot(st.pos.x - pos.x, st.pos.z - pos.z);
      if (d < bestD) { bestD = d; best = st; }
    }
    return best;
  }

  getStationCooldownLeft(station: AmmoStation, soldierId: number, now: number, cooldownSec: number): number {
    const last = station.lastUsedAt.get(soldierId) ?? -Infinity;
    return Math.max(0, cooldownSec - (now - last));
  }

  markStationUsed(station: AmmoStation, soldierId: number, now: number, cooldownSec: number): void {
    // Prune stale cooldown entries so long matches never accumulate maps unbounded
    if (station.lastUsedAt.size > 24) {
      for (const [id, t] of station.lastUsedAt) {
        if (now - t > cooldownSec) station.lastUsedAt.delete(id);
      }
    }
    station.lastUsedAt.set(soldierId, now);
  }

  dropPack(x: number, y: number, z: number): void {
    // Find inactive pack, otherwise recycle the one with least remaining life
    let target: AmmoPackItem | undefined = this.packs.find((p) => !p.active);
    if (!target) {
      target = this.packs.reduce((min, p) => (p.life < min.life ? p : min), this.packs[0]);
    }
    target.active = true;
    target.life = this.PACK_LIFE;
    target.baseY = y + 0.03;
    target.checkAcc = Math.random() * 0.15;
    target.mesh.position.set(x, target.baseY, z);
    target.mesh.rotation.y = Math.random() * Math.PI * 2;
    target.mesh.scale.setScalar(1);
    target.mesh.visible = true;
  }

  private deactivatePack(p: AmmoPackItem): void {
    p.active = false;
    p.mesh.visible = false;
  }

  /**
   * Updates station beacons, pack lifetimes and proximity auto-pickup.
   * `onPickup` returns true if the soldier actually consumed ammo and the pack should be removed.
   */
  update(dt: number, now: number, soldiers: Soldier[], onPickup: (s: Soldier) => boolean): void {
    for (let i = 0; i < this.stations.length; i++) {
      const st = this.stations[i];
      st.ring.rotation.y = now * 0.6 + i;
      st.ring.visible = true;
    }

    for (let i = 0; i < this.packs.length; i++) {
      const p = this.packs[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        this.deactivatePack(p);
        continue;
      }
      // Gentle bobbing; blink scale during final 3s to telegraph expiry
      p.mesh.position.y = p.baseY + 0.04 + Math.sin(now * 3 + p.phase) * 0.04;
      p.mesh.rotation.y += dt * 0.9;
      const pulse = p.life < 3 ? (Math.sin(now * 14) > 0 ? 1.0 : 0.78) : 1.0;
      p.mesh.scale.setScalar(pulse);

      // Throttle pickup checks to ~6 Hz per pack
      p.checkAcc += dt;
      if (p.checkAcc < 0.16) continue;
      p.checkAcc = 0;

      for (let j = 0; j < soldiers.length; j++) {
        const s = soldiers[j];
        if (!s.alive || s.vehicle) continue;
        const dx = s.pos.x - p.mesh.position.x;
        const dz = s.pos.z - p.mesh.position.z;
        const dy = Math.abs(s.pos.y - p.baseY);
        if (dy > 2.4 || dx * dx + dz * dz > 2.5 * 2.5) continue;
        if (onPickup(s)) {
          this.deactivatePack(p);
          break;
        }
      }
    }
  }

  clear(): void {
    for (const p of this.packs) this.deactivatePack(p);
    for (const st of this.stations) {
      st.lastUsedAt.clear();
      st.mesh.removeFromParent();
    }
    this.stations.length = 0;
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
    for (const g of [this.stationBoxGeo, this.stationLidGeo, this.stripeGeo, this.ringGeo, this.packBoxGeo, this.packStripeGeo, this.sideCanGeo, this.postGeo, this.lampGeo]) g.dispose();
    for (const m of [this.oliveMat, this.lidMat, this.amberMat, this.ringMat, this.lampMat]) m.dispose();
  }
}
