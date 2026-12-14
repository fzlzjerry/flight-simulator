import type { Aircraft } from './Aircraft';
import { wrapPi } from './units';
import { nearestAirfield, type Airfield } from '../world/runway';

export interface FlightPoint {
  t: number;
  tas: number;
  alt: number;
  alpha: number;
  nz: number;
  throttle: number;
  pitch: number;
  roll: number;
}

export function flightPoint(ac: Aircraft, t: number): FlightPoint {
  const { tas, alt, alpha, nz } = ac.obs;
  const { throttle, pitch, roll } = ac.cmd;
  return { t, tas, alt, alpha, nz, throttle: throttle / ac.data.propulsion.throttle.abDetent, pitch, roll };
}

export function interpolatePoint(a: FlightPoint, b: FlightPoint, k: number): FlightPoint {
  const mix = (x: number, y: number) => x + (y - x) * k;
  return {
    t: mix(a.t, b.t), tas: mix(a.tas, b.tas), alt: mix(a.alt, b.alt),
    alpha: wrapPi(a.alpha + wrapPi(b.alpha - a.alpha) * k), nz: mix(a.nz, b.nz),
    throttle: mix(a.throttle, b.throttle), pitch: mix(a.pitch, b.pitch), roll: mix(a.roll, b.roll),
  };
}

export interface Landing {
  t: number;
  runway: string;
  sink: number;
  offset: number;
  along: number;
  rollout: number;
  status: 'rolling' | 'stopped' | 'excursion' | 'goAround' | 'interrupted';
}

export const LANDING_GOALS = { sink: 2, offset: 3, zoneStart: 150, zoneEnd: 450 } as const;

export function assessLanding(l: Landing) {
  const sink = l.sink <= LANDING_GOALS.sink, centered = Math.abs(l.offset) <= LANDING_GOALS.offset;
  const zone = l.along >= LANDING_GOALS.zoneStart && l.along <= LANDING_GOALS.zoneEnd;
  const stopped = l.status === 'stopped';
  const advice = l.status === 'excursion' || l.status === 'interrupted' ? 'goAround'
    : !sink ? 'flare' : !centered ? 'align' : !zone ? 'aim' : stopped ? 'good' : l.status === 'goAround' ? 'touchAndGo' : 'brake';
  return { passed: [sink, centered, zone, stopped].filter(Boolean).length, advice } as const;
}

export class LandingTracker {
  latest: Landing | null = null;
  private armed = false;
  private field: Airfield | null = null;
  private reverse = false;

  reset(): void { this.latest = this.field = null; this.armed = false; }

  update(ac: Aircraft, t: number, north: number, east: number, alive: boolean): void {
    const o = ac.obs;
    if (!ac.wow && o.aglGear > 5 && alive) {
      if (this.latest?.status === 'rolling') this.latest.status = 'goAround';
      this.armed = true;
      return;
    }
    if (this.armed && ac.wow > 0) {
      this.armed = false;
      const f = nearestAirfield(north, east);
      if (f.distance(north, east) > 300) return;
      this.field = f;
      this.reverse = Math.cos(o.track - f.heading) < 0;
      const [u, v] = f.toFrame(north, east);
      this.latest = {
        t, runway: f.numbers[this.reverse ? 1 : 0], sink: ac.lastTouchdownSink, offset: this.reverse ? -v : v,
        along: this.reverse ? f.length - u : u, rollout: 0, status: 'rolling',
      };
    }
    const l = this.latest, f = this.field;
    if (!l || !f || l.status !== 'rolling') return;
    const [u, v] = f.toFrame(north, east);
    l.rollout = Math.max(l.rollout, (this.reverse ? f.length - u : u) - l.along);
    if (!alive || ac.gearCollapsed) l.status = 'interrupted';
    else if (u < 0 || u > f.length || Math.abs(v) > f.width / 2) l.status = 'excursion';
    else if (ac.wow >= 2 && Math.hypot(o.vn, o.ve) < 1) l.status = 'stopped';
  }
}
