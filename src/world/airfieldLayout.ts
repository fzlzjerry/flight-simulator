/**
 * What stands around each runway, laid out in the runway's frame (u along the runway from the threshold, v to its
 * right; the right side is inland at all three fields): a parallel taxiway 190 m out joined to the runway at both ends
 * and by two 30° high-speed exits, an apron with two maintenance hangars behind it, a row of six hardened aircraft
 * shelters on spur taxiways, the control tower, the operations and fire-station buildings, a fuel farm in its earth
 * berm, a surveillance radar, windsocks, blast deflectors at the run-up areas, a perimeter fence and the blue
 * taxiway edge lights.
 *
 * One description serves everything: the terrain flattens the whole site, the paved areas count as runway surface for
 * the wheels, the buildings are solid (`structureTop`, added to the physics terrain) and the renderer draws them.
 * Deterministic and headless.
 */
import { AIRFIELDS, type Airfield } from './runway';

/** a paved strip along a centreline, or a paved rectangle (runway frame, m) */
export interface Strip { a: [number, number]; b: [number, number]; width: number; kind: 'taxiway' | 'spur' }
export interface Pad { u0: number; u1: number; v0: number; v1: number; kind: 'apron' | 'pad' | 'runup' }
export type BuildingKind = 'has' | 'hangar' | 'tower' | 'ops' | 'fire' | 'tank' | 'radar' | 'berm' | 'parked';
/** a building's footprint (runway frame, axis-aligned), its height, and which side its doors face (−1: toward the runway) */
export interface Building {
  kind: BuildingKind; u0: number; u1: number; v0: number; v1: number; height: number; door: -1 | 1 | 0;
  /** a parked jet: its aircraft id and which way its nose points (rad, from the runway's heading) */
  type?: string; nose?: number;
}
/** props placed on the field (models when present, else simple stand-ins): position, heading in the runway frame (rad) */
export interface Prop { kind: 'jbd' | 'fuel-truck' | 'windsock' | 'aaa-site' | 'crates' | 'floodlight'; u: number; v: number; yaw: number }

export interface AirfieldLayout {
  field: Airfield;
  strips: Strip[];
  pads: Pad[];
  buildings: Building[];
  props: Prop[];
  /** taxiway edge lights (runway frame) */
  lights: [number, number][];
  /** the fenced site, flattened to the field's elevation: u0, u1, v0, v1 */
  site: [number, number, number, number];
}

/** the parallel taxiway's centreline offset and the paved widths (m) */
export const TAXIWAY_V = 190;
const TW = 23;

function layout(f: Airfield): AirfieldLayout {
  const L = f.length, edge = f.width / 2;
  const strips: Strip[] = [], pads: Pad[] = [], buildings: Building[] = [], props: Prop[] = [], lights: [number, number][] = [];
  // ---- taxiways: the parallel one, the end connectors, two high-speed exits (30° off the runway, one each way)
  strips.push({ a: [-60, TAXIWAY_V], b: [L + 60, TAXIWAY_V], width: TW, kind: 'taxiway' });
  strips.push({ a: [-60, 0], b: [-60, TAXIWAY_V], width: TW, kind: 'taxiway' });
  strips.push({ a: [L + 60, 0], b: [L + 60, TAXIWAY_V], width: TW, kind: 'taxiway' });
  const run = (TAXIWAY_V - edge) / Math.tan(30 * Math.PI / 180);
  strips.push({ a: [0.55 * L, edge], b: [0.55 * L + run, TAXIWAY_V], width: TW, kind: 'taxiway' });
  strips.push({ a: [0.45 * L, edge], b: [0.45 * L - run, TAXIWAY_V], width: TW, kind: 'taxiway' });
  // the threshold connectors meet the runway's ends: a paved turn pad there
  pads.push({ u0: -80, u1: 0, v0: -edge, v1: edge + 10, kind: 'pad' }, { u0: L, u1: L + 80, v0: -edge, v1: edge + 10, kind: 'pad' });
  // run-up areas beside the end connectors, with a blast deflector behind each
  pads.push({ u0: -150, u1: -72, v0: 60, v1: 130, kind: 'runup' }, { u0: L + 72, u1: L + 150, v0: 60, v1: 130, kind: 'runup' });
  props.push({ kind: 'jbd', u: -160, v: 95, yaw: Math.PI / 2 }, { kind: 'jbd', u: L + 160, v: 95, yaw: -Math.PI / 2 });
  // ---- the apron and its two maintenance hangars, doors to the apron
  const a0 = 0.38 * L, a1 = 0.62 * L, apronV = TAXIWAY_V + TW / 2;
  pads.push({ u0: a0, u1: a1, v0: apronV, v1: apronV + 130, kind: 'apron' });
  for (const c of [0.445, 0.555]) buildings.push({ kind: 'hangar', u0: c * L - 32, u1: c * L + 32, v0: apronV + 132, v1: apronV + 190, height: 17, door: -1 });
  props.push({ kind: 'fuel-truck', u: a0 + 60, v: apronV + 40, yaw: 0.3 }, { kind: 'fuel-truck', u: a1 - 80, v: apronV + 95, yaw: -1.2 });
  // jets on the four stands, noses at the stop bars (a box of their size for the physics)
  const stands = ['f16c', 'f16c', 'f35a', 'f22a'];
  stands.forEach((type, k) => {
    const u = a0 + (a1 - a0) * (0.2 + k * 0.2);
    buildings.push({ kind: 'parked', type, nose: Math.PI / 2, u0: u - 5.5, u1: u + 5.5, v0: apronV + 69, v1: apronV + 85, height: 4.5, door: 0 });
  });
  // floodlight masts along the back of the apron, between the hangars
  for (const f of [0.02, 0.5, 0.98]) props.push({ kind: 'floodlight', u: a0 + (a1 - a0) * f, v: apronV + 127, yaw: 0 });
  // ---- hardened aircraft shelters: six on spurs off the parallel taxiway (37 m deep, 22 m wide, 9.5 m arch)
  for (let i = 0; i < 6; i++) {
    const u = 0.1 * L + i * 75;
    strips.push({ a: [u, apronV], b: [u, apronV + 72], width: 16, kind: 'spur' });
    pads.push({ u0: u - 18, u1: u + 18, v0: apronV + 50, v1: apronV + 80, kind: 'pad' });
    buildings.push({ kind: 'has', u0: u - 12, u1: u + 12, v0: apronV + 80, v1: apronV + 118, height: 9.5, door: -1 });
    if (i % 2 === 0) props.push({ kind: 'crates', u: u + 15, v: apronV + 120, yaw: 0 });
    // two jets out on their shelters' pads, noses toward the taxiway
    if (i === 1 || i === 4) buildings.push({ kind: 'parked', type: 'f16c', nose: -Math.PI / 2, u0: u - 5.5, u1: u + 5.5, v0: apronV + 52, v1: apronV + 68, height: 4.5, door: 0 });
  }
  // ---- tower, operations block, fire station
  const tu = 0.68 * L;
  buildings.push({ kind: 'tower', u0: tu - 5, u1: tu + 5, v0: apronV + 70, v1: apronV + 80, height: 26, door: 0 });
  buildings.push({ kind: 'ops', u0: tu - 22, u1: tu + 22, v0: apronV + 90, v1: apronV + 106, height: 10, door: -1 });
  buildings.push({ kind: 'ops', u0: tu + 40, u1: tu + 76, v0: apronV + 60, v1: apronV + 76, height: 7.5, door: -1 });
  buildings.push({ kind: 'fire', u0: tu - 70, u1: tu - 40, v0: apronV + 30, v1: apronV + 50, height: 8, door: -1 });
  pads.push({ u0: tu - 75, u1: tu - 35, v0: apronV, v1: apronV + 30, kind: 'pad' });
  // ---- fuel farm in its berm, the surveillance radar
  const fu = 0.86 * L, fv = apronV + 120;
  buildings.push({ kind: 'berm', u0: fu - 52, u1: fu + 52, v0: fv - 32, v1: fv + 32, height: 2.5, door: 0 });
  for (const [du, dv] of [[-28, -12], [0, -12], [28, -12], [-28, 14], [0, 14], [28, 14]]) {
    buildings.push({ kind: 'tank', u0: fu + du - 7, u1: fu + du + 7, v0: fv + dv - 7, v1: fv + dv + 7, height: 11, door: 0 });
  }
  buildings.push({ kind: 'radar', u0: 0.93 * L - 5, u1: 0.93 * L + 5, v0: apronV + 40, v1: apronV + 50, height: 16, door: 0 });
  // ---- windsocks by each touchdown zone on the far side, an AA position at each end of the site
  props.push({ kind: 'windsock', u: 330, v: -70, yaw: 0 }, { kind: 'windsock', u: L - 330, v: -70, yaw: 0 });
  props.push({ kind: 'aaa-site', u: 0.15 * L, v: -150, yaw: Math.PI }, { kind: 'aaa-site', u: 0.85 * L, v: -150, yaw: Math.PI });
  // ---- blue edge lights every 30 m along the taxiways
  for (const s of strips) {
    if (s.kind !== 'taxiway') continue;
    const du = s.b[0] - s.a[0], dv = s.b[1] - s.a[1], len = Math.hypot(du, dv), nu = -dv / len, nv = du / len;
    for (let d = 15; d < len - 10; d += 30) {
      for (const side of [-1, 1]) {
        const u = s.a[0] + (du * d) / len + side * nu * (s.width / 2 + 1), v = s.a[1] + (dv * d) / len + side * nv * (s.width / 2 + 1);
        if (v > edge + 8) lights.push([u, v]);
      }
    }
  }
  return { field: f, strips, pads, buildings, props, lights, site: [-320, L + 320, -190, apronV + 230] };
}

export const LAYOUTS: readonly AirfieldLayout[] = AIRFIELDS.map(layout);
export const layoutOf = (f: Airfield): AirfieldLayout => LAYOUTS.find((l) => l.field === f)!;

/** distance (m) from an airfield's fenced site (0 inside) */
export function siteDistance(l: AirfieldLayout, n: number, e: number): number {
  const [u, v] = l.field.toFrame(n, e), [u0, u1, v0, v1] = l.site;
  return Math.hypot(u < u0 ? u0 - u : u > u1 ? u - u1 : 0, v < v0 ? v0 - v : v > v1 ? v - v1 : 0);
}

function onStrip(s: Strip, u: number, v: number): boolean {
  const du = s.b[0] - s.a[0], dv = s.b[1] - s.a[1], len2 = du * du + dv * dv;
  const t = Math.max(0, Math.min(1, ((u - s.a[0]) * du + (v - s.a[1]) * dv) / len2));
  return Math.hypot(u - (s.a[0] + t * du), v - (s.a[1] + t * dv)) <= s.width / 2;
}

/** (n, e) is on a taxiway, apron or pad of some airfield (the runways themselves are `airfieldAt`) */
export function pavedAt(n: number, e: number): boolean {
  for (const l of LAYOUTS) {
    const [u, v] = l.field.toFrame(n, e), [u0, u1, v0, v1] = l.site;
    if (u < u0 || u > u1 || v < v0 || v > v1) continue;
    for (const p of l.pads) if (u >= p.u0 && u <= p.u1 && v >= p.v0 && v <= p.v1) return true;
    for (const s of l.strips) if (onStrip(s, u, v)) return true;
  }
  return false;
}

/** the roof of a building at its footprint point (u, v), above the field (m) */
export function roofHeight(b: Building, u: number, v: number): number {
  if (b.kind === 'has') {
    // an arch across the shelter's width
    const x = (2 * (u - (b.u0 + b.u1) / 2)) / (b.u1 - b.u0);
    return b.height * Math.sqrt(Math.max(0, 1 - x * x));
  }
  if (b.kind === 'tank' || b.kind === 'radar') {
    const r = (b.u1 - b.u0) / 2, d = Math.hypot(u - (b.u0 + b.u1) / 2, v - (b.v0 + b.v1) / 2);
    return d <= r ? (b.kind === 'radar' ? (d < 2 ? b.height : 0) : b.height) : 0;
  }
  if (b.kind === 'tower') return b.height;
  return b.height;
}

/** a building's key: `<field id>:<index in its layout>` */
export const buildingKey = (l: AirfieldLayout, i: number): string => `${l.field.id}:${i}`;
/**
 * The buildings bombed flat (the game's state, kept here so the solid ground follows it; the sim's AirfieldStructures
 * owns it) and a counter of changes for the views.
 */
export const RUINED = new Set<string>();
let ruinedVersion = 0;
export const ruinsVersion = (): number => ruinedVersion;
export function setRuined(key: string, on: boolean): void { if (on ? !RUINED.has(key) : RUINED.has(key)) { if (on) RUINED.add(key); else RUINED.delete(key); ruinedVersion++; } }
export function clearRuins(): void { if (RUINED.size) { RUINED.clear(); ruinedVersion++; } }
/** what is left standing of a ruined building (m above the field): a heap of rubble, a collapsed arch */
export const rubbleHeight = (b: Building): number => (b.kind === 'has' ? b.height * 0.4 : Math.min(3, b.height * 0.25));

/** the top of whatever building (or its ruin) stands at (n, e), MSL (m), or null where none does */
export function structureTop(n: number, e: number): number | null {
  for (const l of LAYOUTS) {
    const [u, v] = l.field.toFrame(n, e), [u0, u1, v0, v1] = l.site;
    if (u < u0 || u > u1 || v < v0 || v > v1) continue;
    let top = 0;
    l.buildings.forEach((b, i) => {
      if (b.kind === 'berm' || u < b.u0 || u > b.u1 || v < b.v0 || v > b.v1) return;
      const h = roofHeight(b, u, v);
      top = Math.max(top, RUINED.size && RUINED.has(buildingKey(l, i)) ? Math.min(h, rubbleHeight(b)) : h);
    });
    return top > 0 ? l.field.elevation + top : null;
  }
  return null;
}
