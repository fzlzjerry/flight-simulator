/**
 * An airfield's surroundings as drawn (the layout: world/airfieldLayout): the concrete of the taxiways, apron, pads and
 * shelter spurs with their yellow centrelines, edge lines and hold-short bars; the hardened aircraft shelters (concrete
 * arches with steel blast doors and an exhaust port), the maintenance hangars (corrugated walls, arched roof, sliding
 * doors), the control tower with its glass cab, the operations blocks and fire station, the fuel farm in its berm,
 * the surveillance radar turning on its lattice mast, windsocks streaming downwind, the perimeter fence, blast
 * deflectors, fuel bowsers, ammunition crates and sandbagged gun pits (personal-use models where present).
 *
 * Built when the camera first comes within 25 km, hidden beyond 30 km; the static parts are merged per material
 * (a couple of dozen draw calls). Laid out in the runway frame: local x = v (right of the runway), y up, −z = u.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Ruins, buildingKey, pavedAt, rubbleHeight, type AirfieldLayout, type Building, type Prop } from '../../world/airfieldLayout';
import type { Airfield } from '../../world/runway';
import type { FloatingOrigin } from '../FloatingOrigin';
import type { Sky } from '../sky/Sky';
import type { CloudField } from '../sky/Clouds';
import { groundPaint, PAVING_SPAN_M } from '../runway/RunwayMesh';
import { curved } from '../curvature';
import { privateModel, privateModelMissing } from '../privateModels';
import { enhanceAtmosphere, enhanceAtmosphereObject, visualCurvatureDrop } from '../terrain/TerrainMaterial';
import { ParkedJet, type ParkedType } from './ParkedAircraft';
import { fieldTrees } from './FieldTrees';
import { sandbagTint } from '../weapons/GroundCombatView';

const BUILD_M = 25000, HIDE_M = 30000;

// ---------------------------------------------------------------- canvas textures
function canvas(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d')!); return c;
}
function grain(g: CanvasRenderingContext2D, w: number, h: number, amount: number, seed = 1): void {
  const img = g.getImageData(0, 0, w, h);
  let s = seed * 9301 + 49297;
  for (let i = 0; i < img.data.length; i += 4) {
    s = (s * 9301 + 49297) % 233280;
    const n = (s / 233280 - 0.5) * amount;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
}
let rs = 7;
const rnd = () => { rs = (rs * 16807) % 2147483647; return rs / 2147483647; };

/** 40 m of weathered concrete: 5 m slabs a shade apart, thin sealed joints, soft irregular stains and patches */
const concrete = () => canvas(1024, 1024, (g) => {
  const px = 1024 / 40;
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
    const t = 104 + Math.round((rnd() - 0.5) * 9);
    g.fillStyle = `rgb(${t + 3},${t + 2},${t - 2})`; g.fillRect(i * 5 * px, j * 5 * px, 5 * px, 5 * px);
  }
  // blotches: clusters of faint discs (oil, rubber, weathering) of every size
  for (let k = 0; k < 40; k++) {
    const cx = rnd() * 1024, cy = rnd() * 1024, r = 8 + rnd() * 50, dark = rnd() < 0.6;
    for (let q = 0; q < 16; q++) {
      g.fillStyle = dark ? `rgba(40,37,33,${0.006 + rnd() * 0.01})` : `rgba(200,196,184,${0.006 + rnd() * 0.01})`;
      g.beginPath(); g.arc(cx + (rnd() - 0.5) * r, cy + (rnd() - 0.5) * r, r * (0.2 + rnd() * 0.5), 0, Math.PI * 2); g.fill();
    }
  }
  grain(g, 1024, 1024, 14, 3);
  g.fillStyle = 'rgba(25,25,25,0.32)';
  for (let k = 0; k <= 8; k++) { g.fillRect(k * 5 * px - 1, 0, 1.5, 1024); g.fillRect(0, k * 5 * px - 1, 1024, 1.5); }
  // the odd cracked or patched slab
  for (let k = 0; k < 5; k++) {
    const x = Math.floor(rnd() * 8) * 5 * px, y = Math.floor(rnd() * 8) * 5 * px;
    g.fillStyle = 'rgba(60,58,55,0.18)'; g.fillRect(x + 2, y + 2, 5 * px - 4, 5 * px - 4);
    g.strokeStyle = 'rgba(30,30,30,0.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x + rnd() * 5 * px, y); g.lineTo(x + rnd() * 5 * px, y + 5 * px); g.stroke();
  }
});
const paint = (color: string) => canvas(4, 4, (g) => { g.fillStyle = color; g.fillRect(0, 0, 4, 4); });
/** shelter concrete: formwork bands and rain streaks down the arch (10 m) */
const shelterConcrete = () => canvas(256, 256, (g) => {
  g.fillStyle = '#7e7b72'; g.fillRect(0, 0, 256, 256); grain(g, 256, 256, 20, 5);
  g.fillStyle = 'rgba(0,0,0,0.05)'; for (let y = 0; y < 256; y += 64) g.fillRect(0, y, 256, 1);
  for (let k = 0; k < 40; k++) { g.fillStyle = `rgba(40,38,30,${rnd() * 0.12})`; g.fillRect(rnd() * 256, 0, 2 + rnd() * 6, 60 + rnd() * 190); }
});
/** a steel blast door leaf: ribs, a seam, yellow-black stripes along the bottom (one leaf, 12 × 8 m) */
const blastDoor = () => canvas(256, 192, (g) => {
  g.fillStyle = '#5d6157'; g.fillRect(0, 0, 256, 192); grain(g, 256, 192, 16, 9);
  for (let x = 8; x < 256; x += 21) { g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(x, 0, 4, 192); g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x + 4, 0, 2, 192); }
  g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, 92, 256, 3);
  for (let x = -20; x < 256; x += 24) { g.fillStyle = '#d8b21c'; g.beginPath(); g.moveTo(x, 192); g.lineTo(x + 12, 192); g.lineTo(x + 24, 178); g.lineTo(x + 12, 178); g.fill(); }
  g.fillStyle = 'rgba(15,15,15,0.9)'; for (let x = -8; x < 256; x += 24) { g.beginPath(); g.moveTo(x, 192); g.lineTo(x + 12, 192); g.lineTo(x + 24, 178); g.lineTo(x + 12, 178); g.fill(); }
});
/** corrugated cladding (8 m square): ribs every 0.2 m */
const cladding = (base: [number, number, number]) => canvas(256, 256, (g) => {
  g.fillStyle = `rgb(${base.join(',')})`; g.fillRect(0, 0, 256, 256); grain(g, 256, 256, 12, 11);
  for (let x = 0; x < 256; x += 6.4) { g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(x, 0, 2, 256); g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x + 3, 0, 2, 256); }
  for (let k = 0; k < 14; k++) { g.fillStyle = `rgba(90,60,30,${rnd() * 0.1})`; g.fillRect(rnd() * 256, 200 + rnd() * 56, 4 + rnd() * 20, 60); }
});
/** a hangar's door wall (64 × 13 m): six sliding leaves, a window band above, the number */
const hangarDoors = (field: Airfield, n: number, lit: boolean) => canvas(512, 104, (g) => {
  const stripe = field.id === 'north' ? '#355949' : field.id === 'south' ? '#884d36' : '#315571';
  g.fillStyle = lit ? '#000' : stripe; g.fillRect(0, 0, 512, 104);
  for (let k = 0; k < 6; k++) {
    const x = 16 + k * 80;
    if (!lit) {
      g.fillStyle = k % 2 ? '#939990' : '#878f89'; g.fillRect(x, 26, 78, 78);
      g.fillStyle = 'rgba(0,0,0,0.4)'; g.fillRect(x + 76, 26, 4, 78);
      g.fillStyle = 'rgba(255,255,255,0.09)';
      for (let y = 30; y < 104; y += 6) g.fillRect(x, y, 76, 1);
      g.fillStyle = stripe; g.fillRect(x, 89, 76, 11);
    }
    g.fillStyle = lit ? '#ffe7bd' : '#273f48';
    for (let j = 0; j < 5; j++) g.fillRect(x + 5 + j * 14, 31, 11, 8);
  }
  if (lit) return;
  g.fillStyle = '#f2eee1'; g.font = 'bold 18px sans-serif'; g.textAlign = 'center';
  g.fillText(field.name.toUpperCase(), 256, 19);
  g.font = 'bold 46px sans-serif'; g.fillText(String(n).padStart(2, '0'), 54, 81);
  grain(g, 512, 104, 12, 13 + n);
});
const hangarRoof = (lit: boolean) => canvas(256, 256, (g) => {
  g.fillStyle = lit ? '#000' : '#6e7778'; g.fillRect(0, 0, 256, 256);
  if (!lit) {
    grain(g, 256, 256, 15, 11);
    for (let x = 0; x < 256; x += 8) {
      g.fillStyle = '#545c5b'; g.fillRect(x, 0, 1, 256);
      g.fillStyle = '#838b8c'; g.fillRect(x + 1, 0, 1, 256);
    }
    g.fillStyle = '#484e50';
    for (let y = 0; y < 256; y += 32) g.fillRect(0, y, 256, 1);
  }
  for (const x of [48, 88, 152, 192]) for (let y = 8; y < 256; y += 32) {
    if (!lit) { g.fillStyle = '#363f44'; g.fillRect(x, y, 16, 18); }
    g.fillStyle = lit ? '#ffdcb1' : '#91acb1';
    for (let j = 0; j < 3; j++) g.fillRect(x + 1, y + 1 + j * 5, 14, 4);
  }
});
/** a building's facade (24 × 9.9 m, three floors): window rows, a plinth, rain stains */
const facade = (base: string, seed: number) => canvas(256, 106, (g) => {
  g.fillStyle = base; g.fillRect(0, 0, 256, 106); grain(g, 256, 106, 14, seed);
  for (let f = 0; f < 3; f++) for (let x = 8; x < 250; x += 21) {
    g.fillStyle = '#2f3d47'; g.fillRect(x, 8 + f * 33, 14, 17);
    g.fillStyle = 'rgba(160,190,210,0.35)'; g.fillRect(x, 8 + f * 33, 14, 5);
    g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillRect(x - 1, 25 + f * 33, 16, 2);
  }
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, 100, 256, 6);
});
/** a fire station front (30 × 8 m): three red bay doors */
const fireFront = () => canvas(256, 68, (g) => {
  g.fillStyle = '#b9ae98'; g.fillRect(0, 0, 256, 68); grain(g, 256, 68, 12, 17);
  for (let k = 0; k < 3; k++) {
    g.fillStyle = '#8f2a22'; g.fillRect(18 + k * 78, 22, 64, 46);
    for (let y = 26; y < 68; y += 7) { g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(18 + k * 78, y, 64, 1); }
  }
  g.fillStyle = '#2f3d47'; for (let x = 10; x < 250; x += 16) g.fillRect(x, 6, 9, 9);
});
/** the night: which windows are lit (the same grids as the facades), warm, else black */
const facadeGlow = (seed: number) => canvas(256, 106, (g) => {
  g.fillStyle = '#000'; g.fillRect(0, 0, 256, 106);
  let r = seed * 7919;
  for (let f = 0; f < 3; f++) for (let x = 8; x < 250; x += 21) {
    r = (r * 16807) % 2147483647;
    if (r / 2147483647 < 0.55) { g.fillStyle = r % 3 ? '#ffd9a0' : '#d8e6ff'; g.fillRect(x, 8 + f * 33, 14, 17); }
  }
});
const fireGlow = () => canvas(256, 68, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 256, 68); g.fillStyle = '#ffd9a0'; for (let x = 10; x < 250; x += 16) g.fillRect(x, 6, 9, 9); });
const roofGravel = () => canvas(128, 128, (g) => { g.fillStyle = '#55524c'; g.fillRect(0, 0, 128, 128); grain(g, 128, 128, 30, 19); });
const tankSkin = () => canvas(256, 128, (g) => {
  g.fillStyle = '#c9c7bd'; g.fillRect(0, 0, 256, 128); grain(g, 256, 128, 10, 23);
  for (let k = 0; k < 30; k++) { g.fillStyle = `rgba(110,80,50,${rnd() * 0.18})`; g.fillRect(rnd() * 256, rnd() * 40, 2 + rnd() * 3, 40 + rnd() * 88); }
  g.fillStyle = 'rgba(0,0,0,0.2)'; for (let y = 0; y < 128; y += 21) g.fillRect(0, y, 256, 1);
});
const earth = () => canvas(128, 128, (g) => { g.fillStyle = '#5f6b3c'; g.fillRect(0, 0, 128, 128); grain(g, 128, 128, 36, 29); });
const glass = () => canvas(128, 32, (g) => {
  g.fillStyle = '#26404c'; g.fillRect(0, 0, 128, 32);
  const grad = g.createLinearGradient(0, 0, 0, 32); grad.addColorStop(0, 'rgba(200,225,240,0.45)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 32);
  g.fillStyle = '#1b1f22'; for (let x = 0; x < 128; x += 16) g.fillRect(x, 0, 2, 32);
});
const windsock = () => canvas(16, 80, (g) => { for (let k = 0; k < 5; k++) { g.fillStyle = k % 2 ? '#f2f0ea' : '#ef5618'; g.fillRect(0, k * 16, 16, 16); } });

// ---------------------------------------------------------------- geometry helpers
/** a box w × h × d (local x, y, z), its UVs in metres / `tile` so the textures keep their scale; bottom at y = 0 */
function metricBox(w: number, h: number, d: number, tile: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const pos = g.getAttribute('position') as THREE.BufferAttribute, nrm = g.getAttribute('normal') as THREE.BufferAttribute, uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i) + h / 2, z = pos.getZ(i), nx = Math.abs(nrm.getX(i)), ny = Math.abs(nrm.getY(i));
    if (ny > 0.5) uv.setXY(i, x / tile, z / tile);
    else if (nx > 0.5) uv.setXY(i, z / tile, y / tile);
    else uv.setXY(i, x / tile, y / tile);
  }
  g.translate(0, h / 2, 0);
  return g;
}
/** a flat quad on the ground (y = lift) through four corners (x, z), UVs in metres / tile */
function quad(c: [number, number][], lift: number, tile: number): THREE.BufferGeometry {
  const corner = new THREE.Vector2(...c[0]);
  let a = new THREE.Vector2(...c[1]).sub(corner), b = new THREE.Vector2(...c[3]).sub(corner);
  if (a.cross(b) > 0) [a, b] = [b, a];
  const g = new THREE.PlaneGeometry(1, 1, Math.ceil(a.length() / PAVING_SPAN_M), Math.ceil(b.length() / PAVING_SPAN_M));
  const { position, normal, uv } = g.attributes;
  for (let i = 0; i < position.count; i++) {
    const s = uv.getX(i), t = uv.getY(i);
    const x = corner.x + a.x * s + b.x * t, z = corner.y + a.y * s + b.y * t;
    position.setXYZ(i, x, lift, z);
    normal.setXYZ(i, 0, 1, 0);
    uv.setXY(i, x / tile, -z / tile);
  }
  return g;
}
/** a strip of `width` along (u, v) a → b as a quad (local x = v, z = −u) */
function stripQuad(a: [number, number], b: [number, number], width: number, lift: number, tile: number, trim = 0): THREE.BufferGeometry {
  const du = b[0] - a[0], dv = b[1] - a[1], len = Math.hypot(du, dv), tu = du / len, tv = dv / len, nu = -tv, nv = tu, h = width / 2;
  const a2: [number, number] = [a[0] + tu * trim, a[1] + tv * trim], b2: [number, number] = [b[0] - tu * trim, b[1] - tv * trim];
  const P = (p: [number, number], s: number): [number, number] => [p[1] + s * nv * h, -(p[0] + s * nu * h)];
  return quad([P(a2, -1), P(b2, -1), P(b2, 1), P(a2, 1)], lift, tile);
}
/** the shelter's arch shell, `w` wide, `h` high, `d` deep along local z (from z0), open ends */
function arch(w: number, h: number, d: number, z0: number, seg = 18): THREE.BufferGeometry {
  const p: number[] = [], u: number[] = [];
  const pt = (k: number) => { const t = Math.PI * (1 - k / seg); return [Math.cos(t) * w / 2, Math.sin(t) * h]; };
  let s0 = 0;
  for (let k = 0; k < seg; k++) {
    const [x0, y0] = pt(k), [x1, y1] = pt(k + 1), s1 = s0 + Math.hypot(x1 - x0, y1 - y0);
    const quadPts = [[x0, y0, z0, s0, 0], [x1, y1, z0, s1, 0], [x1, y1, z0 + d, s1, d], [x0, y0, z0 + d, s0, d]];
    for (const i of [0, 2, 1, 0, 3, 2]) { const q = quadPts[i]; p.push(q[0], q[1], q[2]); u.push(q[3] / 10, q[4] / 10); }
    s0 = s1;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
  g.computeVertexNormals();
  return g;
}
/** an arch-shaped end wall at z, its face toward +z (dir 1) or −z (−1) */
function archWall(w: number, h: number, z: number, dir: 1 | -1, seg = 18): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let k = 0; k <= seg; k++) { const t = Math.PI * (1 - k / seg); const x = Math.cos(t) * w / 2, y = Math.sin(t) * h; if (k === 0) shape.moveTo(x, y); else shape.lineTo(x, y); }
  const g = new THREE.ShapeGeometry(shape).toNonIndexed();
  const uv = g.getAttribute('uv') as THREE.BufferAttribute, pos = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / 10, pos.getY(i) / 10);
  if (dir < 0) g.rotateY(Math.PI);
  g.translate(0, 0, z);
  return g;
}
function cylinder(r: number, h: number, seg: number, tileU: number, tileV: number, open = false): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg, 1, open).toNonIndexed();
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (2 * Math.PI * r) / tileU, uv.getY(i) * h / tileV);
  g.translate(0, h / 2, 0);
  return g;
}

/** local position of a runway-frame point */
const at = (u: number, v: number, y = 0) => new THREE.Vector3(v, y, -u);

export class AirfieldView {
  readonly group = new THREE.Group();
  private built = false;
  private radar: THREE.Object3D | null = null;
  private readonly socks: THREE.Object3D[] = [];
  private readonly floodlights: THREE.Vector3[] = [];
  private trees?: THREE.InstancedMesh;
  private readonly models: { name: string; place: (o: THREE.Object3D) => void; done: boolean }[] = [];
  private readonly external: { mesh: THREE.Object3D; y: number; n: number; e: number }[] = [];
  private localAtmosphere = false;
  private readonly mats = new Map<string, THREE.Material>();
  /** every static piece, kept unmerged (with the building it belongs to, −1 none) so a ruin can be taken out */
  private readonly pieces: { mat: THREE.Material; geom: THREE.BufferGeometry; building: number }[] = [];
  private readonly merged: THREE.Mesh[] = [];
  /** the building the pieces being added belong to */
  private current = -1;
  /** materials that glow at night, and how bright at full dark */
  private readonly glows: { m: THREE.MeshStandardMaterial; k: number }[] = [];
  /** the camera's north/east from the threshold, for the paving's ground-anchored surface detail */
  private readonly fieldRel = { value: new THREE.Vector2() };
  private seenRuins = -1;
  private radarIndex = -1;

  /** the jets parked on the stands and pads, by the index of their building (spot) */
  private readonly jets = new Map<number, ParkedJet>();

  constructor(readonly layout: AirfieldLayout, private readonly sky: Sky, private readonly clouds: CloudField, private readonly aniso: number,
    private readonly parkedType: (id: string) => Promise<ParkedType | null> = async () => null, private readonly ruins = new Ruins()) {
    this.group.name = `airfield:${layout.field.id}`;
    this.group.visible = false;
  }

  enableAtmosphere(): void {
    this.localAtmosphere = true;
    enhanceAtmosphereObject(this.group, this.sky, this.clouds);
    for (const m of this.mats.values()) if (m instanceof THREE.MeshStandardMaterial) enhanceAtmosphere(m, this.sky, this.clouds);
  }

  /**
   * place the field and turn the radar and windsocks; `windFrom` is the wind's direction of origin (rad, true);
   * `night` 0 (day) … 1 (dark): the lit windows and the tower cab
   */
  update(origin: FloatingOrigin, camN: number, camE: number, dt: number, windFrom: number, windSpeed: number, night = 0): void {
    const f = this.layout.field;
    this.fieldRel.value.set(camN - f.north0, camE - f.east0);
    const [cu, cv] = f.toFrame(camN, camE);
    const d = Math.hypot(Math.max(0, Math.abs(cu - f.length / 2) - f.length / 2), Math.max(0, Math.abs(cv - 150) - 300));
    if (!this.built && d < BUILD_M) this.build();
    this.group.visible = this.built && d < HIDE_M;
    if (!this.group.visible) { for (const j of this.jets.values()) j.object.visible = false; return; }
    if (this.ruins.version !== this.seenRuins) this.merge();
    if (this.trees) this.trees.visible = Math.hypot(d, origin.d + f.elevation) < 10000;
    for (const lamp of this.floodlights) lamp.z = night;
    for (const g of this.glows) g.m.emissiveIntensity = night * g.k;
    for (const [i, j] of this.jets) {
      j.object.visible = !this.ruins.keys.has(buildingKey(this.layout, i));
      if (j.object.visible) j.place(origin);
    }
    origin.place(f.north0, f.east0, -f.elevation, this.group.position);
    this.group.rotation.y = -f.heading;
    if (this.radar) this.radar.rotation.y -= dt * (2 * Math.PI / 4.8); // 12.5 rpm
    // windsocks stream downwind, drooping in a light wind
    const yaw = windFrom - f.heading, droop = 1.4 * (1 - THREE.MathUtils.smoothstep(windSpeed, 0, 8));
    for (const s of this.socks) s.rotation.set(-droop, Math.PI - yaw, 0, 'YXZ');
    for (const m of this.models) {
      if (m.done) continue;
      const o = privateModel(m.name);
      if (o) {
        m.place(o);
        if (this.localAtmosphere) enhanceAtmosphereObject(o, this.sky, this.clouds);
        const [n, e] = f.point(-o.position.z, o.position.x);
        this.external.push({ mesh: o, y: o.position.y, n, e });
        m.done = true;
      } else if (privateModelMissing(m.name)) m.done = true;
    }
    for (const prop of this.external) prop.mesh.position.y = prop.y - visualCurvatureDrop(prop.e - origin.e, prop.n - origin.n);
  }

  private mat(key: string, make: () => THREE.Material): THREE.Material {
    let m = this.mats.get(key);
    if (!m) {
      m = make();
      if (this.localAtmosphere && m instanceof THREE.MeshStandardMaterial) enhanceAtmosphere(m, this.sky, this.clouds);
      this.mats.set(key, m);
    }
    return m;
  }
  private tex(c: HTMLCanvasElement): THREE.CanvasTexture {
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = this.aniso; return t;
  }
  private std(key: string, c: HTMLCanvasElement, rough = 0.85, metal = 0.05, extra: THREE.MeshStandardMaterialParameters = {}): THREE.Material {
    return this.mat(key, () => curved(new THREE.MeshStandardMaterial({ map: this.tex(c), roughness: rough, metalness: metal, ...extra })));
  }
  /** a material whose windows light up at night (`glow`: the lit windows, the emissive map) */
  private lit(key: string, c: HTMLCanvasElement, glow: HTMLCanvasElement, rough = 0.85, metal = 0.05, intensity = 0.45): THREE.Material {
    return this.mat(key, () => {
      const m = curved(new THREE.MeshStandardMaterial({ map: this.tex(c), roughness: rough, metalness: metal, emissive: 0xffffff, emissiveMap: this.tex(glow), emissiveIntensity: 0 }));
      this.glows.push({ m, k: intensity });
      return m;
    });
  }
  private add(m: THREE.Material, g: THREE.BufferGeometry, matrix?: THREE.Matrix4): void {
    if (matrix) g.applyMatrix4(matrix);
    this.pieces.push({ mat: m, geom: g.index ? g.toNonIndexed() : g, building: this.current });
  }

  private build(): void {
    this.built = true;
    const l = this.layout, f = l.field, M = new THREE.Matrix4();
    // ---- paving and paint (the runway's own shader: lit, shadowed, hazed, curved with the earth)
    for (const p of l.props) if (p.kind === 'floodlight') {
      const [n, e] = f.point(p.u, p.v - 20);
      this.floodlights.push(new THREE.Vector3(n - f.north0, e - f.east0, 0));
    }
    const paving = (c: HTMLCanvasElement) => groundPaint(this.sky, this.clouds, this.tex(c), f.elevation, this.fieldRel, this.floodlights);
    const pave = this.mat('pave', () => paving(concrete()));
    const yellow = this.mat('yellow', () => paving(paint('#d9b52a')));
    const white = this.mat('white', () => paving(paint('#d9d6c8')));
    const pg: THREE.BufferGeometry[] = [], yg: THREE.BufferGeometry[] = [];
    for (const s of l.strips) {
      pg.push(stripQuad(s.a, s.b, s.width, 0.03, 40));
      // centreline, and on the taxiways the double edge lines
      yg.push(stripQuad(s.a, s.b, 0.3, 0.05, 1, s.kind === 'spur' ? 0 : 4));
      if (s.kind === 'taxiway') for (const side of [-1, 1]) for (const off of [s.width / 2 - 0.6, s.width / 2 - 1.0]) {
        const du = s.b[0] - s.a[0], dv = s.b[1] - s.a[1], len = Math.hypot(du, dv), nu = -dv / len, nv = du / len;
        const o: [number, number] = [side * nu * off, side * nv * off];
        yg.push(stripQuad([s.a[0] + o[0], s.a[1] + o[1]], [s.b[0] + o[0], s.b[1] + o[1]], 0.15, 0.05, 1, 6));
      }
    }
    for (const p of l.pads) pg.push(quad([[p.v0, -p.u0], [p.v1, -p.u0], [p.v1, -p.u1], [p.v0, -p.u1]], 0.02, 40));
    // hold-short bars across the connectors 60 m from the runway edge (two solid, two dashed)
    const holdV = f.width / 2 + 60;
    for (const u of [-60, f.length + 60]) for (let k = 0; k < 4; k++) {
      const v = holdV + k * 0.45;
      if (k < 2) yg.push(stripQuad([u - 11.5, v], [u + 11.5, v], 0.15, 0.06, 1));
      else for (let x = -11.5; x < 11.5; x += 1.8) yg.push(stripQuad([u + x, v], [u + x + 0.9, v], 0.15, 0.06, 1));
    }
    // apron stands: lead-in lines and stop bars for four jets
    const apron = l.pads.find((p) => p.kind === 'apron');
    if (apron) {
      for (const b of l.buildings) {
        if (b.kind !== 'parked' || b.u0 < apron.u0 || b.u1 > apron.u1) continue;
        const u = (b.u0 + b.u1) / 2;
        yg.push(stripQuad([u, apron.v0], [u, b.v1], 0.25, 0.05, 1));
        yg.push(stripQuad([u - 3, b.v1], [u + 3, b.v1], 0.5, 0.05, 1));
        for (const s of [-1, 1]) {
          this.add(white, stripQuad([u + s * 14, b.v0 - 6], [u + s * 14, b.v1 + 6], 0.25, 0.045, 1));
          for (const v of [b.v0 - 6, b.v1 + 6]) this.add(white, stripQuad([u + s * 14, v], [u + s * 9, v], 0.25, 0.045, 1));
        }
      }
      const lane = apron.v1 - 14;
      for (const v of [lane - 4, lane + 4]) this.add(white, stripQuad([apron.u0, v], [apron.u1, v], 0.22, 0.045, 1));
      for (let u = apron.u0 + 3; u < apron.u1 - 5; u += 12) this.add(white, stripQuad([u, lane], [u + 5, lane], 0.2, 0.045, 1));
    }
    for (const p of l.props) if (p.kind === 'windsock') {
      for (let k = 0; k < 12; k++) {
        const arc = new THREE.RingGeometry(7.5, 9, 4, 1, k * Math.PI / 6, Math.PI / 9);
        this.add(white, arc.rotateX(-Math.PI / 2).translate(p.v, 0.035, -p.u));
      }
    }
    for (const g of pg) this.add(pave, g);
    for (const g of yg) this.add(yellow, g);
    // ---- buildings
    l.buildings.forEach((b, i) => {
      this.current = i; this.building(b, M);
      if (b.kind === 'radar') this.radarIndex = i;
      if (b.kind === 'parked' && b.type) {
        // the jet, once its type is baked, set down on the spot with its nose where the layout says
        const [n, e] = f.point((b.u0 + b.u1) / 2, (b.v0 + b.v1) / 2), heading = f.heading + (b.nose ?? 0);
        void this.parkedType(b.type).then((t) => {
          if (!t || !this.group.parent) return;
          const j = new ParkedJet(t, n, e, f.elevation, heading);
          j.object.visible = false; this.group.parent.add(j.object); this.jets.set(i, j);
        });
      }
    });
    this.current = -1;
    this.distanceBoards();
    this.trees = fieldTrees(l, this.mat('foliage', () => curved(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }))));
    this.group.add(this.trees);
    // ---- the fence: posts every 3 m round the site, three strands
    this.fence();
    // ---- props
    for (const p of l.props) this.prop(p);
    this.merge();
  }

  private distanceBoards(): void {
    const f = this.layout.field, interval = 304.8, count = Math.floor(f.length / interval);
    if (!count) return;
    const steel = this.mat('steel', () => curved(new THREE.MeshStandardMaterial({ color: 0x8a8f8a, roughness: 0.5, metalness: 0.6 })));
    const face = this.mat('remaining', () => {
      const map = this.tex(canvas(128 * count, 128, g => {
        g.fillStyle = '#15181a'; g.fillRect(0, 0, 128 * count, 128);
        g.fillStyle = '#fffdf0'; g.font = 'bold 130px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        for (let k = 0; k < count; k++) g.fillText(String(k + 1), 64 + k * 128, 69);
      }));
      const m = curved(new THREE.MeshStandardMaterial({ name: 'runway:distance', map, emissive: 0xffffff, emissiveMap: map }));
      this.glows.push({ m, k: 0.002 });
      return m;
    });
    for (const dir of [1, -1]) for (let k = 1; k <= count; k++) {
      const u = dir > 0 ? f.length - k * interval : k * interval;
      let v = -dir * (f.width / 2 + 13);
      if (pavedAt(...f.point(u, v))) v = -v;
      const board = new THREE.PlaneGeometry(1.8, 1.8);
      const uv = board.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setX(i, (k - 1 + uv.getX(i)) / count);
      if (dir < 0) board.rotateY(Math.PI);
      this.add(face, board.translate(v, 1.12, -u + dir * 0.1));
      this.add(steel, new THREE.BoxGeometry(1.8, 1.8, 0.18).translate(v, 1.12, -u));
      this.add(steel, new THREE.BoxGeometry(0.18, 0.3, 0.18).translate(v, 0.15, -u));
    }
  }

  /** (re)merge the static pieces per material: the standing buildings, and the ruins' rubble in place of the fallen */
  private merge(): void {
    this.seenRuins = this.ruins.version;
    for (const m of this.merged) { m.removeFromParent(); m.geometry.dispose(); }
    this.merged.length = 0;
    const ruined = (i: number) => i >= 0 && this.ruins.keys.has(buildingKey(this.layout, i));
    const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const put = (m: THREE.Material, g: THREE.BufferGeometry) => { let a = byMat.get(m); if (!a) byMat.set(m, (a = [])); a.push(g); };
    for (const p of this.pieces) if (!ruined(p.building)) put(p.mat, p.geom);
    const rubble: THREE.BufferGeometry[] = [];
    this.layout.buildings.forEach((b, i) => { if (ruined(i)) for (const [m, g] of this.ruin(b, i)) { put(m, g); rubble.push(g); } });
    for (const [m, list] of byMat) {
      const g = mergeGeometries(list, false);
      if (!g) continue;
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, m);
      const ground = m instanceof THREE.ShaderMaterial;
      mesh.castShadow = !ground; mesh.receiveShadow = true;
      this.group.add(mesh); this.merged.push(mesh);
    }
    for (const g of rubble) g.dispose();
    if (this.radar) this.radar.visible = !ruined(this.radarIndex);
  }

  /** what a fallen building leaves: concrete chunks heaped to the rubble height, the ground scorched; a shelter's arch
   * slumped, a tank burst open */
  private ruin(b: Building, i: number): [THREE.Material, THREE.BufferGeometry][] {
    const out: [THREE.Material, THREE.BufferGeometry][] = [];
    const rub = this.mat('rubble', () => curved(new THREE.MeshStandardMaterial({ color: 0x55524c, roughness: 1 })));
    const char = this.mat('char', () => curved(new THREE.MeshStandardMaterial({ color: 0x1c1a18, roughness: 1 })));
    const uc = (b.u0 + b.u1) / 2, vc = (b.v0 + b.v1) / 2, lu = b.u1 - b.u0, lv = b.v1 - b.v0, h = rubbleHeight(b);
    let r = 1000 + i * 977;
    const rnd = () => { r = (r * 16807) % 2147483647; return r / 2147483647; };
    // the scorched ground under it
    out.push([char, new THREE.BoxGeometry(lv * 1.25, 0.08, lu * 1.25).toNonIndexed().translate(...at(uc, vc, 0.04).toArray())]);
    if (b.kind === 'has') {
      const m = new THREE.Matrix4().makeRotationY(Math.PI / 2).premultiply(new THREE.Matrix4().makeTranslation(...at(uc, b.v0).toArray()));
      out.push([rub, arch(lu * 1.08, h, lv, 0).applyMatrix4(m)]);
    } else if (b.kind === 'tank') {
      out.push([char, cylinder(lu / 2, 2, 20, 10, 10).translate(...at(uc, vc).toArray())]);
    }
    const n = b.kind === 'tower' ? 10 : b.kind === 'tank' ? 6 : 18;
    for (let k = 0; k < n; k++) {
      const w = 1 + rnd() * Math.min(5, lu / 4), d = 1 + rnd() * Math.min(5, lv / 4), hh = 0.6 + rnd() * h;
      const g = new THREE.BoxGeometry(d, hh, w).toNonIndexed();
      g.rotateY(rnd() * 3).rotateX((rnd() - 0.5) * 0.6).translate(...at(uc + (rnd() - 0.5) * lu * 0.9, vc + (rnd() - 0.5) * lv * 0.9, hh * 0.4).toArray());
      out.push([rnd() < 0.3 ? char : rub, g]);
    }
    return out;
  }

  private building(b: Building, M: THREE.Matrix4): void {
    const uc = (b.u0 + b.u1) / 2, vc = (b.v0 + b.v1) / 2, lu = b.u1 - b.u0, lv = b.v1 - b.v0;
    /** a box `du` long along u, `h` high, `dv` across v, centred `ou`/`ov` off the footprint's centre, from height y */
    const box = (m: THREE.Material, du: number, h: number, dv: number, tile: number, ou = 0, y = 0, ov = 0) =>
      this.add(m, metricBox(dv, h, du, tile).translate(...at(uc + ou, vc + ov, y).toArray()));
    /** the frame turned so local x runs along +u and local z along +v (arches, vaults, door walls) */
    const along = (y = 0, v = vc) => new THREE.Matrix4().makeRotationY(Math.PI / 2).premultiply(new THREE.Matrix4().makeTranslation(...at(uc, v, y).toArray()));
    /** a wall plane `w` along u × `h` facing −v at v, its texture `tileU` metres a repeat across (0: once) */
    const doorWall = (m: THREE.Material, w: number, h: number, v: number, tileU: number, tileV: number) => {
      const g = new THREE.PlaneGeometry(w, h).toNonIndexed();
      if (tileU > 0) { const uv = g.getAttribute('uv') as THREE.BufferAttribute; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / tileU, uv.getY(i) * h / tileV); }
      g.translate(0, h / 2, 0); g.rotateY(-Math.PI / 2); g.translate(...at(uc, v).toArray());
      this.add(m, g);
    };
    switch (b.kind) {
      case 'has': {
        // the arch spans u and runs back along v from the doors
        const conc = this.std('has', shelterConcrete(), 0.9);
        const door = this.std('hasdoor', blastDoor(), 0.6, 0.4);
        const m = along(0, b.v0);
        this.add(conc, arch(lu, b.height, lv, 0), m);
        this.add(conc, archWall(lu, b.height, lv, 1), m);
        // the front: a concrete arch frame with the two door leaves set before it
        this.add(conc, archWall(lu + 1.6, b.height + 0.8, -0.6, -1), m);
        for (const s of [-1, 1]) {
          const leaf = metricBox(lu * 0.46, b.height * 0.8, 0.5, 1);
          const uv = leaf.getAttribute('uv') as THREE.BufferAttribute, pos = leaf.getAttribute('position') as THREE.BufferAttribute;
          for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / (lu * 0.46) + 0.5, pos.getY(i) / (b.height * 0.8));
          leaf.translate(s * lu * 0.235, 0, -1.0);
          this.add(door, leaf, m);
        }
        // the exhaust port box at the back
        this.add(conc, metricBox(6, 4.5, 3, 10).translate(0, 0, lv + 1.5), m);
        break;
      }
      case 'hangar': {
        const wall = this.std('clad', cladding([150, 156, 145]), 0.7, 0.3);
        const roof = this.lit('vault', hangarRoof(false), hangarRoof(true), 0.68, 0.3, 0.006);
        const n = this.layout.buildings.filter(x => x.kind === 'hangar').indexOf(b) + 1;
        const doors = this.lit(`hdoor${n}`, hangarDoors(this.layout.field, n, false), hangarDoors(this.layout.field, n, true), 0.65, 0.3);
        const H = b.height - 4;
        box(wall, lu, H, lv, 8);
        // a barrel roof, 4 m rise, curving across the width (u) and running back along v
        const m = along(H, vc);
        const vault = arch(lu, 4, lv, -lv / 2, 12);
        const { uv, position } = vault.attributes;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, position.getX(i) / lu + 0.5, position.getZ(i) / lv + 0.5);
        this.add(roof, vault, m);
        for (const s of [-1, 1] as const) this.add(wall, archWall(lu, 4, (s * lv) / 2, s, 12), m);
        box(wall, lu, 0.4, 1.2, 8, 0, H - 0.45, -lv / 2);
        for (const s of [-1, 1]) box(wall, 1, H, 0.9, 8, s * (lu - 1) / 2, 0, -lv / 2);
        doorWall(doors, lu - 2, H - 0.5, b.v0 - 0.05, 0, 0);
        break;
      }
      case 'tower': {
        const fac = this.lit('fac', facade('#c8c1b0', 31), facadeGlow(31));
        const conc = this.std('has', shelterConcrete(), 0.9);
        const gl = this.mat('glass', () => {
          // the cab at night: the consoles' green-white glow through the glass
          const m = curved(new THREE.MeshStandardMaterial({ map: this.tex(glass()), roughness: 0.08, metalness: 0.6, emissive: 0x7fd8a0, emissiveIntensity: 0 }));
          this.glows.push({ m, k: 0.16 });
          return m;
        });
        const roof = this.std('roof', roofGravel(), 0.95);
        box(fac, 14, 8, 14, 24);
        box(conc, 6, 13, 6, 10, 0, 8);
        // the cab: an octagonal glass ring slanting outward, its floor slab and an overhanging roof
        const cab = new THREE.CylinderGeometry(5.2, 4.4, 4, 8, 1, true).toNonIndexed();
        const uv = cab.getAttribute('uv') as THREE.BufferAttribute;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 4, uv.getY(i));
        cab.translate(...at(uc, vc, 23).toArray());
        this.add(gl, cab);
        this.add(conc, cylinder(4.6, 0.6, 8, 10, 10).translate(...at(uc, vc, 20.4).toArray()));
        this.add(roof, cylinder(5.9, 0.7, 8, 10, 10).translate(...at(uc, vc, 25).toArray()));
        for (const [du, dv, h] of [[2, 1, 4], [-1.5, -2, 6], [0.5, 2.5, 3]]) this.add(conc, cylinder(0.08, h, 5, 1, 1).translate(...at(uc + du, vc + dv, 25.7).toArray()));
        break;
      }
      case 'ops': case 'fire': {
        const fac = b.kind === 'fire' ? this.lit('firefront', fireFront(), fireGlow()) : this.lit('fac', facade('#c8c1b0', 31), facadeGlow(31));
        const side = this.lit('facb', facade('#bdb5a2', 37), facadeGlow(37));
        const roof = this.std('roof', roofGravel(), 0.95);
        box(side, lu, b.height, lv, b.kind === 'fire' ? 30 : 24);
        // the front (toward −v) carries its own facade
        doorWall(fac, lu, b.height, b.v0 - 0.04, b.kind === 'fire' ? 0 : 24, 9.9);
        box(roof, lu + 0.6, 0.6, lv + 0.6, 10, 0, b.height);
        for (let k = -1; k <= 1; k++) box(side, 2.2, 1.4, 1.6, 4, (k * lu) / 3, b.height + 0.6, lv * 0.1);
        break;
      }
      case 'tank': {
        const skin = this.std('tank', tankSkin(), 0.6, 0.2);
        const r = lu / 2;
        this.add(skin, cylinder(r, b.height - 1.2, 28, 22, 11).translate(...at(uc, vc).toArray()));
        const cone = new THREE.ConeGeometry(r, 1.2, 28).toNonIndexed(); cone.translate(...at(uc, vc, b.height - 0.6).toArray());
        this.add(skin, cone);
        // a stair spiralling up the side
        for (let k = 0; k < 10; k++) {
          const a = (k / 10) * Math.PI * 0.9, y = (k / 10) * (b.height - 1.2);
          const step = metricBox(1.2, 0.15, 0.6, 4).applyMatrix4(new THREE.Matrix4().makeRotationY(-a));
          this.add(skin, step.translate(...at(uc + Math.sin(a) * (r + 0.4), vc + Math.cos(a) * (r + 0.4), y).toArray()));
        }
        break;
      }
      case 'berm': {
        const soil = this.std('earth', earth(), 1);
        // four low earth walls round the farm
        box(soil, lu, b.height, 4, 8, 0, 0, -lv / 2); box(soil, lu, b.height, 4, 8, 0, 0, lv / 2);
        box(soil, 4, b.height, lv, 8, -lu / 2, 0, 0); box(soil, 4, b.height, lv, 8, lu / 2, 0, 0);
        break;
      }
      case 'radar': {
        const steel = this.mat('steel', () => curved(new THREE.MeshStandardMaterial({ color: 0x8a8f8a, roughness: 0.5, metalness: 0.6 })));
        // a four-legged lattice mast, then the turning antenna (its own mesh)
        for (const [du, dv] of [[-2, -2], [2, -2], [2, 2], [-2, 2]]) this.add(steel, cylinder(0.15, b.height, 6, 1, 1).translate(...at(uc + du, vc + dv).toArray()));
        for (let y = 2; y < b.height; y += 3.5) {
          for (const s of [-2, 2]) {
            box(steel, 4, 0.12, 0.12, 1, 0, y, s); box(steel, 0.12, 0.12, 4, 1, s, y, 0);
          }
        }
        const head = new THREE.Group();
        const dish = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 5, 16, 1, true, -Math.PI / 4, Math.PI / 2), steel);
        dish.rotation.z = Math.PI / 2; dish.position.set(0, 1.5, -1.2); dish.castShadow = true;
        const feed = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 2), steel); feed.position.set(0, 0.6, 1.2);
        head.add(dish, feed);
        head.position.copy(at(uc, vc, b.height));
        this.group.add(head); this.radar = head;
        break;
      }
    }
    void M;
  }

  private fence(): void {
    const [u0, u1, v0, v1] = this.layout.site;
    const pts: THREE.Vector3[] = [];
    const run = (a: [number, number], b: [number, number]) => { const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3); for (let k = 0; k < n; k++) pts.push(at(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n)); };
    run([u0, v0], [u1, v0]); run([u1, v0], [u1, v1]); run([u1, v1], [u0, v1]); run([u0, v1], [u0, v0]);
    const post = new THREE.BoxGeometry(0.08, 2.4, 0.08).translate(0, 1.2, 0);
    const steel = this.mat('steel', () => curved(new THREE.MeshStandardMaterial({ color: 0x8a8f8a, roughness: 0.5, metalness: 0.6 })));
    const posts = new THREE.InstancedMesh(post, steel, pts.length);
    const m = new THREE.Matrix4();
    pts.forEach((p, i) => posts.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
    this.group.add(posts);
    // the strands: one wire per side and height
    const corners = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
    for (let i = 0; i < 4; i++) {
      const a = corners[i], b = corners[(i + 1) % 4], len = a.distanceTo(b);
      for (const y of [0.6, 1.4, 2.2]) {
        const g = new THREE.BoxGeometry(len, 0.02, 0.02).toNonIndexed();
        g.applyMatrix4(new THREE.Matrix4().makeRotationY(-Math.atan2(b.z - a.z, b.x - a.x)).premultiply(new THREE.Matrix4().makeTranslation((a.x + b.x) / 2, y, (a.z + b.z) / 2)));
        this.add(steel, g);
      }
    }
  }

  private prop(p: Prop): void {
    const pos = at(p.u, p.v), yaw = p.yaw;
    /** place a model copy `du`/`dv` off the prop (in its own turned frame), turned a further `turn` */
    const putAt = (du: number, dv: number, turn = 0) => (o: THREE.Object3D) => {
      const c = Math.cos(yaw), s = Math.sin(yaw);
      o.position.set(pos.x + du * c + dv * s, pos.y, pos.z - du * s + dv * c); o.rotation.y = yaw + turn; this.group.add(o);
    };
    switch (p.kind) {
      case 'floodlight': {
        // a 20 m apron floodlight mast with its lamp head (the lamps are drawn with the airfield lights)
        const steel = this.mat('steel', () => curved(new THREE.MeshStandardMaterial({ color: 0x8a8f8a, roughness: 0.5, metalness: 0.6 })));
        this.add(steel, cylinder(0.22, 20, 8, 1, 1).translate(pos.x, 0, pos.z));
        this.add(steel, new THREE.BoxGeometry(0.5, 0.8, 2.6).toNonIndexed().translate(pos.x, 20.2, pos.z));
        break;
      }
      case 'windsock': {
        const steel = this.mat('steel', () => curved(new THREE.MeshStandardMaterial({ color: 0x8a8f8a, roughness: 0.5, metalness: 0.6 })));
        this.add(steel, cylinder(0.1, 7, 6, 1, 1).translate(pos.x, 0, pos.z));
        const sock = new THREE.Group();
        const cloth = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.2, 3.6, 12, 1, true).rotateX(Math.PI / 2).translate(0, 0, -1.8), this.mat('sock', () => curved(new THREE.MeshStandardMaterial({ map: this.tex(windsock()), roughness: 0.9, side: THREE.DoubleSide }))));
        sock.add(cloth);
        sock.position.set(pos.x, 7, pos.z);
        this.group.add(sock);
        this.socks.push(sock);
        break;
      }
      case 'jbd': this.model('airfield-jbd', putAt(0, 0), () => { const s = this.mat('steel', () => curved(new THREE.MeshStandardMaterial({ color: 0x8a8f8a }))); const m = new THREE.Mesh(metricBox(12, 3.6, 0.4, 4), s); m.rotation.x = -0.3; return m; }); break;
      case 'fuel-truck': this.model('airfield-hemtt', putAt(0, 0), null); break;
      case 'crates':
        // a stack of weapons crates and a small fuel bowser tank by the shelter
        for (const [du, dv, turn] of [[0, 0, 0], [0, 1.3, 0], [2.2, 0.4, 0.2]] as const) this.model('kit-crate', putAt(du, dv, turn), null);
        this.model('airfield-fueltank', putAt(-5, 1, 0.3), null);
        break;
      case 'aaa-site': {
        // a gun pit: a ring of sandbag walls (two courses) round a ZU-23
        for (let k = 0; k < 10; k++) {
          const a = (k / 10) * Math.PI * 2, r = 4.2;
          for (const course of [0, 1]) this.model('kit-sandbags', (o) => { sandbagTint(o); putAt(Math.cos(a) * r, Math.sin(a) * r, -a + Math.PI / 2)(o); o.position.y += course * 0.45; }, null);
        }
        this.model('aaa-zu23', putAt(0, 0), null);
        break;
      }
    }
  }

  /** a personal-use model placed when (and if) it loads; `stand` draws a stand-in meanwhile (else nothing) */
  private model(name: string, put: (o: THREE.Object3D) => void, stand: (() => THREE.Object3D) | null): void {
    const stub = stand ? stand() : null;
    if (stub) put(stub);
    this.models.push({ name, done: false, place: (o) => { if (stub) stub.removeFromParent(); put(o); } });
  }
}
