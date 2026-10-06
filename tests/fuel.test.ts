import { describe, expect, it } from 'vitest';
import { Aircraft } from '../src/sim/Aircraft';
import { fuelLoadSummary, fuelStatus, resolveFuelSelection } from '../src/sim/FuelStatus';
import { neutralCommand } from '../src/sim/control';
import { Menu, type SpawnChoice } from '../src/ui/Menu';
import { loadAircraftData, loadWeapons } from './helpers/load';
import { DT, trimmedAircraft } from './helpers/sim';

const catalog = loadWeapons();

describe('fuel selection and mass', () => {
  it('keeps each aircraft default for legacy choices and validates selectable increments', () => {
    expect(resolveFuelSelection(loadAircraftData('f35b').mass)).toEqual({ fuelFraction: 0.35, bingoFuelFraction: 0.2 });
    expect(resolveFuelSelection(loadAircraftData('f16c').mass)).toEqual({ fuelFraction: 0.5, bingoFuelFraction: 0.2 });
    expect(resolveFuelSelection(loadAircraftData('f16c').mass, { fuelFraction: 0.1, bingoFuelFraction: 0 })).toEqual({ fuelFraction: 0.1, bingoFuelFraction: 0 });
    for (const fuelFraction of [0, 0.05, 1.05, 0.17, NaN, Infinity])
      expect(() => resolveFuelSelection(loadAircraftData('f16c').mass, { fuelFraction })).toThrow('Internal fuel');
    for (const bingoFuelFraction of [-0.1, 0.55, 0.17, NaN])
      expect(() => resolveFuelSelection(loadAircraftData('f16c').mass, { bingoFuelFraction })).toThrow('Bingo');
  });

  it('menu validation accepts optional legacy fields but rejects invalid fuel before starting', () => {
    const data = loadAircraftData('f16c');
    const menu = { aircraft: [data], weapons: catalog } as unknown as Menu;
    const choice: SpawnChoice = { id: data.id, start: 'air', alt: 3000, speedKmh: 800, heading: 0, opponents: { count: 0, type: 'same', behaviour: 'target' } };
    expect(() => Menu.prototype.validateChoice.call(menu, choice)).not.toThrow();
    expect(() => Menu.prototype.validateChoice.call(menu, { ...choice, fuelFraction: 0 })).toThrow('Internal fuel');
    expect(() => Menu.prototype.validateChoice.call(menu, { ...choice, fuelFraction: 0.3, bingoFuelFraction: 0.1 })).not.toThrow();
  });

  it('the load preview agrees with loaded aircraft mass, and less internal fuel changes actual mass and CG', () => {
    const ac = new Aircraft(loadAircraftData('f16c')); ac.loadStores(undefined, catalog);
    ac.spawn({ pos: [0, 0, -3000], V: 220, heading: 0, fuelFraction: 0.75 });
    const high = ac.massModel.mass, cg = ac.massModel.cg.clone();
    ac.spawn({ pos: [0, 0, -3000], V: 220, heading: 0, fuelFraction: 0.25 });
    const preview = fuelLoadSummary(ac.data.mass, 0.25, ac.stores.masses.reduce((sum, item) => sum + item.mass, 0));
    expect(preview.takeoffMassKg).toBeCloseTo(ac.massModel.mass, 8);
    expect(preview.fuelKg).toBeCloseTo(ac.massModel.fuelMass, 8);
    expect(high - ac.massModel.mass).toBeCloseTo(ac.massModel.fuelCapacity * 0.5, 8);
    expect(ac.massModel.cg.clone().sub(cg).length()).toBeGreaterThan(1e-6);
    expect(ac.obs.fuelFraction).toBeCloseTo(0.25, 8);
  });
});

describe('read-only fuel status', () => {
  const source = (fuelKg: number, fuelFlow = 1) => ({
    massModel: { fuelMass: fuelKg, fuelCapacity: 1000 },
    engines: [{ fuelFlow, running: true, cutoff: false }], damage: { leakRate: 0, fireFuelRate: 0 },
  });

  it('estimates from current total loss, includes leaks and fire, and does not mutate its source', () => {
    const ac = source(500, 2); ac.damage.leakRate = 0.5; ac.damage.fireFuelRate = 0.5;
    const before = structuredClone(ac), status = fuelStatus(ac);
    expect(status).toMatchObject({ engineFlowKgS: 2, leakFlowKgS: 0.5, fireFlowKgS: 0.5, totalFlowKgS: 3, level: 'normal', bingoKg: 200, criticalKg: 50 });
    expect(status.remainingSeconds).toBeCloseTo(500 / 3);
    expect(status.secondsToBingo).toBe(100);
    expect(ac).toEqual(before);
  });

  it('distinguishes reserve, critical and empty; disabling bingo does not suppress critical fuel', () => {
    expect(fuelStatus(source(201)).level).toBe('normal');
    expect(fuelStatus(source(200)).level).toBe('bingo');
    expect(fuelStatus(source(50)).level).toBe('critical');
    expect(fuelStatus(source(0))).toMatchObject({ level: 'empty', remainingSeconds: 0, totalFlowKgS: 0 });
    expect(fuelStatus(source(100), 0)).toMatchObject({ level: 'normal', secondsToBingo: null });
    expect(fuelStatus(source(40), 0).level).toBe('critical');
  });

  it('does not report infinite endurance as a finite time with engines stopped or fuel frozen', () => {
    const ac = source(500, 9); ac.engines[0].running = false;
    expect(fuelStatus(ac)).toMatchObject({ engineFlowKgS: 0, totalFlowKgS: 0, remainingSeconds: null, secondsToBingo: null });
    expect(fuelStatus({ ...source(500), freezeFuel: true })).toMatchObject({ totalFlowKgS: 0, remainingSeconds: null });
  });

  it('higher current engine consumption shortens the displayed estimate', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    const spawn = { pos: [0, 0, -3000] as [number, number, number], V: 220, heading: 0, fuelFraction: 0.5 };
    ac.spawn({ ...spawn, power: 50 }); const dry = fuelStatus(ac);
    ac.spawn({ ...spawn, power: 100 }); const boosted = fuelStatus(ac);
    expect(boosted.engineFlowKgS).toBeGreaterThan(dry.engineFlowKgS);
    expect(boosted.remainingSeconds!).toBeLessThan(dry.remainingSeconds!);
  });
});

describe('fuel exhaustion and restoration', () => {
  it('burns the reported amount through the existing mass model', () => {
    const { ac, cmd } = trimmedAircraft('f16c', { alt: 3000, V: 220, fuelFraction: 0.5 });
    const fuel = ac.massModel.fuelMass, mass = ac.massModel.mass;
    let burned = 0;
    for (let i = 0; i < 240; i++) { ac.step(DT, cmd); burned += fuelStatus(ac).totalFlowKgS * DT; }
    expect(ac.crashed).toBe(false);
    expect(fuel - ac.massModel.fuelMass).toBeCloseTo(burned, 7);
    expect(mass - ac.massModel.mass).toBeCloseTo(burned, 7);
  });

  it.each(['f16c', 'su27'])('starts %s with no thrust or afterburner at zero fuel and restores normal engines on a fuelled spawn', (id) => {
    const ac = new Aircraft(loadAircraftData(id));
    const spawn = { pos: [0, 0, -3000] as [number, number, number], V: 220, heading: 0, power: 100 };
    ac.spawn({ ...spawn, fuelFraction: 0 });
    expect(ac.obs.thrust).toBe(0);
    expect(ac.engines.every((e) => !e.running && e.thrust === 0 && e.fuelFlow === 0 && e.abFraction === 0)).toBe(true);
    ac.step(DT, { ...neutralCommand(), throttle: ac.data.propulsion.throttle.max });
    expect(ac.obs.thrust).toBe(0);
    ac.spawn({ ...spawn, fuelFraction: 0.5 });
    expect(ac.engines.every((e) => e.running)).toBe(true);
    expect(ac.obs.thrust).toBeGreaterThan(0);
  });

  it('shows stopped engines at the end of the step that uses the last fuel', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    ac.spawn({ pos: [0, 0, -3000], V: 220, heading: 0, power: 100, fuelFraction: 1e-10 });
    ac.step(DT, { ...neutralCommand(), throttle: ac.data.propulsion.throttle.max });
    expect(ac.massModel.fuelMass).toBe(0); expect(ac.obs.thrust).toBe(0);
    expect(ac.engines[0].running).toBe(false); expect(fuelStatus(ac).level).toBe('empty');
  });
});
