/**
 * Procedural aircraft sound with Web Audio: no recordings, every voice synthesised from oscillators and noise and
 * driven each frame by `soundModel` (pure numbers from the physics state).
 *
 * Per aircraft: for each engine the jet mixing noise (pink noise shaped into a hump around its Strouhal peak), the
 * turbomachinery whine (narrowband noise at the fan blade-passing frequency with a faint tone in it), afterburner
 * rumble and crackle; airflow noise, buffet, wheels, gear hydraulics; in the cockpit the air-conditioning hiss. They sum into the aircraft's bus →
 * cockpit muffling (engines only: what the airframe passes, below ~350 Hz) → air absorption → propagation delay (distance / speed of sound: a delay that
 * changes as the distance changes is the Doppler shift a fly-by hears) → stereo pan → distance gain → master.
 * Warnings and one-shot events (touchdown, gear lock, afterburner light-off) on top.
 *
 * Browsers start audio only after a user gesture: `resume()` is called from one (the Fly button, a click).
 */
import type { Aircraft } from '../sim/Aircraft';
import { soundParams, SoundEventDetector, warnings, MAX_DELAY, type ListenerGeometry, type SoundEvent, type Warnings } from './soundModel';
import { Music, type MusicMood } from './Music';
import type { Boom } from './SonicBoom';
import { CombatAudioModel, irSeekerTone, type CombatAudioFrame } from './CombatAudioModel';
import { LocalVoice } from './LocalVoice';
import type { RadioVoiceEvent } from '../control/WingmanRadio';
export type { CombatAudioFrame } from './CombatAudioModel';
export type CombatSoundKind = 'launch' | 'detonation' | 'hit';
export type WeaponSoundFamily = 'cannon' | 'missile' | 'ground';

/** smoothing time constant of the parameter changes (s) */
const TAU = 0.06;
/** voice levels: the jet at the reference velocity (an afterburning jet at ~900 m/s) and the whine at full spool */
const JET_GAIN = 1.8;
const WHINE_GAIN = 0.6;

interface EngineNodes {
  jetHp: BiquadFilterNode;
  jetLp: BiquadFilterNode;
  jetGain: GainNode;
  whineFilter: BiquadFilterNode;
  whineGain: GainNode;
  whineTone: OscillatorNode;
  whineToneGain: GainNode;
  rumbleGain: GainNode;
  crackleGain: GainNode;
}

class AircraftVoice {
  readonly engines: EngineNodes[] = [];
  readonly engineBus: GainNode;
  readonly muffle: BiquadFilterNode;
  readonly bus: GainNode;
  readonly air: BiquadFilterNode;
  readonly delay: DelayNode;
  readonly panner: StereoPannerNode | null;
  readonly out: GainNode;
  readonly windFilter: BiquadFilterNode;
  readonly windGain: GainNode;
  readonly buffetGain: GainNode;
  readonly buffetLfo: OscillatorNode;
  readonly buffetDepth: GainNode;
  readonly rollFilter: BiquadFilterNode;
  readonly rollGain: GainNode;
  readonly motorGain: GainNode;
  readonly ecsGain: GainNode;
  /** engines sum as uncorrelated noise: 1/√n keeps a twin as loud as its total thrust, not twice */
  private readonly engineLevel: number;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private lastDelay = -1;

  constructor(
    private readonly ctx: AudioContext,
    nEngines: number,
    noise: () => AudioBufferSourceNode,
    pink: () => AudioBufferSourceNode,
    crackle: () => AudioBufferSourceNode,
    dest: AudioNode,
  ) {
    const c = ctx;
    this.out = c.createGain();
    this.out.connect(dest);
    this.panner = c.createStereoPanner?.() ?? null;
    this.panner?.connect(this.out);
    this.delay = c.createDelay(MAX_DELAY + 1);
    this.delay.connect(this.panner ?? this.out);
    this.air = c.createBiquadFilter();
    this.air.type = 'lowpass';
    this.air.frequency.value = 18000;
    this.air.connect(this.delay);
    this.bus = c.createGain();
    this.bus.connect(this.air);
    this.muffle = c.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 18000;
    this.muffle.connect(this.bus);
    this.engineBus = c.createGain();
    this.engineLevel = 1 / Math.sqrt(Math.max(nEngines, 1));
    this.engineBus.gain.value = this.engineLevel;
    this.engineBus.connect(this.muffle);
    const src = <T extends AudioScheduledSourceNode>(n: T, offset = 0): T => {
      this.sources.push(n);
      if (n instanceof AudioBufferSourceNode) n.start(0, offset);
      else n.start();
      return n;
    };
    for (let i = 0; i < nEngines; i++) {
      // jet mixing noise: pink noise between a high-pass below the Strouhal peak and a low-pass above it
      const jetHp = c.createBiquadFilter();
      jetHp.type = 'highpass';
      jetHp.Q.value = 0.7;
      const jetLp = c.createBiquadFilter();
      jetLp.type = 'lowpass';
      jetLp.Q.value = 0.5;
      const jetGain = c.createGain();
      jetGain.gain.value = 0;
      src(pink(), 0.37 + 2.9 * i).connect(jetHp).connect(jetLp).connect(jetGain).connect(this.engineBus);
      // turbomachinery whine: narrowband noise at the blade-passing frequency, a faint tone inside it
      const whineFilter = c.createBiquadFilter();
      whineFilter.type = 'bandpass';
      whineFilter.Q.value = 18;
      const whineGain = c.createGain();
      whineGain.gain.value = 0;
      src(noise(), 1.3 + 1.7 * i).connect(whineFilter).connect(whineGain).connect(this.engineBus);
      const whineTone = src(c.createOscillator());
      whineTone.type = 'sine';
      const whineToneGain = c.createGain();
      whineToneGain.gain.value = 0;
      whineTone.connect(whineToneGain).connect(this.engineBus);
      // afterburner: low combustion rumble and the crackle of the shock-laden jet
      const rumbleFilter = c.createBiquadFilter();
      rumbleFilter.type = 'lowpass';
      rumbleFilter.frequency.value = 120;
      const rumbleGain = c.createGain();
      rumbleGain.gain.value = 0;
      src(pink(), 4.71 + 0.29 * i).connect(rumbleFilter).connect(rumbleGain).connect(this.engineBus);
      const crackleFilter = c.createBiquadFilter();
      crackleFilter.type = 'highpass';
      crackleFilter.frequency.value = 500;
      const crackleGain = c.createGain();
      crackleGain.gain.value = 0;
      src(crackle(), 2.3 * i).connect(crackleFilter).connect(crackleGain).connect(this.engineBus);
      this.engines.push({ jetHp, jetLp, jetGain, whineFilter, whineGain, whineTone, whineToneGain, rumbleGain, crackleGain });
    }
    // airflow
    this.windFilter = c.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.Q.value = 0.5;
    this.windGain = c.createGain();
    this.windGain.gain.value = 0;
    src(pink(), 6.13).connect(this.windFilter).connect(this.windGain).connect(this.bus);
    // cockpit air conditioning: a steady soft hiss
    const ecsFilter = c.createBiquadFilter();
    ecsFilter.type = 'highpass';
    ecsFilter.frequency.value = 2500;
    this.ecsGain = c.createGain();
    this.ecsGain.gain.value = 0;
    src(noise(), 3.37).connect(ecsFilter).connect(this.ecsGain).connect(this.bus);
    // buffet: low rumble, amplitude-modulated (gain = depth·(1 + lfo)/2 via an offset)
    const buffetFilter = c.createBiquadFilter();
    buffetFilter.type = 'lowpass';
    buffetFilter.frequency.value = 90;
    this.buffetGain = c.createGain();
    this.buffetGain.gain.value = 0;
    this.buffetDepth = c.createGain();
    this.buffetDepth.gain.value = 0;
    this.buffetLfo = src(c.createOscillator());
    this.buffetLfo.type = 'sine';
    this.buffetLfo.connect(this.buffetDepth).connect(this.buffetGain.gain);
    src(pink(), 1.57).connect(buffetFilter).connect(this.buffetGain).connect(this.bus);
    // wheels on the ground
    this.rollFilter = c.createBiquadFilter();
    this.rollFilter.type = 'lowpass';
    this.rollGain = c.createGain();
    this.rollGain.gain.value = 0;
    src(noise(), 1.91).connect(this.rollFilter).connect(this.rollGain).connect(this.bus);
    // gear hydraulics: a pump's whine, narrowband noise
    const motorFilter = c.createBiquadFilter();
    motorFilter.type = 'bandpass';
    motorFilter.frequency.value = 420;
    motorFilter.Q.value = 4;
    this.motorGain = c.createGain();
    this.motorGain.gain.value = 0;
    src(noise(), 5.21).connect(motorFilter).connect(this.motorGain).connect(this.bus);
  }

  set(p: ReturnType<typeof soundParams>): void {
    const t = this.ctx.currentTime;
    const to = (param: AudioParam, v: number, tau = TAU) => param.setTargetAtTime(v, t, tau);
    p.engines.forEach((e, i) => {
      const n = this.engines[i];
      if (!n) return;
      to(n.jetHp.frequency, 0.45 * e.jetPeakHz, 0.15);
      to(n.jetLp.frequency, e.jetLpHz, 0.15);
      to(n.jetGain.gain, JET_GAIN * e.jet);
      to(n.whineFilter.frequency, e.whineHz, 0.2);
      to(n.whineTone.frequency, e.whineHz, 0.2);
      to(n.whineGain.gain, WHINE_GAIN * e.whine);
      to(n.whineToneGain.gain, 0.06 * WHINE_GAIN * e.whine);
      to(n.rumbleGain.gain, 0.22 * e.rumble);
      to(n.crackleGain.gain, 1.0 * e.crackle);
    });
    to(this.windFilter.frequency, p.windHz);
    to(this.windGain.gain, 0.6 * p.wind);
    to(this.buffetLfo.frequency, p.buffetRate);
    to(this.buffetGain.gain, 0.6 * p.buffet);
    to(this.buffetDepth.gain, 0.6 * p.buffet);
    to(this.rollFilter.frequency, p.rollHz);
    to(this.rollGain.gain, 0.5 * p.roll);
    to(this.motorGain.gain, 0.12 * p.gearMotor, 0.1);
    to(this.muffle.frequency, p.muffle ? 350 : 18000, 0.02);
    // in the cockpit the engines come through the airframe and the helmet: ~7 dB down besides the low-pass
    to(this.engineBus.gain, this.engineLevel * (p.muffle ? 0.45 : 1), 0.02);
    to(this.ecsGain.gain, p.muffle ? 0.02 : 0, 0.05);
    to(this.air.frequency, p.airHz, 0.1);
    // a delay that jumps (the fly-by camera moving to its next spot, a view change) is cut to, not swept through
    if (Math.abs(p.delay - this.lastDelay) > 0.2) {
      this.delay.delayTime.cancelScheduledValues(t);
      this.delay.delayTime.setValueAtTime(p.delay, t);
    } else to(this.delay.delayTime, p.delay, 0.03);
    this.lastDelay = p.delay;
    if (this.panner) to(this.panner.pan, p.pan, 0.05);
    // military power from the chase view at about −24 dBFS RMS, the afterburner ~10 dB above it (the compressor and the
    // limiter hold the peaks)
    to(this.out.gain, 2 * p.distGain, 0.05);
  }

  dispose(): void {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    this.out.disconnect();
  }
}

export class AudioEngine {
  /** master volume 0..1 and mute (config/controls.json: `audio.volume`, key `mute`) */
  volume = 0.7;
  private mutedValue = false;
  private voiceEnabledValue = true;
  voiceVolume = 0.8;
  /** the mix: engines and flight noise, weapons and effects (guns, launches, explosions, booms), warning tones, music */
  engineVolume = 1;
  effectsVolume = 1;
  warningVolume = 1;
  musicVolume = 0.35;
  private music: Music | null = null;
  private musicMood: MusicMood = 'off';
  private readonly combatAudio = new CombatAudioModel();
  private readonly voice = new LocalVoice();
  private pageHidden = false;
  get muted(): boolean { return this.mutedValue; }
  set muted(value: boolean) { this.mutedValue = value; if (value) this.silenceCombatAudio(); this.applyMix(); }
  get voiceEnabled(): boolean { return this.voiceEnabledValue; }
  set voiceEnabled(value: boolean) { this.voiceEnabledValue = value; if (!value) this.voice.clear(); }
  get voiceStatus(): 'ready' | 'unavailable' | 'disabled' { return this.voiceEnabled ? this.voice.status : 'disabled'; }
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private warnBus!: GainNode;
  private aircraftBus!: GainNode;
  private fxBus!: GainNode;
  private readonly fxPanners = new Map<number, StereoPannerNode>();
  private comp!: DynamicsCompressorNode;
  private noiseBuf!: AudioBuffer;
  private pinkBuf!: AudioBuffer;
  private crackleBuf!: AudioBuffer;
  /** one voice per aircraft heard (the player's and the bots'), with its own event detector */
  private readonly voices = new Map<Aircraft, { voice: AircraftVoice; detector: SoundEventDetector }>();
  private warnOsc: OscillatorNode | null = null;
  private warnGain: GainNode | null = null;
  /** for tests in the browser: the master's analyser */
  analyser: AnalyserNode | null = null;

  /** Start (or resume) the audio context; call from a user gesture. */
  resume(): void {
    if (!this.ctx) this.init();
    void this.ctx?.resume();
  }

  /**
   * The page is hidden: no frames run, so nothing would update the voices — the engines would roar on and a warning
   * tone switched on in the last frame would sound until the page came back. The context stops meanwhile.
   */
  setPageHidden(hidden: boolean): void {
    this.pageHidden = hidden;
    if (hidden) this.suspendCombatAudio();
    this.applyMix();
    if (!this.ctx) return;
    void (hidden ? this.ctx.suspend() : this.ctx.resume());
  }

  private init(): void {
    if (typeof window === 'undefined') return;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const c = (this.ctx = new AC());
    // a gentle compressor, then a limiter so nothing reaches full scale (clipped samples are harsh distortion)
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 3;
    comp.knee.value = 10;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -4;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    comp.connect(limiter).connect(c.destination);
    this.analyser = c.createAnalyser();
    this.analyser.fftSize = 2048;
    limiter.connect(this.analyser);
    this.master = c.createGain();
    this.master.gain.value = 0;
    this.master.connect(comp);
    this.warnBus = c.createGain();
    this.warnBus.gain.value = 0.25 * this.warningVolume;
    this.warnBus.connect(this.master);
    this.aircraftBus = c.createGain(); this.aircraftBus.gain.value = this.engineVolume; this.aircraftBus.connect(this.master);
    this.fxBus = c.createGain(); this.fxBus.gain.value = this.effectsVolume; this.fxBus.connect(this.master);
    this.comp = comp;
    // 8 s of white noise, of pink noise (−3 dB/octave), and of sparse decaying clicks (afterburner crackle); long
    // enough that a loop's repetition is not heard, started at different points per voice
    const n = 8 * c.sampleRate;
    this.noiseBuf = c.createBuffer(1, n, c.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    this.pinkBuf = c.createBuffer(1, n, c.sampleRate);
    const pk = this.pinkBuf.getChannelData(0);
    // Paul Kellet's filter: white through three one-pole low-passes ≈ 1/f
    let b0 = 0,
      b1 = 0,
      b2 = 0,
      sq = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      pk[i] = b0 + b1 + b2 + w * 0.1848;
      sq += pk[i] * pk[i];
    }
    // the same RMS as the white noise (1/√3)
    const norm = Math.sqrt(1 / 3) / Math.sqrt(sq / n);
    for (let i = 0; i < n; i++) pk[i] *= norm;
    this.crackleBuf = c.createBuffer(1, n, c.sampleRate);
    const k = this.crackleBuf.getChannelData(0);
    let env = 0,
      amp = 0;
    for (let i = 0; i < n; i++) {
      if (Math.random() < 0.0016) {
        env = 1;
        amp = 0.4 + 0.6 * Math.random();
      }
      env *= 0.985;
      k[i] = amp * env * (Math.random() * 2 - 1);
    }
    this.warnOsc = c.createOscillator();
    this.warnOsc.type = 'square';
    this.warnGain = c.createGain();
    this.warnGain.gain.value = 0;
    this.warnOsc.connect(this.warnGain).connect(this.warnBus);
    this.warnOsc.start();
    // music bypasses the master (which falls silent in the menu and when paused); its own level follows the volume
    this.music = new Music(c, this.noiseBuf);
    this.music.out.connect(comp);
    this.music.setMood(this.musicMood);
    this.applyMix();
  }

  /** set the buses to the volumes (call after changing any) */
  applyMix(): void {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    this.aircraftBus.gain.setTargetAtTime(this.engineVolume, t, 0.05);
    this.fxBus.gain.setTargetAtTime(this.effectsVolume, t, 0.05);
    this.warnBus.gain.setTargetAtTime(0.25 * this.warningVolume, t, 0.05);
    this.music?.out.gain.setTargetAtTime(this.muted || this.pageHidden ? 0 : this.volume * this.musicVolume * 0.6, t, 0.3);
  }

  courseChime(success: boolean): void {
    const c = this.ctx;
    if (!c || this.muted || this.pageHidden || !this.effectsVolume) return;
    const start = c.currentTime;
    for (const [i, frequency] of (success ? [660, 990] : [330, 220]).entries()) {
      const t = start + i * 0.08;
      const note = c.createOscillator(), envelope = c.createGain();
      note.frequency.value = frequency;
      envelope.gain.setValueAtTime(0, t);
      envelope.gain.linearRampToValueAtTime(0.105, t + 0.009);
      envelope.gain.exponentialRampToValueAtTime(0.0001, t + 0.23);
      note.connect(envelope).connect(this.fxBus);
      note.start(t); note.stop(t + 0.24);
    }
  }

  /** what the music plays: the menu, a quiet cruise, combat */
  setMusicMood(mood: MusicMood): void {
    this.musicMood = this.musicVolume > 0 ? mood : 'off';
    this.music?.setMood(this.musicMood);
  }

  /** a sonic boom: the N-wave's two shocks, `spacing_s` apart, each a crack over a low thump */
  boom(b: Boom): void {
    const c = this.ctx;
    if (!c || this.muted) return;
    const t0 = c.currentTime;
    // far booms lose their high frequencies (a dull double thud); near ones crack
    const top = Math.max(300, 4000 * Math.min(1, 1500 / b.distance));
    for (const t of [t0, t0 + b.spacing_s]) {
      const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
      s.buffer = this.noiseBuf; f.type = 'lowpass'; f.frequency.setValueAtTime(top, t); f.frequency.exponentialRampToValueAtTime(80, t + 0.25);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9 * b.strength, t + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      s.connect(f).connect(g).connect(this.fxBus); s.start(t, Math.random() * 4); s.stop(t + 0.32);
      const o = c.createOscillator(), og = c.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(28, t + 0.35);
      og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(1.2 * b.strength, t + 0.01); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.4);
      o.connect(og).connect(this.fxBus); o.start(t); o.stop(t + 0.42);
      s.onended = () => { s.disconnect(); f.disconnect(); g.disconnect(); };
      o.onended = () => { o.disconnect(); og.disconnect(); };
    }
  }

  /** looped noise (each voice starts it at a different point, which keeps them uncorrelated) */
  private noise = () => {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noiseBuf;
    s.loop = true;
    return s;
  };

  private pink = () => {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.pinkBuf;
    s.loop = true;
    return s;
  };

  private crackle = () => {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.crackleBuf;
    s.loop = true;
    return s;
  };

  /**
   * Per frame: every aircraft heard and where from; warnings come from `player`. `active` false (paused, menu, no
   * flight) fades everything out. Aircraft no longer listed lose their voice.
   */
  update(heard: readonly { ac: Aircraft; L: ListenerGeometry }[], player: Aircraft | null, active: boolean, time: number): void {
    if (!active) this.suspendCombatAudio();
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    this.master.gain.setTargetAtTime(active && !this.muted ? this.volume : 0, t, 0.08);
    for (const [ac, v] of this.voices)
      if (!heard.some((h) => h.ac === ac)) {
        v.voice.dispose();
        this.voices.delete(ac);
      }
    for (const { ac } of heard)
      if (!this.voices.has(ac)) this.voices.set(ac, { voice: new AircraftVoice(c, ac.engines.length, this.noise, this.pink, this.crackle, this.aircraftBus), detector: new SoundEventDetector() });
    if (!active) return;
    for (const { ac, L } of heard) {
      const v = this.voices.get(ac)!;
      v.voice.set(soundParams(ac, L));
      for (const e of v.detector.update(ac)) this.play(e, v.voice);
    }
    if (player) this.warn(warnings(player), time);
  }

  /** One-shot sounds, through the aircraft's bus (delayed, panned and attenuated like the rest of it). */
  private play(e: SoundEvent, v: AircraftVoice): void {
    const c = this.ctx!;
    const t = c.currentTime;
    const burst = (dur: number, type: BiquadFilterType, f0: number, f1: number, peak: number, q = 1) => {
      const s = c.createBufferSource();
      s.buffer = this.noiseBuf;
      const f = c.createBiquadFilter();
      f.type = type;
      f.Q.value = q;
      f.frequency.setValueAtTime(f0, t);
      f.frequency.exponentialRampToValueAtTime(Math.max(f1, 20), t + dur);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(f).connect(g).connect(v.bus);
      s.start(t, Math.random());
      s.stop(t + dur + 0.05);
    };
    if (e.kind === 'touchdown') {
      burst(0.35, 'lowpass', 260, 60, 1.2 * e.strength);
      if (e.chirp > 0) burst(0.3, 'bandpass', 2600, 1400, 0.5 * e.chirp, 4);
    } else if (e.kind === 'gearLock') burst(0.12, 'lowpass', 400, 120, 0.5);
    else if (e.kind === 'abLight') burst(0.7, 'lowpass', 90, 420, 0.9 * e.strength);
  }

  private rwrOsc: OscillatorNode | null = null;
  private rwrGain: GainNode | null = null;
  private rwrHeard = new Set<unknown>();
  private missileOsc: OscillatorNode | null = null;
  private missileGain: GainNode | null = null;
  private seekerOsc: OscillatorNode | null = null;
  private seekerGain: GainNode | null = null;
  private rwrPulseUntil = 0;
  private readonly lastGunSound = new Map<number, number>();

  /** New flight / respawn: discard old event identities, pending speech and scheduled alert beeps together. */
  resetCombatAudio(sessionId = 0): void {
    this.combatAudio.reset(sessionId); this.lastGunSound.clear(); this.rwrHeard.clear(); this.silenceCombatAudio();
  }

  private suspendCombatAudio(): void {
    this.combatAudio.suspend(); this.rwrHeard.clear(); this.silenceCombatAudio();
  }

  private silenceCombatAudio(): void {
    this.voice.clear(); this.rwrPulseUntil = 0;
    if (!this.ctx) return;
    for (const gain of [this.rwrGain, this.missileGain, this.seekerGain]) if (gain) {
      gain.gain.cancelScheduledValues(this.ctx.currentTime); gain.gain.setValueAtTime(0, this.ctx.currentTime);
    }
  }

  /** Receives observable cockpit state only. Search, lock and incoming sounds have independent voices. */
  updateCombatAudio(frame: CombatAudioFrame, radio: readonly RadioVoiceEvent[] = []): void {
    const active = frame.active && !this.pageHidden;
    const state = this.combatAudio.update({ ...frame, active });
    if (!active || this.muted) { this.silenceCombatAudio(); return; }
    this.rwrSignal(!state.incoming && state.rwrLocked, !state.incoming && state.rwrNew, frame.time);
    this.missileTone(state.incoming, false, frame.time);
    const c = this.ctx;
    if (c) {
      if (!this.seekerOsc) {
        this.seekerOsc = c.createOscillator(); this.seekerOsc.type = 'sine';
        this.seekerGain = c.createGain(); this.seekerGain.gain.value = 0;
        this.seekerOsc.connect(this.seekerGain).connect(this.warnBus); this.seekerOsc.start();
      }
      const tone = irSeekerTone(state.irState, state.irProgress, frame.time);
      this.seekerOsc.frequency.setTargetAtTime(tone.frequency, c.currentTime, 0.01);
      this.seekerGain!.gain.setTargetAtTime(tone.gain * (state.incoming ? 0.15 : 1), c.currentTime, 0.025);
    }
    this.voice.update([...state.voice, ...radio], frame.time, this.volume * this.voiceVolume, this.voiceEnabled && c?.state === 'running');
  }

  /** Listener-relative azimuth in radians: positive is right. Fixed buses never repan another live sound. */
  private pan(azimuth: number): number { return Number.isFinite(azimuth) ? Math.round(Math.sin(azimuth) * 2) / 2 : 0; }

  private effectBus(azimuth: number): AudioNode {
    const pan = this.pan(azimuth);
    if (!pan || !this.ctx?.createStereoPanner) return this.fxBus;
    let node = this.fxPanners.get(pan);
    if (!node) {
      node = this.ctx.createStereoPanner();
      node.pan.value = pan;
      node.connect(this.fxBus);
      this.fxPanners.set(pan, node);
    }
    return node;
  }

  gunSound(firing: boolean, distance: number, time: number, azimuth = 0, family: WeaponSoundFamily = 'cannon'): void {
    const c = this.ctx;
    const pan = this.pan(azimuth), last = this.lastGunSound.get(pan) ?? -Infinity;
    if (!c || this.muted || !firing || distance > 6000 || (time >= last && time - last < 0.08)) return;
    this.lastGunSound.set(pan, time);
    const source = c.createBufferSource(), filter = c.createBiquadFilter(), gain = c.createGain();
    source.buffer = this.noiseBuf; filter.type = 'bandpass'; filter.frequency.value = family === 'ground' ? 350 : 650; filter.Q.value = 0.7;
    const t = c.currentTime;
    gain.gain.setValueAtTime(0.6 / (1 + distance / 300), t); gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    source.connect(filter).connect(gain).connect(this.effectBus(azimuth)); source.start(t); source.stop(t + 0.14);
    source.onended = () => { source.disconnect(); filter.disconnect(); gain.disconnect(); };
  }

  missileTone(incoming: boolean, irReady: boolean, time: number): void {
    const c = this.ctx;
    if (!c) return;
    if (!this.missileOsc) {
      this.missileOsc = c.createOscillator(); this.missileOsc.type = 'triangle';
      this.missileGain = c.createGain(); this.missileGain.gain.value = 0;
      this.missileOsc.connect(this.missileGain).connect(this.warnBus); this.missileOsc.start();
    }
    this.missileOsc.frequency.setTargetAtTime(incoming ? (time % 0.18 < 0.09 ? 1850 : 1250) : 650, c.currentTime, 0.008);
    this.missileGain!.gain.setTargetAtTime(incoming ? 0.5 : irReady ? 0.08 : 0, c.currentTime, 0.025);
  }

  combatEvent(kind: CombatSoundKind, distance: number, azimuth = 0, family: WeaponSoundFamily = 'missile'): void {
    const c = this.ctx;
    if (!c || this.muted || distance > 18000) return;
    const source = c.createBufferSource(); source.buffer = family === 'ground' && kind === 'detonation' ? this.pinkBuf : this.noiseBuf;
    const filter = c.createBiquadFilter(); filter.type = kind === 'hit' ? 'bandpass' : 'lowpass';
    const gain = c.createGain();
    const t = c.currentTime, duration = kind === 'launch' ? 0.5 : kind === 'hit' ? 0.16 : family === 'ground' ? 1.6 : 1.2;
    const level = (kind === 'launch' ? 0.9 : 2) / (1 + distance / 700);
    filter.frequency.setValueAtTime(kind === 'launch' ? 2500 : kind === 'hit' ? (family === 'cannon' ? 1800 : 1250) : family === 'ground' ? 420 : 700, t);
    filter.frequency.exponentialRampToValueAtTime(60, t + duration);
    gain.gain.setValueAtTime(Math.max(0.001, level), t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    source.connect(filter).connect(gain).connect(this.effectBus(azimuth));
    source.onended = () => { source.disconnect(); filter.disconnect(); gain.disconnect(); };
    source.start(t); source.stop(t + duration);
  }

  /**
   * Radar warning receiver tones: a new emitter painting us — three short beeps; a lock — a fast warble while it lasts.
   */
  rwr(threats: readonly { from: unknown; locked: boolean }[], time: number): void {
    const fresh = threats.some((x) => !this.rwrHeard.has(x.from));
    this.rwrHeard = new Set(threats.map((x) => x.from));
    this.rwrSignal(threats.some((x) => x.locked), fresh, time);
  }

  private rwrSignal(locked: boolean, fresh: boolean, time: number): void {
    const c = this.ctx;
    if (!c) return;
    if (!this.rwrOsc) {
      this.rwrOsc = c.createOscillator();
      this.rwrOsc.type = 'sine';
      this.rwrGain = c.createGain();
      this.rwrGain.gain.value = 0;
      this.rwrOsc.connect(this.rwrGain).connect(this.warnBus);
      this.rwrOsc.start();
    }
    const t = c.currentTime;
    const g = this.rwrGain!.gain;
    if (locked) {
      g.cancelScheduledValues(t);
      this.rwrOsc.frequency.setTargetAtTime(time % 0.25 < 0.125 ? 1400 : 1100, t, 0.003);
      g.setTargetAtTime(0.3, t, 0.01);
    } else if (fresh) {
      this.rwrPulseUntil = t + 0.36;
      g.cancelScheduledValues(t);
      this.rwrOsc.frequency.setValueAtTime(1000, t);
      for (let k = 0; k < 3; k++) {
        g.setValueAtTime(0.28, t + k * 0.12);
        g.setValueAtTime(0, t + k * 0.12 + 0.07);
      }
    } else g.setTargetAtTime(0, Math.max(t, this.rwrPulseUntil), 0.01);
  }

  /** Cockpit warning tones: stall (slow beeps), over-G (warble), pull up (fast beeps). */
  private warn(w: Warnings, time: number): void {
    const osc = this.warnOsc,
      g = this.warnGain;
    if (!osc || !g) return;
    const t = this.ctx!.currentTime;
    let on = false,
      f = 800;
    if (w.pullUp) {
      on = time % 0.25 < 0.12;
      f = 1500;
    } else if (w.overG) {
      on = true;
      f = time % 0.3 < 0.15 ? 1100 : 900;
    } else if (w.stall) {
      on = time % 0.5 < 0.25;
      f = 700;
    }
    osc.frequency.setTargetAtTime(f, t, 0.005);
    g.gain.setTargetAtTime(on ? 0.35 : 0, t, 0.01);
  }
}
