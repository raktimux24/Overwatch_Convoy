import type { ScenarioId } from '../types';

interface BiomeTheme {
  bpm: number;
  bassNotes: number[];      // MIDI notes (8 steps, 1 bar of 8th notes or 2 bars)
  ostinatoNotes: number[];  // MIDI notes (16 steps, 16th-note pulse)
  padChord: number[];       // MIDI notes for sustained atmospheric drone
  drumPattern: number[];    // 16-step pattern: 0=rest, 1=soft tom/rim, 2=deep taiko/kick, 3=accent industrial
  padWaveform: OscillatorType;
  bassCutoffBase: number;
  ostinatoCutoffBase: number;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const BIOME_THEMES: Record<ScenarioId, BiomeTheme> = {
  // Sicario-style D-minor desert tension
  canyon_dusk: {
    bpm: 104,
    bassNotes: [38, 38, 38, 38, 33, 33, 34, 33], // D2, A1, Bb1, A1
    ostinatoNotes: [50, 53, 57, 53, 50, 57, 58, 57, 50, 53, 57, 60, 58, 57, 55, 53],
    padChord: [38, 45, 50, 53], // D minor dark drone
    drumPattern: [2, 0, 0, 1, 0, 0, 2, 0, 1, 0, 2, 0, 3, 0, 1, 0],
    padWaveform: 'sawtooth',
    bassCutoffBase: 260,
    ostinatoCutoffBase: 680,
  },
  // F-minor cold alpine thriller
  arctic_ridge: {
    bpm: 110,
    bassNotes: [41, 41, 37, 37, 39, 39, 36, 36], // F2, Db2, Eb2, C2
    ostinatoNotes: [53, 60, 56, 60, 53, 61, 60, 56, 51, 58, 56, 58, 53, 60, 63, 60],
    padChord: [41, 48, 56, 60], // F minor icy shimmer
    drumPattern: [2, 0, 1, 0, 0, 1, 2, 0, 1, 0, 0, 1, 2, 0, 1, 1],
    padWaveform: 'triangle',
    bassCutoffBase: 280,
    ostinatoCutoffBase: 920,
  },
  // C#-minor black-ops stealth tension
  night_corridor: {
    bpm: 116,
    bassNotes: [37, 37, 40, 37, 35, 35, 33, 35], // C#2, E2, B1, A1
    ostinatoNotes: [49, 56, 59, 56, 61, 59, 56, 52, 49, 56, 59, 64, 63, 59, 56, 52],
    padChord: [37, 44, 49, 52], // C# minor stealth pad
    drumPattern: [2, 0, 0, 1, 2, 0, 1, 0, 0, 1, 2, 0, 1, 0, 3, 1],
    padWaveform: 'sawtooth',
    bassCutoffBase: 240,
    ostinatoCutoffBase: 760,
  },
  // E-Phrygian volcanic nightmare gauntlet
  volcanic_caldera: {
    bpm: 128,
    bassNotes: [40, 40, 41, 40, 43, 41, 40, 38], // E2, F2, G2, F2, E2, D2
    ostinatoNotes: [52, 53, 59, 53, 52, 55, 53, 52, 52, 53, 60, 59, 55, 53, 52, 50],
    padChord: [40, 47, 52, 53], // E Phrygian ominous tension
    drumPattern: [2, 1, 2, 1, 3, 0, 2, 1, 2, 1, 3, 1, 2, 1, 3, 2],
    padWaveform: 'sawtooth',
    bassCutoffBase: 360,
    ostinatoCutoffBase: 980,
  },
};

export class MusicEngine {
  private ctx: AudioContext | null = null;
  private outputNode: AudioNode | null = null;
  private reverbSend: AudioNode | null = null;

  private musicBus: GainNode | null = null;
  private padBus: GainNode | null = null;
  private bassBus: GainNode | null = null;
  private ostinatoBus: GainNode | null = null;
  private percBus: GainNode | null = null;

  // Continuous pad drone oscillators
  private padOscs: OscillatorNode[] = [];
  private padFilter: BiquadFilterNode | null = null;
  private padLfo: OscillatorNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private schedulerId: number | null = null;
  private nextStepTime = 0;
  private currentStep = 0;
  private running = false;

  private scenario: ScenarioId = 'canyon_dusk';
  private combatIntensity = 0.18;
  private musicVolume = 0.82;
  private muted = false;

  public attach(
    ctx: AudioContext,
    outputNode: AudioNode,
    reverbSend: AudioNode,
    noiseBuffer: AudioBuffer
  ): void {
    if (this.ctx === ctx) return;
    this.ctx = ctx;
    this.outputNode = outputNode;
    this.reverbSend = reverbSend;
    this.noiseBuffer = noiseBuffer;

    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = this.muted ? 0 : this.musicVolume;
    this.musicBus.connect(outputNode);

    this.padBus = ctx.createGain();
    this.bassBus = ctx.createGain();
    this.ostinatoBus = ctx.createGain();
    this.percBus = ctx.createGain();

    this.padBus.connect(this.musicBus);
    this.bassBus.connect(this.musicBus);
    this.ostinatoBus.connect(this.musicBus);
    this.percBus.connect(this.musicBus);

    // Send atmospheric pad & ostinato subtly into stereo canyon reverb
    const padReverbTap = ctx.createGain();
    padReverbTap.gain.value = 0.45;
    this.padBus.connect(padReverbTap);
    padReverbTap.connect(reverbSend);

    const ostReverbTap = ctx.createGain();
    ostReverbTap.gain.value = 0.22;
    this.ostinatoBus.connect(ostReverbTap);
    ostReverbTap.connect(reverbSend);

    this.applyIntensityMix();
  }

  public start(): void {
    if (!this.ctx || this.running) return;
    this.running = true;
    this.currentStep = 0;
    this.nextStepTime = this.ctx.currentTime + 0.08;
    this.startPadDrone();

    this.schedulerId = window.setInterval(() => {
      this.scheduleAhead();
    }, 50);
  }

  public stop(): void {
    this.running = false;
    if (this.schedulerId !== null) {
      window.clearInterval(this.schedulerId);
      this.schedulerId = null;
    }
    this.stopPadDrone();
  }

  public setScenario(scenario: ScenarioId): void {
    if (this.scenario === scenario) return;
    this.scenario = scenario;
    if (this.running) {
      this.stopPadDrone();
      this.startPadDrone();
    }
  }

  public setCombatIntensity(level: number): void {
    const clamped = Math.max(0, Math.min(1, level));
    // Smooth slight inertia to avoid jarring volume jumps
    this.combatIntensity += (clamped - this.combatIntensity) * 0.25;
    this.applyIntensityMix();
  }

  public setMusicVolume(v: number): void {
    this.musicVolume = Math.max(0, Math.min(1, v));
    if (this.musicBus && this.ctx && !this.muted) {
      this.musicBus.gain.setTargetAtTime(this.musicVolume, this.ctx.currentTime, 0.08);
    }
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.musicBus && this.ctx) {
      this.musicBus.gain.setTargetAtTime(
        this.muted ? 0 : this.musicVolume,
        this.ctx.currentTime,
        0.08
      );
    }
    return this.muted;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private applyIntensityMix(): void {
    if (!this.ctx || !this.padBus || !this.bassBus || !this.ostinatoBus || !this.percBus) return;
    const now = this.ctx.currentTime;
    const i = this.combatIntensity;

    // Pad stays atmospheric, thickens slightly under tension
    this.padBus.gain.setTargetAtTime(0.24 + i * 0.14, now, 0.25);
    // Bass pulse always present, drives harder in combat
    this.bassBus.gain.setTargetAtTime(0.2 + i * 0.34, now, 0.2);
    // Ostinato fades in cleanly above 0.2 intensity
    const ostLevel = Math.max(0, (i - 0.15) / 0.85) * 0.32;
    this.ostinatoBus.gain.setTargetAtTime(ostLevel, now, 0.25);
    // War drums / percussion ramp in strongly during combat
    const percLevel = Math.max(0, (i - 0.22) / 0.78) * 0.48;
    this.percBus.gain.setTargetAtTime(percLevel, now, 0.2);
  }

  private startPadDrone(): void {
    if (!this.ctx || !this.padBus) return;
    const theme = BIOME_THEMES[this.scenario];

    this.padFilter = this.ctx.createBiquadFilter();
    this.padFilter.type = 'lowpass';
    this.padFilter.frequency.value = this.scenario === 'arctic_ridge' ? 780 : 420;
    this.padFilter.Q.value = 1.6;
    this.padFilter.connect(this.padBus);

    // Slow breathing filter sweep
    this.padLfo = this.ctx.createOscillator();
    this.padLfo.type = 'sine';
    this.padLfo.frequency.value = 0.09;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 160;
    this.padLfo.connect(lfoGain);
    lfoGain.connect(this.padFilter.frequency);
    this.padLfo.start();

    for (let idx = 0; idx < theme.padChord.length; idx++) {
      const midi = theme.padChord[idx];
      const osc = this.ctx.createOscillator();
      osc.type = idx === 0 ? 'sine' : theme.padWaveform;
      osc.frequency.value = midiToHz(midi);
      osc.detune.value = (idx % 2 === 0 ? -1 : 1) * (4 + idx * 2.5);

      const g = this.ctx.createGain();
      g.gain.value = idx === 0 ? 0.34 : 0.16;

      osc.connect(g);
      g.connect(this.padFilter);
      osc.start();
      this.padOscs.push(osc);
    }
  }

  private stopPadDrone(): void {
    for (const osc of this.padOscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // ignore
      }
    }
    this.padOscs = [];
    if (this.padLfo) {
      try {
        this.padLfo.stop();
        this.padLfo.disconnect();
      } catch {
        // ignore
      }
      this.padLfo = null;
    }
    if (this.padFilter) {
      this.padFilter.disconnect();
      this.padFilter = null;
    }
  }

  private scheduleAhead(): void {
    if (!this.ctx || !this.running) return;
    const theme = BIOME_THEMES[this.scenario];
    const stepDur = 60 / theme.bpm / 4; // 16th-note step duration

    while (this.nextStepTime < this.ctx.currentTime + 0.14) {
      this.scheduleStep(this.currentStep, this.nextStepTime, stepDur, theme);
      this.nextStepTime += stepDur;
      this.currentStep = (this.currentStep + 1) % 32;
    }
  }

  private scheduleStep(step: number, time: number, stepDur: number, theme: BiomeTheme): void {
    if (!this.ctx) return;

    // 1. Pulsing Analog Sub-Bass (every 8th note, i.e., even steps)
    if (step % 2 === 0 && this.bassBus) {
      const bassIdx = Math.floor(step / 4) % theme.bassNotes.length;
      const freq = midiToHz(theme.bassNotes[bassIdx]);
      const isDownbeat = step % 4 === 0;
      this.triggerBassPulse(time, freq, stepDur * 1.85, isDownbeat, theme.bassCutoffBase);
    }

    // 2. Tactical 16th-Note Ostinato (audible when combatIntensity > 0.15)
    if (this.combatIntensity > 0.15 && this.ostinatoBus) {
      const ostMidi = theme.ostinatoNotes[step % theme.ostinatoNotes.length];
      const freq = midiToHz(ostMidi);
      const accent = step % 4 === 0 ? 1.0 : 0.62;
      this.triggerOstinatoNote(time, freq, stepDur * 0.78, accent, theme.ostinatoCutoffBase);
    }

    // 3. War Drums / Tactical Percussion (audible when combatIntensity > 0.22)
    if (this.combatIntensity > 0.22 && this.percBus) {
      const hit = theme.drumPattern[step % theme.drumPattern.length];
      if (hit === 2 || hit === 3) {
        this.triggerWarDrum(time, hit === 3 ? 1.15 : 0.85);
      } else if (hit === 1) {
        this.triggerTacticalTick(time);
      }
    }
  }

  private triggerBassPulse(
    time: number,
    freq: number,
    dur: number,
    isDownbeat: boolean,
    cutoffBase: number
  ): void {
    if (!this.ctx || !this.bassBus) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const cutoff = cutoffBase + this.combatIntensity * 340 + (isDownbeat ? 120 : 0);
    filter.frequency.setValueAtTime(cutoff, time);
    filter.frequency.exponentialRampToValueAtTime(Math.max(80, cutoffBase * 0.55), time + dur);
    filter.Q.value = 2.2;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(isDownbeat ? 0.55 : 0.36, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.bassBus);

    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  private triggerOstinatoNote(
    time: number,
    freq: number,
    dur: number,
    accent: number,
    cutoffBase: number
  ): void {
    if (!this.ctx || !this.ostinatoBus) return;
    const osc = this.ctx.createOscillator();
    osc.type = this.scenario === 'arctic_ridge' ? 'triangle' : 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(cutoffBase + this.combatIntensity * 900, time);
    filter.Q.value = 1.8;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.28 * accent, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.ostinatoBus);

    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  private triggerWarDrum(time: number, accent: number): void {
    if (!this.ctx || !this.percBus) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(118 * accent, time);
    osc.frequency.exponentialRampToValueAtTime(34, time + 0.24);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.75 * accent, time + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.28);

    osc.connect(gain);
    gain.connect(this.percBus);
    osc.start(time);
    osc.stop(time + 0.3);

    // Drumhead slap transient
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = this.scenario === 'volcanic_caldera' ? 1400 : 620;
      bp.Q.value = 1.2;

      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.0001, time);
      ng.gain.linearRampToValueAtTime(0.24 * accent, time + 0.004);
      ng.gain.exponentialRampToValueAtTime(0.0001, time + 0.09);

      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.percBus);
      src.start(time, Math.random() * 0.5, 0.11);
      src.stop(time + 0.12);
    }
  }

  private triggerTacticalTick(time: number): void {
    if (!this.ctx || !this.percBus || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = this.scenario === 'arctic_ridge' ? 5200 : 3800;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.14, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);

    src.connect(hp);
    hp.connect(gain);
    gain.connect(this.percBus);
    src.start(time, Math.random() * 0.5, 0.06);
    src.stop(time + 0.07);
  }

  public playMissionEnd(victory: boolean): void {
    if (!this.ctx || !this.outputNode || !this.reverbSend) return;
    const t = this.ctx.currentTime;

    if (victory) {
      // Triumphant brassy extraction chord swell (D major heroic resolution)
      const chord = [50, 57, 62, 66, 69]; // D3, A3, D4, F#4, A4
      for (let i = 0; i < chord.length; i++) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(midiToHz(chord[i]), t);
        osc.detune.value = (i - 2) * 3;

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(280, t);
        filter.frequency.exponentialRampToValueAtTime(2400, t + 0.85);
        filter.frequency.exponentialRampToValueAtTime(650, t + 2.8);

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.14, t + 0.55);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 2.9);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(this.outputNode);
        gain.connect(this.reverbSend);

        osc.start(t);
        osc.stop(t + 3.0);
      }
      // Heroic timpani boom
      const timp = this.ctx.createOscillator();
      timp.type = 'sine';
      timp.frequency.setValueAtTime(110, t);
      timp.frequency.exponentialRampToValueAtTime(42, t + 0.7);
      const tg = this.ctx.createGain();
      tg.gain.setValueAtTime(0.0001, t);
      tg.gain.linearRampToValueAtTime(0.5, t + 0.02);
      tg.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
      timp.connect(tg);
      tg.connect(this.outputNode);
      timp.start(t);
      timp.stop(t + 1.25);
    } else {
      // Somber low brass descent on Defeat
      const steps = [
        { midi: 45, start: 0, dur: 0.9 },
        { midi: 44, start: 0.65, dur: 0.95 },
        { midi: 38, start: 1.35, dur: 1.8 },
      ];
      for (const s of steps) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(midiToHz(s.midi), t + s.start);

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(480, t + s.start);
        filter.frequency.exponentialRampToValueAtTime(160, t + s.start + s.dur);

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t + s.start);
        gain.gain.linearRampToValueAtTime(0.24, t + s.start + 0.14);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + s.start + s.dur);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(this.outputNode);
        gain.connect(this.reverbSend);

        osc.start(t + s.start);
        osc.stop(t + s.start + s.dur + 0.05);
      }
    }
  }
}
