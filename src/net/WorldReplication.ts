/** Host-owned ground world. A manifest creates concrete targets/sites/tankers; 10 Hz frames place their replicas.
 * The shooter's bombs fly there, while burst and cannon claims are applied only on the host. */
import type { Battlespace } from '../sim/combat/Battlespace';
import type { World } from '../sim/World';
import type { WeaponCatalog } from '../sim/data/weaponSchema';
import { GameBomb, type GroundEvent, type GroundTargetSpec } from '../sim/combat/GroundCombat';
import { GameGroundProjectile } from '../sim/combat/GroundFire';
import { Shell, artilleryCharge } from '../sim/combat/Artillery';
import { SamSite, SAM_SYSTEMS, type SamRemoteState, type SamSystemId } from '../sim/combat/SamSite';
import { Tanker, type TankerOccupancy } from '../sim/combat/Tanker';
import type { StructureSnapshot } from '../sim/combat/AirfieldStructures';
import { Vec3 } from '../sim/math/vec3';
import { Quat } from '../sim/math/quat';
import { boxDistance } from '../sim/combat/Missile';
import type { ScenarioId } from '../sim/combat/Scenario';
import type { NetEvent } from './protocol';

type V = [number, number, number];
type Q = [number, number, number, number];
interface TargetFrame { id: number; pos: V; vel: V; heading: number; aim: number; spin: number; health: number; rounds: number; escaped?: boolean }
interface TankerFrame { id: number; pos: V; vel: V; quat: Q; heading: number; bank: number; boom: Omit<Tanker['boom'], 'occupiedBy'>; drogues: { left: V; right: V }; occupancy?: TankerOccupancy }
export interface WorldFrame {
  revision: number; t: number; targets: TargetFrame[]; sams: { id: number; state: SamRemoteState }[]; tankers: TankerFrame[];
  structures: StructureSnapshot; kills: [number, number][];
}
export interface WorldManifest {
  revision: number; generation: number; seed: number; scenario: { id: ScenarioId; seed: number };
  targets: { id: number; spec: GroundTargetSpec }[];
  sams: { id: number; system: SamSystemId; team: number; north: number; east: number; heading: number; parts: number[] }[];
  tankers: { id: number; team: number; north: number; east: number; altitude: number; heading: number; speed: number; leg: number }[];
  frame: WorldFrame;
}
export interface BombFrame { id: number; owner: number; weapon: string; pos: V; vel: V; quat: Q; age: number }
interface ReplicationHooks {
  send(event: NetEvent, to?: number): void;
  schedule(t: number, apply: () => void, from: number): void;
  mine(id: number): boolean;
  ownerSlot(id: number): number;
  host(): number;
  /** Host-confirmed ground score, with a stable target key to suppress duplicate reports. */
  destroyed(killer: number, weapon: string, name: string, team: number, key: string, run: number): void;
}

export class WorldReplication {
  private revision = 0;
  private topology = '';
  private generation = -1;
  private receivedGeneration = -1;
  private eventCursor = 0;
  private structureCursor = 0;
  private steps = 0;
  private hadBombs = false;
  private readonly frames: WorldFrame[] = [];
  private readonly bombFrames = new Map<number, { t: number; list: BombFrame[] }[]>();
  private readonly bursts = new Set<string>();
  refusedClaims = 0;

  constructor(private readonly battle: Battlespace, private readonly world: World, private readonly catalog: WeaponCatalog, private readonly hooks: ReplicationHooks) {}

  connect(host: boolean): void {
    const g = this.battle.ground;
    g.mode = host ? 'authority' : 'replica';
    g.allocateBomb = () => this.battle.newId();
    g.networkTime = () => this.battle.netTime;
    g.claimBurst = (c) => this.hooks.send({ k: 'ground-burst', c }, this.hooks.host());
    g.claimGun = (c) => this.hooks.send({ k: 'ground-gun', c }, this.hooks.host());
    g.claimAirHit = (source, target, weapon, pos, part, dose) => {
      const local = target.curr.quat.rotateInverse(Vec3.sub(pos, target.curr.pos)).add(target.ac.massModel.cg);
      this.battle.claims?.gunHit({ target: target.id, owner: source.id, ownerTeam: source.team, weapon, pos: pos.toArray(), local: local.toArray(), part, dose,
        time: this.battle.netTime - this.battle.playbackDelay });
    };
  }

  disconnect(): void {
    const g = this.battle.ground;
    g.mode = 'authority'; g.allocateBomb = null; g.claimBurst = g.claimGun = null; g.claimAirHit = undefined;
    g.networkTime = () => g.time;
  }

  /** Exactly every 24 physics steps, independent of the 24 Hz aircraft stream. */
  step(): void {
    const b = this.battle, g = b.ground;
    if (g.generation !== this.generation) {
      this.generation = g.generation; this.eventCursor = this.structureCursor = 0; this.topology = '';
    }
    if (b.worldAuthority) {
      const topology = [g.generation, g.targets.map((t) => t.id).join(','), b.sams.map((s) => s.id).join(','), b.tankers.map((t) => t.id).join(',')].join('/');
      if (topology !== this.topology) { this.topology = topology; this.revision++; this.hooks.send({ k: 'world-manifest', manifest: this.manifest() }); }
      this.placeBombs();
    } else this.place();
    for (const e of g.events) {
      if (e.id <= this.eventCursor) continue;
      this.eventCursor = e.id;
      if (e.net || e.kind === 'release-rejected') continue;
      this.hooks.send({ k: 'ground-event', e, t: b.netTime - (g.time - e.time) });
      if (b.worldAuthority && e.kind === 'destroyed' && !e.artillery) {
        const target = g.targets.find((t) => t.id === e.target);
        if (target) this.hooks.destroyed(e.source, e.weapon, target.name, target.team, `target:${target.id}`, this.revision);
      }
    }
    if (b.worldAuthority) for (; this.structureCursor < g.structures.events.length; this.structureCursor++) {
      const e = g.structures.events[this.structureCursor];
      this.hooks.send({ k: 'building', e });
      if (e.source !== undefined && e.team !== undefined) this.hooks.destroyed(e.source, e.weapon ?? 'bomb', `${e.field} ${e.kind}`, e.team, e.key, this.revision);
    }
    if (++this.steps % 24 !== 0) return;
    if (b.worldAuthority && (g.targets.length || b.sams.length || b.tankers.length || g.structures.snapshot().health.length)) this.hooks.send({ k: 'world-state', frame: this.snapshot() });
    const list = g.bombs.filter((bomb) => !bomb.ghost).map((bomb): BombFrame => ({ id: bomb.id, owner: bomb.owner.id, weapon: bomb.data.id,
      pos: bomb.pos.toArray(), vel: bomb.vel.toArray(), quat: [bomb.quat.w, bomb.quat.x, bomb.quat.y, bomb.quat.z], age: bomb.age }));
    // An empty frame also retires the owner's previous bombs, even if their expiry arrived before a late state.
    if (list.length || this.hadBombs) this.hooks.send({ k: 'bombs', list, t: b.netTime });
    this.hadBombs = list.length > 0;
  }

  resend(to: number): void { if (this.battle.worldAuthority) this.hooks.send({ k: 'world-manifest', manifest: this.manifest() }, to); }
  removePeer(slot: number): void {
    if (slot === this.hooks.host() && !this.battle.worldAuthority) {
      this.revision = 0;
      this.receivedGeneration = -1;
      this.frames.length = 0;
    }
    this.bombFrames.delete(slot);
    for (const bomb of this.battle.ground.bombs) if (bomb.ghost && this.hooks.ownerSlot(bomb.id) === slot) bomb.dead = true;
  }

  private manifest(): WorldManifest {
    const b = this.battle;
    return { revision: this.revision, generation: b.ground.generation, seed: b.seed, scenario: { id: b.scenario.id, seed: b.scenario.seed },
      targets: b.ground.targets.map((t) => ({ id: t.id, spec: t.specification() })),
      sams: b.sams.map((s) => ({ id: s.id, system: s.system.id, team: s.team, north: s.north, east: s.east, heading: s.heading, parts: s.parts.map((p) => p.target.id) })),
      tankers: b.tankers.map((t) => ({ id: t.id, team: t.team, north: t.pos.x, east: t.pos.y, altitude: t.altitude, heading: t.heading, speed: t.speed, leg: t.leg_m })), frame: this.snapshot() };
  }
  private snapshot(): WorldFrame {
    const b = this.battle;
    return { revision: this.revision, t: b.netTime,
      targets: b.ground.targets.map((t) => ({ id: t.id, pos: t.pos.toArray(), vel: t.vel.toArray(), heading: t.heading, aim: t.aim, spin: t.spin, rounds: t.rounds, health: t.health, escaped: t.escaped })),
      sams: b.sams.map((s) => ({ id: s.id, state: s.remoteState() })),
      tankers: b.tankers.map((t) => ({ id: t.id, pos: t.pos.toArray(), vel: t.vel.toArray(), quat: [t.quat.w, t.quat.x, t.quat.y, t.quat.z], heading: t.heading, bank: t.bank,
        boom: { elevation: t.boom.elevation, azimuth: t.boom.azimuth, length: t.boom.length },
        drogues: { left: t.drogues.left.pos.toArray(), right: t.drogues.right.pos.toArray() }, occupancy: t.occupancySnapshot() })),
      structures: b.ground.structures.snapshot(), kills: b.ground.killSnapshot() };
  }

  /** Returns true for world messages; every mutation is checked against its owner before applying. */
  receive(from: number, ev: NetEvent): boolean {
    const b = this.battle, g = b.ground, host = from === this.hooks.host();
    switch (ev.k) {
      case 'world-manifest': if (host && !b.worldAuthority) this.applyManifest(ev.manifest); return true;
      case 'world-state':
        if (host && !b.worldAuthority && ev.frame.revision === this.revision) this.addFrame(ev.frame);
        return true;
      case 'ground-burst': {
        if (!b.worldAuthority || this.hooks.ownerSlot(ev.c.owner) !== from) return true;
        const c = ev.c, data = this.catalog[c.weapon], key = `${c.owner}:${c.bomb}`;
        if (this.bursts.has(key)) return true;
        if (!data || data.kind !== 'bomb' || !finite(c.pos) || !Number.isFinite(c.time) || Math.abs(c.time - b.netTime) > 2) { this.refusedClaims++; return true; }
        const direct = g.targets.find((t) => t.id === c.direct) ?? null, pos = Vec3.from(c.pos);
        if (direct && boxDistance(pos, direct.pos, direct.half) > data.gameplay.hitRadius_m + 20) { this.refusedClaims++; return true; }
        this.bursts.add(key); if (this.bursts.size > 512) this.bursts.delete(this.bursts.values().next().value!);
        g.areaDamageAt(pos, data, b.ownerById(c.owner, c.ownerTeam), c.bomb, direct);
        return true;
      }
      case 'ground-gun': {
        if (!b.worldAuthority || this.hooks.ownerSlot(ev.c.owner) !== from) return true;
        const c = ev.c, pos = Vec3.from(c.pos), target = g.targets.find((t) => t.id === c.target);
        if (!finite(c.pos) || !Number.isFinite(c.points) || c.points <= 0 || !Number.isFinite(c.calibre) || c.calibre <= 0 || !Number.isFinite(c.time) || Math.abs(c.time - b.netTime) > 2) { this.refusedClaims++; return true; }
        const owner = b.ownerById(c.owner, c.ownerTeam), points = Math.min(c.points, 100), calibre = Math.min(c.calibre, 57);
        if (target && boxDistance(pos, target.pos, target.half) <= 20) g.resolveDamage({ target, pos, fraction: 1 }, owner, c.weapon, points, calibre);
        else if (c.building && g.structures.at(pos, 20) === c.building) g.structures.gunHit(c.building, points, calibre, g.time, { id: owner.id, team: owner.team, weapon: c.weapon });
        else this.refusedClaims++;
        return true;
      }
      case 'arm-warning':
        if (b.worldAuthority && this.hooks.ownerSlot(ev.bomb) === from) for (const s of b.sams) if (s.parts.some((p) => p.target.id === ev.target)) s.warnArm(b, ev.bomb);
        return true;
      case 'ground-event':
        if (this.hooks.ownerSlot(ev.e.source) !== from) return true;
        // Only the host reports ground damage, AAA and artillery; a client reports its own weapon's flight effects.
        if (!host && !['release', 'detonation', 'expired'].includes(ev.e.kind)) return true;
        this.hooks.schedule(ev.t, () => this.applyEvent(ev.e), from);
        return true;
      case 'building':
        if (host && !b.worldAuthority) {
          g.structures.ruins.set(ev.e.key, true);
          if (!g.structures.events.some((e) => e.key === ev.e.key)) g.structures.events.push({ ...ev.e, time: g.time });
        }
        return true;
      case 'bombs': {
        if (ev.list.some((r) => this.hooks.ownerSlot(r.id) !== from || this.hooks.ownerSlot(r.owner) !== from)) return true;
        let frames = this.bombFrames.get(from);
        if (!frames) this.bombFrames.set(from, frames = []);
        frames.push({ t: ev.t, list: ev.list }); if (frames.length > 12) frames.shift();
        return true;
      }
      default: return false;
    }
  }

  private applyManifest(m: WorldManifest): void {
    if (m.revision < this.revision) return;
    const b = this.battle, g = b.ground;
    if (m.generation !== this.receivedGeneration) {
      this.receivedGeneration = m.generation;
      g.reset(); b.sams.length = 0; b.tankers.length = 0; b.awacs.length = 0; b.iads.reset(); this.frames.length = 0; this.bombFrames.clear();
    } else {
      // Keep object identity: seekers can be holding these targets while another target is added.
      for (let i = g.targets.length - 1; i >= 0; i--) if (!m.targets.some((t) => t.id === g.targets[i].id)) g.targets.splice(i, 1);
      for (let i = b.sams.length - 1; i >= 0; i--) if (!m.sams.some((s) => s.id === b.sams[i].id)) b.sams.splice(i, 1);
      for (let i = b.tankers.length - 1; i >= 0; i--) if (!m.tankers.some((t) => t.id === b.tankers[i].id)) b.tankers.splice(i, 1);
      if (m.revision !== this.revision) this.frames.length = 0;
    }
    this.revision = m.revision;
    b.seed = m.seed;
    for (const t of m.targets) if (!g.targets.some((x) => x.id === t.id)) g.addTarget(t.spec, this.world.terrain, t.id);
    for (const s of m.sams) if (!b.sams.some((x) => x.id === s.id)) {
      const system = SAM_SYSTEMS[s.system], missile = this.catalog[system.missile];
      if (missile?.kind === 'missile') b.sams.push(new SamSite(s.id, s.team, system, missile, s.north, s.east, s.heading, g, this.world, s.parts));
    }
    for (const t of m.tankers) if (!b.tankers.some((x) => x.id === t.id)) b.tankers.push(new Tanker(t.id, t.team, t.north, t.east, t.altitude, t.heading, t.speed, t.leg, this.world));
    this.addFrame(m.frame); this.place();
  }

  private addFrame(f: WorldFrame): void {
    this.frames.push(f); if (this.frames.length > 12) this.frames.shift();
    const g = this.battle.ground;
    for (const s of f.targets) {
      const target = g.targets.find((t) => t.id === s.id);
      if (!target) continue;
      target.health = s.health;
      if (typeof s.escaped === 'boolean') target.applyRemoteEscaped?.(s.escaped);
    }
    g.structures.apply(f.structures); g.applyKills(f.kills);
  }

  /** Positions at the same playback time as remote aircraft; extrapolation is capped at 200 ms. */
  private place(): void {
    const b = this.battle, t = b.netTime - b.playbackDelay, pair = sample(this.frames, t);
    if (pair) {
      const [a, z, f, gap] = pair;
      for (const s of a.targets) {
        const target = b.ground.targets.find((x) => x.id === s.id), end = z.targets.find((x) => x.id === s.id) ?? s;
        if (!target) continue;
        Vec3.lerp(Vec3.from(s.pos), Vec3.from(end.pos), f, target.pos).addScaled(Vec3.from(s.vel), gap);
        target.vel.set(...s.vel); target.heading = angle(s.heading, end.heading, f); target.aim = angle(s.aim, end.aim, f); target.spin = angle(s.spin, end.spin, f); target.rounds = s.rounds;
      }
      for (const s of a.sams) b.sams.find((x) => x.id === s.id)?.applyRemote(s.state, b.aircraft);
      for (const s of a.tankers) {
        const tanker = b.tankers.find((x) => x.id === s.id), end = z.tankers.find((x) => x.id === s.id) ?? s;
        if (!tanker) continue;
        tanker.prevPos.copy(tanker.pos); tanker.prevQuat.copy(tanker.quat);
        Vec3.lerp(Vec3.from(s.pos), Vec3.from(end.pos), f, tanker.pos).addScaled(Vec3.from(s.vel), gap);
        Quat.slerp(new Quat(...s.quat), new Quat(...end.quat), f, tanker.quat);
        if (Vec3.sub(tanker.prevPos, tanker.pos).length() > 30) { tanker.prevPos.copy(tanker.pos); tanker.prevQuat.copy(tanker.quat); }
        tanker.vel.set(...s.vel); tanker.heading = angle(s.heading, end.heading, f); tanker.bank = s.bank; Object.assign(tanker.boom, s.boom);
        tanker.drogues.left.pos.set(...s.drogues.left); tanker.drogues.right.pos.set(...s.drogues.right);
        if (s.occupancy) tanker.applyOccupancy(s.occupancy);
      }
    }
    this.placeBombs(t);
  }

  /** Both host and guests see other players' bombs, with no guidance or damage running on their replicas. */
  placeBombs(t = this.battle.netTime - this.battle.playbackDelay): void {
    const g = this.battle.ground;
    for (const [slot, frames] of this.bombFrames) {
      const pair = sample(frames, t); if (!pair) continue;
      const [a, z, f, gap] = pair, ids = new Set(a.list.map((r) => r.id));
      for (let i = g.bombs.length - 1; i >= 0; i--) if (g.bombs[i].ghost && this.hooks.ownerSlot(g.bombs[i].id) === slot && !ids.has(g.bombs[i].id)) g.bombs.splice(i, 1);
      for (const s of a.list) {
        const owner = this.battle.aircraft.find((e) => e.id === s.owner), data = this.catalog[s.weapon];
        if (!owner || data?.kind !== 'bomb') continue;
        let bomb = g.bombs.find((x) => x.id === s.id);
        if (!bomb) { bomb = new GameBomb(s.id, owner, data, Vec3.from(s.pos), Vec3.from(s.vel)); bomb.ghost = true; g.bombs.push(bomb); }
        const end = z.list.find((x) => x.id === s.id) ?? s;
        bomb.prevPos.copy(bomb.pos); bomb.prevQuat.copy(bomb.quat);
        Vec3.lerp(Vec3.from(s.pos), Vec3.from(end.pos), f, bomb.pos).addScaled(Vec3.from(s.vel), gap);
        Quat.slerp(new Quat(...s.quat), new Quat(...end.quat), f, bomb.quat); bomb.vel.set(...s.vel); bomb.age = s.age + gap;
        if (Vec3.sub(bomb.pos, bomb.prevPos).length() > 30) { bomb.prevPos.copy(bomb.pos); bomb.prevQuat.copy(bomb.quat); }
      }
    }
  }

  private applyEvent(e: GroundEvent): void {
    const g = this.battle.ground;
    g.injectEvent(e);
    const source = g.targets.find((t) => t.id === e.source);
    if (source && e.velocity && e.projectile !== undefined) {
      if (e.kind === 'ground-fire' && !g.projectiles.some((p) => p.id === e.projectile)) g.projectiles.push(new GameGroundProjectile(e.projectile, source, e.target ?? -1, Vec3.from(e.pos), Vec3.from(e.velocity)));
      if (e.kind === 'artillery' && !g.shells.some((p) => p.id === e.projectile)) g.shells.push(new Shell(e.projectile, source, e.weapon, artilleryCharge(e.weapon) ?? 0, Vec3.from(e.pos), Vec3.from(e.velocity)));
    }
  }
}

function finite(p: V): boolean { return p.length === 3 && p.every(Number.isFinite); }
function angle(a: number, b: number, f: number): number { return a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * f; }
function sample<T extends { t: number }>(frames: readonly T[], t: number): [T, T, number, number] | null {
  if (!frames.length) return null;
  let a = frames[0], z = a;
  for (const frame of frames) { if (frame.t <= t) a = frame; else { z = frame; break; } z = a; }
  const f = z.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (z.t - a.t))) : 0;
  return [a, z, f, z === a ? Math.max(0, Math.min(0.2, t - a.t)) : 0];
}
