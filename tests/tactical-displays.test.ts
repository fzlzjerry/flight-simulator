import { describe, expect, it } from 'vitest';
import { TacticalDisplays, warningRows, type TacticalPicture, type RwrPicture } from '../src/ui/TacticalDisplays';

function canvas() {
  const text: string[] = [];
  const rectangles: number[][] = [];
  const context = new Proxy({ canvas: { width: 1280, height: 800 }, fillRect: (...rect: number[]) => rectangles.push(rect), fillText: (s: string) => text.push(s), measureText: (s: string) => ({ width: s.length * 6 }) }, {
    get: (target, key) => key in target ? Reflect.get(target, key) : () => {},
    set: (target, key, value) => Reflect.set(target, key, value),
  }) as unknown as CanvasRenderingContext2D;
  return { displays: new TacticalDisplays(context), text, rectangles };
}
const picture = (): TacticalPicture => ({
  own: { heading: 0, alt: 3000, speed: 250, mach: 0.8, pitch: 0 },
  radar: { name: 'GAME RADAR', on: true, lpi: false, mode: 'CRM', submode: 'TWS', source: 'radar', scale: 40000, az: 1, scanWidth: 1, bars: 3,
    scanAz: 0, scanEl: 0, elevation: 0, searchEl: 0.3, cueAz: 0, follow: '', scanLo: -1, scanHi: 1, coverTop: 6000, coverBottom: 0, channels: 0, maxChannels: 2,
    lockStatus: { state: 'idle', targetId: null, progress: 0, reason: '' } },
  tracks: [], bearings: [], friends: [], missiles: [], threats: [], dlz: null, datalink: { name: 'GAME LINK', members: 1 },
});
describe('tactical display information contracts', () => {
  it('cycles the observation page only for ground pictures and preserves unknown data', () => {
    const c = canvas(), p = picture();
    p.groundObservation = { label: 'Convoy 1', source: 'briefing' };
    c.displays.draw(p, null, 1280, 720, 'metric'); c.displays.cyclePage();
    c.displays.draw(p, null, 1280, 720, 'metric');
    expect(c.text).toEqual(expect.arrayContaining(['EO / GROUND OBSERVATION', 'Convoy 1', 'BRIEFING', 'UNKNOWN']));
    c.displays.cyclePage(); expect(c.displays.page).toBe('sa');
    c.displays.cyclePage(); expect(c.displays.page).toBe('fcr');
    c.displays.cyclePage(); delete p.groundObservation;
    c.displays.draw(p, null, 1280, 720, 'metric'); expect(c.displays.page).toBe('fcr');
    c.text.length = 0; c.displays.drawPage('eo', p, null, 300, 'metric');
    expect(c.text).toContain('No observation');
  });
  it('keeps approaching missiles ahead of six ordinary emitters and shows overflow', () => {
    const pic: RwrPicture = { name: 'RWR', emitters: Array.from({ length: 6 }, (_, id) => ({ id, az: id * 0.2, code: '16', level: 'search', isNew: false })),
      missiles: [{ id: 99, az: 0.5, kind: 'unknown', stale: false, estimatedTime: 8 }] };
    expect(warningRows(pic)[0].id).toBe('m99');
    const c = canvas(); c.displays.draw(null, pic, 1280, 800, 'metric');
    expect(c.text.some((t) => t.startsWith('MSL MSL'))).toBe(true);
    expect(c.text).toContain('+1 OTHER CONTACTS');
    expect(c.text.some((t) => t.startsWith('IR'))).toBe(false);
  });
  it('makes the situation page accessible in a 1280px HUD', () => {
    const c = canvas(), p = picture();
    c.displays.draw(p, null, 1280, 800, 'metric');
    expect(c.text).not.toContain('SA'); c.text.length = 0;
    c.displays.cyclePage(); c.displays.draw(p, null, 1280, 800, 'metric');
    expect(c.text).toContain('SA'); expect(c.text.some((t) => t.includes('GAME LINK'))).toBe(true);
  });
  it.each([[1280, 800], [1920, 1080], [3440, 1384]])('Tab expands and closes the situation view at %ipx', (width, height) => {
    const c = canvas(), p = picture();
    c.displays.draw(p, null, width, height, 'metric');
    expect(c.text).toContain('Tab · EXPAND SA');
    expect(Math.max(...c.rectangles.map((r) => r[2]))).toBeLessThanOrEqual(420);
    c.text.length = c.rectangles.length = 0;
    c.displays.cyclePage(); c.displays.draw(p, null, width, height, 'metric');
    expect(c.text).toContain('SITUATION'); expect(c.text).toContain('Tab · CLOSE');
    expect(Math.max(...c.rectangles.map((r) => r[2]))).toBeGreaterThan(600);
    c.text.length = c.rectangles.length = 0;
    c.displays.cyclePage(); c.displays.draw(p, null, width, height, 'metric');
    expect(c.text).not.toContain('SITUATION'); expect(c.text).toContain('Tab · EXPAND SA');
    expect(Math.max(...c.rectangles.map((r) => r[2]))).toBeLessThanOrEqual(420);
  });
  it('velocity search never presents a known range or launch zone', () => {
    const c = canvas(), p = picture(); p.radar!.submode = 'VS';
    p.dlz = { weapon: 'test', rMin: 10, rMax: 20000, rNe: 8000, range: 12000, closure: 200 };
    c.displays.draw(p, null, 1280, 800, 'metric');
    expect(c.text).toContain('BEARING / CLOSURE · RANGE UNKNOWN');
    expect(c.text.some((t) => /RMAX|RNE|RNG |COV /.test(t))).toBe(false);
  });
  it('shows capture progress separately from the weapon seeker', () => {
    const c = canvas(), p = picture(); p.radar!.lockStatus = { state: 'acquiring', targetId: 12, progress: 0.5, reason: '' };
    c.displays.draw(p, null, 1280, 800, 'metric');
    expect(c.text).toContain('ACQUIRING TN12 50%');
  });
  it('keeps emitter bearings accessible after leaving velocity search for HOJ', () => {
    const c = canvas(), p = picture(); p.radar!.submode = 'VS'; p.radar!.source = 'emitter';
    // No emitter need be in view to verify that the source selector opens the correct page.
    c.displays.draw(p, null, 1280, 800, 'metric');
    expect(c.text).toContain('EMIT'); expect(c.text).not.toContain('BEARING / CLOSURE · RANGE UNKNOWN');
  });
  it('labels stale situation contacts and does not scale the page to an untelemetered missile', () => {
    const c = canvas(), p = picture(); c.displays.cyclePage();
    p.threats = [{ az: 0, dn: 1000, de: 0, range: 1000, source: 'maws', kind: 'unknown', stale: true }];
    p.missiles = [{ az: 0, dn: 250000, de: 0, range: 250000, positionKnown: false, targetId: null, weapon: 'IR', state: 'AWAY', tta: NaN, tti: NaN }];
    c.displays.draw(p, null, 1280, 800, 'metric');
    expect(c.text).toContain('MSL ?'); expect(c.text).toContain('10'); expect(c.text).not.toContain('320');
  });
});
