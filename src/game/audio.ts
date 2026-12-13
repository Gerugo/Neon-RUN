// ============================================================================
// NEON RUN SURVIVOR — ADAPTIVE WEB AUDIO SYNTHWAVE & LAYERED SFX ENGINE
// ============================================================================

export type SfxKind =
  | 'shoot'
  | 'hit'
  | 'graze'
  | 'kill'
  | 'gate'
  | 'dash'
  | 'boost'
  | 'overdrive'
  | 'hurt'
  | 'boss'
  | 'victory'
  | 'laser'
  | 'missile'
  | 'arc'
  | 'emp'
  | 'reflect'
  | 'crit'
  | 'squad'
  | 'rank_s';

export interface AudioVolumes {
  musicVolume: number;
  sfxVolume: number;
}

export interface MusicStateSnapshot {
  playing: boolean;
  sectorIndex: number;
  comboCount: number;
  bossActive: boolean;
  bossPhase: number;
  overdriveActive: boolean;
}

export interface AudioEngine {
  ensureAudio(): AudioContext | null;
  suspendAudio(): void;
  resumeAudio(): void;
  setMuted(muted: boolean): void;
  setVolumes(vols: Partial<AudioVolumes>): void;
  getVolumes(): AudioVolumes;
  setMusicState(next: Partial<MusicStateSnapshot>): void;
  playSfx(kind: SfxKind): void;
  startMusic(): void;
  stopMusic(): void;
  triggerHaptic(pattern: number | number[]): void;
}

const SECTOR_SCALES: ReadonlyArray<{ bass: number[]; arp: number[]; lead: number[] }> = [
  // S1 Helios (A minor synthwave)
  {
    bass: [110, 110, 146.83, 130.81, 98, 98, 130.81, 146.83],
    arp: [440, 523.25, 659.25, 523.25, 392, 493.88, 587.33, 659.25],
    lead: [880, 783.99, 659.25, 783.99, 880, 1046.5, 987.77, 783.99],
  },
  // S2 Valkyrie (F# minor emerald drift)
  {
    bass: [92.5, 92.5, 123.47, 110, 82.41, 82.41, 110, 123.47],
    arp: [369.99, 440, 554.37, 440, 329.63, 415.3, 493.88, 554.37],
    lead: [739.99, 659.25, 554.37, 659.25, 739.99, 880, 830.61, 659.25],
  },
  // S3 Foundry (D minor industrial pulse)
  {
    bass: [73.42, 73.42, 98, 87.31, 65.41, 65.41, 87.31, 98],
    arp: [293.66, 349.23, 440, 349.23, 261.63, 329.63, 392, 440],
    lead: [587.33, 523.25, 440, 523.25, 587.33, 698.46, 659.25, 523.25],
  },
  // S4 Aether (C# minor stratospheric overdrive)
  {
    bass: [69.3, 69.3, 92.5, 82.41, 61.74, 61.74, 82.41, 92.5],
    arp: [277.18, 329.63, 415.3, 329.63, 246.94, 311.13, 369.99, 415.3],
    lead: [554.37, 493.88, 415.3, 493.88, 554.37, 659.25, 622.25, 493.88],
  },
  // S5 Zenith (G minor sovereign)
  {
    bass: [98, 98, 130.81, 116.54, 87.31, 87.31, 116.54, 130.81],
    arp: [392, 466.16, 587.33, 466.16, 349.23, 440, 523.25, 587.33],
    lead: [783.99, 698.46, 587.33, 698.46, 783.99, 932.33, 880, 698.46],
  },
];

export function createAudioEngine(initial?: { muted?: boolean; volumes?: Partial<AudioVolumes> }): AudioEngine {
  let audioCtx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let musicGain: GainNode | null = null;
  let sfxGain: GainNode | null = null;
  let audioNoiseBuf: AudioBuffer | null = null;
  let musicTimer: ReturnType<typeof setInterval> | null = null;
  let musicStep = 0;

  let muted = Boolean(initial && initial.muted);
  let volumes: AudioVolumes = {
    musicVolume: clamp01(initial?.volumes?.musicVolume ?? 0.75),
    sfxVolume: clamp01(initial?.volumes?.sfxVolume ?? 0.85),
  };

  let musicState: MusicStateSnapshot = {
    playing: false,
    sectorIndex: 1,
    comboCount: 0,
    bossActive: false,
    bossPhase: 1,
    overdriveActive: false,
  };

  function clamp01(v: number): number {
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.75;
  }

  function syncBusGains() {
    if (!audioCtx || !musicGain || !sfxGain) return;
    const now = audioCtx.currentTime;
    musicGain.gain.setTargetAtTime(muted ? 0 : volumes.musicVolume * 0.85, now, 0.02);
    sfxGain.gain.setTargetAtTime(muted ? 0 : volumes.sfxVolume, now, 0.02);
  }

  function ensureAudio(): AudioContext | null {
    if (muted) return null;
    try {
      if (!audioCtx) {
        const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
        const AC = w.AudioContext || w.webkitAudioContext;
        if (!AC) return null;
        audioCtx = new AC();

        const comp = audioCtx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.knee.value = 12;
        comp.ratio.value = 4;
        comp.attack.value = 0.003;
        comp.release.value = 0.12;

        masterGain = audioCtx.createGain();
        masterGain.gain.value = 0.84;

        musicGain = audioCtx.createGain();
        sfxGain = audioCtx.createGain();
        musicGain.connect(masterGain);
        sfxGain.connect(masterGain);
        masterGain.connect(comp);
        comp.connect(audioCtx.destination);
        syncBusGains();

        const bufLen = Math.floor(audioCtx.sampleRate * 0.5);
        audioNoiseBuf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
        const data = audioNoiseBuf.getChannelData(0);
        for (let i = 0; i < bufLen; i++) {
          data[i] = Math.random() * 2 - 1;
        }
      }
      if (audioCtx.state === 'suspended' && typeof document !== 'undefined' && !document.hidden) {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    } catch {
      return null;
    }
  }

  function suspendAudio() {
    if (audioCtx && audioCtx.state === 'running') {
      audioCtx.suspend().catch(() => {});
    }
  }

  function resumeAudio() {
    if (!muted && audioCtx && audioCtx.state === 'suspended' && (typeof document === 'undefined' || !document.hidden)) {
      audioCtx.resume().catch(() => {});
      syncBusGains();
    }
  }

  function setMuted(nextMuted: boolean) {
    muted = Boolean(nextMuted);
    syncBusGains();
    if (muted) {
      stopMusic();
      suspendAudio();
    } else {
      resumeAudio();
      if (musicState.playing) startMusic();
    }
  }

  function setVolumes(next: Partial<AudioVolumes>) {
    if (typeof next.musicVolume === 'number') volumes.musicVolume = clamp01(next.musicVolume);
    if (typeof next.sfxVolume === 'number') volumes.sfxVolume = clamp01(next.sfxVolume);
    syncBusGains();
  }

  function getVolumes(): AudioVolumes {
    return { ...volumes };
  }

  function setMusicState(next: Partial<MusicStateSnapshot>) {
    musicState = { ...musicState, ...next };
  }

  function playToneOn(
    bus: 'music' | 'sfx',
    freq: number,
    freqEnd: number | null,
    dur: number,
    type: OscillatorType,
    vol: number
  ) {
    try {
      const ac = ensureAudio();
      const targetBus = bus === 'music' ? musicGain : sfxGain;
      if (!ac || ac.state !== 'running' || !targetBus) return;
      if (bus === 'music' && volumes.musicVolume <= 0.005) return;
      if (bus === 'sfx' && volumes.sfxVolume <= 0.005) return;

      const now = ac.currentTime;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(24, freq), now);
      if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(24, freqEnd), now + dur);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(gain);
      gain.connect(targetBus);
      osc.start(now);
      osc.stop(now + dur + 0.015);
    } catch {}
  }

  function playNoiseOn(
    bus: 'music' | 'sfx',
    dur: number,
    filterType: BiquadFilterType,
    cutoff: number,
    q: number,
    vol: number
  ) {
    try {
      const ac = ensureAudio();
      const targetBus = bus === 'music' ? musicGain : sfxGain;
      if (!ac || ac.state !== 'running' || !targetBus || !audioNoiseBuf) return;
      if (bus === 'music' && volumes.musicVolume <= 0.005) return;
      if (bus === 'sfx' && volumes.sfxVolume <= 0.005) return;

      const now = ac.currentTime;
      const src = ac.createBufferSource();
      src.buffer = audioNoiseBuf;
      const flt = ac.createBiquadFilter();
      flt.type = filterType;
      flt.frequency.setValueAtTime(cutoff, now);
      flt.Q.setValueAtTime(q, now);
      const gain = ac.createGain();
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(flt);
      flt.connect(gain);
      gain.connect(targetBus);
      src.start(now);
      src.stop(now + dur + 0.02);
    } catch {}
  }

  function playSfx(kind: SfxKind) {
    if (muted || volumes.sfxVolume <= 0.005) return;
    const pitch = 0.94 + Math.random() * 0.12;
    switch (kind) {
      case 'shoot':
        playToneOn('sfx', 680 * pitch, 240 * pitch, 0.052, 'triangle', 0.032);
        break;
      case 'laser':
        playToneOn('sfx', 1120 * pitch, 420 * pitch, 0.075, 'sawtooth', 0.028);
        playToneOn('sfx', 1760 * pitch, 960 * pitch, 0.055, 'sine', 0.022);
        break;
      case 'missile':
        playToneOn('sfx', 320 * pitch, 920 * pitch, 0.12, 'triangle', 0.042);
        playNoiseOn('sfx', 0.1, 'bandpass', 1700, 1.4, 0.032);
        break;
      case 'arc':
        playToneOn('sfx', 1440 * pitch, 620 * pitch, 0.07, 'square', 0.026);
        playNoiseOn('sfx', 0.06, 'highpass', 3200, 2.0, 0.028);
        break;
      case 'emp':
        playToneOn('sfx', 480, 72, 0.24, 'sine', 0.095);
        playToneOn('sfx', 1320, 280, 0.2, 'triangle', 0.055);
        playNoiseOn('sfx', 0.18, 'bandpass', 2400, 1.8, 0.052);
        break;
      case 'reflect':
        playToneOn('sfx', 620 * pitch, 1480 * pitch, 0.11, 'sine', 0.06);
        playToneOn('sfx', 930 * pitch, 1860 * pitch, 0.09, 'triangle', 0.04);
        break;
      case 'crit':
        playToneOn('sfx', 960 * pitch, 1620 * pitch, 0.085, 'triangle', 0.048);
        break;
      case 'hit':
        playToneOn('sfx', 210 * pitch, 88, 0.055, 'square', 0.036);
        break;
      case 'graze':
        playToneOn('sfx', 1180 * pitch, 1680 * pitch, 0.068, 'sine', 0.042);
        break;
      case 'kill':
        playToneOn('sfx', 135 * pitch, 38, 0.15, 'sine', 0.085);
        playToneOn('sfx', 290 * pitch, 60, 0.13, 'sawtooth', 0.055);
        playNoiseOn('sfx', 0.14, 'lowpass', 950, 0.8, 0.06);
        break;
      case 'squad':
        [523.25, 659.25, 783.99, 1046.5].forEach((n, idx) => {
          setTimeout(() => playToneOn('sfx', n, n * 1.02, 0.14, 'triangle', 0.058), idx * 55);
        });
        break;
      case 'gate':
        playToneOn('sfx', 523.25, 783.99, 0.13, 'triangle', 0.08);
        setTimeout(() => playToneOn('sfx', 783.99, 1046.5, 0.15, 'sine', 0.065), 55);
        setTimeout(() => playToneOn('sfx', 1046.5, 1318.5, 0.14, 'triangle', 0.045), 110);
        break;
      case 'dash':
        playToneOn('sfx', 240, 740, 0.15, 'sawtooth', 0.058);
        playNoiseOn('sfx', 0.16, 'bandpass', 1800, 1.5, 0.052);
        break;
      case 'boost':
        playToneOn('sfx', 320, 980, 0.24, 'triangle', 0.075);
        playNoiseOn('sfx', 0.22, 'bandpass', 2200, 1.2, 0.048);
        break;
      case 'overdrive':
        playToneOn('sfx', 120, 38, 0.34, 'sine', 0.11);
        playToneOn('sfx', 160, 880, 0.32, 'sawtooth', 0.09);
        playNoiseOn('sfx', 0.28, 'lowpass', 1600, 0.9, 0.075);
        setTimeout(() => playToneOn('sfx', 440, 880, 0.28, 'triangle', 0.075), 80);
        break;
      case 'hurt':
        playToneOn('sfx', 145, 42, 0.22, 'sawtooth', 0.1);
        playNoiseOn('sfx', 0.18, 'lowpass', 620, 1.1, 0.08);
        break;
      case 'boss':
        playToneOn('sfx', 110, 82, 0.44, 'sawtooth', 0.085);
        playToneOn('sfx', 165, 123, 0.44, 'triangle', 0.06);
        break;
      case 'victory':
        [523.25, 659.25, 783.99, 1046.5, 1174.66].forEach((n, idx) => {
          setTimeout(() => playToneOn('sfx', n, n * 1.015, 0.22, 'triangle', 0.075), idx * 85);
        });
        break;
      case 'rank_s':
        [659.25, 783.99, 987.77, 1318.51, 1567.98].forEach((n, idx) => {
          setTimeout(() => playToneOn('sfx', n, n * 1.01, 0.24, 'sine', 0.068), idx * 65);
        });
        break;
    }
  }

  function startMusic() {
    musicState.playing = true;
    if (muted || musicTimer) return;
    musicTimer = setInterval(() => {
      if (muted || !musicState.playing || (typeof document !== 'undefined' && document.hidden)) return;
      const ac = ensureAudio();
      if (!ac || ac.state !== 'running') return;
      if (volumes.musicVolume <= 0.005) return;

      const scaleIdx = Math.max(0, Math.min(SECTOR_SCALES.length - 1, (musicState.sectorIndex || 1) - 1));
      const scale = SECTOR_SCALES[scaleIdx];
      const step = musicStep % 16;

      // Layer 1: Kick, Hi-hat, and driving Synthwave Bass
      if (step % 4 === 0) playToneOn('music', 125, 42, 0.09, 'sine', 0.082);
      if (step % 8 === 4) playNoiseOn('music', 0.08, 'highpass', 1800, 1.1, 0.028);
      else if (step % 2 === 1) playNoiseOn('music', 0.032, 'highpass', 5400, 1.8, 0.015);

      const bHz = scale.bass[Math.floor(step / 2) % scale.bass.length] * (musicState.bossActive ? 1.122 : 1.0);
      playToneOn('music', bHz, bHz * 0.96, 0.11, 'sawtooth', 0.026);

      // Layer 2: Combo / Boss / Overdrive Melodic Arpeggio
      const layer2Active = musicState.comboCount >= 4 || musicState.bossActive || musicState.overdriveActive;
      if (layer2Active && step % 2 === 0) {
        const aHz = scale.arp[(step / 2) % scale.arp.length];
        playToneOn('music', aHz, aHz, 0.085, 'triangle', 0.024);
      }

      // Layer 3: Phase 2 Boss / Overdrive High Lead Motif
      const layer3Active = (musicState.bossActive && musicState.bossPhase >= 2) || musicState.overdriveActive;
      if (layer3Active && (step % 4 === 0 || step === 14)) {
        const lHz = scale.lead[Math.floor(step / 2) % scale.lead.length];
        playToneOn('music', lHz, lHz * 0.995, 0.11, 'sine', 0.02);
      }

      musicStep++;
    }, 125);
  }

  function stopMusic() {
    musicState.playing = false;
    if (musicTimer) {
      clearInterval(musicTimer);
      musicTimer = null;
    }
  }

  function triggerHaptic(pattern: number | number[]) {
    if (muted) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch {}
  }

  return {
    ensureAudio,
    suspendAudio,
    resumeAudio,
    setMuted,
    setVolumes,
    getVolumes,
    setMusicState,
    playSfx,
    startMusic,
    stopMusic,
    triggerHaptic,
  };
}
