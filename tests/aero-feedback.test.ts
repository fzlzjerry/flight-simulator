import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { aeroFeedback, type AeroFeedbackInput } from '../src/sim/feedback/AeroFeedback';
import { CameraBuffet } from '../src/render/camera/Buffet';

const calm: AeroFeedbackInput = { speed: 220, qbar: 15000, mach: 0.65, alphaDeg: 3, alphaLimitDeg: 25, speedbrake: 0, gear: 0, grounded: false, disabled: false };
describe('aerodynamic sensory feedback', () => {
  it('distinguishes separated flow, transonic passage and extended-surface wake', () => {
    expect(aeroFeedback(calm).buffet).toBe(0);
    expect(aeroFeedback({ ...calm, alphaDeg: 26 }).separatedFlow).toBeGreaterThan(0.9);
    const transonic = aeroFeedback({ ...calm, mach: 1 });
    expect(transonic.transonic).toBe(1); expect(transonic.buffet).toBeGreaterThan(0);
    expect(aeroFeedback({ ...calm, mach: 1.5 }).transonic).toBe(0);
    expect(aeroFeedback({ ...calm, speedbrake: 1, gear: 1 }).wake).toBeGreaterThan(0.3);
    expect(aeroFeedback({ ...calm, qbar: 0, alphaDeg: 70, mach: 1 }).buffet).toBe(0);
  });
  it('stays quiet on the ground, stopped or disabled, and does not propagate invalid state', () => {
    for (const extra of [{ grounded: true }, { disabled: true }, { speed: 0 }, { qbar: NaN }])
      expect(aeroFeedback({ ...calm, alphaDeg: 40, mach: 1, ...extra }).buffet).toBe(0);
  });
  it('matches render rates, freezes with the simulation clock and can be disabled immediately', () => {
    const feedback = aeroFeedback({ ...calm, alphaDeg: 30 });
    const run = (fps: number) => {
      const buffet = new CameraBuffet(), camera = new THREE.PerspectiveCamera();
      buffet.update(feedback, 0, true);
      for (let i = 1; i <= fps; i++) buffet.update(feedback, i / fps, true);
      buffet.applyTo(camera, 'cockpit');
      return { buffet, camera, orientation: camera.quaternion.toArray() };
    };
    const a = run(30), b = run(120);
    a.orientation.forEach((value, index) => expect(value).toBeCloseTo(b.orientation[index], 10));
    for (let i = 0; i < 100; i++) a.buffet.update(feedback, 1, true);
    a.camera.quaternion.identity(); a.buffet.applyTo(a.camera, 'cockpit');
    expect(a.camera.quaternion.toArray()).toEqual(a.orientation);
    a.buffet.update(feedback, 1, false); a.camera.quaternion.identity(); a.buffet.applyTo(a.camera, 'cockpit');
    expect(a.camera.quaternion.toArray()).toEqual([0, 0, 0, 1]);
  });
  it('does not shake observer cameras and resets cleanly for a new flight', () => {
    const buffet = new CameraBuffet(), camera = new THREE.PerspectiveCamera(), feedback = aeroFeedback({ ...calm, alphaDeg: 40 });
    buffet.update(feedback, 0, true); buffet.update(feedback, 1, true);
    for (const view of ['missile', 'flyby']) { buffet.applyTo(camera, view); expect(camera.quaternion.toArray()).toEqual([0, 0, 0, 1]); }
    buffet.reset(); expect(buffet.level).toBe(0); buffet.applyTo(camera, 'chase'); expect(camera.quaternion.w).toBe(1);
  });
});
