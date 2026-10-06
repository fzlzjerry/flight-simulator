/**
 * Music, generated (no recordings): a slow pad in D minor (i – VI – III – VII, a chord every 4 bars) with a soft bass, an
 * arpeggio and, in combat, a driving eighth-note bass, a pulse and noise hits. Three moods — `menu` (pad and arpeggio,
 * 72 bpm), `cruise` (the pad alone, quiet), `combat` (all of it, 112 bpm) — cross-fade over a few seconds. Notes are
 * scheduled ~0.4 s ahead on the audio clock from a timer, so the frame rate does not touch the timing.
 */
export type MusicMood = 'off' | 'menu' | 'cruise' | 'combat';

const ROOT = 146.83; // D3
/** chords as semitones above D: Dm, B♭, F, C */
const CHORDS = [[0, 3, 7], [-4, 0, 3], [3, 7, 10], [-2, 2, 5]];
const hz = (semitones: number, base = ROOT) => base * 2 ** (semitones / 12);

export class Music {
  readonly out: GainNode;
  mood: MusicMood = 'off';
  private readonly layers: Record<'pad' | 'arp' | 'drive', GainNode>;
  private readonly filter: BiquadFilterNode;
  private timer: ReturnType<typeof setInterval> | null = null;
  private nextBeat = 0;
  private beat = 0;
  private readonly noise: AudioBuffer;

  constructor(private readonly c: AudioContext, noise: AudioBuffer) {
    this.noise = noise;
    this.out = c.createGain(); this.out.gain.value = 0;
    this.filter = c.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.frequency.value = 2400; this.filter.Q.value = 0.4;
    // a feedback delay for space
    const delay = c.createDelay(1), feedback = c.createGain(), wet = c.createGain();
    delay.delayTime.value = 0.36; feedback.gain.value = 0.32; wet.gain.value = 0.3;
    this.filter.connect(this.out); this.filter.connect(delay); delay.connect(feedback).connect(delay); delay.connect(wet).connect(this.out);
    const layer = () => { const g = c.createGain(); g.gain.value = 0; g.connect(this.filter); return g; };
    this.layers = { pad: layer(), arp: layer(), drive: layer() };
  }

  /** the mood to play; the layers fade to it */
  setMood(mood: MusicMood): void {
    if (mood === this.mood) return;
    this.mood = mood;
    const t = this.c.currentTime, level = { off: [0, 0, 0], menu: [0.5, 0.35, 0], cruise: [0.35, 0.12, 0], combat: [0.4, 0.3, 0.55] }[mood];
    (['pad', 'arp', 'drive'] as const).forEach((k, i) => this.layers[k].gain.setTargetAtTime(level[i], t, mood === 'combat' ? 0.8 : 2.5));
    this.filter.frequency.setTargetAtTime(mood === 'combat' ? 3800 : 2200, t, 1);
    if (mood === 'off') { this.stop(); return; }
    if (!this.timer) { this.nextBeat = t + 0.1; this.timer = setInterval(() => this.schedule(), 100); }
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  private get beatLength(): number { return 60 / (this.mood === 'combat' ? 112 : 72); }

  private schedule(): void {
    const c = this.c;
    if (c.state !== 'running') { this.nextBeat = c.currentTime + 0.1; return; }
    while (this.nextBeat < c.currentTime + 0.4) {
      this.playBeat(this.beat, this.nextBeat);
      this.nextBeat += this.beatLength / 2; // eighth notes
      this.beat++;
    }
  }

  /** one eighth note of the 4-bar chord cycle */
  private playBeat(n: number, t: number): void {
    const eighth = this.beatLength / 2, bar = Math.floor(n / 8), chord = CHORDS[Math.floor(bar / 4) % CHORDS.length], inBar = n % 8;
    // the pad: the chord held over 4 bars, re-struck at each change; a bass note on each bar
    if (n % 32 === 0) for (const s of chord) for (const detune of [-6, 6]) this.tone('sawtooth', hz(s), t, eighth * 32, 0.05, this.layers.pad, detune, 1.6);
    if (inBar === 0) this.tone('sine', hz(chord[0] - 12), t, eighth * 8, 0.32, this.layers.pad, 0, 0.3);
    // the arpeggio: chord tones up two octaves, on the off-beats in cruise, every eighth otherwise
    const arpNote = chord[[0, 1, 2, 1, 0, 2, 1, 2][inBar]] + 12 + (inBar >= 4 ? 12 : 0);
    if (this.mood !== 'cruise' || inBar % 2 === 1) this.tone('triangle', hz(arpNote), t, eighth * 0.9, 0.09, this.layers.arp, 0, 0.01);
    // the drive (combat): eighth-note bass, a low pulse on the beat, a noise hit on 2 and 4
    this.tone('square', hz(chord[0] - 24), t, eighth * 0.7, 0.08, this.layers.drive, 0, 0.005);
    if (inBar % 2 === 0) this.tone('sine', 55, t, 0.18, 0.5, this.layers.drive, 0, 0.002, 30);
    if (inBar === 2 || inBar === 6) this.hit(t);
  }

  private tone(type: OscillatorType, f: number, t: number, dur: number, peak: number, dest: GainNode, detune = 0, attack = 0.01, toHz?: number): void {
    const c = this.c, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t); o.detune.value = detune;
    if (toHz) o.frequency.exponentialRampToValueAtTime(toHz, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + Math.min(attack, dur * 0.5));
    g.gain.setTargetAtTime(0.0001, t + Math.max(dur - 0.3, attack), Math.min(0.4, dur / 4));
    o.connect(g).connect(dest); o.start(t); o.stop(t + dur + 1.5);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }

  private hit(t: number): void {
    const c = this.c, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise; f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
    g.gain.setValueAtTime(0.18, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    s.connect(f).connect(g).connect(this.layers.drive); s.start(t, Math.random() * 4); s.stop(t + 0.15);
    s.onended = () => { s.disconnect(); f.disconnect(); g.disconnect(); };
  }
}
