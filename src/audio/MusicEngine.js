// Procedural multi-track game & racing music synthesizer (Web Audio API)
// Produces two full-arrangement stereo-delayed loops ('menu' and 'race') + victory fanfare/loop.

const NOTE_FREQ = {
  A1: 55.0, C2: 65.41, D2: 73.42, E2: 82.41, F2: 87.31, G2: 98.0, As2: 116.54, B2: 123.47,
  A2: 110.0, C3: 130.81, D3: 146.83, E3: 164.81, F3: 174.61, G3: 196.0, A3: 220.0, B3: 246.94,
  C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, Fs4: 369.99, G4: 392.0, A4: 440.0, B4: 493.88,
  C5: 523.25, D5: 587.33, E5: 659.25, Fs5: 739.99, G5: 783.99, A5: 880.0, B5: 987.77, C6: 1046.5,
};

// Track 1: "APEX HORIZON" — 112 BPM Atmospheric Showroom Synthwave (Am9 -> Fmaj7 -> G6 -> Em7)
const MENU_CHORDS = [
  [NOTE_FREQ.A3, NOTE_FREQ.C4, NOTE_FREQ.E4, NOTE_FREQ.B4],
  [NOTE_FREQ.F3, NOTE_FREQ.A3, NOTE_FREQ.C4, NOTE_FREQ.E4],
  [NOTE_FREQ.G3, NOTE_FREQ.B3, NOTE_FREQ.D4, NOTE_FREQ.E4],
  [NOTE_FREQ.E3, NOTE_FREQ.G3, NOTE_FREQ.B3, NOTE_FREQ.D4],
];
const MENU_BASS = [
  'A1', null, 'A2', null, null, null, 'A1', null, 'A1', null, 'A2', null, 'G2', null, 'E2', null,
  'F2', null, 'F2', null, null, null, 'F2', null, 'F2', null, 'C3', null, 'F2', null, 'C2', null,
  'G2', null, 'G2', null, null, null, 'G2', null, 'G2', null, 'D3', null, 'G2', null, 'B2', null,
  'E2', null, 'E2', null, null, null, 'E2', null, 'E2', null, 'B2', null, 'G2', null, 'E2', null,
];
const MENU_ARP = [
  'E4', 'A4', 'C5', 'B4', 'E4', 'A4', 'E5', 'C5', 'B4', 'A4', 'E4', 'C5', 'A4', 'E4', 'G4', 'A4',
  'C4', 'F4', 'A4', 'E5', 'C4', 'A4', 'C5', 'A4', 'E4', 'A4', 'C5', 'E5', 'C5', 'A4', 'F4', 'E4',
  'D4', 'G4', 'B4', 'E5', 'D4', 'G4', 'D5', 'B4', 'G4', 'B4', 'D5', 'E5', 'D5', 'B4', 'G4', 'E4',
  'B3', 'E4', 'G4', 'D5', 'B3', 'E4', 'B4', 'G4', 'D4', 'G4', 'B4', 'E5', 'B4', 'G4', 'E4', 'D4',
];

// Track 2: "REDLINE VELOCITY" — 136 BPM High-Octane Racing Anthem (Em -> C -> D -> Bm/Em)
const RACE_CHORDS = [
  [NOTE_FREQ.E3, NOTE_FREQ.G3, NOTE_FREQ.B3, NOTE_FREQ.E4],
  [NOTE_FREQ.C3, NOTE_FREQ.E3, NOTE_FREQ.G3, NOTE_FREQ.C4],
  [NOTE_FREQ.D3, NOTE_FREQ.Fs4, NOTE_FREQ.A3, NOTE_FREQ.D4],
  [NOTE_FREQ.B3, NOTE_FREQ.D4, NOTE_FREQ.Fs4, NOTE_FREQ.A4],
];
const RACE_BASS = [
  'E2', 'E2', 'E3', 'E2', 'E2', 'E2', 'E3', 'E2', 'E2', 'E2', 'E3', 'E2', 'G2', 'E2', 'B2', 'D2',
  'C2', 'C2', 'C3', 'C2', 'C2', 'C2', 'C3', 'C2', 'C2', 'C2', 'C3', 'C2', 'G2', 'C2', 'B2', 'G2',
  'D2', 'D2', 'D3', 'D2', 'D2', 'D2', 'D3', 'D2', 'D2', 'D2', 'D3', 'D2', 'A2', 'D2', 'Fs4', 'D2',
  'B2', 'B2', 'B2', 'B2', 'D2', 'D2', 'E2', 'E2', 'G2', 'G2', 'A2', 'A2', 'B2', 'G2', 'E2', 'D2',
];
const RACE_LEAD = [
  'E5', null, 'B4', 'E5', null, 'G5', 'Fs5', 'E5', 'D5', null, 'B4', 'D5', null, 'E5', 'B4', null,
  'C5', null, 'G4', 'C5', null, 'E5', 'D5', 'C5', 'B4', null, 'G4', 'A4', null, 'B4', 'G4', null,
  'A4', null, 'D5', 'Fs5', null, 'A5', 'G5', 'Fs5', 'E5', null, 'D5', 'A4', null, 'Fs5', 'D5', null,
  'B4', 'D5', 'Fs5', null, 'G5', null, 'Fs5', 'E5', 'D5', null, 'B4', 'G4', 'A4', 'B4', 'D5', 'E5',
];
const RACE_ARP_HIGH = [
  'E5', 'B5', 'G5', 'B5', 'E5', 'B5', 'Fs5', 'B5', 'E5', 'B5', 'G5', 'B5', 'E5', 'G5', 'B5', 'E5',
  'C5', 'G5', 'E5', 'G5', 'C5', 'G5', 'D5', 'G5', 'C5', 'G5', 'E5', 'G5', 'C5', 'E5', 'G5', 'C5',
  'D5', 'A5', 'Fs5', 'A5', 'D5', 'A5', 'G5', 'A5', 'D5', 'A5', 'Fs5', 'A5', 'D5', 'Fs5', 'A5', 'D5',
  'B4', 'Fs5', 'D5', 'Fs5', 'B4', 'Fs5', 'E5', 'Fs5', 'D5', 'A5', 'Fs5', 'A5', 'B5', 'A5', 'G5', 'Fs5',
];

// Track 3: "PODIUM GLORY" — 104 BPM Uplifting Victory Chill Loop (Cmaj7 -> G6 -> Am9 -> Fmaj7)
const VICTORY_CHORDS = [
  [NOTE_FREQ.C4, NOTE_FREQ.E4, NOTE_FREQ.G4, NOTE_FREQ.B4],
  [NOTE_FREQ.G3, NOTE_FREQ.B3, NOTE_FREQ.D4, NOTE_FREQ.E4],
  [NOTE_FREQ.A3, NOTE_FREQ.C4, NOTE_FREQ.E4, NOTE_FREQ.B4],
  [NOTE_FREQ.F3, NOTE_FREQ.A3, NOTE_FREQ.C4, NOTE_FREQ.E4],
];

export class MusicEngine {
  constructor() {
    this.ctx = null;
    this.outputNode = null;
    this.musicGain = null;
    this.musicFilter = null;
    this.delayNode = null;
    this.noiseBuffer = null;

    this.enabled = this._loadPref();
    this.mode = 'none'; // 'none' | 'menu' | 'race' | 'victory'
    this.paused = false;
    this.intensity = 0.25; // 0..1 driven by race speed & nitro
    this.nitro = false;

    this.schedulerId = null;
    this.nextNoteTime = 0;
    this.step = 0;
    this.baseVolume = 0.34;
    this.isMobile =
      (navigator.maxTouchPoints || 0) > 0 || Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
  }

  _loadPref() {
    try {
      const v = localStorage.getItem('apex_drive_3d_music_enabled_v1');
      return v === null ? true : v === '1';
    } catch {
      return true;
    }
  }

  _savePref() {
    try {
      localStorage.setItem('apex_drive_3d_music_enabled_v1', this.enabled ? '1' : '0');
    } catch {
      // ignore storage failure
    }
  }

  init(ctx, destination, noiseBuffer) {
    if (this.ctx) return;
    this.ctx = ctx;
    this.noiseBuffer = noiseBuffer;

    this.musicFilter = ctx.createBiquadFilter();
    this.musicFilter.type = 'lowpass';
    this.musicFilter.frequency.value = 18000;
    this.musicFilter.Q.value = 0.7;

    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0;

    // Warm synced echo delay bus for leads, plucks, and pads
    this.delayNode = ctx.createDelay(1.0);
    this.delayNode.delayTime.value = 0.28;
    const delayFilter = ctx.createBiquadFilter();
    delayFilter.type = 'lowpass';
    delayFilter.frequency.value = 2100;
    const delayFeedback = ctx.createGain();
    delayFeedback.gain.value = this.isMobile ? 0.20 : 0.28;
    const delayWet = ctx.createGain();
    delayWet.gain.value = this.isMobile ? 0.20 : 0.30;

    this.delayNode.connect(delayFilter);
    delayFilter.connect(delayFeedback);
    delayFeedback.connect(this.delayNode);
    delayFilter.connect(delayWet);
    delayWet.connect(this.musicFilter);

    this.musicFilter.connect(this.musicGain);
    this.musicGain.connect(destination);

    this._refreshBusState();
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    this._savePref();
    this._refreshBusState();
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (!this.ctx || !this.musicFilter) return;
    const now = this.ctx.currentTime;
    this.musicFilter.frequency.setTargetAtTime(this.paused ? 520 : 18000, now, 0.08);
    this._refreshBusState();
  }

  setMode(mode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.step = 0;
    if (this.ctx) {
      this.nextNoteTime = this.ctx.currentTime + 0.06;
    }
    this._refreshBusState();
  }

  setRaceIntensity(speedNorm = 0, nitro = false) {
    this.intensity = Math.max(0.15, Math.min(1, 0.2 + speedNorm * 0.8));
    this.nitro = Boolean(nitro);
  }

  _refreshBusState() {
    if (!this.ctx || !this.musicGain) return;
    const now = this.ctx.currentTime;
    const shouldPlay = this.enabled && this.mode !== 'none';

    if (shouldPlay && !this.schedulerId) {
      this.nextNoteTime = Math.max(this.nextNoteTime, now + 0.05);
      this.schedulerId = setInterval(() => this._scheduleLoop(), this.isMobile ? 55 : 40);
    } else if (!shouldPlay && this.schedulerId) {
      clearInterval(this.schedulerId);
      this.schedulerId = null;
    }

    let targetVol = 0;
    if (shouldPlay) {
      const modeScale = this.mode === 'menu' ? 0.38 : this.mode === 'victory' ? 0.36 : 0.33;
      targetVol = this.paused ? modeScale * 0.42 : modeScale;
    }
    this.musicGain.gain.setTargetAtTime(targetVol, now, 0.14);
  }

  playVictoryFanfare(isWinner = true) {
    if (!this.ctx || !this.enabled || !this.musicFilter) return;
    const now = this.ctx.currentTime;
    const notes = isWinner
      ? [NOTE_FREQ.C5, NOTE_FREQ.E5, NOTE_FREQ.G5, NOTE_FREQ.B5, NOTE_FREQ.C6]
      : [NOTE_FREQ.A4, NOTE_FREQ.C5, NOTE_FREQ.E5, NOTE_FREQ.G5];

    notes.forEach((freq, i) => {
      const t = now + i * 0.085;
      const isLast = i === notes.length - 1;
      this._triggerLead(freq, t, isLast ? 0.95 : 0.24, isLast ? 0.24 : 0.18, true);
    });
    // Warm stadium bass chord under fanfare
    const rootFreq = isWinner ? NOTE_FREQ.C3 : NOTE_FREQ.A2;
    this._triggerBass(rootFreq * 0.5, now, 1.1, 0.36);
    this._triggerPad(isWinner ? VICTORY_CHORDS[0] : MENU_CHORDS[0], now, 1.6, 0.18);
  }

  _getBpm() {
    if (this.mode === 'race') return 136;
    if (this.mode === 'victory') return 104;
    return 112;
  }

  _scheduleLoop() {
    if (!this.ctx || this.ctx.state !== 'running' || !this.enabled || this.paused || this.mode === 'none') return;
    const now = this.ctx.currentTime;
    // Prevent note bursts / audio crackles after mobile frame hitch or wake from background
    if (this.nextNoteTime < now - 0.16) {
      this.nextNoteTime = now + 0.04;
    }
    const stepDur = 60 / this._getBpm() / 4; // 16th note duration
    const lookAhead = this.isMobile ? 0.16 : 0.13;

    while (this.nextNoteTime < now + lookAhead) {
      this._scheduleStep(this.step, this.nextNoteTime, stepDur);
      this.nextNoteTime += stepDur;
      this.step = (this.step + 1) % 64;
    }
  }

  _scheduleStep(step, t, stepDur) {
    const stepInBar = step % 16;
    const bar = Math.floor(step / 16);

    if (this.mode === 'menu') {
      // Pad chord on beat 1 of every bar
      if (stepInBar === 0) {
        this._triggerPad(MENU_CHORDS[bar], t, stepDur * 15.5, 0.11);
      }
      // Smooth deep bass groove
      const bassKey = MENU_BASS[step];
      if (bassKey && NOTE_FREQ[bassKey]) {
        this._triggerBass(NOTE_FREQ[bassKey], t, stepDur * 1.9, 0.28);
      }
      // Atmospheric synthwave arp plucks
      if (step % 2 === 0 || stepInBar === 11) {
        const arpKey = MENU_ARP[step];
        if (arpKey && NOTE_FREQ[arpKey]) {
          this._triggerPluck(NOTE_FREQ[arpKey], t, stepDur * 1.6, 0.085);
        }
      }
      // Subtle classy groove percussion
      if (stepInBar === 0 || stepInBar === 6 || stepInBar === 10) {
        this._triggerKick(t, 0.24);
      }
      if (stepInBar === 4 || stepInBar === 12) {
        this._triggerSnare(t, 0.10);
      }
      if (step % 2 === 0) {
        this._triggerHat(t, stepInBar % 4 === 2 ? 0.048 : 0.024, false);
      }
      return;
    }

    if (this.mode === 'race') {
      // Punchy 4-on-the-floor kick
      if (stepInBar % 4 === 0) {
        this._triggerKick(t, 0.36);
      }
      // Driving snare on beats 2 & 4 + pre-drop fill on bar 4 end
      if (stepInBar === 4 || stepInBar === 12 || (bar === 3 && (stepInBar === 14 || stepInBar === 15))) {
        this._triggerSnare(t, stepInBar >= 14 ? 0.15 : 0.21);
      }
      // Hi-hats: energetic offbeats + speed-reactive 16ths
      if (step % 2 === 0 || this.intensity > 0.55) {
        const isOpen = stepInBar % 4 === 2;
        const vol = step % 2 === 1 ? 0.03 * this.intensity : isOpen ? 0.075 : 0.036;
        this._triggerHat(t, vol, isOpen);
      }
      // Rolling 16th-note racing bassline
      const bassKey = RACE_BASS[step];
      if (bassKey && NOTE_FREQ[bassKey]) {
        this._triggerBass(NOTE_FREQ[bassKey], t, stepDur * 0.9, 0.31);
      }
      // Chord stabs & pad power
      if (stepInBar === 0 || stepInBar === 6 || stepInBar === 12) {
        const dur = stepInBar === 0 ? stepDur * 5.2 : stepDur * 2.4;
        this._triggerPad(RACE_CHORDS[bar], t, dur, stepInBar === 0 ? 0.11 : 0.075);
      }
      // Soaring hero synth melody
      const leadKey = RACE_LEAD[step];
      if (leadKey && NOTE_FREQ[leadKey]) {
        this._triggerLead(NOTE_FREQ[leadKey], t, stepDur * 2.1, this.nitro ? 0.15 : 0.115, this.nitro);
      }
      // Dynamic Nitro / top-speed sparkling octave arpeggio
      if (this.intensity > 0.48 || this.nitro) {
        const arpKey = RACE_ARP_HIGH[step];
        if (arpKey && NOTE_FREQ[arpKey]) {
          const arpVol = this.nitro ? 0.08 : 0.045 * this.intensity;
          this._triggerPluck(NOTE_FREQ[arpKey], t, stepDur * 0.85, arpVol);
        }
      }
      return;
    }

    if (this.mode === 'victory') {
      if (stepInBar === 0) {
        this._triggerPad(VICTORY_CHORDS[bar], t, stepDur * 15.5, 0.12);
      }
      if (step % 2 === 0) {
        const chord = VICTORY_CHORDS[bar];
        const note = chord[(stepInBar / 2) % chord.length];
        this._triggerPluck(note * 2, t, stepDur * 1.7, 0.07);
      }
      if (stepInBar === 0 || stepInBar === 10) this._triggerKick(t, 0.18);
      if (stepInBar === 4 || stepInBar === 12) this._triggerHat(t, 0.03, true);
    }
  }

  _triggerKick(t, vol = 0.32) {
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(142, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.085);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.21);
    osc.connect(g);
    g.connect(this.musicFilter);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  _triggerSnare(t, vol = 0.18) {
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1150;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      src.connect(hp);
      hp.connect(g);
      g.connect(this.musicFilter);
      src.start(t);
      src.stop(t + 0.15);
    }
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(195, t);
    osc.frequency.exponentialRampToValueAtTime(105, t + 0.07);
    og.gain.setValueAtTime(vol * 0.7, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    osc.connect(og);
    og.connect(this.musicFilter);
    osc.start(t);
    osc.stop(t + 0.1);
  }

  _triggerHat(t, vol = 0.04, open = false) {
    if (!this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6800;
    const g = this.ctx.createGain();
    const dur = open ? 0.12 : 0.036;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.musicFilter);
    src.start(t);
    src.stop(t + dur + 0.01);
  }

  _triggerBass(freq, t, dur, vol = 0.28) {
    const osc = this.ctx.createOscillator();
    const sub = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, t);
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq, t);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(880, t);
    filter.frequency.exponentialRampToValueAtTime(220, t + Math.min(0.16, dur));
    filter.Q.value = 2.0;

    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(filter);
    sub.connect(filter);
    filter.connect(g);
    g.connect(this.musicFilter);
    osc.start(t);
    sub.start(t);
    osc.stop(t + dur + 0.02);
    sub.stop(t + dur + 0.02);
  }

  _triggerPad(chordFreqs, t, dur, vol = 0.10) {
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(920, t);
    const notes = this.isMobile ? chordFreqs.slice(0, 3) : chordFreqs;
    const g = this.ctx.createGain();
    const voiceVol = vol / notes.length;

    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(voiceVol, t + Math.min(0.18, dur * 0.35));
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    filter.connect(g);
    g.connect(this.musicFilter);
    if (this.delayNode && !this.isMobile) g.connect(this.delayNode);

    notes.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = this.isMobile || idx % 2 === 0 ? 'triangle' : 'sawtooth';
      osc.frequency.setValueAtTime(f, t);
      osc.detune.value = idx % 2 === 0 ? -4 : 4;
      osc.connect(filter);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    });
  }

  _triggerPluck(freq, t, dur, vol = 0.08) {
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, t);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2800, t);
    filter.frequency.exponentialRampToValueAtTime(520, t + Math.min(0.18, dur));
    filter.Q.value = 1.6;

    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc.connect(filter);
    filter.connect(g);
    g.connect(this.musicFilter);
    if (this.delayNode) g.connect(this.delayNode);

    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  _triggerLead(freq, t, dur, vol = 0.12, bright = false) {
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();

    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freq, t);
    osc2.detune.value = 7;

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(bright ? 4200 : 2600, t);
    filter.frequency.exponentialRampToValueAtTime(bright ? 1400 : 900, t + dur);
    filter.Q.value = 2.2;

    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.014);
    g.gain.setValueAtTime(vol * 0.82, t + dur * 0.6);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(g);
    g.connect(this.musicFilter);
    if (this.delayNode) g.connect(this.delayNode);

    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + dur + 0.03);
    osc2.stop(t + dur + 0.03);
  }
}
