import type { ISoundEngine, RifleId, ScenarioId, SoundEvent } from '../types';
import { MusicEngine } from './musicEngine';

/**
 * True normalized tanh soft-clipping waveshaper.
 * Maps [-1, 1] -> [-1, 1] with zero attenuation loss while adding rich punchy harmonics.
 */
function createSaturationCurve(drive: number): Float32Array<ArrayBuffer> {
  const samples = 1024;
  const buffer = new ArrayBuffer(samples * 4);
  const curve = new Float32Array(buffer);
  const k = Math.max(0.5, drive);
  const norm = Math.tanh(k);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.tanh(x * k) / norm;
  }
  return curve;
}

export class SoundEngine implements ISoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;

  // Separate hot SFX bus vs auto-ducked music/ambience bed bus
  private sfxBus: GainNode | null = null;
  private bedBus: GainNode | null = null;
  private bedDuckGain: GainNode | null = null;

  // Stereo canyon reverb & normalized tanh drive
  private convolver: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;
  private reverbReturn: GainNode | null = null;
  private driveShaper: WaveShaperNode | null = null;

  private whiteNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;

  // Arena ambience nodes (biome wind + convoy diesel hum)
  private windSource: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windLfo: OscillatorNode | null = null;
  private dieselOsc: OscillatorNode | null = null;
  private dieselSubOsc: OscillatorNode | null = null;
  private dieselGain: GainNode | null = null;
  private windRunning = false;

  private readonly music = new MusicEngine();
  private scenario: ScenarioId = 'canyon_dusk';
  private masterVolume = 0.85;
  private muted = false;
  private breathTimer = 0;
  private wasExhausted = false;
  private lastRpgBeepAt = 0;
  private lastMissileBeepAt = 0;
  private lastEnemyFireAt = 0;
  private lastExplosionAt = 0;
  private lastHitChassisAt = 0;
  private lastHitWeakpointAt = 0;

  public init(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();

        // Crisp master bus limiter/compressor (keeps transients hot without clipping)
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -6;
        this.compressor.knee.value = 12;
        this.compressor.ratio.value = 4.5;
        this.compressor.attack.value = 0.001;
        this.compressor.release.value = 0.12;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;

        // Hot SFX Bus (direct punch into master compressor)
        this.sfxBus = this.ctx.createGain();
        this.sfxBus.gain.value = 1.05;
        this.sfxBus.connect(this.compressor);

        // Music & Arena Ambience Bed Bus (auto-ducks on shots & explosions)
        this.bedBus = this.ctx.createGain();
        this.bedBus.gain.value = 0.34;
        this.bedDuckGain = this.ctx.createGain();
        this.bedDuckGain.gain.value = 1.0;
        this.bedBus.connect(this.bedDuckGain);
        this.bedDuckGain.connect(this.compressor);

        // Stereo Canyon Convolution Reverb Bus (parallel to SFX)
        this.reverbSend = this.ctx.createGain();
        this.reverbSend.gain.value = 0.62;
        this.convolver = this.ctx.createConvolver();
        this.convolver.buffer = this.createReverbImpulse(this.ctx, this.scenario);
        this.reverbReturn = this.ctx.createGain();
        this.reverbReturn.gain.value = 0.48;

        this.reverbSend.connect(this.convolver);
        this.convolver.connect(this.reverbReturn);
        this.reverbReturn.connect(this.compressor);

        // Normalized tanh Waveshaper bus (unity driveOut = 1.0 for full-scale punch!)
        this.driveShaper = this.ctx.createWaveShaper();
        this.driveShaper.curve = createSaturationCurve(3.4);
        this.driveShaper.oversample = '2x';
        const driveOut = this.ctx.createGain();
        driveOut.gain.value = 1.0;
        this.driveShaper.connect(driveOut);
        driveOut.connect(this.sfxBus);
        driveOut.connect(this.reverbSend);

        this.compressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);

        this.whiteNoiseBuffer = this.createNoiseBuffer(this.ctx, 2.0, false);
        this.pinkNoiseBuffer = this.createNoiseBuffer(this.ctx, 3.0, true);

        // Route MusicEngine into bedBus (so it sits cleanly behind SFX & ducks on shots)
        this.music.attach(this.ctx, this.bedBus, this.reverbSend, this.whiteNoiseBuffer);
        this.music.setScenario(this.scenario);
      } catch {
        this.ctx = null;
        return;
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private ensureContext(): AudioContext | null {
    if (!this.ctx) {
      this.init();
    }
    if (!this.ctx || !this.sfxBus) return null;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Briefly ducks the music + ambience bed whenever a sniper shot or explosion fires
   * so combat transients slam through cleanly like a AAA shooter.
   */
  private duckBed(duckTo = 0.45, recoverSec = 0.35): void {
    if (!this.ctx || !this.bedDuckGain) return;
    const now = this.ctx.currentTime;
    const param = this.bedDuckGain.gain;
    param.cancelScheduledValues(now);
    param.setValueAtTime(Math.max(0.2, param.value), now);
    param.linearRampToValueAtTime(duckTo, now + 0.012);
    param.linearRampToValueAtTime(1.0, now + 0.012 + recoverSec);
  }

  private createReverbImpulse(ctx: AudioContext, scenario: ScenarioId): AudioBuffer {
    const duration =
      scenario === 'volcanic_caldera'
        ? 3.1
        : scenario === 'canyon_dusk'
          ? 2.6
          : scenario === 'arctic_ridge'
            ? 2.4
            : 2.1;
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * duration);
    const impulse = ctx.createBuffer(2, length, rate);

    const decayRate = scenario === 'night_corridor' ? 3.0 : 2.25;
    const earlyTaps = [
      { ms: 46, gainL: 0.6, gainR: 0.28 },
      { ms: 94, gainL: 0.25, gainR: 0.56 },
      { ms: 165, gainL: 0.4, gainR: 0.3 },
      { ms: 252, gainL: 0.24, gainR: 0.38 },
    ];

    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      const damp = scenario === 'arctic_ridge' ? 0.38 : scenario === 'volcanic_caldera' ? 0.18 : 0.26;

      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, decayRate);
        const white = Math.random() * 2 - 1;
        lp = lp + damp * (white - lp);
        data[i] = lp * env * 0.68;
      }

      for (const tap of earlyTaps) {
        const idx = Math.floor((tap.ms / 1000) * rate);
        const g = ch === 0 ? tap.gainL : tap.gainR;
        if (idx + 64 < length) {
          for (let k = 0; k < 64; k++) {
            data[idx + k] += (Math.random() * 2 - 1) * g * (1 - k / 64);
          }
        }
      }
    }
    return impulse;
  }

  private createNoiseBuffer(ctx: AudioContext, durationSec: number, pink: boolean): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    if (!pink) {
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      return buffer;
    }

    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.14;
      b6 = white * 0.115926;
    }
    return buffer;
  }

  private createNoiseBurst(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    q: number,
    gainPeak: number,
    usePink = false,
    sendToReverb = false,
    useDrive = false,
    attackSec = 0.0004
  ): void {
    const buf = usePink ? this.pinkNoiseBuffer : this.whiteNoiseBuffer;
    if (!buf || !this.sfxBus) return;

    const src = ctx.createBufferSource();
    src.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(freqStart, startTime);
    if (freqEnd !== freqStart) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
    }

    const atk = Math.min(attackSec, duration * 0.15);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + atk);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);

    if (useDrive && this.driveShaper) {
      gain.connect(this.driveShaper);
    } else {
      gain.connect(this.sfxBus);
      if (sendToReverb && this.reverbSend) {
        gain.connect(this.reverbSend);
      }
    }

    src.start(startTime, Math.random() * 0.6, duration + 0.02);
    src.stop(startTime + duration + 0.03);
  }

  private createTone(
    ctx: AudioContext,
    type: OscillatorType,
    startTime: number,
    duration: number,
    freqStart: number,
    freqEnd: number,
    gainPeak: number,
    sendToReverb = false,
    useDrive = false,
    attackSec = 0.0004
  ): void {
    if (!this.sfxBus) return;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, startTime);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(18, freqEnd), startTime + duration);
    }

    const atk = Math.min(attackSec, duration * 0.2);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + atk);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    if (useDrive && this.driveShaper) {
      gain.connect(this.driveShaper);
    } else {
      gain.connect(this.sfxBus);
      if (sendToReverb && this.reverbSend) {
        gain.connect(this.reverbSend);
      }
    }

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  // ------------------------------------------------------------------
  // SCENARIO, VOLUME & ADAPTIVE MUSIC CONTROLS
  // ------------------------------------------------------------------
  public setScenario(scenario: ScenarioId): void {
    this.scenario = scenario;
    this.music.setScenario(scenario);
    if (this.ctx && this.convolver) {
      this.convolver.buffer = this.createReverbImpulse(this.ctx, scenario);
    }
    this.applyBiomeAmbienceTuning(false);
  }

  public setCombatIntensity(level: number): void {
    this.music.setCombatIntensity(level);
  }

  public playMissionEnd(victory: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.music.playMissionEnd(victory);
  }

  public toggleMusicMute(): boolean {
    return this.music.toggleMute();
  }

  public isMusicMuted(): boolean {
    return this.music.isMuted();
  }

  public setMusicVolume(v: number): void {
    this.music.setMusicVolume(v);
  }

  public setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muted ? 0 : this.masterVolume,
        this.ctx.currentTime,
        0.015
      );
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  // ------------------------------------------------------------------
  // ULTRA-REALISTIC LAYERED GUNSHOTS (0.4ms Attack + tanh Drive + Duck)
  // ------------------------------------------------------------------
  public playRifleFire(rifleId?: RifleId): void {
    this.rifleFire(rifleId);
  }

  public rifleFire(rifleId: RifleId = 'm24_tactical'): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    if (rifleId === 'mk14_dmr') {
      // MK-14 EBR DMR (7.62 NATO): snappy, crisp semi-auto crack + carrier snap
      this.duckBed(0.5, 0.28);
      this.createNoiseBurst(ctx, t, 0.075, 'highshelf', 2400, 1800, 0.7, 0.92, false, true, true, 0.0004);
      this.createNoiseBurst(ctx, t, 0.16, 'bandpass', 2200, 420, 0.9, 0.85, false, true, false, 0.0004);
      this.createTone(ctx, 'sine', t, 0.12, 165, 38, 0.85, false, true, 0.0004);
      this.createTone(ctx, 'triangle', t + 0.032, 0.038, 2500, 1150, 0.28); // bolt carrier snap
      this.scheduleBrassCasingTinkle(ctx, t + 0.36);
      return;
    }

    if (rifleId === 'm82_antimateriel') {
      // M82A1 .50 BMG: thunderous cannon boom + huge chest sub-shockwave + long roaring canyon tail
      this.duckBed(0.35, 0.55);
      this.createNoiseBurst(ctx, t, 0.18, 'highshelf', 1900, 1200, 0.7, 1.15, false, true, true, 0.0003);
      this.createNoiseBurst(ctx, t, 0.52, 'lowpass', 1700, 120, 0.65, 1.05, true, true, true, 0.0004);
      this.createTone(ctx, 'sine', t, 0.42, 125, 22, 1.15, true, true, 0.0004);
      this.createTone(ctx, 'triangle', t, 0.22, 240, 48, 0.68, false, true, 0.0004);
      this.createTone(ctx, 'triangle', t + 0.018, 0.055, 1680, 720, 0.32); // heavy receiver clack
      this.scheduleBrassCasingTinkle(ctx, t + 0.52, 0.8);
      return;
    }

    // M24 Tactical (.338 Lapua): sharp, authoritative supersonic crack + chest punch + canyon slapback
    this.duckBed(0.45, 0.35);
    this.createNoiseBurst(ctx, t, 0.11, 'highshelf', 2600, 1600, 0.75, 1.02, false, true, true, 0.0003);
    this.createNoiseBurst(ctx, t, 0.3, 'lowpass', 2100, 190, 0.7, 0.88, true, true, false, 0.0004);
    this.createTone(ctx, 'sine', t, 0.19, 138, 32, 0.96, false, true, 0.0004);
    this.createTone(ctx, 'triangle', t, 0.08, 300, 76, 0.45);
    this.createTone(ctx, 'triangle', t + 0.014, 0.036, 2200, 940, 0.26); // crisp bolt/receiver snap
    this.scheduleBrassCasingTinkle(ctx, t + 0.42);
  }

  private scheduleBrassCasingTinkle(ctx: AudioContext, startTime: number, pitchScale = 1.0): void {
    const bounces = [
      { delay: 0.0, freq: 5200 * pitchScale, gain: 0.085 },
      { delay: 0.075, freq: 5480 * pitchScale, gain: 0.058 },
      { delay: 0.135, freq: 5120 * pitchScale, gain: 0.036 },
    ];
    for (const b of bounces) {
      this.createTone(ctx, 'sine', startTime + b.delay, 0.048, b.freq, b.freq * 0.98, b.gain);
    }
  }

  // ------------------------------------------------------------------
  // BOLT CYCLE & RELOAD
  // ------------------------------------------------------------------
  public playBoltCycle(rifleId?: RifleId): void {
    this.boltCycle(rifleId);
  }

  public boltCycle(rifleId?: RifleId): void {
    if (rifleId === 'mk14_dmr') return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.createTone(ctx, 'triangle', t + 0.07, 0.045, 2400, 1400, 0.26);
    this.createNoiseBurst(ctx, t + 0.07, 0.05, 'highpass', 3200, 2400, 1.2, 0.24);
    this.createNoiseBurst(ctx, t + 0.18, 0.15, 'bandpass', 2200, 3100, 2.2, 0.3);
    this.createTone(ctx, 'sine', t + 0.28, 0.09, 4650, 4480, 0.14);
    this.createNoiseBurst(ctx, t + 0.42, 0.14, 'bandpass', 2900, 1900, 2.0, 0.3);
    this.createTone(ctx, 'triangle', t + 0.54, 0.055, 1950, 780, 0.32);
    this.createNoiseBurst(ctx, t + 0.54, 0.05, 'bandpass', 1600, 900, 1.5, 0.32);
  }

  public playReload(): void {
    this.reload();
  }

  public reload(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.createTone(ctx, 'square', t + 0.10, 0.035, 1800, 950, 0.18);
    this.createNoiseBurst(ctx, t + 0.24, 0.18, 'bandpass', 1400, 850, 1.8, 0.26);
    this.createNoiseBurst(ctx, t + 0.86, 0.14, 'bandpass', 1100, 1750, 1.8, 0.28);
    this.createTone(ctx, 'sine', t + 1.02, 0.09, 260, 90, 0.44);
    this.createTone(ctx, 'triangle', t + 1.02, 0.045, 2200, 1300, 0.3);
    this.createNoiseBurst(ctx, t + 1.35, 0.14, 'bandpass', 2400, 3200, 2.2, 0.32);
    this.createNoiseBurst(ctx, t + 1.52, 0.12, 'bandpass', 2800, 1600, 2.0, 0.34);
    this.createTone(ctx, 'triangle', t + 1.62, 0.06, 1850, 760, 0.36);
  }

  // ------------------------------------------------------------------
  // UNMISTAKABLE CAR HIT & WEAK-POINT IMPACT SFX
  // ------------------------------------------------------------------
  public playHitChassis(): void {
    this.hitChassis();
  }

  public hitChassis(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;
    if (t - this.lastHitChassisAt < 0.035) return;
    this.lastHitChassisAt = t;

    // Loud, crunchy supersonic steel THWACK-CLANG (cuts clearly over rifle tail!)
    this.createTone(ctx, 'sine', t, 0.15, 240, 58, 0.85, false, true, 0.0004);
    this.createTone(ctx, 'triangle', t, 0.12, 620, 210, 0.56);
    this.createTone(ctx, 'sine', t + 0.006, 0.2, 1180, 720, 0.34, true);
    this.createNoiseBurst(ctx, t, 0.13, 'bandpass', 1450, 420, 1.4, 0.82, false, false, true, 0.0004);
  }

  public playHitWeakpoint(): void {
    this.hitWeakpoint();
  }

  public hitWeakpoint(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;
    if (t - this.lastHitWeakpointAt < 0.035) return;
    this.lastHitWeakpointAt = t;

    // Razor-sharp armor-piercing CRACK-PING + heavy metallic crunch
    this.createTone(ctx, 'sine', t, 0.13, 210, 54, 0.72, false, true, 0.0004);
    this.createNoiseBurst(ctx, t, 0.15, 'bandpass', 3800, 1500, 1.0, 0.88, false, true, true, 0.0003);
    this.createTone(ctx, 'sine', t, 0.3, 2180, 2110, 0.65, true);
    this.createTone(ctx, 'triangle', t + 0.005, 0.24, 3260, 3100, 0.45);
    this.createTone(ctx, 'sine', t + 0.01, 0.2, 4360, 4220, 0.26);
  }

  public playTireBlowout(): void {
    this.tireBlowout();
  }

  public tireBlowout(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    // Sharp pressurized rubber BANG-HISS + brief asphalt tire screech
    this.createTone(ctx, 'sine', t, 0.13, 280, 44, 0.82, false, true, 0.0004);
    this.createNoiseBurst(ctx, t, 0.08, 'bandpass', 1400, 420, 0.9, 0.76, false, false, true, 0.0004);
    this.createNoiseBurst(ctx, t + 0.025, 0.52, 'highpass', 2700, 1300, 0.85, 0.48);
    // Brief asphalt screech after blowout
    this.createTone(ctx, 'sawtooth', t + 0.06, 0.34, 1520, 1180, 0.14);
  }

  // ------------------------------------------------------------------
  // MASSIVE CINEMATIC EXPLOSIONS (Sub Shockwave + Drive Roar + Sheet-Metal Crunch)
  // ------------------------------------------------------------------
  public playExplosion(distance = 120): void {
    const intensity = Math.max(0.32, Math.min(1.0, 1 - (distance - 40) / 400));
    this.explosion(intensity);
  }

  public explosion(intensity = 0.85): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const scale =
      intensity > 1.5
        ? Math.max(0.32, Math.min(1.0, 1 - (intensity - 40) / 400))
        : Math.max(0.28, Math.min(1.0, intensity));

    const t = ctx.currentTime;
    const elapsed = t - this.lastExplosionAt;
    // Prevent Web Audio node storms on rapid chain-detonations
    if (elapsed < 0.065) return;
    this.lastExplosionAt = t;

    if (elapsed < 0.14) {
      // Lightweight secondary chain thump (2 nodes instead of 14)
      this.createTone(ctx, 'sine', t, 0.52, 86, 22, 0.72 * scale, false, false, 0.001);
      this.createNoiseBurst(ctx, t, 0.34, 'lowpass', 720, 140, 0.8, 0.55 * scale, true, false, false, 0.002);
      return;
    }

    this.duckBed(0.38, 0.55);

    // 1. Deep 0.6s+ sub-bass shockwave (90Hz -> 20Hz)
    this.createTone(ctx, 'sine', t, 1.35, 94, 20, 1.15 * scale, true, true, 0.0005);
    this.createTone(ctx, 'triangle', t, 0.6, 145, 26, 0.7 * scale, false, true, 0.0005);

    // 2. Hard-driven blast roar + metallic sheet-metal tear/crunch
    this.createNoiseBurst(ctx, t, 0.32, 'bandpass', 2100, 380, 0.7, 1.12 * scale, false, true, true, 0.0004);
    this.createNoiseBurst(ctx, t + 0.025, 1.65, 'lowpass', 960, 105, 0.72, 0.96 * scale, true, true, false, 0.002);
    this.createNoiseBurst(ctx, t + 0.015, 0.22, 'bandpass', 3200, 950, 1.8, 0.52 * scale, false, true, true, 0.001);

    // 3. Scattered metallic debris clatter
    const shrapnelHits = [
      { delay: 0.08, freq: 2520, dur: 0.075, gain: 0.3 },
      { delay: 0.17, freq: 1720, dur: 0.085, gain: 0.26 },
      { delay: 0.28, freq: 3200, dur: 0.065, gain: 0.22 },
      { delay: 0.42, freq: 1420, dur: 0.095, gain: 0.2 },
    ];
    for (const hit of shrapnelHits) {
      this.createTone(ctx, 'triangle', t + hit.delay, hit.dur, hit.freq, hit.freq * 0.76, hit.gain * scale, true);
      this.createNoiseBurst(ctx, t + hit.delay, 0.065, 'bandpass', hit.freq, hit.freq * 0.6, 2.0, hit.gain * 0.9 * scale);
    }
  }

  // ------------------------------------------------------------------
  // TACTICAL FOLEY & BATTLEFIELD EFFECTS
  // ------------------------------------------------------------------
  public playScopeToggle(entering: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.createNoiseBurst(
      ctx,
      t,
      0.075,
      'bandpass',
      entering ? 1400 : 2400,
      entering ? 2800 : 1200,
      2.4,
      0.22
    );
    this.createTone(
      ctx,
      'triangle',
      t + 0.022,
      0.036,
      entering ? 1680 : 1220,
      entering ? 2150 : 880,
      0.2
    );
  }

  public playZoomClick(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.createTone(ctx, 'triangle', t, 0.025, 2950, 1450, 0.22);
    this.createNoiseBurst(ctx, t, 0.022, 'highpass', 3600, 2800, 2.0, 0.18);
  }

  public playTimeDilation(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.duckBed(0.32, 0.45);

    this.createTone(ctx, 'sine', t, 0.48, 150, 24, 0.88, true, true, 0.002);
    this.createNoiseBurst(ctx, t, 0.44, 'lowpass', 950, 90, 1.2, 0.42, true, true);
  }

  public playBulletRicochet(distance = 160): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const scale = Math.max(0.24, Math.min(0.9, 1 - (distance - 40) / 440));
    const t = ctx.currentTime;

    const startFreq = 3000 + Math.random() * 900;
    this.createTone(ctx, 'sine', t, 0.25, startFreq, 840, 0.34 * scale, true);
    this.createNoiseBurst(ctx, t, 0.075, 'bandpass', 2700, 1200, 2.0, 0.3 * scale);
  }

  public playEnemyFire(distance = 180): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastEnemyFireAt < 0.18) return;
    this.lastEnemyFireAt = now;

    const scale = Math.max(0.2, Math.min(0.82, 1 - (distance - 40) / 460));
    for (let i = 0; i < 3; i++) {
      const st = now + i * 0.085;
      this.createNoiseBurst(ctx, st, 0.06, 'bandpass', 1550, 520, 1.2, 0.44 * scale, false, true);
      this.createTone(ctx, 'sine', st, 0.055, 160, 52, 0.34 * scale);
    }
  }

  public playRpgLaunch(distance = 220): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const scale = Math.max(0.28, Math.min(0.95, 1 - (distance - 50) / 480));
    const t = ctx.currentTime;

    this.createTone(ctx, 'sine', t, 0.16, 195, 50, 0.65 * scale, true, true);
    this.createNoiseBurst(ctx, t + 0.02, 0.78, 'bandpass', 1750, 460, 0.9, 0.62 * scale, true, true);
  }

  // ------------------------------------------------------------------
  // RPG LOCK WARNING & THERMAL PULSE
  // ------------------------------------------------------------------
  public playRpgLockWarning(urgency = 0.8): void {
    this.rpgLockWarning(urgency);
  }

  public rpgLockWarning(urgency = 0.8): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastRpgBeepAt < 0.42) return;
    this.lastRpgBeepAt = now;

    const u = Math.max(0, Math.min(1, urgency));
    const baseFreq = 1280 + u * 260;
    this.createTone(ctx, 'square', now, 0.075, baseFreq, baseFreq, 0.18);
    this.createTone(ctx, 'square', now + 0.11, 0.085, baseFreq * 1.18, baseFreq * 1.18, 0.2);
  }

  public playMissileLockWarning(urgency = 0.9): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastMissileBeepAt < 0.36) return;
    this.lastMissileBeepAt = now;

    const u = Math.max(0, Math.min(1, urgency));
    const f1 = 1520 + u * 320;
    const f2 = f1 * 1.28;
    // Urgent high-priority triple warble alert for incoming ATGM missile
    this.createTone(ctx, 'sawtooth', now, 0.065, f1, f2, 0.2);
    this.createTone(ctx, 'sawtooth', now + 0.085, 0.065, f2, f1, 0.22);
    this.createTone(ctx, 'sawtooth', now + 0.17, 0.08, f1, f2 * 1.08, 0.24);
  }

  public playThermalPulse(): void {
    this.thermalPulse();
  }

  public thermalPulse(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.createTone(ctx, 'sine', t, 0.48, 220, 960, 0.3, true);
    this.createTone(ctx, 'triangle', t + 0.04, 0.42, 440, 1480, 0.18);
    this.createTone(ctx, 'sine', t + 0.18, 0.55, 1620, 1580, 0.22, true);
    this.createNoiseBurst(ctx, t, 0.35, 'bandpass', 800, 3200, 3.0, 0.16);
  }

  // ------------------------------------------------------------------
  // BREATH-HOLD HEARTBEAT & EXHAUSTED WHEEZE
  // ------------------------------------------------------------------
  public breathHeartbeat(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.createTone(ctx, 'sine', t, 0.11, 74, 42, 0.32);
    this.createTone(ctx, 'sine', t + 0.16, 0.09, 64, 38, 0.22);
  }

  public breathWheeze(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    this.createNoiseBurst(ctx, t, 0.36, 'bandpass', 1150, 620, 2.4, 0.26, true);
  }

  public updateBreathAudio(holding: boolean, exhausted: boolean, dt: number): void {
    if (exhausted && !this.wasExhausted) {
      this.breathWheeze();
    }
    this.wasExhausted = exhausted;

    if (holding && !exhausted) {
      this.breathTimer -= dt;
      if (this.breathTimer <= 0) {
        this.breathHeartbeat();
        this.breathTimer = 0.82;
      }
    } else {
      this.breathTimer = 0.15;
    }
  }

  // ------------------------------------------------------------------
  // BIOME ARENA AMBIENCE + CONVOY DIESEL HUM (Routed into bedBus)
  // ------------------------------------------------------------------
  public startAmbience(): void {
    this.windStart();
  }

  public windStart(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.pinkNoiseBuffer || !this.bedBus) return;

    this.music.start();

    if (this.windRunning) return;

    // 1. Biome Wind Layer -> bedBus
    const src = ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 340;
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.value = 0.16;

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.14;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 110;
    lfo.connect(lfoDepth);
    lfoDepth.connect(filter.frequency);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.bedBus);

    src.start();
    lfo.start();

    // 2. Distant Armored Convoy Diesel Engine Hum -> bedBus
    const dieselOsc = ctx.createOscillator();
    dieselOsc.type = 'sawtooth';
    dieselOsc.frequency.value = 54;
    const dieselSubOsc = ctx.createOscillator();
    dieselSubOsc.type = 'triangle';
    dieselSubOsc.frequency.value = 27;

    const dieselFilter = ctx.createBiquadFilter();
    dieselFilter.type = 'lowpass';
    dieselFilter.frequency.value = 115;

    const dieselGain = ctx.createGain();
    dieselGain.gain.value = 0.08;

    dieselOsc.connect(dieselFilter);
    dieselSubOsc.connect(dieselFilter);
    dieselFilter.connect(dieselGain);
    dieselGain.connect(this.bedBus);

    dieselOsc.start();
    dieselSubOsc.start();

    this.windSource = src;
    this.windFilter = filter;
    this.windGain = gain;
    this.windLfo = lfo;
    this.dieselOsc = dieselOsc;
    this.dieselSubOsc = dieselSubOsc;
    this.dieselGain = dieselGain;
    this.windRunning = true;

    this.applyBiomeAmbienceTuning(false);
  }

  private applyBiomeAmbienceTuning(scoped: boolean, intensity = 0.5): void {
    if (!this.ctx || !this.windGain || !this.windFilter) return;
    const now = this.ctx.currentTime;
    const clamped = Math.max(0, Math.min(1, intensity));

    let baseFreq = 340;
    let baseQ = 1.4;
    let baseGain = 0.13 + clamped * 0.11;

    if (this.scenario === 'arctic_ridge') {
      baseFreq = 560;
      baseQ = 2.1;
      baseGain = 0.16 + clamped * 0.12;
    } else if (this.scenario === 'night_corridor') {
      baseFreq = 260;
      baseQ = 1.8;
      baseGain = 0.11 + clamped * 0.08;
    } else if (this.scenario === 'volcanic_caldera') {
      baseFreq = 180;
      baseQ = 0.9;
      baseGain = 0.18 + clamped * 0.13;
    }

    const targetGain = baseGain * (scoped ? 0.6 : 1.0);
    const targetFreq = scoped ? baseFreq * 0.7 : baseFreq + clamped * 90;

    this.windGain.gain.setTargetAtTime(targetGain, now, 0.14);
    this.windFilter.frequency.setTargetAtTime(targetFreq, now, 0.14);
    this.windFilter.Q.setTargetAtTime(baseQ, now, 0.14);

    if (this.dieselGain) {
      this.dieselGain.gain.setTargetAtTime(scoped ? 0.045 : 0.085, now, 0.15);
    }
  }

  public windUpdate(intensity: number, scoped: boolean): void {
    this.applyBiomeAmbienceTuning(scoped, intensity);
  }

  public playEvent(event: SoundEvent): void {
    switch (event.type) {
      case 'rifleFire':
        this.rifleFire();
        break;
      case 'boltCycle':
        this.boltCycle();
        break;
      case 'reload':
        this.reload();
        break;
      case 'hitChassis':
        this.hitChassis();
        break;
      case 'hitWeakpoint':
        this.hitWeakpoint();
        break;
      case 'explosion':
        this.explosion(event.intensity);
        break;
      case 'tireBlowout':
        this.tireBlowout();
        break;
      case 'rpgLockWarning':
        this.rpgLockWarning(event.urgency);
        break;
      case 'thermalPulse':
        this.thermalPulse();
        break;
      case 'breathHeartbeat':
        this.breathHeartbeat();
        break;
      case 'breathWheeze':
        this.breathWheeze();
        break;
    }
  }

  public stopAll(): void {
    this.music.stop();
    if (this.windRunning) {
      try {
        this.windSource?.stop();
        this.windLfo?.stop();
        this.dieselOsc?.stop();
        this.dieselSubOsc?.stop();
      } catch {
        // ignore if already stopped
      }
      this.windSource?.disconnect();
      this.windFilter?.disconnect();
      this.windGain?.disconnect();
      this.windLfo?.disconnect();
      this.dieselOsc?.disconnect();
      this.dieselSubOsc?.disconnect();
      this.dieselGain?.disconnect();
      this.windSource = null;
      this.windFilter = null;
      this.windGain = null;
      this.windLfo = null;
      this.dieselOsc = null;
      this.dieselSubOsc = null;
      this.dieselGain = null;
      this.windRunning = false;
    }
    this.breathTimer = 0;
    this.wasExhausted = false;
  }
}
