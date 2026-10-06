import type { Aircraft } from '../Aircraft';
import { clamp, RAD, smoothstep } from '../units';

export interface AeroFeedbackInput {
  speed: number; qbar: number; mach: number; alphaDeg: number; alphaLimitDeg: number;
  speedbrake: number; gear: number; grounded: boolean; disabled: boolean;
}
export interface AeroFeedback {
  separatedFlow: number; transonic: number; wake: number; buffet: number; rateHz: number;
}

/** Sensory cues only. These values never add forces or modify the flight-control command. */
export function aeroFeedback(input: AeroFeedbackInput): AeroFeedback {
  const quiet = { separatedFlow: 0, transonic: 0, wake: 0, buffet: 0, rateHz: 6 };
  if (input.disabled || input.grounded || input.speed <= 30
    || ![input.speed, input.qbar, input.mach, input.alphaDeg, input.alphaLimitDeg, input.speedbrake, input.gear].every(Number.isFinite)) return quiet;
  const pressure = smoothstep(1000, 15000, input.qbar), alpha = Math.abs(input.alphaDeg), limit = Math.max(10, input.alphaLimitDeg);
  const separatedFlow = smoothstep(0.6 * limit, 0.6 * limit + 12, alpha) * pressure;
  const transonic = smoothstep(0.82, 0.97, input.mach) * (1 - smoothstep(1.06, 1.3, input.mach)) * pressure;
  const wake = (0.24 * clamp(input.speedbrake, 0, 1) + 0.1 * clamp(input.gear, 0, 1)) * pressure;
  const buffet = clamp(Math.max(separatedFlow, transonic * 0.28) + wake, 0, 1);
  return { separatedFlow, transonic, wake, buffet, rateHz: 6 + 8 * smoothstep(0, 1, alpha / limit) + 2 * transonic };
}

export function aircraftAeroFeedback(ac: Aircraft): AeroFeedback {
  return aeroFeedback({ speed: ac.obs.V, qbar: ac.obs.qbar, mach: ac.obs.mach, alphaDeg: ac.obs.alpha * RAD,
    alphaLimitDeg: ac.data.fcs.limits.alphaMax_deg, speedbrake: ac.cmd.speedbrake, gear: ac.gearPos,
    grounded: ac.wow > 0, disabled: ac.crashed || ac.damage.destroyed });
}
