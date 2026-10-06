/**
 * An aircraft carrier of the Queen Elizabeth class — no catapult, no arresting wires: a 280 × 60 m flight deck 20 m
 * above the sea with a 12° ski-jump at the bow and two islands on the starboard side — steaming at a steady 12 m/s
 * (~23 kn) on a straight course. Only a STOVL jet (the F-35B) operates from it: a short rolling take-off off the
 * ski-jump, a vertical landing.
 *
 * It joins the world through its terrain: `CarrierTerrain` wraps the land and sea height field and returns the deck,
 * the ramp and the islands where the ship is, a runway surface on the deck and the deck's velocity — so the landing
 * gear, the airframe's ground contact, the crash rules and the ditching all treat it as moving ground with no special
 * case. The ship frame: x toward the bow from the deck's middle, y to starboard.
 */
import type { Terrain } from './World';

export class Carrier {
  north: number;
  east: number;
  readonly speed: number;
  readonly heading: number;
  static readonly LENGTH = 280;
  static readonly WIDTH = 60;
  static readonly DECK = 20;
  /** the ski-jump: the last RAMP_LENGTH metres rise to RAMP_HEIGHT (a 12° exit) */
  static readonly RAMP_LENGTH = 58;
  static readonly RAMP_HEIGHT = 6.1;
  /** the islands (ship frame, m): fore and aft on the starboard edge, 30 m tall */
  static readonly ISLANDS = [{ x0: 18, x1: 46, y0: 21, y1: 30 }, { x0: -52, x1: -26, y0: 21, y1: 30 }];
  static readonly ISLAND_HEIGHT = 30;
  private readonly cos: number;
  private readonly sin: number;

  constructor(north: number, east: number, heading: number, speed = 12) {
    this.north = north; this.east = east; this.heading = heading; this.speed = speed;
    this.cos = Math.cos(heading); this.sin = Math.sin(heading);
  }

  step(dt: number): void { this.north += this.cos * this.speed * dt; this.east += this.sin * this.speed * dt; }

  get velocity(): [number, number] { return [this.cos * this.speed, this.sin * this.speed]; }

  /** north/east → ship frame (x to the bow from the deck's middle, y to starboard) */
  toShip(n: number, e: number): [number, number] {
    const dn = n - this.north, de = e - this.east;
    return [dn * this.cos + de * this.sin, -dn * this.sin + de * this.cos];
  }
  toWorld(x: number, y: number): [number, number] { return [this.north + x * this.cos - y * this.sin, this.east + x * this.sin + y * this.cos]; }

  onDeck(n: number, e: number): boolean {
    const [x, y] = this.toShip(n, e);
    return Math.abs(x) <= Carrier.LENGTH / 2 && Math.abs(y) <= Carrier.WIDTH / 2;
  }

  /** the surface height of the ship at (n, e) — deck, ramp or island top — or null off the ship */
  heightAt(n: number, e: number): number | null {
    const [x, y] = this.toShip(n, e);
    if (Math.abs(x) > Carrier.LENGTH / 2 || Math.abs(y) > Carrier.WIDTH / 2) return null;
    for (const i of Carrier.ISLANDS) if (x >= i.x0 && x <= i.x1 && y >= i.y0 && y <= i.y1) return Carrier.DECK + Carrier.ISLAND_HEIGHT;
    const rampStart = Carrier.LENGTH / 2 - Carrier.RAMP_LENGTH;
    if (x > rampStart) {
      // a circular-arc ramp: the slope grows linearly to 12° at the lip
      const t = (x - rampStart) / Carrier.RAMP_LENGTH;
      return Carrier.DECK + Carrier.RAMP_HEIGHT * t * t;
    }
    return Carrier.DECK;
  }

  /** where a jet starts on the deck: `fromBow` metres aft of the bow on the centreline, facing the bow */
  spot(fromBow: number): { north: number; east: number; heading: number } {
    const [north, east] = this.toWorld(Carrier.LENGTH / 2 - fromBow, -4);
    return { north, east, heading: this.heading };
  }
}

/** the world's height field with a carrier on it (when there is one) */
export class CarrierTerrain implements Terrain {
  carrier: Carrier | null = null;
  readonly maxHeight: number;
  constructor(private readonly base: Terrain) { this.maxHeight = Math.max(base.maxHeight ?? 4000, Carrier.DECK + Carrier.ISLAND_HEIGHT); }
  heightAt(n: number, e: number): number { return this.carrier?.heightAt(n, e) ?? this.base.heightAt(n, e); }
  surfaceAt(n: number, e: number): 'runway' | 'ground' | 'water' {
    return this.carrier?.onDeck(n, e) ? 'runway' : this.base.surfaceAt?.(n, e) ?? 'ground';
  }
  /** the ground's own velocity north/east (m/s): the ship's on its deck, none elsewhere */
  surfaceVelocity(n: number, e: number): [number, number] | null { return this.carrier?.onDeck(n, e) ? this.carrier.velocity : null; }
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
