import * as THREE from 'three';
import type { QualityPreset } from '../config/balance';

export interface WeatherConfig {
  fogColor: number;
  skyTop: number;
  skyBottom: number;
  sunColor: number;
  sunIntensity: number;
  sunPosition: [number, number, number];
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fogDensity: number; // base FogExp2 density
  particle: 'none' | 'dust' | 'snow';
}

export const WEATHER_CONFIGS: Record<string, WeatherConfig> = {
  city: {
    fogColor: 0x8d969c, skyTop: 0x6d8399, skyBottom: 0xc2c9cf,
    sunColor: 0xe6e4dc, sunIntensity: 1.85, sunPosition: [120, 170, 80],
    hemiSky: 0xc4d0dc, hemiGround: 0x5a5953, hemiIntensity: 1.05,
    fogDensity: 0.0038, particle: 'none',
  },
  desert: {
    fogColor: 0xd9b782, skyTop: 0xc89d62, skyBottom: 0xf2d7a7,
    sunColor: 0xffd08a, sunIntensity: 2.5, sunPosition: [-180, 95, -60],
    hemiSky: 0xffe2b0, hemiGround: 0x8a663c, hemiIntensity: 1.15,
    fogDensity: 0.0056, particle: 'dust',
  },
  snow: {
    fogColor: 0xaebfd0, skyTop: 0x6f859c, skyBottom: 0xc8d6e2,
    sunColor: 0xdbe8ff, sunIntensity: 1.55, sunPosition: [-120, 110, 150],
    hemiSky: 0xcfe2f5, hemiGround: 0x596b7a, hemiIntensity: 1.2,
    fogDensity: 0.0064, particle: 'snow',
  },
  range: {
    fogColor: 0x9db0bd, skyTop: 0x5d8fc4, skyBottom: 0xdce8f2,
    sunColor: 0xfff0d8, sunIntensity: 2.2, sunPosition: [60, 120, 80],
    hemiSky: 0xdceaf8, hemiGround: 0x767a6b, hemiIntensity: 1.25,
    fogDensity: 0.0018, particle: 'none',
  },
};

export class WeatherSystem {
  group = new THREE.Group();
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  ambient: THREE.AmbientLight;
  skyMesh: THREE.Mesh;
  private precipPoints: THREE.Points;
  private precipPositions: Float32Array;
  private readonly PRECIP_COUNT = 1800;
  private precipMode: 'none' | 'dust' | 'snow' = 'none';
  private config: WeatherConfig;

  constructor(scene: THREE.Scene) {
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.1);
    this.group.add(this.hemi);
    this.ambient = new THREE.AmbientLight(0xffffff, 0.25);
    this.group.add(this.ambient);

    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 320;
    scene.add(this.sun.target);
    this.group.add(this.sun);
    scene.add(this.group);

    // Sky gradient dome (BackSide)
    const geo = new THREE.SphereGeometry(950, 24, 16);
    this.skyMesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x5e6b78) },
        bottomColor: { value: new THREE.Color(0xb2b8bc) },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 bottomColor;
        varying vec3 vWorldPos;
        void main() {
          float h = clamp((vWorldPos.y - 6.0) / 340.0, 0.0, 1.0);
          gl_FragColor = vec4(mix(bottomColor, topColor, pow(h, 0.72)), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }));
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -10;
    this.group.add(this.skyMesh);

    this.precipPositions = new Float32Array(this.PRECIP_COUNT * 3);
    for (let i = 0; i < this.PRECIP_COUNT; i++) {
      this.precipPositions[i * 3] = (Math.random() - 0.5) * 90;
      this.precipPositions[i * 3 + 1] = Math.random() * 40;
      this.precipPositions[i * 3 + 2] = (Math.random() - 0.5) * 90;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(this.precipPositions, 3));
    const pMat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.14, transparent: true, opacity: 0.7, depthWrite: false });
    this.precipPoints = new THREE.Points(pGeo, pMat);
    this.precipPoints.frustumCulled = false;
    this.group.add(this.precipPoints);

    this.config = WEATHER_CONFIGS.city;
    scene.background = new THREE.Color(this.config.fogColor);
  }

  apply(weatherType: string, scene: THREE.Scene, quality: QualityPreset): void {
    const cfg = WEATHER_CONFIGS[weatherType] ?? WEATHER_CONFIGS.city;
    this.config = cfg;
    this.hemi.color.set(cfg.hemiSky);
    this.hemi.groundColor.set(cfg.hemiGround);
    this.hemi.intensity = cfg.hemiIntensity;
    this.sun.color.set(cfg.sunColor);
    this.sun.intensity = cfg.sunIntensity;
    this.sun.position.set(...cfg.sunPosition);

    scene.fog = new THREE.FogExp2(cfg.fogColor, cfg.fogDensity * (quality.fogDensity / 0.0042));
    scene.background = new THREE.Color(cfg.fogColor);
    (this.skyMesh.material as THREE.ShaderMaterial).uniforms.topColor.value.set(cfg.skyTop);
    (this.skyMesh.material as THREE.ShaderMaterial).uniforms.bottomColor.value.set(cfg.skyBottom);

    this.precipMode = cfg.particle;
    this.precipPoints.visible = this.precipMode !== 'none';
    const pm = this.precipPoints.material as THREE.PointsMaterial;
    if (this.precipMode === 'snow') {
      pm.color.set(0xf4f8ff);
      pm.size = 0.18;
      pm.opacity = 0.85;
    } else if (this.precipMode === 'dust') {
      pm.color.set(0xe8c98e);
      pm.size = 0.32;
      pm.opacity = 0.38;
    }

    this.applyQuality(scene, quality);
  }

  applyQuality(scene: THREE.Scene, quality: QualityPreset): void {
    if (this.sun.castShadow !== quality.shadows) {
      this.sun.castShadow = quality.shadows;
      // Materials compiled with/without shadow maps need recompilation when toggled live
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) m.needsUpdate = true;
        }
      });
    }
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.density = this.config.fogDensity * (quality.fogDensity / 0.0042);
    }
    if (this.sun.shadow.mapSize.x !== quality.shadowMapSize) {
      this.sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null;
      }
    }
    const r = quality.shadowRadius;
    const cam = this.sun.shadow.camera;
    cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
    cam.updateProjectionMatrix();
  }

  dispose(): void {
    this.skyMesh.geometry.dispose();
    (this.skyMesh.material as THREE.Material).dispose();
    this.precipPoints.geometry.dispose();
    (this.precipPoints.material as THREE.Material).dispose();
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    this.sun.target.removeFromParent();
    this.group.removeFromParent();
  }

  update(dt: number, focusPos: THREE.Vector3): void {
    // Keep sky centered on camera/player
    this.skyMesh.position.copy(focusPos);

    // Follow-player shadow box with snapping to reduce shadow shimmer
    const snap = 2;
    const fx = Math.round(focusPos.x / snap) * snap;
    const fz = Math.round(focusPos.z / snap) * snap;
    const dir = new THREE.Vector3(...this.config.sunPosition).normalize();
    this.sun.position.set(fx + dir.x * 140, focusPos.y + dir.y * 140, fz + dir.z * 140);
    this.sun.target.position.set(fx, focusPos.y, fz);
    this.sun.target.updateMatrixWorld();

    if (this.precipMode !== 'none') {
      const arr = this.precipPositions;
      for (let i = 0; i < this.PRECIP_COUNT; i++) {
        const idx = i * 3;
        if (this.precipMode === 'snow') {
          arr[idx] += (Math.sin(arr[idx + 1] * 0.3 + i) * 0.8 - 2.5) * dt;
          arr[idx + 1] -= 5.5 * dt;
          arr[idx + 2] += Math.cos(arr[idx + 1] * 0.2 + i) * 0.6 * dt;
        } else {
          arr[idx] += 18 * dt;
          arr[idx + 1] += Math.sin(i + arr[idx]) * 0.5 * dt;
          arr[idx + 2] += 3.5 * dt;
        }
        // Wrap around player in a 80x40x80 volume
        let dx = arr[idx] - focusPos.x;
        let dy = arr[idx + 1] - focusPos.y;
        let dz = arr[idx + 2] - focusPos.z;
        if (dx > 45) dx -= 90; else if (dx < -45) dx += 90;
        if (dz > 45) dz -= 90; else if (dz < -45) dz += 90;
        if (dy > 26) dy -= 36; else if (dy < -10) dy += 36;
        arr[idx] = focusPos.x + dx;
        arr[idx + 1] = focusPos.y + dy;
        arr[idx + 2] = focusPos.z + dz;
      }
      (this.precipPoints.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }
  }
}
