/**
 * An aircraft carrier of the Queen Elizabeth class — no catapult, no arresting wires: a 284 m ship whose flight deck
 * stands 22.3 m above the sea, about 70 m across, with a ski-jump on the bow and two islands to starboard — steaming
 * at a steady 12 m/s (~23 kn) on a straight course. Only a STOVL jet (the F-35B) operates from it: a rolling take-off
 * off the ski-jump, a vertical landing.
 *
 * The deck's shape was measured from the model drawn (the personal-use QE model, see ASSETS.md; the same numbers
 * shape the procedural stand-in): its edges every 4 m along the ship, the ski-jump's rise along the bow, the islands'
 * footprints and heights. It joins the world through its terrain: `CarrierTerrain` wraps the land and sea height
 * field and returns the deck, the ramp and the islands where the ship is, a runway surface on the deck and the deck's
 * velocity — so the landing gear, the airframe's ground contact, the crash rules and the ditching all treat it as
 * moving ground with no special case. The ship frame: x toward the bow from amidships, y to starboard.
 */
import { SURFACE_UP, type Terrain, type TerrainSurface } from './World';
import { Vec3 } from './math/vec3';

export class Carrier {
  north: number;
  east: number;
  readonly speed: number;
  readonly heading: number;
  /** Sea state (0 = glassy calm, 1..4 = light to rough swell) driving deck heave, pitch and roll. */
  seaState: number;
  /** Current deck vertical heave (m, + up), pitch (rad, + bow up), and roll (rad, + starboard up). */
  heave = 0;
  pitch = 0;
  roll = 0;
  private seaTime = 0;
  static readonly LENGTH = 284;
  /** the flight deck's height above the waterline (m) */
  static readonly DECK = 22.34;
  /** the deck's edges: [x, port edge y, starboard edge y] every 4 m from the stern to the bow (m) */
  static readonly STATIONS: readonly [number, number, number][] = [
    [-136, -27, 23], [-132, -29, 28], [-128, -33, 33], [-124, -35, 34], [-120, -35, 34], [-116, -35, 35], [-112, -35, 35], [-108, -35, 35],
    [-104, -35, 35], [-100, -35, 35], [-96, -35, 35], [-92, -35, 35], [-88, -33, 37], [-84, -35, 37], [-80, -35, 37], [-76, -35, 37],
    [-72, -35, 37], [-68, -35, 36], [-64, -34, 36], [-60, -34, 36], [-56, -35, 37], [-52, -35, 37], [-48, -35, 37], [-44, -35, 37],
    [-40, -35, 35], [-36, -33, 37], [-32, -33, 37], [-28, -33, 37], [-24, -33, 37], [-20, -33, 37], [-16, -35, 33], [-12, -35, 34],
    [-8, -35, 34], [-4, -35, 37], [0, -35, 37], [4, -33, 37], [8, -33, 37], [12, -33, 37], [16, -32, 36], [20, -32, 36],
    [24, -35, 36], [28, -35, 37], [32, -35, 37], [36, -35, 37], [40, -35, 37], [44, -33, 37], [48, -33, 37], [52, -33, 37],
    [56, -33, 37], [60, -33, 37], [64, -33, 36], [68, -33, 36], [72, -24, 32], [76, -24, 30], [80, -21, 28], [84, -21, 28],
    [88, -20, 28], [92, -19, 21], [96, -20, 21], [100, -20, 21], [104, -20, 21], [108, -20, 21], [112, -20, 18], [116, -19, 18],
    [120, -19, 18], [124, -19, 18], [128, -19, 18], [132, -19, 17], [136, -19, 16],
  ];
  /** the ski-jump: the deck's rise above DECK along the bow, [x, rise] (m) — about 6.4 m at the lip, ~8° there */
  static readonly RAMP: readonly [number, number][] = [
    [92, 0], [96, 0.62], [100, 1.14], [104, 1.65], [108, 2.23], [112, 2.81], [116, 3.46], [120, 4.14], [124, 4.87], [128, 5.64], [132, 6.16], [136, 6.4],
  ];
  /** the islands (ship frame, m), their tops above the deck: the aft (flying control) and the forward (bridge) */
  static readonly ISLANDS = [{ x0: -52, x1: -14, y0: 13, y1: 33, h: 30.7 }, { x0: 36, x1: 66, y0: 15, y1: 34, h: 25.4 }];
  private readonly cos: number;
  private readonly sin: number;

  constructor(north: number, east: number, heading: number, speed = 12, seaState = 0) {
    this.north = north; this.east = east; this.heading = heading; this.speed = speed;
    this.seaState = seaState;
    this.cos = Math.cos(heading); this.sin = Math.sin(heading);
  }

  step(dt: number): void {
    this.north += this.cos * this.speed * dt;
    this.east += this.sin * this.speed * dt;
    if (this.seaState > 0) {
      this.seaTime += dt;
      const amp = Math.min(4, Math.max(0, this.seaState)) / 3;
      // Realistic carrier natural periods (~11 s pitch, ~14 s roll, ~9 s heave)
      this.heave = amp * (0.65 * Math.sin(this.seaTime * 0.68) + 0.25 * Math.sin(this.seaTime * 1.15 + 1.1));
      this.pitch = amp * (0.016 * Math.sin(this.seaTime * 0.56 + 0.4) + 0.006 * Math.sin(this.seaTime * 0.92));
      this.roll = amp * (0.032 * Math.sin(this.seaTime * 0.44 + 0.9) + 0.011 * Math.sin(this.seaTime * 0.78 + 2.1));
    } else {
      this.heave = this.pitch = this.roll = 0;
    }
  }

  get velocity(): [number, number] { return [this.cos * this.speed, this.sin * this.speed]; }

  /** north/east → ship frame (x to the bow from amidships, y to starboard) */
  toShip(n: number, e: number): [number, number] {
    const dn = n - this.north, de = e - this.east;
    return [dn * this.cos + de * this.sin, -dn * this.sin + de * this.cos];
  }
  toWorld(x: number, y: number): [number, number] { return [this.north + x * this.cos - y * this.sin, this.east + x * this.sin + y * this.cos]; }

  /** the deck's port and starboard edges at x (interpolated between stations), or null beyond the deck's ends */
  static edges(x: number): [number, number] | null {
    const S = Carrier.STATIONS, first = S[0][0], last = S[S.length - 1][0];
    if (x < first - 2 || x > last + 2) return null;
    const f = Math.min(Math.max((x - first) / 4, 0), S.length - 1), i = Math.min(Math.floor(f), S.length - 2), t = f - i;
    return [S[i][1] + (S[i + 1][1] - S[i][1]) * t, S[i][2] + (S[i + 1][2] - S[i][2]) * t];
  }

  /** the ski-jump's rise at x (0 off the ramp) */
  static rise(x: number): number {
    const R = Carrier.RAMP;
    const toe = 2 * R[0][0] - R[2][0];
    if (x < R[2][0]) return R[2][1] * (Math.max(0, x - toe) / (R[2][0] - toe)) ** 2;
    if (x >= R[R.length - 1][0]) return R[R.length - 1][1];
    const i = Math.floor((x - R[0][0]) / 4), t = (x - R[i][0]) / 4;
    return R[i][1] + (R[i + 1][1] - R[i][1]) * t;
  }

  static rampSlope(x: number): number {
    const r = Carrier.RAMP, toe = 2 * r[0][0] - r[2][0];
    if (x < r[2][0]) return 2 * r[2][1] * Math.max(0, x - toe) / (r[2][0] - toe) ** 2;
    if (x >= r[r.length - 1][0]) return 0;
    const i = Math.floor((x - r[0][0]) / 4);
    return (r[i + 1][1] - r[i][1]) / 4;
  }

  onDeck(n: number, e: number): boolean {
    const [x, y] = this.toShip(n, e), ed = Carrier.edges(x);
    return !!ed && y >= ed[0] && y <= ed[1];
  }

  /** the surface height of the ship at (n, e) — deck, ramp or island top, with sea-state heave/pitch/roll — or null off the ship */
  heightAt(n: number, e: number): number | null {
    const [x, y] = this.toShip(n, e), ed = Carrier.edges(x);
    if (!ed || y < ed[0] || y > ed[1]) return null;
    const motion = this.heave + x * Math.sin(this.pitch) + y * Math.sin(this.roll);
    for (const i of Carrier.ISLANDS) if (x >= i.x0 && x <= i.x1 && y >= i.y0 && y <= i.y1) return Carrier.DECK + i.h + motion;
    return Carrier.DECK + Carrier.rise(x) + motion;
  }

  /** where a jet starts on the deck: `fromBow` metres aft of the ramp's lip, `across` to starboard, facing the bow */
  spot(fromBow: number, across = -6): { north: number; east: number; heading: number } {
    const [north, east] = this.toWorld(Carrier.RAMP[Carrier.RAMP.length - 1][0] - fromBow, across);
    return { north, east, heading: this.heading };
  }
}

/** the world's height field with a carrier on it (when there is one) */
export class CarrierTerrain implements Terrain {
  readonly maxHeight: number;
  constructor(private readonly base: Terrain, public carrier: Carrier | null = null) {
    this.maxHeight = Math.max(base.maxHeight ?? 4000, Carrier.DECK + Math.max(...Carrier.ISLANDS.map((i) => i.h)));
  }
  heightAt(n: number, e: number): number { return this.carrier?.heightAt(n, e) ?? this.base.heightAt(n, e); }
  normalAt(n: number, e: number): Vec3 {
    const c = this.carrier;
    if (!c?.onDeck(n, e)) return this.base.normalAt?.(n, e) ?? SURFACE_UP;
    const [x, y] = c.toShip(n, e);
    const onIsland = Carrier.ISLANDS.some(i => x >= i.x0 && x <= i.x1 && y >= i.y0 && y <= i.y1);
    const dhdx = (onIsland ? 0 : Carrier.rampSlope(x)) + Math.sin(c.pitch);
    const dhdy = Math.sin(c.roll);
    if (Math.abs(dhdx) < 1e-9 && Math.abs(dhdy) < 1e-9) return SURFACE_UP;
    const cos = Math.cos(c.heading), sin = Math.sin(c.heading);
    const dhDn = dhdx * cos - dhdy * sin;
    const dhDe = dhdx * sin + dhdy * cos;
    return new Vec3(-dhDn, -dhDe, -1).normalize();
  }
  surfaceAt(n: number, e: number): TerrainSurface {
    return this.carrier?.onDeck(n, e) ? 'runway' : this.base.surfaceAt?.(n, e) ?? 'ground';
  }
  /** the ground's own velocity north/east (m/s): the ship's on its deck, none elsewhere */
  surfaceVelocity(n: number, e: number): [number, number] | null { return this.carrier?.onDeck(n, e) ? this.carrier.velocity : this.base.surfaceVelocity?.(n, e) ?? null; }
  /**
   * the velocity a STOVL hover holds over (the ship's, within 500 m of it and 300 m above its deck — a ship-relative
   * hover — else none)
   */
  hoverReference(n: number, e: number, alt: number): [number, number] | null {
    const c = this.carrier;
    if (!c || alt > Carrier.DECK + 300) return null;
    const [x, y] = c.toShip(n, e);
    return Math.hypot(x, y) < 500 ? c.velocity : null;
  }
}
