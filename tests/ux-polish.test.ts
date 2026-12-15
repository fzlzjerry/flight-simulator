import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { Aircraft } from '../src/sim/Aircraft';
import { Vec3 } from '../src/sim/math/vec3';
import { Hud, type HudFrame, type GroundPicture } from '../src/ui/Hud';
import { QuickHelp } from '../src/ui/QuickHelp';
import { StoresPanel } from '../src/ui/StoresPanel';
import { WingmanPanel } from '../src/ui/WingmanPanel';
import { setLang, tr } from '../src/i18n';
import { loadAircraftData } from './helpers/load';

class MockElement {
  tagName: string;
  className = '';
  textContent = '';
  type = '';
  title = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  scrollTop = 0;
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: MockElement[] = [];
  listeners = new Map<string, ((e?: unknown) => void)[]>();
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  append(...nodes: MockElement[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: MockElement[]) { this.children = nodes; }
  addEventListener(type: string, fn: (e?: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  click() { for (const fn of this.listeners.get('click') ?? []) fn(); }
  focus() {}
  blur() {}
  contains() { return false; }
  all(): MockElement[] { return [this, ...this.children.flatMap((c) => c.all())]; }
  text(): string { return [this.textContent, ...this.children.map((c) => c.text())].filter(Boolean).join('\n'); }
}

function stubDom() {
  const root = new MockElement('div');
  const winListeners = new Map<string, ((e: unknown) => void)[]>();
  vi.stubGlobal('document', {
    createElement: (tag: string) => new MockElement(tag),
    activeElement: null,
  });
  vi.stubGlobal('window', {
    addEventListener: (t: string, fn: (e: unknown) => void) => {
      const arr = winListeners.get(t) ?? [];
      arr.push(fn);
      winListeners.set(t, arr);
    },
    removeEventListener: () => {},
  });
  return { root };
}

afterEach(() => {
  setLang('en');
  vi.unstubAllGlobals();
});

describe('UX polish · panels, QuickHelp F1, carrier deck HUD & localization', () => {
  it('QuickHelp opens/closes cleanly, displays all 4 control categories, and closes via button', () => {
    const { root } = stubDom();
    const help = new QuickHelp(root as unknown as HTMLElement);
    expect(help.visible).toBe(false);
    help.toggle();
    expect(help.visible).toBe(true);
    const fullText = (help.el as unknown as MockElement).text();
    expect(fullText).toContain('QUICK CONTROLS · F1 CLOSE');
    expect(fullText).toContain('Flight & Deck');
    expect(fullText).toContain('Air-to-Air & Radar');
    expect(fullText).toContain('Air-to-Ground, TGP & Sea');
    expect(fullText).toContain('Defense, Wingman & Views');
    expect(fullText).toContain('Master Arm · Dogfight override');
    expect(fullText).toContain('A/G radar (RBM / GMTI / SEA)');

    const closeBtn = (help.el as unknown as MockElement).all().find((el) => el.className === 'panel-close')!;
    expect(closeBtn).toBeDefined();
    closeBtn.click();
    expect(help.visible).toBe(false);
  });

  it('StoresPanel has interactive pointer-events, Close button, and clickable jettison buttons', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/app/style.css'), 'utf8');
    const storesRule = css.match(/\.stores-panel\s*\{[^}]*\}/)?.[0] ?? '';
    expect(storesRule).toContain('pointer-events: auto');

    const { root } = stubDom();
    const panel = new StoresPanel(root as unknown as HTMLElement);
    const modes: string[] = [];
    let interacted = 0;
    panel.onJettison = (mode) => modes.push(mode);
    panel.onInteraction = () => { interacted++; };
    panel.toggle();
    expect(panel.visible).toBe(true);

    const nodes = (panel.el as unknown as MockElement).all();
    const tanksBtn = nodes.find((el) => el.dataset.jettison === 'tanks')!;
    const a2gBtn = nodes.find((el) => el.dataset.jettison === 'a2g')!;
    const allBtn = nodes.find((el) => el.dataset.jettison === 'all')!;
    const closeBtn = nodes.find((el) => el.className === 'panel-close')!;
    tanksBtn.click();
    a2gBtn.click();
    allBtn.click();
    expect(modes).toEqual(['tanks', 'a2g', 'all']);
    expect(interacted).toBe(3);

    closeBtn.click();
    expect(panel.visible).toBe(false);
  });

  it('WingmanPanel displays both selected air contact and ground/ship target plus A/G bomb stock', () => {
    const { root } = stubDom();
    const panel = new WingmanPanel(root as unknown as HTMLElement);
    panel.toggle();
    panel.update(
      [{
        id: 2, name: 'Wingman 1', fuel: 0.72, missiles: 4, bombs: 4, gun: 511, connected: true,
        order: { kind: 'sead', leaderId: 1, targetId: 1000001, issuedAt: 10, status: 'SEAD', reason: 'SEAD RUN · Type 055 Renhai DDG' },
      }],
      'TN05',
      [],
      true,
      'Type 055 Renhai DDG',
    );
    const fullText = (panel.el as unknown as MockElement).text();
    expect(fullText).toContain('AIR: TN05');
    expect(fullText).toContain('GROUND: Type 055 Renhai DDG');
    expect(fullText).toContain('A/G 4');
    expect(fullText).toContain('MSL 4');
  });

  it('HUD displays the Ground Service banner on an offshore carrier deck (25 km from base) and draws readable text pills', () => {
    const texts: string[] = [];
    let rects = 0;
    const ctx = new Proxy({
      canvas: { width: 1280, height: 720 }, fillStyle: '', strokeStyle: '',
      fillText(label: string) { texts.push(label); },
      fillRect() { rects++; },
      strokeRect() {},
      measureText(label: string) { return { width: label.length * 7 }; },
    }, { get: (target, key) => (key in target ? Reflect.get(target, key) : () => {}) });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener: () => {} });

    const hud = new Hud({ appendChild() {} } as unknown as HTMLElement);
    const ac = new Aircraft(loadAircraftData('f35b'));
    ac.wow = 3;
    const camera = new PerspectiveCamera(70, 1280 / 720, 0.1, 40000);
    const nose = new Vec3(1, 0, 0);
    const ground: GroundPicture = {
      active: false, bombName: '', bombCount: 0, kills: 0, targets: [], selected: null, impact: null,
      home: { direction: nose, range: 25000, bearing: 90 },
      service: {
        active: false, state: 'idle', progress: 0, remaining_s: 0, message: '', duration_s: 30,
        availability: { ready: true, reason: 'ON CARRIER DECK · IDLE · STOPPED' }, fieldIntegrity: null,
      },
    };
    const frame: HudFrame = {
      ac, camera, nose, velocity: nose, aim: null, mode: 'MOUSE AIM', view: 'chase',
      fps: 60, paused: false, limiterOn: true, parkingBrake: true, stickX: 0, stickY: 0,
      showStick: false, gMax: 1, message: '', hint: 'MASTER ARM SAFE · Alt+M ARM WEAPONS · F1 HELP',
      notice: 'MASTER ARM SAFE', coach: '', coachAlpha: 0, contacts: [], radar: null, rwr: null, ground,
    };
    hud.draw(frame);
    expect(texts.some((t) => t.includes('GROUND SERVICE'))).toBe(true);
    expect(texts).toContain('ON CARRIER DECK · IDLE · STOPPED');
    expect(rects).toBeGreaterThanOrEqual(3); // service box + notice pill + hint pill
  });

  it('translates new Quick Fly, QuickHelp, scenario groups, and HUD hints into Chinese', () => {
    setLang('zh');
    expect(tr('Quick mission')).toBe('快捷任务');
    expect(tr('Air-to-Air Combat')).toBe('空战对抗');
    expect(tr('Maritime & Carrier Ops')).toBe('海空反舰与航母起降');
    expect(tr('QUICK CONTROLS · F1 CLOSE')).toBe('快捷键速查 · 按 F1 关闭');
    expect(tr('Click to capture the mouse · F1 Quick controls')).toBe('点击画面以捕获鼠标 · 按 F1 查看快捷键');
    expect(tr('ON CARRIER DECK · IDLE · STOPPED')).toBe('位于航母甲板 · 慢车 · 已停稳');
  });
});
