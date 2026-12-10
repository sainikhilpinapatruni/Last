import { MusicEngine } from './MusicEngine.js';

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.initialized = false;
    this.masterGain = null;
    this.compressor = null;
    this.music = new MusicEngine();

    this.engineOsc1 = null;
    this.engineOsc2 = null;
    this.engineSub = null;
    this.engineFilter = null;
    this.engineGain = null;

    this.turboOsc = null;
    this.turboGain = null;

    this.skidFilter = null;
    this.skidGain = null;

    this.windFilter = null;
    this.windGain = null;

    this.lastGear = 1;
    this.profile = 'v6_turbo';
    this.isMobile =
      (navigator.maxTouchPoints || 0) > 0 || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
    this._lastUpdateMs = 0;
    this._targetMasterVol = this.isMobile ? 0.27 : 0.34;
    this.masterFilter = null;
  }

  init() {
    if (this.initialized) {
      if (!this.muted && this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx({ latencyHint: 'playback' });
    } catch {
      this.ctx = new AudioCtx();
    }
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this._targetMasterVol;
    this.masterGain.connect(this.ctx.destination);

    // Warm anti-alias lowpass before master output prevents high-frequency oscillator crackles on mobile
    this.masterFilter = this.ctx.createBiquadFilter();
    this.masterFilter.type = 'lowpass';
    this.masterFilter.frequency.value = this.isMobile ? 7600 : 12500;
    this.masterFilter.Q.value = 0.55;
    this.masterFilter.connect(this.masterGain);

    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -19;
    this.compressor.knee.value = 24;
    this.compressor.ratio.value = 3.2;
    this.compressor.attack.value = 0.012;
    this.compressor.release.value = 0.22;
    this.compressor.connect(this.masterFilter);

    // Engine Synth
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 260;
    this.engineFilter.Q.value = 3.2;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;

    this.engineOsc1 = this.ctx.createOscillator();
    this.engineOsc1.type = 'sawtooth';
    this.engineOsc1.frequency.value = 55;
    this.engineOsc2 = this.ctx.createOscillator();
    this.engineOsc2.type = 'triangle';
    this.engineOsc2.frequency.value = 82.5;
    this.engineSub = this.ctx.createOscillator();
    this.engineSub.type = 'sawtooth';
    this.engineSub.frequency.value = 27.5;

    const subGain = this.ctx.createGain();
    subGain.gain.value = 0.45;

    this.engineOsc1.connect(this.engineFilter);
    this.engineOsc2.connect(this.engineFilter);
    this.engineSub.connect(subGain);
    subGain.connect(this.engineFilter);

    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.compressor);

    this.engineOsc1.start();
    this.engineOsc2.start();
    this.engineSub.start();

    // Turbo / Supercharger Whine
    this.turboOsc = this.ctx.createOscillator();
    this.turboOsc.type = 'sine';
    this.turboGain = this.ctx.createGain();
    this.turboGain.gain.value = 0;
    this.turboOsc.connect(this.turboGain);
    this.turboGain.connect(this.compressor);
    this.turboOsc.start();

    // Pink & White Noise buffers for Tire Screech, Gravel/Sand Drift & Wind
    const bufLen = this.ctx.sampleRate * 2;
    const whiteBuf = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    const pinkBuf = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    const wData = whiteBuf.getChannelData(0);
    const pData = pinkBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < bufLen; i++) {
      const white = Math.random() * 2 - 1;
      wData[i] = white;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      pData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }

    // Tire Skid / Gravel / Sand Drift (Pink Noise)
    const skidSrc = this.ctx.createBufferSource();
    skidSrc.buffer = pinkBuf;
    skidSrc.loop = true;
    this.skidFilter = this.ctx.createBiquadFilter();
    this.skidFilter.type = 'bandpass';
    this.skidFilter.frequency.value = 1150;
    this.skidFilter.Q.value = 3.8;
    this.skidGain = this.ctx.createGain();
    this.skidGain.gain.value = 0;
    skidSrc.connect(this.skidFilter);
    this.skidFilter.connect(this.skidGain);
    this.skidGain.connect(this.compressor);
    skidSrc.start();

    // Wind Rush (White Noise)
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = whiteBuf;
    windSrc.loop = true;
    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 450;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.compressor);
    windSrc.start();

    this.music.init(this.ctx, this.compressor, pinkBuf);
    this.initialized = true;
    if (this.muted && this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    }
  }

  isMusicEnabled() {
    return this.music.enabled;
  }

  setMusicEnabled(enabled) {
    this.music.setEnabled(enabled);
  }

  setMusicMode(mode) {
    this.music.setMode(mode);
  }

  setMusicPaused(paused) {
    this.music.setPaused(paused);
  }

  playVictory(isWinner = true) {
    if (!this.initialized || !this.ctx || this.muted) return;
    this.music.setPaused(false);
    this.music.playVictoryFanfare(isWinner);
    this.music.setMode('victory');
  }

  _rampDriveGainsZero(duration = 0.08) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    for (const g of [this.engineGain, this.turboGain, this.skidGain, this.windGain]) {
      if (!g) continue;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.linearRampToValueAtTime(0, now + duration);
    }
  }

  fadeDriveAudio(duration = 0.28) {
    this._rampDriveGainsZero(Math.max(0.08, duration));
  }

  setProfile(profile) {
    this.profile = profile;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this._targetMasterVol, this.ctx.currentTime, 0.025);
      if (this.muted && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      } else if (!this.muted && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }
  }

  playImpact(strength = 8) {
    if (!this.initialized || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.22);

    const vol = Math.min(0.8, Math.max(0.15, strength / 24));
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  playBeep(high = false) {
    if (!this.initialized || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = high ? 880 : 440;
    gain.gain.setValueAtTime(0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (high ? 0.35 : 0.18));
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.36);
  }

  playCoin(bonus = false) {
    if (!this.initialized || this.muted) return;
    const now = this.ctx.currentTime;
    const freqs = bonus ? [987.77, 1318.51, 1567.98] : [987.77, 1318.51];
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const t0 = now + idx * 0.055;
      osc.frequency.setValueAtTime(f, t0);
      gain.gain.setValueAtTime(0.22, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.16);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.18);
    });
  }

  playUnlock() {
    if (!this.initialized || this.muted) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      const t0 = now + idx * 0.075;
      osc.frequency.setValueAtTime(f, t0);
      gain.gain.setValueAtTime(0.24, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.28);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.30);
    });
  }

  update(physics) {
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running' || this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this._lastUpdateMs < (this.isMobile ? 36 : 20)) return;
    this._lastUpdateMs = nowMs;
    const now = this.ctx.currentTime;
    const tau = this.isMobile ? 0.055 : 0.032;

    const rpm = physics.rpm;
    const redline = physics.spec.engine.redlineRPM;
    const rpmRatio = Math.max(0, Math.min(1, rpm / redline));

    // Base frequency scaled by engine cylinder profile
    const mult =
      this.profile === 'v10_na'
        ? 0.036
        : this.profile === 'v8_sc'
        ? 0.022
        : 0.026;

    const baseFreq = Math.max(28, rpm * mult);
    this.engineOsc1.frequency.setTargetAtTime(baseFreq, now, tau);
    this.engineOsc2.frequency.setTargetAtTime(baseFreq * 1.5, now, tau);
    this.engineSub.frequency.setTargetAtTime(baseFreq * 0.5, now, tau);

    const load = 0.25 + physics.throttle * 0.75;
    const speedFactor = Math.min(1, physics.speedKmh / 240);
    this.engineFilter.frequency.setTargetAtTime(160 + rpmRatio * 1100 * load + speedFactor * 220, now, tau);
    const engineTargetVol = Math.min(this.isMobile ? 0.28 : 0.36, 0.12 + rpmRatio * 0.12 + physics.throttle * 0.08 + speedFactor * 0.04);
    this.engineGain.gain.setTargetAtTime(engineTargetVol, now, tau);

    // Turbo / Supercharger
    const boost = physics.boostBar || 0;
    this.turboOsc.frequency.setTargetAtTime(1600 + boost * 1800 + rpmRatio * 850, now, 0.055);
    this.turboGain.gain.setTargetAtTime(boost > 0.1 ? boost * 0.022 : 0, now, 0.055);

    // Tire Screech vs Gravel / Sand Drift Rumble
    const maxSlip = Math.max(...physics.wheelSlip);
    const slipAngle = physics.speedMs > 3 ? Math.abs(Math.atan2(physics.lateralSpeedMs, Math.abs(physics.forwardSpeedMs) + 1)) : 0;
    const isLoose =
      physics.isOffroad ||
      physics.currentSurface === 'dirt' ||
      physics.currentSurface === 'gravel' ||
      physics.currentSurface === 'sand' ||
      physics.currentSurface === 'grass';

    if (isLoose) {
      this.skidFilter.frequency.setTargetAtTime(320 + physics.speedKmh * 2.0 + slipAngle * 320, now, 0.06);
      this.skidFilter.Q.setTargetAtTime(1.2, now, 0.06);
      const sandDriftVol =
        physics.speedMs > 2
          ? Math.min(this.isMobile ? 0.26 : 0.34, (physics.speedKmh / 125) * (physics.isOffroad ? 0.22 : 0.13) + Math.max(maxSlip, slipAngle) * 0.18)
          : 0;
      this.skidGain.gain.setTargetAtTime(sandDriftVol, now, 0.055);
    } else {
      this.skidFilter.frequency.setTargetAtTime(1020 + maxSlip * 340, now, 0.055);
      this.skidFilter.Q.setTargetAtTime(4.2, now, 0.055);
      const slipMag = Math.max(maxSlip, slipAngle * 1.4);
      const squealVol = slipMag > 0.26 && physics.speedMs > 3.5 ? Math.min(this.isMobile ? 0.22 : 0.28, (slipMag - 0.26) * 0.36) : 0;
      this.skidGain.gain.setTargetAtTime(squealVol, now, 0.05);
    }

    // Wind rush above 60 km/h
    const windAmt = Math.max(0, (physics.speedKmh - 60) / 260);
    this.windGain.gain.setTargetAtTime(Math.min(this.isMobile ? 0.12 : 0.17, windAmt * windAmt * 0.17), now, 0.085);
    this.windFilter.frequency.setTargetAtTime(340 + windAmt * 880, now, 0.085);

    // Gear shift blow-off chirp
    if (physics.gear !== this.lastGear) {
      if (this.lastGear >= 1 && physics.gear > this.lastGear && boost > 0.5) {
        this.turboGain.gain.setValueAtTime(0.045, now);
      }
      this.lastGear = physics.gear;
    }

    this.music.setRaceIntensity(Math.min(1, physics.speedKmh / 290), Boolean(physics.nitroActive));
  }

  stopAll() {
    this._rampDriveGainsZero(0.06);
  }
}
