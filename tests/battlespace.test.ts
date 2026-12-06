import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { trimLevel } from '../src/sim/trim';
import { neutralCommand, type PilotCommand } from '../src/sim/control';
import { Battlespace, type AircraftController, type AircraftEntity } from '../src/sim/combat/Battlespace';
import { AiPilot } from '../src/control/AiPilot';
import { loadAircraftData } from './helpers/load';
import { DEG, RAD } from '../src/sim/units';
import { Instructor } from '../src/control/Instructor';
import { Vec3 } from '../src/sim/math/vec3';

const DT = 1 / 240;

/** an aircraft trimmed in level flight at (n, e, alt) heading `hdg` (rad), and its trim lever */
function spawned(id: string, n: number, e: number, alt: number, V: number, hdg: number): { ac: Aircraft; lever: number } {
  const ac = new Aircraft(loadAircraftData(id));
  const r = trimLevel(ac, { alt, V, heading: hdg, north: n, east: e });
  ac.spawn({ pos: [n, e, -alt], V, heading: hdg, alpha: r.alpha, beta: r.beta, power: r.power, u: r.u });
  ac.freezeFuel = true;
  return { ac, lever: r.lever };
}

/** holds a fixed stick/throttle (a target flying straight and level) */
class Fixed implements AircraftController {
  constructor(private readonly c: PilotCommand) {}
  command(): PilotCommand {
    return this.c;
  }
}

/** a level turn at a steady turn rate (rad/s), flown with the instructor */
class Turning implements AircraftController {
  private readonly ins = new Instructor();
  private readonly aim = new Vec3();
  private t = 0;
  constructor(
    private readonly h0: number,
    private readonly rate: number,
    private readonly lever: number,
  ) {}
  command(self: AircraftEntity, _w: Battlespace, dt: number): PilotCommand {
    this.t += dt;
    const h = this.h0 + this.rate * (this.t + 3);
    this.aim.set(Math.cos(h), Math.sin(h), 0);
    const o = this.ins.update(this.aim, self.ac, dt, true);
    return { ...neutralCommand(), throttle: this.lever, pitch: o.pitch, roll: o.roll, yaw: o.yaw, pitchByInstructor: true };
  }
}

const run = (b: Battlespace, T: number, each?: (t: number) => void) => {
  for (let i = 0; i < Math.round(T / DT); i++) {
    b.step(DT);
    each?.((i + 1) * DT);
  }
};

describe('Battlespace and AI pilot', () => {
  it('clears a ground designation when its owner ejects, is destroyed, or leaves', () => {
    for (const reason of ['eject', 'destroy', 'remove']) {
      const b = new Battlespace();
      const { ac } = spawned('f16c', 0, 0, 3000, 220, 0);
      const owner = b.add(ac, 0, 'pilot', null);
      b.ground.lasers.set(owner.id, new Vec3(1, 2, 0));
      if (reason === 'eject') b.eject(owner);
      else if (reason === 'destroy') { ac.damage.hitModule('cockpit', 1); b.step(DT); }
      else b.remove(owner);
      expect(b.ground.lasers.has(owner.id)).toBe(false);
    }
  });
  it('patrol: a bot flies its orbit at its altitude for two minutes', () => {
    const b = new Battlespace();
    const { ac, lever } = spawned('f16c', 0, 6000, 4000, 220, Math.PI / 2 + Math.PI / 2);
    const pilot = new AiPilot({ behaviour: 'patrol', home: [0, 0], orbitRadius_m: 6000, altitude_m: 4000, speed_ms: 220 });
    pilot.reset(lever);
    const bot = b.add(ac, 1, 'bot', pilot);
    let altErr = 0,
      rMin = Infinity,
      rMax = 0;
    run(b, 120, (t) => {
      if (t < 30) return;
      const p = bot.curr.pos;
      altErr = Math.max(altErr, Math.abs(-p.z - 4000));
      const r = Math.hypot(p.x, p.y);
      rMin = Math.min(rMin, r);
      rMax = Math.max(rMax, r);
    });
    console.log(`REPORT AI patrol f16c: altitude within ±${altErr.toFixed(0)} m, orbit radius ${rMin.toFixed(0)}–${rMax.toFixed(0)} m`);
    expect(ac.crashed).toBe(false);
    expect(altErr).toBeLessThan(300);
    expect(rMin).toBeGreaterThan(4500);
    expect(rMax).toBeLessThan(7500);
  });

  for (const [id, tid] of [
    ['f16c', 'su27'],
    ['j20', 'f22a'],
  ] as const)
    it(`chase: a ${id} bot closes on a ${tid} in a level turn and stays behind it without flying past`, () => {
      const b = new Battlespace();
      const tgt = spawned(tid, 0, 0, 5000, 200, 0);
      // the target: a steady level turn at 6°/s (≈ 2.4 g at 200 m/s), on the player's team, at military power
      const target = b.add(tgt.ac, 0, 'target', new Turning(0, 6 * DEG, 1.0));
      const botA = spawned(id, -6000, -1500, 5200, 250, 0);
      const pilot = new AiPilot({ behaviour: 'chase', home: [0, 0], altitude_m: 5000, speed_ms: 260 });
      pilot.reset(botA.lever);
      const bot = b.add(botA.ac, 1, 'bot', pilot);
      // the turn: bank the target first (roll stick for 1.5 s), then hold the pull
      let rClose = Infinity,
        tClose = NaN,
        passed = 0;
      run(b, 90, (t) => {
        if (process.env.TRACE && Math.round(t * 240) % 1200 === 0)
          console.log(t.toFixed(0), 'r', Math.hypot(target.curr.pos.x - bot.curr.pos.x, target.curr.pos.y - bot.curr.pos.y).toFixed(0), 'V', bot.ac.obs.V.toFixed(0), 'tgtV', target.ac.obs.V.toFixed(0), 'alt', bot.ac.obs.alt.toFixed(0), 'tgtAlt', target.ac.obs.alt.toFixed(0), 'hdg', (bot.ac.obs.heading * RAD).toFixed(0), 'tgtHdg', (target.ac.obs.heading * RAD).toFixed(0), 'want', pilot.speedWanted.toFixed(0), 'thr', bot.ac.cmd.throttle.toFixed(2));
        const r = Math.hypot(target.curr.pos.x - bot.curr.pos.x, target.curr.pos.y - bot.curr.pos.y, target.curr.pos.z - bot.curr.pos.z);
        if (r < 2000 && Number.isNaN(tClose)) tClose = t;
        if (t > 40) rClose = Math.min(rClose, r);
        // flown past: the target behind the bot's wing line while close
        const fwd = bot.curr.quat.rotate(new Vec3(1, 0, 0));
        const along = (target.curr.pos.x - bot.curr.pos.x) * fwd.x + (target.curr.pos.y - bot.curr.pos.y) * fwd.y + (target.curr.pos.z - bot.curr.pos.z) * fwd.z;
        if (t > 40 && r < 1500 && along < 0) passed += DT;
      });
      console.log(`REPORT AI chase ${id} → ${tid}: within 2 km at ${tClose.toFixed(0)} s, closest after 40 s ${rClose.toFixed(0)} m, time in front of the target ${passed.toFixed(1)} s, bank ${(bot.ac.obs.roll * RAD).toFixed(0)}°`);
      expect(bot.ac.crashed).toBe(false);
      expect(tClose).toBeLessThan(45);
      expect(rClose).toBeLessThan(1500);
      expect(passed).toBeLessThan(5);
    });

  it('terrain: chasing a target down at 60 m, the bot stays clear of the ground', () => {
    const b = new Battlespace();
    const tgt = spawned('f16c', 0, 0, 60, 200, 0);
    b.add(tgt.ac, 0, 'target', new Fixed({ ...neutralCommand(), throttle: tgt.lever }));
    const botA = spawned('su27', -4000, 0, 800, 230, 0);
    const pilot = new AiPilot({ behaviour: 'chase', home: [0, 0], altitude_m: 800, speed_ms: 240 });
    pilot.reset(botA.lever);
    const bot = b.add(botA.ac, 1, 'bot', pilot);
    let minAlt = Infinity;
    run(b, 60, () => (minAlt = Math.min(minAlt, -bot.curr.pos.z)));
    console.log(`REPORT AI terrain: lowest ${minAlt.toFixed(0)} m above sea level (flat ground at 0)`);
    expect(bot.ac.crashed).toBe(false);
    expect(minAlt).toBeGreaterThan(100);
  });

  it('snapshot: plain data that survives JSON', () => {
    const b = new Battlespace();
    const a = spawned('f16c', 100, 200, 3000, 200, 0.5);
    b.add(a.ac, 0, 'player', null);
    const c = spawned('su27', -100, 0, 3500, 220, 1.0);
    b.add(c.ac, 1, 'bot', new Fixed({ ...neutralCommand(), throttle: c.lever }));
    run(b, 1);
    const snap = b.snapshot();
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
    expect(snap.aircraft.map((x) => [x.id, x.team, x.type])).toEqual([
      [1, 0, 'f16c'],
      [2, 1, 'su27'],
    ]);
    // the player's aircraft (no controller) is not stepped by the battlespace
    expect(snap.aircraft[0].pos[0]).toBeCloseTo(100, 6);
    expect(snap.aircraft[1].pos[0]).not.toBeCloseTo(-100, 0);
  });
});

export type { AircraftEntity };
