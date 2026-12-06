import { describe, expect, it, vi } from 'vitest';
import { CombatAudioModel, irSeekerTone, type CombatAudioFrame } from '../src/audio/CombatAudioModel';
import { LocalVoice } from '../src/audio/LocalVoice';
import { AudioEngine } from '../src/audio/AudioEngine';
import { setLang } from '../src/i18n';

const frame = (override: Partial<CombatAudioFrame> = {}): CombatAudioFrame => ({ sessionId: 1, time: 0, active: true, irSeeker: null, threats: [], rwr: [], countermeasures: { flares: 36, chaff: 36 }, ...override });
const missile = { id: 1, sources: ['maws'] as ('maws' | 'rwr')[], kind: 'unknown' as const, state: 'fresh' as const, az: Math.PI / 2, el: 0.5, estimatedTime: 5 };

describe('combat audio events', () => {
  it('announces fuel thresholds once, preserves them over pauses and rearms on a new flight', () => {
    const model = new CombatAudioModel();
    expect(model.update(frame({ fuelLevel: 'bingo' })).voice[0].text).toBe('Bingo fuel. Return to base.');
    expect(model.update(frame({ time: 1, fuelLevel: 'bingo' })).voice).toHaveLength(0);
    model.update(frame({ time: 2, active: false, fuelLevel: 'bingo' }));
    expect(model.update(frame({ time: 3, fuelLevel: 'bingo' })).voice).toHaveLength(0);
    expect(model.update(frame({ time: 4, fuelLevel: 'critical' })).voice[0].text).toBe('Fuel critical.');
    expect(model.update(frame({ time: 5, fuelLevel: 'empty' })).voice[0].text).toContain('flameout');
    expect(model.update(frame({ time: 6, fuelLevel: 'empty' })).voice).toHaveLength(0);
    expect(model.update(frame({ sessionId: 2, fuelLevel: 'bingo' })).voice[0].text).toContain('Bingo');
  });
  it('search, acquisition and lock have distinct sound states before a launch solution is available', () => {
    expect(irSeekerTone('off', 0, 0).gain).toBe(0); expect(irSeekerTone('preparing', 0, 0).gain).toBe(0);
    const search = irSeekerTone('search', 0, 0), track = irSeekerTone('track', 0.5, 0), locked = irSeekerTone('locked', 1, 0);
    expect(search.gain).toBeGreaterThan(0); expect(track.frequency).not.toBe(search.frequency); expect(locked.frequency).not.toBe(track.frequency);
  });

  it('one fused missile announces direction once, and stale contacts never drive the incoming tone', () => {
    const model = new CombatAudioModel();
    const first = model.update(frame({ threats: [missile] }));
    expect(first.incoming).toBe(true); expect(first.voice).toHaveLength(1); expect(first.voice[0].text).toContain("3 o'clock, high");
    expect(model.update(frame({ time: 0.1, threats: [missile] })).voice).toHaveLength(0);
    expect(model.update(frame({ time: 0.2, threats: [{ ...missile, state: 'stale' }] })).incoming).toBe(false);
    expect(model.update(frame({ time: 0.3, threats: [missile] })).voice).toHaveLength(0);
    const radar = model.update(frame({ time: 0.4, threats: [{ ...missile, kind: 'radar', sources: ['rwr', 'maws'] }] }));
    expect(radar.voice).toHaveLength(1); expect(radar.voice[0].text).toContain('Radar missile');
  });

  it('a short RWR dropout does not replay new-emitter beeps, and memory cannot claim a current lock', () => {
    const model = new CombatAudioModel(), emitter = { id: 2, level: 'search' as const, age: 0 };
    expect(model.update(frame({ rwr: [emitter] })).rwrNew).toBe(true);
    model.update(frame({ time: 0.1 }));
    expect(model.update(frame({ time: 0.2, rwr: [emitter] })).rwrNew).toBe(false);
    expect(model.update(frame({ time: 0.3, rwr: [{ ...emitter, level: 'track', state: 'memory' }] })).rwrLocked).toBe(false);
    expect(model.update(frame({ time: 0.4, rwr: [{ ...emitter, level: 'track' }] })).voice[0].text).toBe('Radar lock.');
  });

  it('combines low-inventory calls, announces exhaustion once and resets inventory on a new flight', () => {
    const model = new CombatAudioModel(); model.update(frame());
    const low = model.update(frame({ time: 1, countermeasures: { flares: 8, chaff: 8 } }));
    expect(low.voice).toHaveLength(1); expect(low.voice[0].text).toBe('flares and chaff low.');
    expect(model.update(frame({ time: 2, countermeasures: { flares: 6, chaff: 6 } })).voice).toHaveLength(0);
    const empty = model.update(frame({ time: 3, countermeasures: { flares: 0, chaff: 0 } }));
    expect(empty.voice).toHaveLength(1); expect(empty.voice[0].text).toContain('empty');
    expect(model.update(frame({ sessionId: 2 })).voice).toHaveLength(0);
  });

  it('a pause discards pending state; resuming speaks only current observations', () => {
    const model = new CombatAudioModel(); model.update(frame({ threats: [missile] }));
    expect(model.update(frame({ time: 1, active: false, threats: [missile] })).voice).toHaveLength(0);
    expect(model.update(frame({ time: 1.1 })).voice).toHaveLength(0);
  });
  it('keeps the original 36-round low-inventory threshold across a pause', () => {
    const model = new CombatAudioModel(); model.update(frame());
    model.update(frame({ time: 1, countermeasures: { flares: 24, chaff: 24 } }));
    model.update(frame({ time: 2, active: false, countermeasures: { flares: 24, chaff: 24 } }));
    expect(model.update(frame({ time: 3, countermeasures: { flares: 24, chaff: 24 } })).voice).toHaveLength(0);
    expect(model.update(frame({ time: 4, countermeasures: { flares: 9, chaff: 9 } })).voice[0].text).toBe('flares and chaff low.');
  });
  it('does not replay inventory changes that happened while audio was inactive', () => {
    const model = new CombatAudioModel(); model.update(frame());
    model.update(frame({ time: 1, active: false, countermeasures: { flares: 9, chaff: 9 } }));
    expect(model.update(frame({ time: 2, countermeasures: { flares: 9, chaff: 9 } })).voice).toHaveLength(0);
    expect(model.update(frame({ time: 3, countermeasures: { flares: 0, chaff: 0 } })).voice[0].text).toBe('flares and chaff empty.');
  });
  it('hiding the page retains the current audio session and initial inventory', () => {
    const model = new CombatAudioModel(), audio = new AudioEngine();
    Object.defineProperty(audio, 'combatAudio', { value: model });
    model.update(frame({ sessionId: 7 }));
    model.update(frame({ sessionId: 7, time: 1, countermeasures: { flares: 24, chaff: 24 } }));
    audio.setPageHidden(true); audio.setPageHidden(false);
    expect(model.update(frame({ sessionId: 7, time: 2, countermeasures: { flares: 24, chaff: 24 } })).voice).toHaveLength(0);
    expect(model.update(frame({ sessionId: 7, time: 3, countermeasures: { flares: 9, chaff: 9 } })).voice[0].text).toBe('flares and chaff low.');
  });
});

describe('directional combat effects', () => {
  const graph = (stereo: boolean) => {
    const node = () => ({ connect: vi.fn((dest: unknown) => dest), disconnect: vi.fn() });
    const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
    const createStereoPanner = vi.fn(() => ({ ...node(), pan: param() }));
    const createBiquadFilter = vi.fn(() => ({ ...node(), type: '', Q: param(), frequency: param() }));
    const createBufferSource = vi.fn(() => ({ ...node(), start: vi.fn(), stop: vi.fn(), buffer: '', onended: () => {} }));
    const createGain = vi.fn(() => ({ ...node(), gain: param() })), fxBus = node(), audio = new AudioEngine();
    Object.assign(audio, { ctx: { currentTime: 1, createStereoPanner: stereo ? createStereoPanner : undefined, createBiquadFilter, createBufferSource, createGain },
      noiseBuf: 'white', pinkBuf: 'pink', fxBus });
    return { audio, createStereoPanner, createBiquadFilter, createBufferSource, createGain, fxBus };
  };
  it('uses fixed left/right buses without moving overlapping bursts, with distinct cannon, impact and ground explosion envelopes', () => {
    const g = graph(true);
    g.audio.gunSound(true, 20, 1, -Math.PI / 2);
    g.audio.combatEvent('hit', 20, Math.PI / 2, 'cannon');
    g.audio.combatEvent('detonation', 20, -Math.PI / 2, 'ground');
    const pans = g.createStereoPanner.mock.results.map((r) => r.value);
    expect(pans.map((p) => p.pan.value)).toEqual([-1, 1]);
    expect(g.createGain.mock.results.map((r) => r.value.connect.mock.calls[0][0])).toEqual([pans[0], pans[1], pans[0]]);
    const filters = g.createBiquadFilter.mock.results.map((r) => r.value);
    expect(filters[0].frequency.value).toBe(650); expect(filters[1].frequency.setValueAtTime).toHaveBeenCalledWith(1800, 1);
    expect(filters[2].frequency.setValueAtTime).toHaveBeenCalledWith(420, 1);
    const src = g.createBufferSource.mock.results[2].value;
    expect(src.buffer).toBe('pink'); expect(src.stop).toHaveBeenCalledWith(2.6);
    src.onended(); expect(src.disconnect).toHaveBeenCalledOnce();
    for (let i = 0; i < 24; i++) g.audio.combatEvent('launch', 20, i * Math.PI / 12);
    expect(g.createStereoPanner).toHaveBeenCalledTimes(4);
  });
  it('falls back to the effects bus without stereo, or silently skips the effect without Web Audio', () => {
    const g = graph(false); g.audio.combatEvent('detonation', 30, -0.5);
    expect(g.createGain.mock.results[0].value.connect).toHaveBeenCalledWith(g.fxBus);
    const silent = new AudioEngine(); expect(() => { silent.resume(); silent.gunSound(true, 1, 1); silent.combatEvent('hit', 1); }).not.toThrow();
  });
  it('rate-limits gun bursts per direction, not across the whole stereo field', () => {
    const g = graph(true);
    g.audio.gunSound(true, 20, 1, -Math.PI / 2); g.audio.gunSound(true, 20, 1, -Math.PI / 2);
    g.audio.gunSound(true, 20, 1, Math.PI / 2, 'ground');
    expect(g.createBufferSource).toHaveBeenCalledTimes(2);
    expect(g.createBiquadFilter.mock.results[1].value.frequency.value).toBe(350);
  });
});

describe('local English voice playback', () => {
  function speaker(local = true, lang = 'en-US') {
    const spoken: { text: string; volume: number; onend: (() => void) | null }[] = [];
    let cancelled = 0;
    class Utterance { volume = 1; onend: (() => void) | null = null; constructor(public text: string) {} }
    const service = { getVoices: () => [{ lang, localService: local, default: true, name: 'Local' }], speak: (u: typeof spoken[number]) => spoken.push(u), cancel: () => { cancelled++; } };
    const voice = new LocalVoice(service as unknown as SpeechSynthesis, Utterance as unknown as typeof SpeechSynthesisUtterance);
    return { voice, spoken, cancelled: () => cancelled };
  }
  const event = (key: string, priority = 10) => ({ key, text: key, priority, expiresAt: 2 });

  it('speaks structured multiplayer calls with the selected local Chinese voice', () => {
    setLang('zh');
    try {
      const { voice, spoken } = speaker(true, 'zh-CN');
      voice.update([{ ...event('unused fallback'), callsign: { kind: 'ai', aircraft: 'F-16C', number: 1 }, phrase: 'contact', trackId: 7 }], 0, 1, true);
      expect(spoken[0].text).toBe('电脑僚机 F-16C 1，发现敌方目标，编号 7。');
    } finally { setLang('en'); }
  });
  it('refuses remote voices and reports unavailable without speaking', () => {
    const { voice, spoken } = speaker(false); expect(voice.status).toBe('unavailable');
    voice.update([event('Missile')], 0, 1, true); expect(spoken).toHaveLength(0);
  });
  it('preempts lower priority speech and clears queued and current calls on stop', () => {
    const { voice, spoken, cancelled } = speaker();
    voice.update([event('Low')], 0, 0.4, true); expect(spoken[0].volume).toBe(0.4);
    voice.update([event('Missile', 100)], 0.1, 0.4, true); expect(cancelled()).toBe(1); expect(spoken[1].text).toBe('Missile');
    voice.update([event('Queued')], 0.2, 0.4, true); voice.clear();
    spoken[1].onend?.(); voice.update([], 0.3, 0.4, true);
    expect(spoken).toHaveLength(2); expect(cancelled()).toBe(2);
  });
  it('drops an expired call rather than playing a backlog', () => {
    const { voice, spoken } = speaker();
    voice.update([event('Old')], 3, 1, true); expect(spoken).toHaveLength(0);
  });
  it('replaces queued inventory status when stock has since become empty', () => {
    const { voice, spoken } = speaker();
    voice.update([event('Missile', 100)], 0, 1, true);
    voice.update([{ ...event('Low', 20), group: 'inventory' }], 0.1, 1, true);
    voice.update([{ ...event('Empty', 50), group: 'inventory' }], 0.2, 1, true);
    spoken[0].onend?.(); voice.update([], 0.3, 1, true);
    expect(spoken.map((u) => u.text)).toEqual(['Missile', 'Empty']);
  });
  for (const [name, stop] of [
    ['mute', (a: AudioEngine) => { a.muted = true; }],
    ['disable voice', (a: AudioEngine) => { a.voiceEnabled = false; }],
    ['hidden tab', (a: AudioEngine) => a.setPageHidden(true)],
    ['respawn', (a: AudioEngine) => a.resetCombatAudio(2)],
    ['pause or menu', (a: AudioEngine) => a.update([], null, false, 0)],
  ] as const) it(`${name} cancels the speech service as well as Web Audio`, () => {
    const { voice, spoken, cancelled } = speaker(), audio = new AudioEngine();
    Object.defineProperty(audio, 'voice', { value: voice });
    voice.update([event('Current'), event('Queued')], 0, 1, true);
    stop(audio); spoken[0].onend?.(); voice.update([], 0.1, 1, true);
    expect(cancelled()).toBe(1); expect(spoken).toHaveLength(1);
  });
});
