import * as THREE from 'three';
import type { WeaponCategory } from '../config/balance';

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private reverbIn: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null; // pink/white blend for body & rumble
  private whiteBuffer: AudioBuffer | null = null; // crisp white noise for supersonic crack & transients
  private volume = 0.75;
  private listenerPos = new THREE.Vector3();
  private listenerRight = new THREE.Vector3(1, 0, 0);
  private lastShotTimes: number[] = [];
  private lastRicochetTime = -10;
  private lastWhizTime = -10;
  private lastArmorTime = -10;

  // Continuous nodes
  private engineOsc: OscillatorNode | null = null;
  private engineSubOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineLfo: OscillatorNode | null = null;
  private engineLfoGain: GainNode | null = null;
  private engineHeli = false;
  private windGain: GainNode | null = null;
  private windSource: AudioBufferSourceNode | null = null;
  private ambientTimer = 6;
  private resumePromise: Promise<void> | null = null;
  private resumeStartedAt = 0;
  private lastUnlockAt = -Infinity;
  private lastSilentUnlockAt = -Infinity;
  private hasRun = false;
  private removeStateListener: (() => void) | null = null;

  init(): void {
    this.unlock();
  }

  /** Unlock/resume audio from a user gesture, page focus restore, or automatic interruption recovery. */
  unlock(): void {
    if (this.ctx && this.ctx.state === 'closed') this.resetContextRefs();
    if (!this.ctx) this.createContext();
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed') return;
    this.lastUnlockAt = performance.now();
    if (ctx.state === 'running') {
      this.hasRun = true;
      return;
    }
    // A short silent buffer + resume inside the gesture reliably unlocks WebKit/Chromium audio hardware.
    const nowMs = performance.now();
    if (nowMs - this.lastSilentUnlockAt > 500) {
      this.lastSilentUnlockAt = nowMs;
      try {
        const silent = ctx.createBufferSource();
        silent.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
        silent.connect(this.master ?? ctx.destination);
        silent.start(0);
      } catch { /* ignore */ }
    }
    this.requestResume(nowMs - this.resumeStartedAt > 1500);
  }

  private requestResume(forceRetry = false): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed' || ctx.state === 'running') return;
    if (this.resumePromise && !forceRetry) return;
    this.resumeStartedAt = performance.now();
    try {
      const pending = Promise.resolve(ctx.resume()).then(
        () => { if (this.resumePromise === pending) this.resumePromise = null; },
        () => { if (this.resumePromise === pending) this.resumePromise = null; },
      );
      this.resumePromise = pending;
    } catch {
      this.resumePromise = null;
    }
  }

  /** True when sound nodes can be created without losing or indefinitely queueing them. */
  private canSchedule(): boolean {
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state === 'closed') return false;
    if (ctx.state === 'running') { this.hasRun = true; return true; }
    if (typeof document !== 'undefined' && document.hidden) return false;
    this.requestResume();
    // During an async resume, currentTime is frozen: scheduling now plays the sound once resume completes.
    // Only allow this for an already-unlocked context (or right after a gesture) and for a short window so a
    // blocked autoplay promise never accumulates hundreds of battlefield sounds.
    const freshResume = this.resumePromise !== null && performance.now() - this.resumeStartedAt < 220;
    return freshResume && (this.hasRun || performance.now() - this.lastUnlockAt < 2000);
  }

  private resetContextRefs(): void {
    if (this.removeStateListener) {
      try { this.removeStateListener(); } catch { /* ignore */ }
      this.removeStateListener = null;
    }
    this.ctx = null;
    this.master = null;
    this.compressor = null;
    this.reverbIn = null;
    this.noiseBuffer = null;
    this.whiteBuffer = null;
    this.engineOsc = null;
    this.engineSubOsc = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.engineLfo = null;
    this.engineLfoGain = null;
    this.engineHeli = false;
    this.windGain = null;
    this.windSource = null;
    this.resumePromise = null;
    this.hasRun = false;
    // currentTime restarts from zero on a new AudioContext: clear old-context cooldown timestamps.
    this.lastShotTimes = [];
    this.lastRicochetTime = -10;
    this.lastWhizTime = -10;
    this.lastArmorTime = -10;
  }

  private createContext(): void {
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC({ latencyHint: 'interactive' });
      this.ctx = ctx;
      this.hasRun = ctx.state === 'running';
      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -16;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.2;
      this.compressor.connect(ctx.destination);

      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.compressor);

      // 2.5s noise buffers (white for cracks, blended pink for body/rumble)
      const len = Math.floor(ctx.sampleRate * 2.5);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const wbuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      const wdata = wbuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        const pink = (b0 + b1 + b2 + white * 0.18) * 1.8;
        data[i] = Math.max(-1, Math.min(1, white * 0.55 + pink * 0.55));
        wdata[i] = white;
      }
      this.noiseBuffer = buf;
      this.whiteBuffer = wbuf;

      // Convolution reverb (outdoor urban canyon / open field impulse with early reflections + tail)
      const irLen = Math.floor(ctx.sampleRate * 1.85);
      const ir = ctx.createBuffer(2, irLen, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const chData = ir.getChannelData(ch);
        let lp = 0;
        for (let i = 0; i < irLen; i++) {
          const t = i / ctx.sampleRate;
          const env = Math.exp(-t * 2.6) * (t < 0.018 ? t / 0.018 : 1);
          const w = Math.random() * 2 - 1;
          lp = lp * 0.72 + w * 0.28; // darker reflections over time
          chData[i] = lp * env * 0.85;
        }
        // Discrete early wall/terrain slapback reflections
        for (const et of [0.031, 0.067, 0.113, 0.171, 0.249, 0.38]) {
          const idx = Math.floor((et + ch * 0.004) * ctx.sampleRate);
          if (idx < irLen) chData[idx] += (Math.random() < 0.5 ? -1 : 1) * 0.28 * Math.exp(-et * 4);
        }
      }
      const convolver = ctx.createConvolver();
      convolver.buffer = ir;
      const reverbOut = ctx.createGain();
      reverbOut.gain.value = 0.42;
      convolver.connect(reverbOut).connect(this.master);
      const revIn = ctx.createGain();
      revIn.gain.value = 1;
      revIn.connect(convolver);
      this.reverbIn = revIn;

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

      const onStateChange = () => {
        if (this.ctx !== ctx) return;
        if (ctx.state === 'running') {
          this.hasRun = true;
          if (this.master) {
            this.master.gain.cancelScheduledValues(ctx.currentTime);
            this.master.gain.setValueAtTime(this.volume, ctx.currentTime);
          }
        } else if (ctx.state === 'closed') {
          this.resetContextRefs();
        } else {
          // Suspended/interrupted by OS, device switch or backgrounding: try to recover right away.
          this.requestResume();
        }
      };
      ctx.addEventListener('statechange', onStateChange);
      this.removeStateListener = () => ctx.removeEventListener('statechange', onStateChange);
    } catch {
      this.resetContextRefs();
    }
  }

  setVolume(v: number): void {
    const val = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.75;
    this.volume = val;
    if (this.master && this.ctx && this.ctx.state !== 'closed') {
      const t = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t);
      if (this.ctx.state === 'running') this.master.gain.value = val;
      else this.master.gain.setTargetAtTime(val, t, 0.03);
    }
  }

  setWindIntensity(level: number): void {
    if (this.windGain && this.ctx) this.windGain.gain.setTargetAtTime(0.02 + level * 0.06, this.ctx.currentTime, 0.5);
  }

  updateListener(pos: THREE.Vector3, forward: THREE.Vector3): void {
    this.listenerPos.copy(pos);
    this.listenerRight.set(-forward.z, 0, forward.x).normalize();
  }

  private spatial(pos?: THREE.Vector3, refDist = 18, maxDist = 320): { gain: number; pan: number; distance: number } | null {
    if (!pos) return { gain: 1, pan: 0, distance: 0 };
    const dx = pos.x - this.listenerPos.x;
    const dy = pos.y - this.listenerPos.y;
    const dz = pos.z - this.listenerPos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > maxDist) return null;
    const gain = refDist / (refDist + dist) * (1 - dist / maxDist * 0.55);
    let pan = 0;
    if (dist > 1) {
      pan = Math.max(-0.88, Math.min(0.88, (dx * this.listenerRight.x + dz * this.listenerRight.z) / dist));
    }
    return { gain, pan, distance: dist };
  }

  private route(node: AudioNode, pan = 0, wet = 0): void {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    let tail: AudioNode = node;
    if (pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      node.connect(p);
      tail = p;
    }
    tail.connect(this.master);
    if (wet > 0 && this.reverbIn) {
      const send = ctx.createGain();
      send.gain.value = wet;
      tail.connect(send).connect(this.reverbIn);
    }
  }

  private noiseBurst(
    duration: number, gainVal: number, filterType: BiquadFilterType, freqStart: number, freqEnd: number,
    pan = 0, q = 0.9, delay = 0, wet = 0, white = false,
  ): void {
    if (!this.canSchedule() || !this.master || gainVal <= 0.0005) return;
    const buf = white ? (this.whiteBuffer ?? this.noiseBuffer) : this.noiseBuffer;
    if (!buf || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + Math.max(0, delay);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.88 + Math.random() * 0.24;
    const f = ctx.createBiquadFilter();
    f.type = filterType;
    f.Q.value = q;
    f.frequency.setValueAtTime(Math.max(30, freqStart), t);
    if (Math.abs(freqEnd - freqStart) > 1) f.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), t + duration);
    const g = ctx.createGain();
    // Ultra-fast attack (1.5ms) for snappy punch without click popping
    g.gain.setValueAtTime(0.0008, t);
    g.gain.linearRampToValueAtTime(gainVal, t + 0.0015);
    g.gain.exponentialRampToValueAtTime(0.0006, t + duration);
    src.connect(f).connect(g);
    this.route(g, pan, wet);
    const maxOffset = Math.max(0, buf.duration - duration - 0.1);
    src.start(t, Math.random() * maxOffset, duration + 0.08);
    src.stop(t + duration + 0.1);
  }

  private tone(type: OscillatorType, freqStart: number, freqEnd: number, duration: number, gainVal: number, delay = 0, pan = 0, wet = 0): void {
    if (!this.canSchedule() || !this.master || !this.ctx || gainVal <= 0.0008) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + Math.max(0, delay);
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(15, freqStart), t);
    if (freqEnd !== freqStart) osc.frequency.exponentialRampToValueAtTime(Math.max(15, freqEnd), t + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gainVal, t + Math.min(0.006, duration * 0.18));
    g.gain.exponentialRampToValueAtTime(0.0006, t + duration);
    osc.connect(g);
    this.route(g, pan, wet);
    osc.start(t);
    osc.stop(t + duration + 0.03);
  }

  playGunshot(cat: WeaponCategory, suppressed: boolean, pos?: THREE.Vector3, isLocalPlayer = false): void {
    if (!this.canSchedule() || !this.ctx) return;
    const sp = this.spatial(pos, 24, suppressed ? 115 : 430);
    if (!sp) return;
    const now = this.ctx.currentTime;
    if (isLocalPlayer) {
      this.lastShotTimes.push(now);
      this.lastShotTimes = this.lastShotTimes.filter((t) => now - t < 0.2);
    }

    if (suppressed) {
      const v = (isLocalPlayer ? 0.26 : 0.2) * sp.gain;
      const dl = sp.distance > 30 ? sp.distance / 343 : 0;
      // Suppressed: muffled thump + tiny bolt/action clack
      this.noiseBurst(0.065, v, 'bandpass', 950 + Math.random() * 200, 380, sp.pan, 0.9, dl, 0.12);
      this.tone('sine', 175, 68, 0.06, v * 0.85, dl, sp.pan);
      if (isLocalPlayer) this.noiseBurst(0.022, 0.045, 'highpass', 3800, 2600, -0.15, 1.5, 0.032, 0, true);
      return;
    }

    const far = sp.distance > 85;
    const propDelay = sp.distance > 40 ? Math.min(0.75, sp.distance / 343) : 0;
    const airLp = Math.max(650, 4200 - sp.distance * 8.5); // air absorption over distance
    const jitter = 0.9 + Math.random() * 0.2;

    if (isLocalPlayer) {
      // Local weapon: crisp crack + body punch + mechanical bolt clack + subtle canyon reflection
      const crackGain = cat === 'SR' || cat === 'SG' ? 0.42 : cat === 'HG' ? 0.28 : 0.32;
      this.noiseBurst(0.028, crackGain, 'highpass', 2600, 5200, sp.pan, 0.7, 0, 0.08, true);

      switch (cat) {
        case 'AR':
          this.noiseBurst(0.14, 0.58, 'lowpass', 3400 * jitter, 420, sp.pan, 0.85, 0, 0.18);
          this.tone('triangle', 165 * jitter, 46, 0.11, 0.56, 0, sp.pan);
          this.tone('sine', 82, 34, 0.12, 0.32, 0, sp.pan);
          break;
        case 'SMG':
          this.noiseBurst(0.095, 0.5, 'bandpass', 2500 * jitter, 620, sp.pan, 0.8, 0, 0.14);
          this.tone('triangle', 205 * jitter, 68, 0.08, 0.44, 0, sp.pan);
          break;
        case 'LMG':
          this.noiseBurst(0.19, 0.68, 'lowpass', 2900 * jitter, 260, sp.pan, 0.9, 0, 0.22);
          this.tone('sawtooth', 132 * jitter, 38, 0.15, 0.52, 0, sp.pan);
          this.tone('sine', 74, 30, 0.15, 0.36, 0, sp.pan);
          break;
        case 'SG':
          this.noiseBurst(0.29, 0.82, 'lowpass', 2300 * jitter, 150, sp.pan, 0.8, 0, 0.28);
          this.tone('sine', 112, 30, 0.26, 0.78, 0, sp.pan);
          this.noiseBurst(0.035, 0.2, 'highpass', 1800, 3000, 0.25, 1.2, 0.34, 0, true); // pump action shuck
          this.noiseBurst(0.03, 0.18, 'bandpass', 3200, 1800, 0.2, 2.2, 0.42, 0, true);
          break;
        case 'DMR':
        case 'SR':
          this.noiseBurst(0.38, 0.86, 'lowpass', 4600 * jitter, 210, sp.pan, 0.85, 0, 0.34);
          this.tone('sine', 142, 30, 0.3, 0.72, 0, sp.pan);
          this.noiseBurst(0.62, 0.22, 'bandpass', 620, 180, sp.pan, 0.55, 0.16, 0.5);
          this.noiseBurst(0.55, 0.12, 'bandpass', 440, 140, sp.pan, 0.5, 0.34, 0.6);
          break;
        case 'HG':
          this.noiseBurst(0.11, 0.56, 'bandpass', 2400 * jitter, 900, sp.pan, 0.85, 0, 0.14);
          this.tone('triangle', 240, 75, 0.085, 0.4, 0, sp.pan);
          break;
      }
      // Bolt carrier / hammer mechanical click (gives tactile gun feel on rapid fire)
      if (cat !== 'SG' && cat !== 'SR') {
        this.noiseBurst(0.018, 0.075, 'bandpass', 4200, 2600, -0.2, 3, 0.028, 0, true);
      }
      return;
    }

    // Remote shooters: distant cracks / booming tails, softer high end with distance
    const baseGain = 0.5 * sp.gain * (far ? 0.95 : 1);
    const pan = sp.pan + (Math.random() - 0.5) * 0.05;
    switch (cat) {
      case 'AR':
        this.noiseBurst(0.13, baseGain * 1.05, 'lowpass', airLp, 320, pan, 0.85, propDelay, 0.32);
        this.tone('triangle', 150 * jitter, 48, 0.09, baseGain * 0.6, propDelay, pan, 0.2);
        break;
      case 'SMG':
        this.noiseBurst(0.09, baseGain * 0.85, 'bandpass', Math.min(2400, airLp), 520, pan, 0.8, propDelay, 0.25);
        break;
      case 'LMG':
        this.noiseBurst(0.18, baseGain * 1.2, 'lowpass', airLp * 0.85, 240, pan, 0.9, propDelay, 0.38);
        this.tone('sawtooth', 115, 38, 0.12, baseGain * 0.55, propDelay, pan, 0.2);
        break;
      case 'SG':
        this.noiseBurst(0.28, baseGain * 1.3, 'lowpass', airLp * 0.7, 140, pan, 0.8, propDelay, 0.4);
        this.tone('sine', 105, 32, 0.2, baseGain * 0.85, propDelay, pan, 0.25);
        break;
      case 'DMR':
      case 'SR':
        this.noiseBurst(0.36, baseGain * 1.35, 'lowpass', airLp * 1.1, 180, pan, 0.85, propDelay, 0.48);
        this.tone('sine', 128, 30, 0.26, baseGain * 0.8, propDelay, pan, 0.3);
        // Distant canyon echo for high-caliber rifles
        this.noiseBurst(0.7, baseGain * 0.42, 'bandpass', Math.min(900, airLp * 0.35), 160, pan * -0.6, 0.55, propDelay + 0.2, 0.65);
        break;
      case 'HG':
        this.noiseBurst(0.1, baseGain * 0.85, 'bandpass', Math.min(2600, airLp), 1100, pan, 0.9, propDelay, 0.2);
        break;
    }
  }

  playExplosion(pos?: THREE.Vector3, power = 1): void {
    if (!this.canSchedule()) return;
    const sp = this.spatial(pos, 55, 820);
    if (!sp) return;
    const g = Math.min(1.5, sp.gain * 2.5) * power;
    const dl = sp.distance > 40 ? Math.min(1.1, sp.distance / 343) : 0;
    const far = sp.distance > 110;
    const lp = Math.max(320, 1500 - sp.distance * 2.4);
    const j = 0.88 + Math.random() * 0.24;

    // 1) Initial supersonic shock crack (close explosions only)
    if (!far) this.noiseBurst(0.045, g * 0.85, 'highpass', 1400, 3800, sp.pan, 0.7, dl, 0.25, true);
    // 2) Sub-bass pressure wave
    this.tone('sine', (86 * j), 21, 1.25, g * 1.25, dl, sp.pan, 0.18);
    this.tone('triangle', (52 * j), 24, 1.4, g * 0.7, dl + 0.02, sp.pan, 0.2);
    // 3) Main blast body + rolling low rumble
    this.noiseBurst(1.85, g * 1.05, 'lowpass', lp, 48, sp.pan, 0.75, dl, 0.55);
    this.noiseBurst(0.32, g * 0.7, 'bandpass', Math.min(2200, lp * 1.4), 260, sp.pan, 0.8, dl, 0.4);
    // 4) Distant echo / rolling thunder tail + scattered debris crackle
    this.noiseBurst(2.4, g * (far ? 0.5 : 0.34), 'lowpass', 380, 42, -sp.pan * 0.5, 0.6, dl + 0.26, 0.85);
    const debrisCount = far ? 3 : 6;
    for (let i = 0; i < debrisCount; i++) {
      const d = dl + 0.18 + Math.random() * 1.5;
      this.noiseBurst(0.06 + Math.random() * 0.08, g * (0.14 + Math.random() * 0.14), 'bandpass', 900 + Math.random() * 1900, 400, sp.pan + (Math.random() - 0.5) * 0.6, 1.6, d, 0.35);
    }
  }

  playReload(duration = 2.0): void {
    if (!this.canSchedule()) return;
    const dur = Math.max(0.4, duration);
    // Magazine release click -> mag seat clack -> bolt release slap
    const clicks: [number, number, number][] = [
      [0.09, 3100, 0.22],
      [dur * 0.48, 2100, 0.27],
      [dur * 0.86, 3600, 0.3],
    ];
    for (const [t, f, g] of clicks) {
      this.noiseBurst(0.038, g, 'bandpass', f, 1200, 0, 2.6, t, 0.08, true);
      this.tone('square', f * 0.24, 320, 0.026, g * 0.32, t);
    }
    this.noiseBurst(0.07, 0.14, 'bandpass', 1600, 700, 0.08, 1.4, dur * 0.86 + 0.05, 0.1);
  }

  playShellImpact(): void {
    this.noiseBurst(0.028, 0.085, 'highpass', 3200, 4200, (Math.random() - 0.5) * 0.5, 1, 0, 0.05, true);
    this.tone('sine', 4200 + Math.random() * 600, 3100, 0.04, 0.025, 0.04);
  }

  playBoltCycle(): void {
    this.noiseBurst(0.045, 0.24, 'bandpass', 2500, 1200, -0.1, 2, 0.26, 0.06, true);
    this.tone('triangle', 620, 280, 0.03, 0.09, 0.26);
    this.noiseBurst(0.05, 0.28, 'bandpass', 2000, 1000, 0, 2, 0.62, 0.08, true);
    this.tone('triangle', 480, 220, 0.035, 0.1, 0.62);
  }

  playHitmarker(headshot: boolean, killed: boolean): void {
    if (!this.canSchedule()) return;
    if (headshot) {
      this.tone('triangle', 1950, 1450, 0.07, 0.22);
      this.tone('sine', 2600, 2200, 0.06, 0.12, 0.02);
    } else {
      this.tone('square', 1350, 900, 0.035, 0.12);
    }
    if (killed) {
      this.tone('triangle', 880, 880, 0.09, 0.2, 0.06);
      this.tone('triangle', 1320, 1320, 0.14, 0.22, 0.14);
    }
  }

  playFootstep(surface: 'ground' | 'concrete' | 'metal' | 'snow' = 'concrete'): void {
    if (!this.canSchedule()) return;
    const f = surface === 'snow' ? 850 : surface === 'metal' ? 1750 : surface === 'concrete' ? 1350 : 680;
    this.noiseBurst(0.06, surface === 'snow' ? 0.12 : 0.09, 'bandpass', f * (0.92 + Math.random() * 0.16), f * 0.55, (Math.random() - 0.5) * 0.25, 1.3, 0, 0.03);
    if (surface === 'metal') this.tone('sine', 520, 260, 0.05, 0.03);
  }

  playRadio(): void {
    if (!this.canSchedule()) return;
    this.noiseBurst(0.1, 0.07, 'bandpass', 1900, 1400, 0, 2.8, 0, 0.05);
    this.tone('sine', 1280, 1280, 0.06, 0.09, 0.11);
    this.tone('sine', 960, 960, 0.06, 0.08, 0.18);
  }

  playCaptureTick(progress01: number): void {
    this.tone('sine', 480 + progress01 * 320, 480 + progress01 * 320, 0.06, 0.06);
  }

  playCaptureComplete(friendly: boolean): void {
    if (friendly) {
      this.tone('triangle', 523, 523, 0.12, 0.18, 0, 0, 0.2);
      this.tone('triangle', 659, 659, 0.12, 0.18, 0.12, 0, 0.2);
      this.tone('triangle', 784, 784, 0.26, 0.2, 0.24, 0, 0.25);
    } else {
      this.tone('sawtooth', 380, 260, 0.22, 0.11, 0, 0, 0.2);
      this.tone('sawtooth', 290, 210, 0.28, 0.11, 0.22, 0, 0.2);
    }
  }

  playIncomingWhistle(): void {
    this.tone('sine', 1900, 480, 0.85, 0.06);
  }

  playHeartbeatOrSuppression(): void {
    this.tone('sine', 58, 38, 0.16, 0.25);
  }

  /** Metallic armor impact clang (hitting tanks or being hit inside a tank). */
  playArmorHit(pos?: THREE.Vector3): void {
    if (!this.canSchedule() || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (now - this.lastArmorTime < 0.06) return;
    this.lastArmorTime = now;
    const sp = this.spatial(pos, 20, 260);
    if (!sp) return;
    this.noiseBurst(0.055, 0.24 * sp.gain, 'bandpass', 1800, 900, sp.pan, 5, 0, 0.2);
    this.tone('square', 420 + Math.random() * 120, 180, 0.09, 0.09 * sp.gain, 0, sp.pan, 0.15);
    this.tone('sine', 1250 + Math.random() * 300, 820, 0.11, 0.06 * sp.gain, 0, sp.pan, 0.2);
  }

  /** Ricocheting bullet whine off concrete/metal. */
  playRicochet(pos?: THREE.Vector3): void {
    if (!this.canSchedule() || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (now - this.lastRicochetTime < 0.12) return;
    this.lastRicochetTime = now;
    const sp = this.spatial(pos, 14, 130);
    if (!sp || sp.distance < 2) return;
    const f0 = 2200 + Math.random() * 1400;
    this.tone('sine', f0, f0 * 0.36, 0.22 + Math.random() * 0.12, 0.055 * sp.gain, 0, sp.pan, 0.35);
    this.noiseBurst(0.06, 0.07 * sp.gain, 'bandpass', 3600, 1800, sp.pan, 4, 0, 0.2, true);
  }

  /** Supersonic bullet snap passing close by the player. */
  playBulletWhiz(pan = 0): void {
    if (!this.canSchedule() || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (now - this.lastWhizTime < 0.14) return;
    this.lastWhizTime = now;
    this.noiseBurst(0.075, 0.12, 'bandpass', 3200, 750, pan, 2.2, 0, 0.12, true);
  }

  playUiClick(): void {
    this.tone('triangle', 780, 560, 0.035, 0.08);
  }

  playPromote(): void {
    if (!this.canSchedule()) return;
    const notes = [523, 659, 784, 1046, 1318];
    notes.forEach((n, i) => this.tone('triangle', n, n, 0.26, 0.16, i * 0.085, 0, 0.35));
  }

  setEngineLoop(active: boolean, rpm01 = 0.2, heliMode = false): void {
    if (!this.ctx || !this.master || this.ctx.state === 'closed') return;
    if (!Number.isFinite(rpm01)) rpm01 = 0.1;
    rpm01 = Math.max(0, Math.min(1, rpm01));
    if (active && this.engineOsc && this.engineHeli !== heliMode) {
      this.setEngineLoop(false);
    }
    if (active && !this.engineOsc) {
      try {
        const ctx = this.ctx;
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = heliMode ? 340 : 210;
        const g = ctx.createGain();
        g.gain.value = 0.0001;

        // Sub-harmonic body oscillator for diesel rumble / turbine core
        const sub = ctx.createOscillator();
        sub.type = heliMode ? 'triangle' : 'square';
        const subGain = ctx.createGain();
        subGain.gain.value = heliMode ? 0.35 : 0.55;
        sub.connect(subGain).connect(lp);
        sub.start();

        // LFO amplitude modulation: helicopter blade slap / tracked diesel cylinder chug
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = heliMode ? 0.045 : 0.018;
        lfo.connect(lfoGain).connect(g.gain);
        lfo.start();

        osc.connect(lp).connect(g).connect(this.master);
        osc.start();
        g.gain.setTargetAtTime(heliMode ? 0.085 : 0.11, ctx.currentTime, 0.3);
        this.engineOsc = osc;
        this.engineSubOsc = sub;
        this.engineFilter = lp;
        this.engineGain = g;
        this.engineLfo = lfo;
        this.engineLfoGain = lfoGain;
        this.engineHeli = heliMode;
      } catch { /* ignore */ }
    } else if (!active && this.engineOsc) {
      try {
        const osc = this.engineOsc;
        const sub = this.engineSubOsc;
        const lfo = this.engineLfo;
        this.engineGain?.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.1);
        window.setTimeout(() => {
          try { osc.stop(); } catch { /* */ }
          try { sub?.stop(); } catch { /* */ }
          try { lfo?.stop(); } catch { /* */ }
        }, 350);
      } catch { /* */ }
      this.engineOsc = null;
      this.engineSubOsc = null;
      this.engineFilter = null;
      this.engineGain = null;
      this.engineLfo = null;
      this.engineLfoGain = null;
      this.engineHeli = false;
    }
    if (this.engineOsc && this.ctx) {
      const t = this.ctx.currentTime;
      const baseFreq = heliMode ? 25 + rpm01 * 11 : 36 + rpm01 * 58;
      this.engineOsc.frequency.setTargetAtTime(baseFreq, t, 0.1);
      this.engineSubOsc?.frequency.setTargetAtTime(baseFreq * 0.5, t, 0.1);
      this.engineFilter?.frequency.setTargetAtTime(heliMode ? 300 + rpm01 * 260 : 170 + rpm01 * 170, t, 0.12);
      if (this.engineLfo) this.engineLfo.frequency.setTargetAtTime(heliMode ? 13 + rpm01 * 7 : 6 + rpm01 * 10, t, 0.12);
    }
  }

  playCannonFire(pos?: THREE.Vector3, isLocal = false): void {
    if (!this.canSchedule()) return;
    const sp = this.spatial(pos, 48, 900);
    if (!sp) return;
    const g = (isLocal ? 1.05 : 1.25) * sp.gain;
    const dl = !isLocal && sp.distance > 50 ? Math.min(0.9, sp.distance / 343) : 0;
    const airLp = Math.max(650, 2400 - sp.distance * 3);
    // Shockwave crack + deep sub punch + long echoing cannon blast
    this.noiseBurst(0.05, g * 0.9, 'highpass', 1200, 3400, sp.pan, 0.7, dl, 0.3, true);
    this.tone('sine', 98, 23, 1.05, g * 1.3, dl, sp.pan, 0.25);
    this.tone('triangle', 58, 25, 1.2, g * 0.7, dl + 0.03, sp.pan, 0.2);
    this.noiseBurst(1.35, g * 1.05, 'lowpass', airLp, 52, sp.pan, 0.8, dl, 0.6);
    this.noiseBurst(0.22, g * 0.75, 'bandpass', 2400, 480, sp.pan, 0.85, dl, 0.35);
    // Rolling echo tail across valley/urban buildings
    this.noiseBurst(2.1, g * 0.3, 'lowpass', 460, 50, sp.pan * -0.7, 0.6, dl + 0.32, 0.85);
    // Mechanical breech block clunk (local)
    if (isLocal) this.noiseBurst(0.045, 0.18, 'bandpass', 1500, 700, 0.15, 2.5, 0.14, 0.1, true);
  }

  playRocketLaunch(pos?: THREE.Vector3): void {
    if (!this.canSchedule()) return;
    const sp = this.spatial(pos, 32, 450);
    if (!sp) return;
    const dl = sp.distance > 50 ? Math.min(0.6, sp.distance / 343) : 0;
    // Ignition bang + sustained rocket motor whoosh
    this.noiseBurst(0.12, sp.gain * 0.65, 'bandpass', 1700, 500, sp.pan, 0.8, dl, 0.25);
    this.noiseBurst(0.85, sp.gain * 0.85, 'bandpass', 1250, 320, sp.pan, 0.9, dl + 0.02, 0.35);
    this.tone('sawtooth', 210, 62, 0.45, sp.gain * 0.42, dl, sp.pan, 0.2);
  }

  update(dt: number): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.ambientTimer -= dt;
    if (this.ambientTimer <= 0) {
      this.ambientTimer = 8 + Math.random() * 14;
      // Distant battlefield artillery rumble with slow stereo roll
      this.noiseBurst(2.8, 0.085, 'lowpass', 210, 38, (Math.random() - 0.5) * 1.5, 0.7, 0, 0.6);
    }
  }
}

export const audio = new AudioEngine();
