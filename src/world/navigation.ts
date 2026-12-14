import type { Aircraft } from '../sim/Aircraft';
import { fuelStatus } from '../sim/FuelStatus';
import { clamp, RAD } from '../sim/units';
import type { Airfield } from './runway';

export interface NavigationStatus {
  destination: Airfield;
  next: Airfield | null;
  distance_m: number;
  bearing_deg: number;
  heading_deg: number;
  windFrom_deg: number;
  windSpeed_ms: number;
  groundSpeed_ms: number;
  eta_s: number | null;
  reserve_kg: number | null;
  fuelFlow_kg_s: number;
  lowReserve: boolean;
  arrived: boolean;
  active: boolean;
  altitude_m: number | null;
}

const degrees = (angle: number) => (angle * RAD + 360) % 360;

export function directTo(ac: Aircraft, field: Airfield) {
  const [north, east] = field.point(field.length / 2);
  const { north: n = 0, east: e = 0 } = ac.obs;
  const dn = north - n, de = east - e;
  const distance_m = Math.hypot(dn, de);
  const bearing = distance_m > 1 ? Math.atan2(de, dn) : ac.obs.heading;
  return { distance_m, bearing, arrived: distance_m <= 1200 || (ac.obs.onGround && field.contains(n, e)) };
}

function windCorrection(bearing: number, speed: number, wn: number, we: number) {
  const along = wn * Math.cos(bearing) + we * Math.sin(bearing);
  const cross = we * Math.cos(bearing) - wn * Math.sin(bearing);
  const heading = bearing - Math.asin(clamp(cross / Math.max(speed, 1), -1, 1));
  const groundSpeed_ms = Math.abs(cross) < speed ? Math.max(0, Math.sqrt(speed ** 2 - cross ** 2) + along) : 0;
  return { heading, groundSpeed_ms };
}

export function navigationStatus(ac: Aircraft, destination: Airfield, altitude_m: number | null, bingoFuelFraction?: number, next: Airfield | null = null): NavigationStatus {
  const { distance_m, bearing, arrived } = directTo(ac, destination);
  const o = ac.obs, wind = ac.world.wind?.meanAt(o.agl, o.alt);
  const wn = wind?.x ?? 0, we = wind?.y ?? 0;
  const windSpeed_ms = Math.hypot(wn, we);
  const speed = Math.sqrt(Math.max(0, o.tas ** 2 - o.vs ** 2));
  const { heading, groundSpeed_ms } = windCorrection(bearing, speed, wn, we);
  let eta_s = arrived ? 0 : !o.onGround && groundSpeed_ms > 1 ? distance_m / groundSpeed_ms : null;
  if (next && eta_s !== null) {
    const [n, e] = destination.point(destination.length / 2);
    const [endN, endE] = next.point(next.length / 2);
    const track = Math.atan2(endE - e, endN - n);
    const gs = windCorrection(track, speed, wn, we).groundSpeed_ms;
    eta_s = gs > 1 ? eta_s + Math.hypot(endN - n, endE - e) / gs : null;
  }
  const fuel = fuelStatus(ac, bingoFuelFraction);
  const fuelFlow_kg_s = fuel.totalFlowKgS;
  const reserve_kg = (arrived && !next) || !fuel.fuelKg ? fuel.fuelKg
    : eta_s !== null && fuelFlow_kg_s > 0 ? fuel.fuelKg - eta_s * fuelFlow_kg_s : null;
  return {
    destination, next, distance_m, bearing_deg: degrees(bearing), heading_deg: degrees(heading),
    windFrom_deg: windSpeed_ms ? degrees(Math.atan2(-we, -wn)) : 0, windSpeed_ms,
    groundSpeed_ms, eta_s, reserve_kg, fuelFlow_kg_s,
    lowReserve: (reserve_kg ?? fuel.fuelKg) <= Math.max(fuel.bingoKg, fuel.criticalKg),
    arrived, active: altitude_m !== null, altitude_m,
  };
}
