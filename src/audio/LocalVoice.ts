import type { RadioVoiceEvent } from '../control/WingmanRadio';
import { formatRadioCall, lang, onLangChange, tr } from '../i18n';

export type LocalVoiceStatus = 'ready' | 'unavailable';

/** Local system voices of the interface language only (English or Chinese): never asks an online TTS service to
 * synthesize cockpit calls. */
export class LocalVoice {
  private queue: RadioVoiceEvent[] = [];
  private current: RadioVoiceEvent | null = null;
  private generation = 0;
  private readonly speech: SpeechSynthesis | null;
  private readonly utterance: typeof SpeechSynthesisUtterance | null;
  private selectedVoice: SpeechSynthesisVoice | null | undefined;

  constructor(speech = typeof window !== 'undefined' ? window.speechSynthesis : undefined,
    utterance = typeof SpeechSynthesisUtterance !== 'undefined' ? SpeechSynthesisUtterance : undefined) {
    this.speech = speech ?? null; this.utterance = utterance ?? null;
    this.speech?.addEventListener?.('voiceschanged', () => { this.selectedVoice = undefined; });
    onLangChange(() => { this.selectedVoice = undefined; this.clear(); });
  }

  private get voice(): SpeechSynthesisVoice | null {
    if (!this.speech || !this.utterance) return null;
    const [family, preferred] = lang() === 'zh' ? [/^(?:zh|cmn)(?:[-_]|$)/i, /^(?:zh|cmn)[-_](?:CN|Hans)/i] : [/^en(?:[-_]|$)/i, /^en[-_]US$/i];
    if (this.selectedVoice === undefined) this.selectedVoice = this.speech.getVoices().filter((v) => v.localService && family.test(v.lang))
      .sort((a, b) => Number(preferred.test(b.lang)) - Number(preferred.test(a.lang)) || Number(b.default) - Number(a.default) || a.name.localeCompare(b.name))[0] ?? null;
    return this.selectedVoice;
  }
  get status(): LocalVoiceStatus { return this.voice ? 'ready' : 'unavailable'; }

  clear(): void {
    this.queue.length = 0; this.generation++;
    if (this.current) this.speech?.cancel();
    this.current = null;
  }

  update(events: readonly RadioVoiceEvent[], time: number, volume: number, enabled: boolean): void {
    const voice = this.voice;
    if (!enabled || !voice || volume <= 0) { this.clear(); return; }
    this.queue = this.queue.filter((e) => e.expiresAt > time);
    for (const event of events) {
      if (event.expiresAt <= time || this.current?.key === event.key) continue;
      this.queue = this.queue.filter((e) => e.key !== event.key && (!event.group || event.group !== e.group));
      this.queue.push(event);
    }
    this.queue.sort((a, b) => b.priority - a.priority || a.expiresAt - b.expiresAt);
    this.queue.length = Math.min(this.queue.length, 8);
    if (this.current && this.queue[0] && this.queue[0].priority > this.current.priority) {
      this.generation++; this.speech!.cancel(); this.current = null;
    }
    if (this.current || !this.queue.length) return;
    const event = this.queue.shift()!;
    const Utterance = this.utterance!;
    const text = event.callsign && event.phrase ? formatRadioCall(event.callsign, event.phrase, event.trackId, event.text) : tr(event.text);
    const u = new Utterance(text), generation = ++this.generation;
    u.voice = voice; u.lang = voice.lang; u.volume = Math.max(0, Math.min(1, volume)); u.rate = 1.05;
    u.onend = u.onerror = () => { if (this.generation === generation) this.current = null; };
    this.current = event;
    try { this.speech!.speak(u); }
    catch { this.current = null; }
  }
}
