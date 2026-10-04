import { Vec3 } from '../sim/math/vec3';
import type { Quat } from '../sim/math/quat';
import type { AimState } from './AimState';

/** The pilot's view cue, independent of chase-camera translation and smoothing. */
export function pilotLook(q: Quat, aim: AimState, view: string, mouseAim: boolean, out = new Vec3()): Vec3 {
  if (view === 'flyby') return q.rotate(out.set(1, 0, 0), out);
  if (view === 'cockpit') {
    const yaw = aim.freeLook ? aim.lookYaw : 0, pitch = aim.freeLook ? aim.lookPitch : 0;
    return q.rotate(out.set(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch)), out);
  }
  if (mouseAim) return aim.viewDirection(out);
  q.rotate(out.set(1, 0, 0), out);
  if (!aim.freeLook) return out;
  const yaw = Math.atan2(out.y, out.x) + aim.lookYaw, pitch = Math.asin(Math.max(-1, Math.min(1, -out.z))) + aim.lookPitch;
  return out.set(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch));
}
