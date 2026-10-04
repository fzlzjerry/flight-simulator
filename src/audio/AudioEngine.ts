/**
 * Procedural aircraft sound with Web Audio: no recordings, every voice synthesised from oscillators and noise and
 * driven each frame by `soundModel` (pure numbers from the physics state).
 *
 * Per aircraft: for each engine a fan and a core tone (band-passed), broadband roar (low-passed noise),
 * afterburner rumble and crackle; airflow noise, buffet, wheels, gear hydraulics. They sum into the aircraft's bus →
 * cockpit muffling (engines only) → air absorption → propagation delay (distance / speed of sound: a delay that
 * changes as the distance changes is the Doppler shift a fly-by hears) → stereo pan → distance gain → master.
 * Warnings and one-shot events (touchdown, gear lock, afterburner light-off) on top.
 *
 * Browsers start audio only after a user gesture: `resume()` is called from one (the Fly button, a click).
 */
import type { Aircraft } from '../sim/Aircraft';
import { soundParams, SoundEventDetector, warnings, MAX_DELAY, type ListenerGeometry, type SoundEvent, type Warnings } from './soundModel';

/** smoothing time constant of the parameter changes (s) */
const TAU = 0.06;

interface EngineNodes {
  fan: OscillatorNode;
  fanGain: GainNode;
  fanFilter: BiquadFilterNode;
  core: OscillatorNode;
  coreGain: GainNode;
  roarFilter: BiquadFilterNode;
  roarGain: GainNode;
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
  readonly panner: StereoPannerNode;
  readonly out: GainNode;
  readonly windFilter: BiquadFilterNode;
  readonly windGain: GainNode;
  readonly buffetGain: GainNode;
  readonly buffetLfo: OscillatorNode;
  readonly buffetDepth: GainNode;
  readonly rollFilter: BiquadFilterNode;
  readonly rollGain: GainNode;
  readonly motorGain: GainNode;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private lastDelay = -1;

  constructor(
    private readonly ctx: AudioContext,
    nEngines: number,
    noise: () => AudioBufferSourceNode,
    crackle: () => AudioBufferSourceNode,
    dest: AudioNode,
  ) {
    const c = ctx;
    this.out = c.createGain();
    this.out.connect(dest);
    this.panner = c.createStereoPanner();
    this.panner.connect(this.out);
    this.delay = c.createDelay(MAX_DELAY + 1);
    this.delay.connect(this.panner);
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
    this.engineBus.gain.value = 1 / Math.sqrt(Math.max(nEngines, 1));
    this.engineBus.connect(this.muffle);
    const src = <T extends AudioScheduledSourceNode>(n: T, offset = 0): T => {
      this.sources.push(n);
      if (n instanceof AudioBufferSourceNode) n.start(0, offset);
      else n.start();
      return n;
    };
    for (let i = 0; i < nEngines; i++) {
      const fan = src(c.createOscillator());
      fan.type = 'sawtooth';
      const fanFilter = c.createBiquadFilter();
      fanFilter.type = 'bandpass';
      fanFilter.Q.value = 5;
      const fanGain = c.createGain();
      fanGain.gain.value = 0;
      fan.connect(fanFilter).connect(fanGain).connect(this.engineBus);
      const core = src(c.createOscillator());
      core.type = 'triangle';
      const coreGain = c.createGain();
      coreGain.gain.value = 0;
      core.connect(coreGain).connect(this.engineBus);
      // twin engines are never exactly in step: a slight detune gives the beat
      fan.detune.value = core.detune.value = i * 7;
      const roarFilter = c.createBiquadFilter();
      roarFilter.type = 'lowpass';
      roarFilter.Q.value = 0.5;
      const roarGain = c.createGain();
      roarGain.gain.value = 0;
      src(noise(), 0.37 * i).connect(roarFilter).connect(roarGain).connect(this.engineBus);
      const rumbleFilter = c.createBiquadFilter();
      rumbleFilter.type = 'lowpass';
      rumbleFilter.frequency.value = 140;
      const rumbleGain = c.createGain();
      rumbleGain.gain.value = 0;
      src(noise(), 0.71 + 0.29 * i).connect(rumbleFilter).connect(rumbleGain).connect(this.engineBus);
      const crackleFilter = c.createBiquadFilter();
      crackleFilter.type = 'highpass';
      crackleFilter.frequency.value = 500;
      const crackleGain = c.createGain();
      crackleGain.gain.value = 0;
      src(crackle()).connect(crackleFilter).connect(crackleGain).connect(this.engineBus);
      this.engines.push({ fan, fanGain, fanFilter, core, coreGain, roarFilter, roarGain, rumbleGain, crackleGain });
    }
    // airflow
    this.windFilter = c.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.Q.value = 0.6;
    this.windGain = c.createGain();
    this.windGain.gain.value = 0;
    src(noise(), 1.13).connect(this.windFilter).connect(this.windGain).connect(this.bus);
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
    src(noise(), 1.57).connect(buffetFilter).connect(this.buffetGain).connect(this.bus);
    // wheels on the ground
    this.rollFilter = c.createBiquadFilter();
    this.rollFilter.type = 'lowpass';
    this.rollGain = c.createGain();
    this.rollGain.gain.value = 0;
    src(noise(), 1.91).connect(this.rollFilter).connect(this.rollGain).connect(this.bus);
    // gear hydraulics
    const motor = src(c.createOscillator());
    motor.type = 'sawtooth';
    motor.frequency.value = 190;
    const motorFilter = c.createBiquadFilter();
    motorFilter.type = 'lowpass';
    motorFilter.frequency.value = 500;
    this.motorGain = c.createGain();
    this.motorGain.gain.value = 0;
    motor.connect(motorFilter).connect(this.motorGain).connect(this.bus);
  }

  set(p: ReturnType<typeof soundParams>): void {
    const t = this.ctx.currentTime;
    const to = (param: AudioParam, v: number, tau = TAU) => param.setTargetAtTime(v, t, tau);
    p.engines.forEach((e, i) => {
      const n = this.engines[i];
      if (!n) return;
      to(n.fan.frequency, e.fanHz, 0.15);
      to(n.fanFilter.frequency, e.fanHz, 0.15);
      to(n.core.frequency, e.coreHz, 0.15);
      to(n.fanGain.gain, 0.5 * e.whine);
      to(n.coreGain.gain, 0.05 * e.whine);
      to(n.roarFilter.frequency, e.roarHz);
      to(n.roarGain.gain, 0.55 * e.roar);
      to(n.rumbleGain.gain, 1.1 * e.rumble);
      to(n.crackleGain.gain, 0.5 * e.crackle);
    });
    to(this.windFilter.frequency, p.windHz);
    to(this.windGain.gain, 0.6 * p.wind);
    to(this.buffetLfo.frequency, p.buffetRate);
    to(this.buffetGain.gain, 0.6 * p.buffet);
    to(this.buffetDepth.gain, 0.6 * p.buffet);
    to(this.rollFilter.frequency, p.rollHz);
    to(this.rollGain.gain, 0.5 * p.roll);
    to(this.motorGain.gain, 0.12 * p.gearMotor, 0.1);
    to(this.muffle.frequency, p.muffle ? 900 : 18000, 0.02);
    to(this.air.frequency, p.airHz, 0.1);
    // a delay that jumps (the fly-by camera moving to its next spot, a view change) is cut to, not swept through
    if (Math.abs(p.delay - this.lastDelay) > 0.2) {
      this.delay.delayTime.cancelScheduledValues(t);
      this.delay.delayTime.setValueAtTime(p.delay, t);
    } else to(this.delay.delayTime, p.delay, 0.03);
    this.lastDelay = p.delay;
    to(this.panner.pan, p.pan, 0.05);
    // ≈ +9.5 dB: afterburner from the chase view at about −20 dBFS RMS (the compressor holds the peaks)
    to(this.out.gain, 3 * p.distGain, 0.05);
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
  muted = false;
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private warnBus!: GainNode;
  private noiseBuf!: AudioBuffer;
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

  private init(): void {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const c = (this.ctx = new AC());
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.connect(c.destination);
    this.analyser = c.createAnalyser();
    this.analyser.fftSize = 2048;
    comp.connect(this.analyser);
    this.master = c.createGain();
    this.master.gain.value = 0;
    this.master.connect(comp);
    this.warnBus = c.createGain();
    this.warnBus.gain.value = 0.25;
    this.warnBus.connect(this.master);
    // 2 s of white noise, and of sparse decaying clicks (afterburner crackle)
    const n = 2 * c.sampleRate;
    this.noiseBuf = c.createBuffer(1, n, c.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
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
  }

  /** looped noise (each voice starts it at a different point, which keeps them uncorrelated) */
  private noise = () => {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noiseBuf;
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
      if (!this.voices.has(ac)) this.voices.set(ac, { voice: new AircraftVoice(c, ac.engines.length, this.noise, this.crackle, this.master), detector: new SoundEventDetector() });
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
  private lastGunSound = -Infinity;

  gunSound(firing: boolean, distance: number, time: number): void {
    const c = this.ctx;
    if (time < this.lastGunSound) this.lastGunSound = -Infinity;
    if (!c || this.muted || !firing || distance > 6000 || time - this.lastGunSound < 0.08) return;
    this.lastGunSound = time;
    const source = c.createBufferSource(), filter = c.createBiquadFilter(), gain = c.createGain();
    source.buffer = this.noiseBuf; filter.type = 'bandpass'; filter.frequency.value = 650; filter.Q.value = 0.7;
    const t = c.currentTime;
    gain.gain.setValueAtTime(0.6 / (1 + distance / 300), t); gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    source.connect(filter).connect(gain).connect(this.master); source.start(t); source.stop(t + 0.14);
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

  combatEvent(kind: 'launch' | 'detonation', distance: number): void {
    const c = this.ctx;
    if (!c || this.muted || distance > 18000) return;
    const source = c.createBufferSource(); source.buffer = this.noiseBuf;
    const filter = c.createBiquadFilter(); filter.type = 'lowpass';
    const gain = c.createGain();
    const t = c.currentTime, duration = kind === 'launch' ? 0.5 : 1.2;
    const level = (kind === 'launch' ? 0.9 : 2) / (1 + distance / 700);
    filter.frequency.setValueAtTime(kind === 'launch' ? 2500 : 700, t);
    filter.frequency.exponentialRampToValueAtTime(60, t + duration);
    gain.gain.setValueAtTime(Math.max(0.001, level), t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    source.connect(filter).connect(gain).connect(this.master);
    source.onended = () => { source.disconnect(); filter.disconnect(); gain.disconnect(); };
    source.start(t); source.stop(t + duration);
  }

  /**
   * Radar warning receiver tones: a new emitter painting us — three short beeps; a lock — a fast warble while it lasts.
   */
  rwr(threats: readonly { from: unknown; locked: boolean }[], time: number): void {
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
    const locked = threats.some((x) => x.locked);
    const fresh = threats.some((x) => !this.rwrHeard.has(x.from));
    this.rwrHeard = new Set(threats.map((x) => x.from));
    if (locked) {
      this.rwrOsc.frequency.setTargetAtTime(time % 0.25 < 0.125 ? 1400 : 1100, t, 0.003);
      g.setTargetAtTime(0.3, t, 0.01);
    } else if (fresh) {
      g.cancelScheduledValues(t);
      this.rwrOsc.frequency.setValueAtTime(1000, t);
      for (let k = 0; k < 3; k++) {
        g.setValueAtTime(0.28, t + k * 0.12);
        g.setValueAtTime(0, t + k * 0.12 + 0.07);
      }
    } else if (!threats.length || !locked) g.setTargetAtTime(0, t + 0.36, 0.01);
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
