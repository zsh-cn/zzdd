import * as THREE from 'three';
import type { WeaponCategory } from '../config/balance';

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private volume = 0.75;
  private listenerPos = new THREE.Vector3();
  private listenerRight = new THREE.Vector3(1, 0, 0);
  private lastShotTimes: number[] = [];

  // Continuous nodes
  private engineOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineHeli = false;
  private windGain: GainNode | null = null;
  private windSource: AudioBufferSourceNode | null = null;
  private ambientTimer = 6;

  init(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;
      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -18;
      this.compressor.ratio.value = 8;
      this.compressor.connect(ctx.destination);

      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.compressor);

      // 2 second white noise buffer reused for all noise-based synthesis
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let b0 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.96 * b0 + white * 0.04;
        data[i] = white * 0.75 + b0 * 2.2;
      }
      this.noiseBuffer = buf;

      // Ambient wind loop
      const wind = ctx.createBufferSource();
      wind.buffer = buf;
      wind.loop = true;
      const wf = ctx.createBiquadFilter();
      wf.type = 'lowpass';
      wf.frequency.value = 320;
      const wg = ctx.createGain();
      wg.gain.value = 0.035;
      wind.connect(wf).connect(wg).connect(this.master);
      wind.start();
      this.windSource = wind;
      this.windGain = wg;
    } catch {
      this.ctx = null;
    }
  }

  setVolume(v: number): void {
    const val = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.75;
    this.volume = val;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(val, this.ctx.currentTime, 0.05);
  }

  setWindIntensity(level: number): void {
    if (this.windGain && this.ctx) this.windGain.gain.setTargetAtTime(0.02 + level * 0.06, this.ctx.currentTime, 0.5);
  }

  updateListener(pos: THREE.Vector3, forward: THREE.Vector3): void {
    this.listenerPos.copy(pos);
    this.listenerRight.set(-forward.z, 0, forward.x).normalize();
    if (this.ctx && this.ctx.state === 'suspended') {
      // Do not spam resume, only when user has interacted
    }
  }

  private spatial(pos?: THREE.Vector3, refDist = 18, maxDist = 320): { gain: number; pan: number; distance: number } | null {
    if (!pos) return { gain: 1, pan: 0, distance: 0 };
    const dx = pos.x - this.listenerPos.x;
    const dy = pos.y - this.listenerPos.y;
    const dz = pos.z - this.listenerPos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > maxDist) return null;
    const gain = refDist / (refDist + dist) * (1 - dist / maxDist * 0.6);
    let pan = 0;
    if (dist > 1) {
      pan = Math.max(-0.85, Math.min(0.85, (dx * this.listenerRight.x + dz * this.listenerRight.z) / dist));
    }
    return { gain, pan, distance: dist };
  }

  private makeChain(gainVal: number, pan = 0, lowpassFreq?: number): { out: AudioNode; gain: GainNode } | null {
    if (!this.ctx || !this.master || gainVal <= 0.001) return null;
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.value = gainVal;
    let head: AudioNode = g;
    if (lowpassFreq !== undefined) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = lowpassFreq;
      g.connect(lp);
      head = lp;
    }
    if (pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      head.connect(p).connect(this.master);
    } else {
      head.connect(this.master);
    }
    return { out: g, gain: g };
  }

  private noiseBurst(duration: number, gainVal: number, filterType: BiquadFilterType, freqStart: number, freqEnd: number, pan = 0, q = 0.9): void {
    if (!this.ctx || this.ctx.state !== 'running' || !this.noiseBuffer || !this.master || gainVal <= 0.0005) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.85 + Math.random() * 0.3;
    const f = ctx.createBiquadFilter();
    f.type = filterType;
    f.Q.value = q;
    f.frequency.setValueAtTime(Math.max(30, freqStart), now);
    f.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), now + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainVal, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + duration);
    src.connect(f).connect(g);
    if (pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p).connect(this.master);
    } else {
      g.connect(this.master);
    }
    src.start(now, Math.random() * 1.2, duration + 0.05);
  }

  private tone(type: OscillatorType, freqStart: number, freqEnd: number, duration: number, gainVal: number, delay = 0, pan = 0): void {
    if (!this.ctx || !this.master || gainVal <= 0.001) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, t);
    if (freqEnd !== freqStart) osc.frequency.exponentialRampToValueAtTime(Math.max(15, freqEnd), t + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gainVal, t + Math.min(0.008, duration * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0008, t + duration);
    osc.connect(g);
    if (pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p).connect(this.master);
    } else {
      g.connect(this.master);
    }
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  playGunshot(cat: WeaponCategory, suppressed: boolean, pos?: THREE.Vector3, isLocalPlayer = false): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const sp = this.spatial(pos, 24, suppressed ? 110 : 380);
    if (!sp) return;
    const now = this.ctx.currentTime;
    if (isLocalPlayer) {
      this.lastShotTimes.push(now);
      this.lastShotTimes = this.lastShotTimes.filter((t) => now - t < 0.2);
    }

    if (suppressed) {
      const v = (isLocalPlayer ? 0.28 : 0.22) * sp.gain;
      this.noiseBurst(0.075, v, 'bandpass', 1100, 420, sp.pan, 0.8);
      this.tone('sine', 190, 75, 0.065, v * 0.8, 0, sp.pan);
      return;
    }

    const far = sp.distance > 90;
    const farMul = far ? 0.8 : 1;
    const baseGain = (isLocalPlayer ? 0.62 : 0.5) * sp.gain * farMul;

    switch (cat) {
      case 'AR':
        this.noiseBurst(0.13, baseGain, 'lowpass', 3400 - sp.distance * 4, 420, sp.pan);
        this.tone('triangle', 155, 48, 0.1, baseGain * 0.85, 0, sp.pan);
        break;
      case 'SMG':
        this.noiseBurst(0.09, baseGain * 0.88, 'bandpass', 2200 - sp.distance * 3, 500, sp.pan);
        this.tone('triangle', 190, 65, 0.075, baseGain * 0.65, 0, sp.pan);
        break;
      case 'LMG':
        this.noiseBurst(0.17, baseGain * 1.1, 'lowpass', 2800, 300, sp.pan);
        this.tone('sawtooth', 120, 40, 0.13, baseGain * 0.85, 0, sp.pan);
        break;
      case 'SG':
        this.noiseBurst(0.26, baseGain * 1.25, 'lowpass', 2100, 180, sp.pan);
        this.tone('sine', 110, 34, 0.22, baseGain * 1.15, 0, sp.pan);
        break;
      case 'DMR':
      case 'SR':
        this.noiseBurst(0.36, baseGain * 1.2, 'lowpass', 4500 - sp.distance * 5, 240, sp.pan);
        this.tone('sine', 135, 32, 0.28, baseGain, 0, sp.pan);
        if (far || isLocalPlayer) this.noiseBurst(0.55, baseGain * 0.25, 'bandpass', 520, 180, sp.pan, 0.5); // canyon echo tail
        break;
      case 'HG':
        this.noiseBurst(0.11, baseGain * 0.9, 'highpass', 800, 1600, sp.pan);
        this.tone('triangle', 230, 80, 0.08, baseGain * 0.6, 0, sp.pan);
        break;
    }
  }

  playExplosion(pos?: THREE.Vector3, power = 1): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const sp = this.spatial(pos, 50, 700);
    if (!sp) return;
    const g = Math.min(1.4, sp.gain * 2.4) * power;
    this.noiseBurst(1.6, g * 0.95, 'lowpass', 900, 55, sp.pan, 0.7);
    this.tone('sine', 72, 24, 1.1, g * 1.1, 0, sp.pan);
    this.noiseBurst(0.3, g * 0.6, 'bandpass', 1800, 300, sp.pan);
  }

  playReload(duration = 2.0): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const clicks = [0.08, duration * 0.42, duration * 0.82];
    clicks.forEach((t, i) => {
      window.setTimeout(() => {
        this.noiseBurst(0.035, 0.2, 'bandpass', i === 1 ? 1800 : 2700, 1200, 0, 3);
        this.tone('square', i === 1 ? 520 : 760, 320, 0.025, 0.07);
      }, t * 1000);
    });
  }

  playShellImpact(): void {
    this.noiseBurst(0.025, 0.08, 'highpass', 3000, 4000);
  }

  playBoltCycle(): void {
    window.setTimeout(() => {
      this.noiseBurst(0.04, 0.22, 'bandpass', 2400, 1200, 0, 2);
      this.tone('triangle', 600, 280, 0.03, 0.09);
    }, 260);
    window.setTimeout(() => {
      this.noiseBurst(0.045, 0.25, 'bandpass', 2000, 1000, 0, 2);
    }, 620);
  }

  playHitmarker(headshot: boolean, killed: boolean): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (headshot) {
      this.tone('triangle', 1950, 1450, 0.07, 0.22);
      this.tone('sine', 2600, 2200, 0.06, 0.12, 0.02);
    } else {
      this.tone('square', 1350, 900, 0.035, 0.13);
    }
    if (killed) {
      this.tone('triangle', 880, 880, 0.09, 0.2, 0.06);
      this.tone('triangle', 1320, 1320, 0.14, 0.22, 0.14);
    }
  }

  playFootstep(surface: 'ground' | 'concrete' | 'metal' | 'snow' = 'concrete'): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const f = surface === 'snow' ? 900 : surface === 'metal' ? 1800 : surface === 'concrete' ? 1400 : 700;
    this.noiseBurst(0.055, surface === 'snow' ? 0.11 : 0.085, 'bandpass', f, f * 0.6, 0, 1.4);
  }

  playRadio(): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.noiseBurst(0.12, 0.09, 'bandpass', 1800, 1400, 0, 2.5);
    this.tone('sine', 1280, 1280, 0.07, 0.1, 0.12);
    this.tone('sine', 960, 960, 0.07, 0.09, 0.2);
  }

  playCaptureTick(progress01: number): void {
    this.tone('sine', 480 + progress01 * 320, 480 + progress01 * 320, 0.06, 0.06);
  }

  playCaptureComplete(friendly: boolean): void {
    if (friendly) {
      this.tone('triangle', 523, 523, 0.12, 0.18, 0);
      this.tone('triangle', 659, 659, 0.12, 0.18, 0.12);
      this.tone('triangle', 784, 784, 0.24, 0.2, 0.24);
    } else {
      this.tone('sawtooth', 380, 260, 0.22, 0.12, 0);
      this.tone('sawtooth', 290, 210, 0.28, 0.12, 0.22);
    }
  }

  playIncomingWhistle(): void {
    this.tone('sine', 1900, 480, 0.85, 0.06);
  }

  playHeartbeatOrSuppression(): void {
    this.tone('sine', 58, 38, 0.16, 0.25);
  }

  setEngineLoop(active: boolean, rpm01 = 0.2, heliMode = false): void {
    if (!this.ctx || !this.master) return;
    if (!Number.isFinite(rpm01)) rpm01 = 0.1;
    if (active && this.engineOsc && this.engineHeli !== heliMode) {
      // Switching between tracked vehicle and rotor mode: rebuild oscillator cleanly
      this.setEngineLoop(false);
    }
    if (active && !this.engineOsc) {
      try {
        const osc = this.ctx.createOscillator();
        osc.type = heliMode ? 'sawtooth' : 'sawtooth';
        const lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = heliMode ? 290 : 220;
        const g = this.ctx.createGain();
        g.gain.value = 0.0001;
        osc.connect(lp).connect(g).connect(this.master);
        osc.start();
        g.gain.setTargetAtTime(heliMode ? 0.075 : 0.11, this.ctx.currentTime, 0.3);
        this.engineOsc = osc;
        this.engineGain = g;
        this.engineHeli = heliMode;
      } catch { /* ignore */ }
    } else if (!active && this.engineOsc) {
      try {
        const osc = this.engineOsc;
        this.engineGain?.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.1);
        window.setTimeout(() => { try { osc.stop(); } catch { /* */ } }, 350);
      } catch { /* */ }
      this.engineOsc = null;
      this.engineGain = null;
      this.engineHeli = false;
    }
    if (this.engineOsc && this.ctx) {
      // Helicopter rotor chop ~22-34 Hz fundamental through bandpass reads like turbine whine + blade slap
      const freq = heliMode ? 24 + rpm01 * 12 : 38 + rpm01 * 62;
      this.engineOsc.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.1);
    }
  }

  playCannonFire(pos?: THREE.Vector3, isLocal = false): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const sp = this.spatial(pos, 45, 800);
    if (!sp) return;
    const g = (isLocal ? 1.0 : 1.3) * sp.gain;
    this.noiseBurst(1.2, g, 'lowpass', 1500, 60, sp.pan);
    this.tone('sine', 95, 26, 0.9, g * 1.2, 0, sp.pan);
    this.noiseBurst(0.2, g * 0.9, 'bandpass', 2200, 600, sp.pan);
  }

  playRocketLaunch(pos?: THREE.Vector3): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const sp = this.spatial(pos, 30, 400);
    if (!sp) return;
    this.noiseBurst(0.75, sp.gain * 0.9, 'bandpass', 900, 350, sp.pan, 0.8);
    this.tone('sawtooth', 180, 70, 0.4, sp.gain * 0.45, 0, sp.pan);
  }

  update(dt: number): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.ambientTimer -= dt;
    if (this.ambientTimer <= 0) {
      this.ambientTimer = 9 + Math.random() * 16;
      // Distant battlefield rumble
      this.noiseBurst(2.4, 0.08, 'lowpass', 220, 45, (Math.random() - 0.5) * 1.4);
    }
  }
}

export const audio = new AudioEngine();
