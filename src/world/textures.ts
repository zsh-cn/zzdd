import * as THREE from 'three';
import type { SkinDef } from '../combat/types';
import { RNG } from '../core/math';

const texCache = new Map<string, THREE.CanvasTexture>();
const matCache = new Map<string, THREE.Material>();

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

export function getSurfaceTexture(kind: string): THREE.CanvasTexture {
  const cached = texCache.get(kind);
  if (cached) return cached;
  const [c, ctx] = canvas(256, 256);
  const rng = new RNG(kind.length * 991 + kind.charCodeAt(0) * 31);

  if (kind === 'concrete' || kind === 'concreteDark') {
    ctx.fillStyle = kind === 'concrete' ? '#8b8e8b' : '#686b68';
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 2400; i++) {
      const g = Math.floor(rng.range(80, 175));
      ctx.fillStyle = `rgba(${g},${g},${g - 3},${rng.range(0.06, 0.25)})`;
      ctx.fillRect(rng.range(0, 256), rng.range(0, 256), rng.range(1, 5), rng.range(1, 5));
    }
    // Stains / cracks
    ctx.strokeStyle = 'rgba(40,42,40,0.22)';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      let x = rng.range(0, 256), y = rng.range(0, 256);
      ctx.moveTo(x, y);
      for (let j = 0; j < 5; j++) {
        x += rng.range(-20, 20);
        y += rng.range(5, 25);
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  } else if (kind === 'brick') {
    ctx.fillStyle = '#5a534c';
    ctx.fillRect(0, 0, 256, 256);
    const bh = 16, bw = 40;
    for (let row = 0; row < 16; row++) {
      const offset = row % 2 === 0 ? 0 : bw / 2;
      for (let col = -1; col < 8; col++) {
        const r = Math.floor(rng.range(110, 152));
        ctx.fillStyle = `rgb(${r},${Math.floor(r * 0.62)},${Math.floor(r * 0.48)})`;
        ctx.fillRect(col * bw + offset + 2, row * bh + 2, bw - 4, bh - 3);
      }
    }
  } else if (kind === 'metal' || kind === 'metalDark') {
    ctx.fillStyle = kind === 'metal' ? '#7a828a' : '#3e454d';
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 120; i++) {
      ctx.fillStyle = `rgba(255,255,255,${rng.range(0.02, 0.06)})`;
      ctx.fillRect(0, rng.range(0, 256), 256, 1);
    }
    ctx.strokeStyle = 'rgba(20,24,28,0.45)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      ctx.strokeRect(i * 64 + 2, 2, 60, 252);
      ctx.fillStyle = 'rgba(20,24,28,0.5)';
      for (let y = 12; y < 250; y += 28) {
        ctx.fillRect(i * 64 + 6, y, 3, 3);
        ctx.fillRect(i * 64 + 55, y, 3, 3);
      }
    }
    // Rust patches
    for (let i = 0; i < 22; i++) {
      ctx.fillStyle = `rgba(120,65,30,${rng.range(0.08, 0.25)})`;
      ctx.beginPath();
      ctx.arc(rng.range(0, 256), rng.range(0, 256), rng.range(4, 18), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'container') {
    ctx.fillStyle = '#d8d8d8';
    ctx.fillRect(0, 0, 256, 256);
    for (let x = 0; x < 256; x += 12) {
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      ctx.fillRect(x, 0, 4, 256);
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fillRect(x + 4, 0, 3, 256);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(0, 0, 256, 10);
    ctx.fillRect(0, 246, 256, 10);
  } else if (kind === 'sandbag') {
    ctx.fillStyle = '#9c8c66';
    ctx.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 6; row++) {
      for (let col = -1; col < 4; col++) {
        const x = col * 72 + (row % 2) * 36;
        const y = row * 43;
        const shade = Math.floor(rng.range(135, 172));
        ctx.fillStyle = `rgb(${shade},${Math.floor(shade * 0.9)},${Math.floor(shade * 0.65)})`;
        ctx.beginPath();
        ctx.roundRect(x + 2, y + 2, 68, 39, 12);
        ctx.fill();
        ctx.strokeStyle = 'rgba(50,40,25,0.35)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  } else if (kind === 'wood') {
    ctx.fillStyle = '#7d5d3b';
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(0,0,0,0.12)' : 'rgba(255,220,170,0.08)';
      ctx.fillRect(0, i * 32, 256, 2);
      for (let j = 0; j < 30; j++) {
        ctx.fillRect(rng.range(0, 256), i * 32 + rng.range(2, 30), rng.range(10, 60), 1);
      }
    }
  } else if (kind === 'groundDetail') {
    ctx.fillStyle = '#c8c8c8';
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 5000; i++) {
      const v = Math.floor(rng.range(150, 245));
      ctx.fillStyle = `rgba(${v},${v},${v},0.5)`;
      ctx.fillRect(rng.range(0, 256), rng.range(0, 256), 2, 2);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  texCache.set(kind, tex);
  return tex;
}

export function getBoxMaterial(surface: string, color: number | string = 0xffffff, roughness = 0.85, repeatX = 1, repeatY = 1): THREE.MeshStandardMaterial {
  const key = `box_${surface}_${color}_${roughness}_${repeatX}_${repeatY}`;
  let m = matCache.get(key) as THREE.MeshStandardMaterial;
  if (!m) {
    const baseTex = getSurfaceTexture(surface);
    const tex = repeatX === 1 && repeatY === 1 ? baseTex : (() => {
      const clone = baseTex.clone();
      clone.needsUpdate = true;
      clone.repeat.set(repeatX, repeatY);
      return clone;
    })();
    m = new THREE.MeshStandardMaterial({ map: tex, color, roughness, metalness: surface.includes('metal') ? 0.35 : 0.05 });
    m.userData.shared = true; // globally cached: must never be disposed by per-object teardown
    matCache.set(key, m);
  }
  return m;
}

const camoTexCache = new Map<string, THREE.CanvasTexture>();

export function getSkinTexture(skin: SkinDef): THREE.CanvasTexture {
  const cached = camoTexCache.get(skin.id);
  if (cached) return cached;
  const [c, ctx] = canvas(128, 128);
  ctx.fillStyle = skin.baseColor;
  ctx.fillRect(0, 0, 128, 128);
  const rng = new RNG(skin.id.length * 1234 + skin.baseColor.charCodeAt(1));

  if (skin.pattern === 'camo') {
    ctx.fillStyle = skin.accentColor;
    for (let i = 0; i < 14; i++) {
      ctx.beginPath();
      ctx.ellipse(rng.range(0, 128), rng.range(0, 128), rng.range(8, 26), rng.range(5, 15), rng.range(0, 3.14), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (skin.pattern === 'digital') {
    ctx.fillStyle = skin.accentColor;
    for (let i = 0; i < 90; i++) {
      ctx.fillRect(Math.floor(rng.range(0, 32)) * 4, Math.floor(rng.range(0, 32)) * 4, rng.int(1, 3) * 4, rng.int(1, 2) * 4);
    }
  } else if (skin.pattern === 'stripe') {
    ctx.fillStyle = skin.accentColor;
    for (let i = -2; i < 8; i++) {
      ctx.save();
      ctx.translate(i * 24, 0);
      ctx.rotate(-0.4);
      ctx.fillRect(0, -30, 9, 220);
      ctx.restore();
    }
  } else if (skin.pattern === 'grid') {
    ctx.strokeStyle = skin.accentColor;
    ctx.lineWidth = 2;
    for (let i = 0; i < 128; i += 16) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 128); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(128, i); ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  camoTexCache.set(skin.id, tex);
  return tex;
}

export function getClockTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(256, 256);
  ctx.fillStyle = '#2a2e33';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#ece5d3';
  ctx.beginPath(); ctx.arc(128, 128, 112, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#1f2328';
  ctx.lineWidth = 10;
  ctx.stroke();
  ctx.strokeStyle = '#222';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.lineWidth = i % 3 === 0 ? 7 : 4;
    ctx.beginPath();
    ctx.moveTo(128 + Math.sin(a) * 86, 128 - Math.cos(a) * 86);
    ctx.lineTo(128 + Math.sin(a) * 100, 128 - Math.cos(a) * 100);
    ctx.stroke();
  }
  ctx.lineWidth = 9;
  ctx.beginPath(); ctx.moveTo(128, 128); ctx.lineTo(112, 72); ctx.stroke();
  ctx.lineWidth = 6;
  ctx.beginPath(); ctx.moveTo(128, 128); ctx.lineTo(182, 112); ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function makePointLetterTexture(label: string, color: string, contested = false): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 128);
  ctx.clearRect(0, 0, 128, 128);
  // Diamond / shield background
  ctx.fillStyle = 'rgba(10,16,24,0.78)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(64, 10);
  ctx.lineTo(116, 64);
  ctx.lineTo(64, 118);
  ctx.lineTo(12, 64);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  if (contested) {
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 44px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 64, 66);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function makeNameplateTexture(text: string, color: string, distanceText = ''): THREE.CanvasTexture {
  const [c, ctx] = canvas(256, 64);
  ctx.fillStyle = 'rgba(8,14,22,0.5)';
  ctx.beginPath();
  ctx.roundRect(18, 8, 220, 48, 8);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.font = 'bold 26px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
