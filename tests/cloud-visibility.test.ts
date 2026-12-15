import { describe, expect, it } from 'vitest';
import { cloudTransmission, CLOUD_VISIBILITY_SAMPLES } from '../src/sim/CloudVisibility';
import { Vec3 } from '../src/sim/math/vec3';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { jet } from './helpers/combat';

const dense = { base_m: 2000, thickness_m: 1000, coverage: 1, sampleCoverage: () => 1 };
describe('shared cloud optical visibility', () => {
  it('leaves clear air, footprint holes and paths outside the cloud slab transparent', () => {
    const a = new Vec3(0, 0, -2500), b = new Vec3(3000, 0, -2500);
    expect(cloudTransmission(undefined, a, b)).toBe(1);
    expect(cloudTransmission({ ...dense, coverage: 0 }, a, b)).toBe(1);
    expect(cloudTransmission({ ...dense, sampleCoverage: () => 0 }, a, b)).toBe(1);
    expect(cloudTransmission(dense, new Vec3(0, 0, -5000), new Vec3(3000, 0, -5000))).toBe(1);
    expect(cloudTransmission(dense, a, a)).toBe(1);
  });
  it('attenuates dense crossings symmetrically with a fixed sampling budget', () => {
    let calls = 0;
    const layer = { ...dense, sampleCoverage: () => { calls++; return 1; } };
    const a = new Vec3(0, 0, -1000), b = new Vec3(20000, 0, -4000);
    const transmission = cloudTransmission(layer, a, b);
    expect(transmission).toBeLessThan(0.2); expect(calls).toBeLessThanOrEqual(CLOUD_VISIBILITY_SAMPLES);
    expect(cloudTransmission(dense, b, a)).toBeCloseTo(transmission, 12);
    expect(cloudTransmission(dense, new Vec3(), new Vec3(0, 0, -5000))).toBeGreaterThanOrEqual(0);
  });
  it('masks visual and IRST contacts until the shared cloud footprint clears', () => {
    const b = new Battlespace(), own = jet(b, 'su27', 0, 0, 0, 0, 2500), target = jet(b, 'f16c', 1, 3000, 0, Math.PI, 2500);
    own.sensors.setRadar(false); own.ac.world.clouds = dense; b.updateSensors();
    expect(own.sensors.track(target.id)).toBeUndefined();
    own.ac.world.clouds = { ...dense, sampleCoverage: () => 0 }; b.updateSensors();
    expect(own.sensors.track(target.id)).toMatchObject({ visual: true, irst: true });
    own.ac.world.clouds = dense; for (let i = 0; i < 6; i++) b.updateSensors();
    expect(own.sensors.track(target.id)).toBeUndefined();
  });
  it('does not turn the optical cloud mask into a radar or terrain mask', () => {
    const b = new Battlespace(), own = jet(b, 'f16c', 0, 0, 0, 0, 2500), target = jet(b, 'su27', 1, 3000, 0, Math.PI, 2500);
    own.ac.world.clouds = dense; own.sensors.lock = target; b.updateSensors();
    expect(own.sensors.track(target.id)).toMatchObject({ radar: true, visual: false });
    expect(own.sensors.lock).toBe(target);
  });
  it('switches fitted sources without preserving unfinished acquisition or dropping established locks', () => {
    const b = new Battlespace(), own = jet(b, 'su27', 0), target = jet(b, 'f16c', 1, 3000);
    // Strip datalink to test rejecting an unfitted source cleanly
    own.ac.data.avionics = { ...own.sensors.config, datalink: undefined };
    own.sensors.lock = target; own.sensors.irstLockId = target.id;
    own.sensors.acquiringId = 99; own.sensors.acquisition = 0.8;
    expect(own.sensors.setSource('irst')).toBe(true);
    expect(own.sensors.acquiringId).toBeNull(); expect(own.sensors.acquisition).toBe(0);
    expect(own.sensors.lock).toBe(target); expect(own.sensors.irstLockId).toBe(target.id);
    expect(own.sensors.setSource('datalink')).toBe(false); expect(own.sensors.source).toBe('irst');
    own.sensors.lock = null; own.sensors.source = 'radar'; own.sensors.requestLock();
    expect(own.sensors.lockPending).toBe(true); own.sensors.setSource('radar'); expect(own.sensors.lockPending).toBe(false);
  });
});
