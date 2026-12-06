import { afterEach, describe, expect, it, vi } from 'vitest';
import { Menu, type SpawnChoice } from '../src/ui/Menu';
import { Scoreboard } from '../src/ui/Scoreboard';
import { VisionOverlay } from '../src/ui/VisionOverlay';
import { chatLine } from '../src/ui/ChatBox';
import { DEFAULT_SETTINGS } from '../src/net/protocol';
import { emptyCareer } from '../src/app/career';
import { loadAircraftData, loadWeapons } from './helpers/load';

const ac = loadAircraftData('f16c'), weapons = loadWeapons();
const choice = (): SpawnChoice => ({
  id: ac.id, start: 'air', alt: 2000, speedKmh: 700, heading: 0,
  opponents: { type: 'same', count: 0, behaviour: 'combat' }, loadout: {}, scenario: 'free',
});

function fixture() {
  const classes = new Set<string>();
  const nodes = new Map<string, { value: string; selectedOptions?: { text: string }[]; textContent?: string; disabled?: boolean }>();
  const node = (selector: string) => {
    if (!nodes.has(selector)) nodes.set(selector, { value: '' });
    return nodes.get(selector)!;
  };
  node('[name="scenario"]').selectedOptions = [{ text: 'Free flight' }];
  const preset = node('[name="loadoutPreset"]'); preset.selectedOptions = [{ text: 'Custom' }];
  Object.assign(preset, { options: ['custom', ...Object.keys(ac.stores!.loadouts), 'gun-only'].map((value) => ({ value })) });
  const stations = ac.stores!.stations.map((s) => ({ dataset: { station: s.id }, value: '' }));
  node('select[name="fuel"]').value = '50'; node('select[name="bingoFuel"]').value = '20';
  const classesApi = { contains: (k: string) => classes.has(k), toggle(k: string, enabled: boolean) { if (enabled) classes.add(k); else classes.delete(k); } };
  const menu: Menu = Object.assign(Object.create(Menu.prototype), {
    aircraft: [ac], weapons, el: { style: {}, classList: classesApi, querySelector: node,
      querySelectorAll: (s: string) => s === '[data-station]' ? stations : [] },
    fitAircraft: ac.id, roomRules: null, fits: new Map(),
  });
  return { menu, node, classes, stations, preset };
}
afterEach(() => vi.unstubAllGlobals());

describe('mutually exclusive sortie rules', () => {
  it('ignores a stale offline carrier mission and seed only when joining a room', () => {
    const { menu, node } = fixture(), c = { ...choice(), scenario: 'carrier-ops' as const };
    expect(() => menu.validateChoice(c)).toThrow(/STOVL/);
    c.opponents.seed = Infinity;
    menu.setOnline('Fly online', { ...DEFAULT_SETTINGS, mode: 'coop', mission: 'escort' });
    expect(() => menu.validateChoice(c)).not.toThrow();
    expect(node('.launch-rule').textContent).toContain('CO-OP');
    menu.setOnline(null);
    expect(() => menu.validateChoice(c)).toThrow(/finite/);
    expect(node('.launch-rule').textContent).toBe('Free flight');
  });
  it('validates room aircraft, weapon category and common fuel parameters', () => {
    const { menu, node } = fixture(), c = choice();
    menu.setOnline('Fly online', { ...DEFAULT_SETTINGS, aircraft: ['su27'] });
    expect(() => menu.validateChoice(c)).toThrow(/aircraft/);
    menu.setOnline('Fly online', { ...DEFAULT_SETTINGS, weapons: 'guns' });
    expect(node('.launch-rule').textContent).toMatch(/CANNON ONLY.*AIR-TO-AIR/);
    expect(() => menu.validateChoice({ ...c, loadout: undefined })).toThrow(/cannon only/);
    expect(() => menu.validateChoice({ ...c, fuelFraction: .01 })).toThrow(/fuel/);
    expect(() => menu.validateChoice({ ...c, id: 'missing' })).toThrow(/Choose an aircraft/);
  });
  it('admits ground fits in a ground room but not an air-only room', () => {
    const { menu } = fixture(), c = { ...choice(), loadout: ac.stores!.loadouts['ground-attack'] };
    menu.setOnline('Fly online', DEFAULT_SETTINGS);
    expect(() => menu.validateChoice(c)).toThrow(/air-to-air room/);
    menu.setOnline('Fly online', { ...DEFAULT_SETTINGS, mode: 'pvp-ground' });
    expect(() => menu.validateChoice(c)).not.toThrow();
  });
});

describe('preflight summaries', () => {
  it('renders best times by rule independently and separates friendly losses from aircraft scores', () => {
    class Element {
      textContent = ''; children: Element[] = [];
      append(...nodes: Element[]) { this.children.push(...nodes); }
      replaceChildren(...nodes: Element[]) { this.children = nodes; }
      addEventListener() {}
      text(): string { return [this.textContent, ...this.children.map((c) => typeof c === 'string' ? c : c.text())].join(' '); }
    }
    const stats = new Element(), stages = new Element();
    vi.stubGlobal('document', { createElement: () => new Element() });
    const record = emptyCareer();
    record.friendlyKills = 2;
    record.types.f16c = { ...emptyCareer(), airKills: 3, groundKills: 4, friendlyKills: 1 };
    record.missions['radar-training'] = { completed: 2, best_s: 61 };
    record.missionsByRule['radar-training'] = { standard: { completed: 1, best_s: 75 }, assisted: { completed: 1, best_s: 61 } };
    record.campaignByRule[0] = { assisted: { completed: 1, best_s: 61 } };
    const menu: Menu = Object.assign(Object.create(Menu.prototype), { aircraft: [ac], career: { record: () => record },
      el: { querySelector: (selector: string) => selector === '.career-stats' ? stats : stages } });
    menu.renderCareer();
    expect(stats.text()).toContain('2 friendly kills'); expect(stats.text()).toContain('standard: 1:15 / assisted: 1:01');
    expect(stats.text()).toContain('3 air / 4 ground / 1 friendly kills'); expect(stages.text()).toContain('standard: — / assisted: 1:01');
  });
  it('distinguishes fuel tanks from a jammer, updates presets and compares like fuel quantities', () => {
    const { menu, node, stations, preset } = fixture();
    const fit = menu as unknown as { applyPreset(name: string): void; syncPreset(): void; updateFitSummary(): void };
    fit.applyPreset('air-to-air'); fit.updateFitSummary();
    expect(preset.value).toBe('air-to-air'); expect(node('.fit-comparison').textContent).toContain('+0 kg');
    fit.applyPreset('ferry'); fit.updateFitSummary();
    expect(preset.value).toBe('ferry'); expect(node('.fit-summary').textContent).toContain('ECM not fitted');
    expect(node('.fuel-summary').textContent).toContain('in drop tanks');
    stations.find((s) => s.dataset.station === 'centre')!.value = 'ecm-pod'; fit.syncPreset(); fit.updateFitSummary();
    expect(preset.value).toBe('custom'); expect(node('.fit-summary').textContent).toContain('ECM fitted');
  });
  it('keeps sharpening enabled while bloom is active and reflects optional effects', () => {
    const { menu, node } = fixture();
    menu.graphics = {
      settings: { resolution: 'auto', msaa: true, bloom: true, sharpen: .7, fullscreen: false,
        trails: 'high', cameraBuffet: false, shadowCascades: true, localLights: true, softParticles: false },
      apply: vi.fn(), info: () => ({ ratio: 2, max: 2, size: String, msaaActive: true, bloomActive: true }),
    };
    menu.refreshGraphics(); expect(node('select[name="sharpen"]').disabled).toBe(false);
    expect(node('[name="shadowCascades"]').value).toBe('1'); expect(node('[name="softParticles"]').value).toBe('0');
    expect(node('[name="localLights"]').value).toBe('1');
  });
});

describe('flight and pause overlay boundaries', () => {
  it('refuses a scoreboard during pause, including when a previously visible board loses the foreground', () => {
    const menu = { dataset: { open: 'false' } };
    const doc = { createElement: () => ({ hidden: false }) }; vi.stubGlobal('document', doc);
    const board = new Scoreboard({ querySelector: () => menu, appendChild() {} } as unknown as HTMLElement);
    board.visible = true; expect(board.visible).toBe(true);
    menu.dataset.open = 'true'; expect(board.visible).toBe(false);
    board.visible = true; expect(board.el.hidden).toBe(true);
    menu.dataset.open = 'false'; board.visible = true; expect(board.visible).toBe(true);
  });
  it('draws G-LOC as black even without a grey-out sample, and clears on recovery', () => {
    const doc = { createElement: () => ({ style: { background: '', display: '' }, append() {}, setAttribute() {} }) };
    vi.stubGlobal('document', doc);
    const scene = { style: { filter: '' } };
    const overlay = new VisionOverlay({ appendChild() {} } as unknown as HTMLElement, scene as HTMLCanvasElement);
    overlay.update({ gloc: true, black: 0, grey: 0, red: 0, waking: 0 });
    expect(scene.style.filter).not.toBe('');
    overlay.update(null); expect(scene.style.filter).toBe('');
  });
  it('preserves escaped pilot names and messages during translation', () => {
    const html = chatLine('Pilot <1>', '击中 <Hello>', true, 'blue');
    expect(html).toContain('<span data-no-i18n="true">Pilot &lt;1&gt;</span>');
    expect(html).toContain('<span data-no-i18n="true">击中 &lt;Hello&gt;</span>');
  });
});
