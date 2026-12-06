import type { AircraftData } from './data/schema';

export const DEFAULT_BINGO_FUEL_FRACTION = 0.2;
export const CRITICAL_FUEL_FRACTION = 0.05;
export const START_FUEL_PERCENTAGES = Array.from({ length: 19 }, (_, i) => 10 + i * 5);
export const BINGO_FUEL_PERCENTAGES = Array.from({ length: 11 }, (_, i) => i * 5);

export interface FuelSelection { fuelFraction: number; bingoFuelFraction: number }
export interface FuelChoice { fuelFraction?: number; bingoFuelFraction?: number }

/** Optional fields keep older saved spawn choices and scripted starts compatible with aircraft defaults. */
export function resolveFuelSelection(mass: AircraftData['mass'], choice: FuelChoice = {}): FuelSelection {
  const fuelFraction = choice.fuelFraction ?? mass.defaultFuelFraction;
  const bingoFuelFraction = choice.bingoFuelFraction ?? DEFAULT_BINGO_FUEL_FRACTION;
  const allowed = (value: number, percentages: readonly number[]) => Number.isFinite(value) && percentages.some((percent) => Math.abs(value * 100 - percent) < 1e-6);
  if (!allowed(fuelFraction, START_FUEL_PERCENTAGES)) throw new Error('Internal fuel must be 10–100% in 5% steps.');
  if (!allowed(bingoFuelFraction, BINGO_FUEL_PERCENTAGES)) throw new Error('Bingo reserve must be 0–50% in 5% steps (0 switches it off).');
  return { fuelFraction, bingoFuelFraction };
}

/** The same dry airframe, fixed masses, stores and internal fuel counted by MassModel. */
export function fuelLoadSummary(mass: AircraftData['mass'], fuelFraction: number, storesMassKg = 0): { fuelKg: number; capacityKg: number; takeoffMassKg: number } {
  const capacityKg = mass.fuelTanks.reduce((sum, tank) => sum + tank.capacity_kg, 0);
  const fuelKg = capacityKg * fuelFraction;
  return { fuelKg, capacityKg, takeoffMassKg: mass.empty_kg + mass.fixed.reduce((sum, item) => sum + item.mass_kg, 0) + storesMassKg + fuelKg };
}

interface FuelSource {
  massModel: { fuelMass: number; fuelCapacity: number; tanks?: readonly { external?: boolean; capacity: number; mass: number }[] };
  engines: readonly { fuelFlow: number; running: boolean; cutoff: boolean }[];
  damage: { leakRate: number; fireFuelRate: number };
  freezeFuel?: boolean;
}
export interface FuelStatus {
  fuelKg: number; capacityKg: number; fraction: number;
  internalCapacityKg: number; internalFuelKg: number; externalFuelKg: number;
  engineFlowKgS: number; leakFlowKgS: number; fireFlowKgS: number; totalFlowKgS: number;
  /** Current consumption held constant; null with fuel present but no consumption. Not a route/range forecast. */
  remainingSeconds: number | null;
  secondsToBingo: number | null;
  bingoFuelFraction: number; bingoKg: number; criticalKg: number;
  level: 'normal' | 'bingo' | 'critical' | 'empty';
}

/** Read-only view of the live fuel system. No second fuel store or hidden replenishment. */
export function fuelStatus(ac: FuelSource, bingoFuelFraction = DEFAULT_BINGO_FUEL_FRACTION): FuelStatus {
  const positive = (value: number) => Number.isFinite(value) ? Math.max(0, value) : 0;
  const capacityKg = positive(ac.massModel.fuelCapacity), fuelKg = positive(ac.massModel.fuelMass);
  let internalCapacityKg = capacityKg, internalFuelKg = fuelKg, externalFuelKg = 0;
  if (ac.massModel.tanks) {
    internalCapacityKg = internalFuelKg = 0;
    for (const tank of ac.massModel.tanks) {
      if (tank.external) externalFuelKg += tank.mass;
      else { internalCapacityKg += tank.capacity; internalFuelKg += tank.mass; }
    }
  }
  const fraction = capacityKg > 0 ? Math.min(1, fuelKg / capacityKg) : 0;
  const bingo = Number.isFinite(bingoFuelFraction) ? Math.max(0, Math.min(0.5, bingoFuelFraction)) : DEFAULT_BINGO_FUEL_FRACTION;
  const bingoKg = internalCapacityKg * bingo, criticalKg = capacityKg * CRITICAL_FUEL_FRACTION;
  const engineFlowKgS = fuelKg > 0 ? ac.engines.reduce((sum, engine) => sum + (engine.running && !engine.cutoff ? positive(engine.fuelFlow) : 0), 0) : 0;
  const leakFlowKgS = fuelKg > 0 ? positive(ac.damage.leakRate) : 0, fireFlowKgS = fuelKg > 0 ? positive(ac.damage.fireFuelRate) : 0;
  const totalFlowKgS = ac.freezeFuel ? 0 : engineFlowKgS + leakFlowKgS + fireFlowKgS;
  const remainingSeconds = fuelKg === 0 ? 0 : totalFlowKgS > 0 ? fuelKg / totalFlowKgS : null;
  const secondsToBingo = bingo === 0 ? null : fuelKg <= bingoKg ? 0 : totalFlowKgS > 0 ? (fuelKg - bingoKg) / totalFlowKgS : null;
  const level = fuelKg === 0 ? 'empty' : fraction <= CRITICAL_FUEL_FRACTION ? 'critical' : bingo > 0 && fuelKg <= bingoKg ? 'bingo' : 'normal';
  return { fuelKg, capacityKg, fraction, internalCapacityKg, internalFuelKg, externalFuelKg, engineFlowKgS, leakFlowKgS, fireFlowKgS, totalFlowKgS, remainingSeconds, secondsToBingo,
    bingoFuelFraction: bingo, bingoKg, criticalKg, level };
}
