/** Reproducible CPU benchmark; render/GPU cost is deliberately not inferred from this number. */
import { performance } from 'node:perf_hooks';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { AiPilot } from '../src/control/AiPilot';
import { Aircraft } from '../src/sim/Aircraft';
import { parseAircraft } from '../src/sim/data/load';
import { parseWeapon, type WeaponCatalog } from '../src/sim/data/weaponSchema';
import { trimLevel } from '../src/sim/trim';

const stress = process.argv.includes('--stress');
const world = new Battlespace();
const catalog: WeaponCatalog = {};
for (const name of readdirSync(new URL('../data/weapons/', import.meta.url)).filter((n) => n.endsWith('.json'))) {
  const weapon = parseWeapon(JSON.parse(readFileSync(new URL(`../data/weapons/${name}`, import.meta.url), 'utf8'))); catalog[weapon.id] = weapon;
}
for (let i = 0; i < 5; i++) {
  const id = i % 2 ? 'su27' : 'f16c', north = i ? 10000 : 0, east = i * 700, heading = i ? Math.PI : 0;
  const ac = new Aircraft(parseAircraft(JSON.parse(readFileSync(new URL(`../data/aircraft/${id}.json`, import.meta.url), 'utf8'))));
  ac.loadStores(undefined, catalog);
  const trim = trimLevel(ac, { alt: 3000, V: 220, north, east, heading });
  ac.spawn({ pos: [north, east, -3000], V: 220, heading, alpha: trim.alpha, power: trim.power, u: trim.u });
  const entity = world.add(ac, i ? 1 : 0, id, null);
  const pilot = new AiPilot({ behaviour: 'chase', home: [0, 0], altitude_m: 3000, speed_ms: 220 });
  pilot.reset(entity.ac.cmd.throttle); entity.controller = pilot;
  entity.gun.trigger = stress;
}
world.updateSensors();
for (let i = 0; i < 240; i++) world.step(1 / 240);
const times: number[] = [];
let peakShells = 0;
for (let i = 0; i < 300; i++) {
  const start = performance.now();
  for (let k = 0; k < 4; k++) world.step(1 / 240);
  times.push(performance.now() - start);
  peakShells = Math.max(peakShells, world.shells.length);
}
times.sort((a, b) => a - b);
const result = { scenario: stress ? '5 aircraft, sustained cannon fire' : '5 aircraft, chase, 4 physics ticks/frame', frames: times.length,
  avgMs: times.reduce((a, b) => a + b, 0) / times.length, p95Ms: times[Math.floor(times.length * 0.95)], peakShells,
  finite: world.aircraft.every((e) => Number.isFinite(e.curr.pos.lengthSq())) && world.shells.every((s) => Number.isFinite(s.pos.lengthSq())) };
mkdirSync('tmp', { recursive: true });
writeFileSync(`tmp/combat-${stress ? 'stress' : 'after'}.json`, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
