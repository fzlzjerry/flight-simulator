/**
 * Binary state frames: each machine's aircraft and missiles, 24 times a second. One frame carries every record the
 * sender has for this tick (a message each would cost the relay per message): [BIN_STATE][count] then the records.
 * The relay puts the sender's slot in front of the frame it passes on. Little-endian; positions in float64 (the
 * world is ±100 km and a float32 would step 8 mm there), the rest float32 or quantised.
 */
import { BIN_STATE } from './protocol';

export const REC_AIRCRAFT = 1;
export const REC_MISSILE = 2;

export const FLAG = {
  crashed: 1, ejected: 2, gunFiring: 4, radarOn: 8, jammer: 16, canopyJettisoned: 32, gearDown: 64, service: 128,
  /** engines running: bit 8 + engine index */
  engineRunning: 256,
} as const;

export type Vec3T = [number, number, number];
export interface AircraftRecord {
  id: number;
  /** network time of this state (s) */
  t: number;
  pos: Vec3T;
  /** NED velocity and acceleration */
  vel: Vec3T;
  acc: Vec3T;
  /** body → NED, [w, x, y, z] */
  quat: [number, number, number, number];
  /** body rates */
  omega: Vec3T;
  eff: number[];
  gear: number;
  canopy: number;
  engines: { power: number; ab: number; running: boolean; thrust: number }[];
  conv: number;
  /** 0 stowed, 1 deployed, 2 released, 3 failed */
  chute: number;
  chuteInflation: number;
  bays: number[];
  throttle: number;
  speedbrake: number;
  fuel: number;
  flags: number;
  /** the radar's single-target track (0: none) */
  lock: number;
  /** the aircraft its radar beam swept in its last sample */
  illuminated: number[];
}
export interface MissileRecord {
  id: number;
  t: number;
  pos: Vec3T;
  vel: Vec3T;
  seeker: Vec3T;
  age: number;
  active: boolean;
  /** its seeker's capture (0: none) */
  target: number;
}
export type StateRecord = ({ kind: 'aircraft' } & AircraftRecord) | ({ kind: 'missile' } & MissileRecord);

const EFF_SCALE = 10000;

class Writer {
  buf = new ArrayBuffer(1024);
  view = new DataView(this.buf);
  at = 0;
  private need(n: number): void {
    if (this.at + n <= this.buf.byteLength) return;
    const next = new ArrayBuffer(Math.max(this.buf.byteLength * 2, this.at + n));
    new Uint8Array(next).set(new Uint8Array(this.buf, 0, this.at));
    this.buf = next; this.view = new DataView(next);
  }
  u8(v: number) { this.need(1); this.view.setUint8(this.at, Math.max(0, Math.min(255, Math.round(v)))); this.at += 1; }
  u16(v: number) { this.need(2); this.view.setUint16(this.at, Math.max(0, Math.min(65535, Math.round(v))), true); this.at += 2; }
  i16(v: number) { this.need(2); this.view.setInt16(this.at, Math.max(-32768, Math.min(32767, Math.round(v))), true); this.at += 2; }
  u32(v: number) { this.need(4); this.view.setUint32(this.at, v >>> 0, true); this.at += 4; }
  f32(v: number) { this.need(4); this.view.setFloat32(this.at, Number.isFinite(v) ? v : 0, true); this.at += 4; }
  f64(v: number) { this.need(8); this.view.setFloat64(this.at, Number.isFinite(v) ? v : 0, true); this.at += 8; }
  bytes(): Uint8Array { return new Uint8Array(this.buf, 0, this.at).slice(); }
}

class Reader {
  at = 0;
  constructor(readonly view: DataView) {}
  get left(): number { return this.view.byteLength - this.at; }
  u8() { const v = this.view.getUint8(this.at); this.at += 1; return v; }
  u16() { const v = this.view.getUint16(this.at, true); this.at += 2; return v; }
  i16() { const v = this.view.getInt16(this.at, true); this.at += 2; return v; }
  u32() { const v = this.view.getUint32(this.at, true); this.at += 4; return v; }
  f32() { const v = this.view.getFloat32(this.at, true); this.at += 4; return v; }
  f64() { const v = this.view.getFloat64(this.at, true); this.at += 8; return v; }
}

export function encodeStates(records: readonly StateRecord[]): Uint8Array {
  const w = new Writer();
  w.u8(BIN_STATE); w.u8(Math.min(records.length, 255));
  for (const r of records.slice(0, 255)) {
    if (r.kind === 'aircraft') {
      w.u8(REC_AIRCRAFT); w.u32(r.id); w.f64(r.t);
      for (const v of r.pos) w.f64(v);
      for (const v of r.vel) w.f32(v);
      for (const v of r.acc) w.f32(v);
      for (const v of r.quat) w.f32(v);
      for (const v of r.omega) w.f32(v);
      w.u8(r.eff.length); for (const v of r.eff) w.i16(v * EFF_SCALE);
      w.u8(r.gear * 255); w.u8(r.canopy * 255);
      w.u8(r.engines.length);
      for (const e of r.engines) { w.u8(e.power * 2); w.u8(e.ab * 255); w.f32(e.thrust); }
      w.u8(r.conv * 255); w.u8(r.chute); w.u8(r.chuteInflation * 255);
      w.u8(r.bays.length); for (const b of r.bays) w.u8(b * 255);
      w.f32(r.throttle); w.u8(r.speedbrake * 255); w.f32(r.fuel);
      w.u16(r.flags); w.u32(r.lock);
      const ill = r.illuminated.slice(0, 32);
      w.u8(ill.length); for (const id of ill) w.u32(id);
    } else {
      w.u8(REC_MISSILE); w.u32(r.id); w.f64(r.t);
      for (const v of r.pos) w.f64(v);
      for (const v of r.vel) w.f32(v);
      for (const v of r.seeker) w.f32(v);
      w.f32(r.age); w.u8(r.active ? 1 : 0); w.u32(r.target);
    }
  }
  return w.bytes();
}

/** a state frame as received: the sender's slot (put in front by the relay) and its records; null when malformed */
export function decodeStates(data: Uint8Array, withSlot: boolean): { slot: number; records: StateRecord[] } | null {
  try {
    const r = new Reader(new DataView(data.buffer, data.byteOffset, data.byteLength));
    const slot = withSlot ? r.u8() : -1;
    if (r.u8() !== BIN_STATE) return null;
    const count = r.u8(), records: StateRecord[] = [];
    const v3 = (f: () => number): Vec3T => [f(), f(), f()];
    for (let i = 0; i < count; i++) {
      const type = r.u8();
      if (type === REC_AIRCRAFT) {
        const id = r.u32(), t = r.f64();
        const pos = v3(() => r.f64()), vel = v3(() => r.f32()), acc = v3(() => r.f32());
        const quat: [number, number, number, number] = [r.f32(), r.f32(), r.f32(), r.f32()];
        const omega = v3(() => r.f32());
        const eff = Array.from({ length: r.u8() }, () => r.i16() / EFF_SCALE);
        const gear = r.u8() / 255, canopy = r.u8() / 255;
        const engines = Array.from({ length: r.u8() }, () => ({ power: r.u8() / 2, ab: r.u8() / 255, thrust: r.f32(), running: false }));
        const conv = r.u8() / 255, chute = r.u8(), chuteInflation = r.u8() / 255;
        const bays = Array.from({ length: r.u8() }, () => r.u8() / 255);
        const throttle = r.f32(), speedbrake = r.u8() / 255, fuel = r.f32();
        const flags = r.u16(), lock = r.u32();
        const illuminated = Array.from({ length: r.u8() }, () => r.u32());
        engines.forEach((e, k) => { e.running = (flags & (FLAG.engineRunning << k)) !== 0; });
        records.push({ kind: 'aircraft', id, t, pos, vel, acc, quat, omega, eff, gear, canopy, engines, conv, chute, chuteInflation, bays, throttle, speedbrake, fuel, flags, lock, illuminated });
      } else if (type === REC_MISSILE) {
        const id = r.u32(), t = r.f64();
        const pos = v3(() => r.f64()), vel = v3(() => r.f32()), seeker = v3(() => r.f32());
        const age = r.f32(), active = r.u8() === 1, target = r.u32();
        records.push({ kind: 'missile', id, t, pos, vel, seeker, age, active, target });
      } else return null;
    }
    return { slot, records };
  } catch {
    return null;
  }
}
