import type { Aircraft } from '../sim/Aircraft';
import { clamp, DEG, G0, wrapPi } from '../sim/units';
import { directTo, navigationStatus, type NavigationStatus } from '../world/navigation';
import { AIRFIELDS, type Airfield } from '../world/runway';
import type { InstructorOutput } from './Instructor';

export type { NavigationStatus };

const BANK = 35 * DEG;

function cruise(ac: Aircraft): boolean {
  const o = ac.obs;
  return !ac.crashed && !ac.wow && !o.onGround && !ac.fcs.status.hoverMode && o.stovl < 0.1
    && ac.fcs.mode === 'fbw' && o.agl >= 120 && o.eas >= 85
    && Math.abs(o.roll) < 70 * DEG && Math.abs(o.pitch) < 35 * DEG;
}

export class FlightNavigation {
  private home = 0;
  private selected = -1;
  private next: Airfield | null = null;
  private bingoFuelFraction?: number;
  private altitude: number | null = null;
  private entering = false;
  private readonly stick: InstructorOutput = { pitch: 0, roll: 0, yaw: 0 };

  get active(): boolean { return this.altitude !== null; }
  get destination(): Airfield | null {
    return this.selected < 0 ? null : AIRFIELDS[(this.home + this.selected) % AIRFIELDS.length];
  }

  reset(homeId?: string, bingoFuelFraction?: number, route?: { via: string }): void {
    this.home = Math.max(0, AIRFIELDS.findIndex(field => field.id === homeId));
    this.bingoFuelFraction = bingoFuelFraction;
    this.selected = -1;
    this.next = null;
    if (route) {
      const via = AIRFIELDS.findIndex(field => field.id === route.via);
      this.selected = via < 0 ? 0 : (via - this.home + AIRFIELDS.length) % AIRFIELDS.length;
      if (this.selected) this.next = AIRFIELDS[this.home];
    }
    this.disconnect();
  }

  cycleDestination(): Airfield | null {
    this.disconnect();
    this.next = null;
    if (++this.selected === AIRFIELDS.length) this.selected = -1;
    return this.destination;
  }

  status(ac: Aircraft): NavigationStatus | null {
    const destination = this.destination;
    return destination && navigationStatus(ac, destination, this.altitude, this.bingoFuelFraction, this.next);
  }

  disconnect(): void {
    this.altitude = null;
  }

  toggleAutopilot(ac: Aircraft): boolean {
    if (this.active) {
      this.disconnect();
      return false;
    }
    const field = this.destination ?? this.cycleDestination();
    if (!field || !cruise(ac) || directTo(ac, field).arrived) return false;
    this.altitude = ac.obs.alt;
    this.entering = true;
    this.stick.roll = ac.cmd.roll;
    this.stick.pitch = ac.cmd.pitch;
    return true;
  }

  command(ac: Aircraft, dt: number, manualOverride = false): InstructorOutput | null {
    if (!this.destination || (this.altitude === null && !this.next)) return null;
    let leg = directTo(ac, this.destination);
    if (leg.arrived && this.next && !ac.obs.onGround) {
      this.selected = 0;
      this.next = null;
      this.entering = true;
      leg = directTo(ac, AIRFIELDS[this.home]);
    }
    if (this.altitude === null) return null;
    if (manualOverride || !cruise(ac) || leg.arrived) {
      this.disconnect();
      return null;
    }
    const o = ac.obs, fcs = ac.fcs;
    const error = wrapPi(leg.bearing - o.track);
    const speed = Math.hypot(o.vn, o.ve);
    const radius = speed ** 2 / (G0 * Math.tan(BANK));
    const insideTurnCircle = leg.distance_m < 2.2 * radius * Math.abs(Math.sin(error));
    this.entering &&= insideTurnCircle;
    const bank = this.entering ? 0 : clamp(Math.atan(0.22 * speed * error / G0), -BANK, BANK);
    const rollRate = clamp(1.6 * (bank - o.roll) - 0.25 * o.p, -30 * DEG, 30 * DEG);
    const climb = clamp((this.altitude - o.alt) * 0.18, -16, 16);
    const normalLoad = fcs.pathHoldNz(o) + clamp((climb - o.vs) * 0.75 / G0, -0.45, 0.55);
    const blend = -Math.expm1(-dt / 0.1);
    this.stick.roll += (fcs.stickForRollRate(rollRate, o) - this.stick.roll) * blend;
    this.stick.pitch += (fcs.stickForNz(normalLoad, o) - this.stick.pitch) * blend;
    return this.stick;
  }
}
