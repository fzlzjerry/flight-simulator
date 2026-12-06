/**
 * Generic fighter cockpit for the cockpit view, built around the data file's pilot eye point (body frame FRD, m) and
 * its `cockpit` description (stick, windscreen frame, panel colour). None of the converted models has a usable
 * interior, so every aircraft gets this one; the exterior model stays visible around it (front faces only), so wings,
 * tails and effects are seen from the seat.
 *
 *  - glareshield and the HUD: body sunk in the coaming, two combiner glasses in a frame;
 *  - instrument panel: two multifunction displays showing the live radar (left) and situation (right) pages, the RWR
 *    scope and a standby attitude indicator between them, the up-front controls with their data display under the
 *    HUD, caution lights;
 *  - side consoles with switch panels, the throttle (moves with the lever), the stick (right-hand side stick or centre
 *    stick, deflects with the pilot's input), the ejection seat with its handle;
 *  - canopy sills, the canopy's rear arch, the windscreen bow where the type has one (they cast shadows into the
 *    cockpit), and the glazing seen from inside as a tint (gold on the coated canopies).
 * The displays redraw at 12 Hz.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { AircraftData } from '../../sim/data/schema';
import type { Aircraft } from '../../sim/Aircraft';
import { TacticalDisplays, type RwrPicture, type TacticalPicture } from '../../ui/TacticalDisplays';
import type { HudUnits } from '../../ui/Hud';
import { markOwned } from '../dispose';
import { TEXTURE_QUALITY } from '../textureQuality';

const DISPLAY_HZ = 12;
/** logical page size the tactical displays draw at (their canvases are 512 px) */
const PAGE = 240;

type Pixel = readonly [number, number];
export type HudAperture = readonly [Pixel, Pixel, Pixel, Pixel];

interface PanelLayout {
  page: number; gap: number; drop: number; scope: number; panoramic?: boolean;
}
export type CockpitPanelStyle = 'classic' | 'wide' | 'panoramic';
const PANELS: Record<CockpitPanelStyle, PanelLayout> = {
  classic: { page: 0.152, gap: 0.124, drop: 0.37, scope: 0.09 },
  wide: { page: 0.19, gap: 0.098, drop: 0.39, scope: 0.11 },
  panoramic: { page: 0.178, gap: 0.002, drop: 0.383, scope: 0.09, panoramic: true },
};
const DEFAULT_STYLE: Record<string, CockpitPanelStyle> = {
  f22a: 'wide', f35a: 'panoramic', f35b: 'panoramic', j20: 'wide', su57: 'wide',
};

export function canopySurface(node: string, material: string, opacity: number, blended = opacity < 1): 'glass' | 'paint' | undefined {
  const canopy = /canopy|windshield|windscreen|window|glass|glazing|visor|combiner/i;
  const frame = /frame|rail|arch|hinge|sill|bow|post/i;
  if (!canopy.test(node) && !canopy.test(material)) return undefined;
  if (frame.test(material) || (!/glass|glazing/i.test(material) && frame.test(node))) return 'paint';
  return blended ? 'glass' : 'paint';
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): { texture: THREE.CanvasTexture; g: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  draw(g);
  // the cockpit's own drawing: freed with it (AircraftVisual.dispose)
  const texture = markOwned(new THREE.CanvasTexture(c));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = TEXTURE_QUALITY.anisotropy;
  return { texture, g };
}

/** an MFD bezel: dark frame with the option-select buttons round the screen, the screen area left black */
function bezelTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g) => {
    g.fillStyle = '#1b1e21';
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#0c0d0e';
    g.fillRect(26, 26, 204, 204);
    g.fillStyle = '#3a3f44';
    for (let i = 0; i < 5; i++) {
      const p = 50 + i * 39;
      g.fillRect(p - 9, 6, 18, 12); g.fillRect(p - 9, 238, 18, 12);
      g.fillRect(6, p - 9, 12, 18); g.fillRect(238, p - 9, 12, 18);
    }
    g.fillStyle = '#5a6066';
    g.font = 'bold 9px monospace';
    g.fillText('BRT', 4, 252); g.fillText('CON', 226, 252);
  }).texture;
}

/** the instrument panel's face: the panel colour with a fine grain, engraved outlines and screw heads */
function panelTexture(panel: THREE.Color): THREE.CanvasTexture {
  const c = (v: number) => Math.round(Math.pow(Math.min(v, 1), 1 / 2.2) * 255);
  return canvasTexture(512, 296, (g) => {
    g.fillStyle = `rgb(${c(panel.r)},${c(panel.g)},${c(panel.b)})`;
    g.fillRect(0, 0, 512, 296);
    const img = g.getImageData(0, 0, 512, 296);
    for (let i = 0; i < img.data.length; i += 4) { const n = (Math.random() - 0.5) * 10; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n; }
    g.putImageData(img, 0, 0);
    g.strokeStyle = 'rgba(0,0,0,0.55)';
    g.lineWidth = 2;
    g.strokeRect(6, 6, 500, 284);
    g.fillStyle = 'rgba(200,200,200,0.35)';
    for (const [x, y] of [[14, 14], [498, 14], [14, 282], [498, 282]]) { g.beginPath(); g.arc(x, y, 3, 0, Math.PI * 2); g.fill(); }
  }).texture;
}

/** a console switch panel: grey panel, lettering, toggles and knobs */
function consoleTexture(seed: number, panel: THREE.Color): THREE.CanvasTexture {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const base = `rgb(${Math.round(Math.pow(panel.r, 1 / 2.2) * 255)},${Math.round(Math.pow(panel.g, 1 / 2.2) * 255)},${Math.round(Math.pow(panel.b, 1 / 2.2) * 255)})`;
  return canvasTexture(512, 256, (g) => {
    g.fillStyle = base;
    g.fillRect(0, 0, 512, 256);
    // panels separated by grooves, each with a few controls and white labels
    for (let px = 0; px < 512; px += 128) {
      g.strokeStyle = 'rgba(0,0,0,0.7)';
      g.lineWidth = 3;
      g.strokeRect(px + 2, 2, 124, 252);
      for (let k = 0; k < 4; k++) {
        const x = px + 20 + (k % 2) * 60, y = 30 + Math.floor(k / 2) * 110 + rnd() * 20;
        g.fillStyle = 'rgba(230,230,230,0.8)';
        g.font = '10px monospace';
        g.fillText(['RADAR', 'ECM', 'FUEL', 'ENG', 'NAV', 'COMM', 'IFF', 'OXY', 'LIGHT', 'AVION'][Math.floor(rnd() * 10)], x - 10, y - 8);
        if (rnd() < 0.5) {
          // knob
          g.fillStyle = '#111';
          g.beginPath(); g.arc(x + 14, y + 22, 13, 0, Math.PI * 2); g.fill();
          g.strokeStyle = '#ddd'; g.lineWidth = 2;
          g.beginPath(); g.moveTo(x + 14, y + 22); g.lineTo(x + 14 + 10 * Math.cos(rnd() * 6), y + 22 + 10 * Math.sin(rnd() * 6)); g.stroke();
        } else {
          // toggle switches
          for (let t = 0; t < 3; t++) {
            g.fillStyle = '#222'; g.fillRect(x + t * 14, y + 10, 9, 24);
            g.fillStyle = '#bbb'; g.fillRect(x + t * 14 + 2, y + (rnd() < 0.5 ? 10 : 22), 5, 12);
          }
        }
      }
    }
  }).texture;
}

/**
 * The cockpit tub relative to the eye (m, body frame): aft wall, the bulkhead under the panel, inner faces of the side
 * walls, the floor below the eye, and the top of the space the exterior model is cut away from in this view (above
 * the canopy). AircraftVisual clips the exterior model to this box.
 */
export const TUB = { aft: 0.9, fwd: 0.8, halfWidth: 0.46, floor: 0.93, top: 0.7 } as const;

export class CockpitShell {
  /** display brightness multiplier: 0.85 drawn straight to the screen, more when the output pass tone-maps them */
  static displayGain = 0.85;
  readonly group = new THREE.Group();
  private readonly combiner: THREE.Mesh;
  private readonly corner = new THREE.Vector3();
  private readonly fcr: { t: THREE.CanvasTexture; d: TacticalDisplays };
  private readonly sa: { t: THREE.CanvasTexture; d: TacticalDisplays };
  private readonly rwrScope: { t: THREE.CanvasTexture; d: TacticalDisplays };
  private readonly adi: { t: THREE.CanvasTexture; g: CanvasRenderingContext2D };
  private readonly ded: { t: THREE.CanvasTexture; g: CanvasRenderingContext2D };
  private readonly throttle = new THREE.Group();
  private readonly stick = new THREE.Group();
  private throttleX0 = 0;
  private lastDraw = -1;

  constructor(data: AircraftData, style: CockpitPanelStyle = DEFAULT_STYLE[data.id] ?? 'classic') {
    const g = this.group;
    g.name = 'cockpitShell';
    const [ex, , ez] = data.geometry.pilotEye_m;
    const ck = data.cockpit ?? { stick: 'side', windscreenFrame: false, panel: [0.06, 0.065, 0.07] as [number, number, number] };
    const panelColor = new THREE.Color().setRGB(ck.panel[0], ck.panel[1], ck.panel[2]);
    const layout = PANELS[style];
    // the tub sees little of the sky: image-based light at a fraction
    const coaming = new THREE.MeshStandardMaterial({ color: 0x0b0c0d, metalness: 0, roughness: 0.95, envMapIntensity: 0.35 });
    const panel = new THREE.MeshStandardMaterial({ color: panelColor, metalness: 0.05, roughness: 0.75, envMapIntensity: 0.35 });
    // painted frames and sills: matte (a metallic finish lit the sill edge as a bright line across the view)
    const frame = new THREE.MeshStandardMaterial({ color: 0x15171a, metalness: 0, roughness: 0.75, envMapIntensity: 0.35 });
    const metal = new THREE.MeshStandardMaterial({ color: 0x55595e, metalness: 0.8, roughness: 0.35 });
    const black = new THREE.MeshStandardMaterial({ color: 0x080808, metalness: 0.1, roughness: 0.6 });
    const cushion = new THREE.MeshStandardMaterial({ color: 0x2a2b22, metalness: 0, roughness: 0.95 });
    const yellow = new THREE.MeshStandardMaterial({ color: 0xc8a000, metalness: 0, roughness: 0.6 });
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = g, cast = false) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.receiveShadow = true;
      mesh.castShadow = cast;
      parent.add(mesh);
      return mesh;
    };
    /** rounded box: size, centre, rotation about body y (pitch of the part), radius */
    const rbox = (sx: number, sy: number, sz: number, x: number, y: number, z: number, m: THREE.Material, rotY = 0, r = 0.012, parent: THREE.Object3D = g, cast = false) => {
      const geo = new RoundedBoxGeometry(sx, sy, sz, 3, Math.min(r, 0.49 * Math.min(sx, sy, sz)));
      if (rotY) geo.rotateY(rotY);
      geo.translate(x, y, z);
      return add(geo, m, parent, cast);
    };
    // a plane facing the pilot (−x): plane +X → body +y (right), plane +Y → body −z (up)
    const facePilot = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0));
    const screen = (w: number, h: number, x: number, y: number, z: number, lean: number, map: THREE.Texture, toneMapped = false) => {
      const mat = toneMapped
        ? new THREE.MeshStandardMaterial({ map, roughness: 0.7, envMapIntensity: 0.35 })
        : new THREE.MeshBasicMaterial({ map, toneMapped: false, color: new THREE.Color(1, 1, 1).multiplyScalar(CockpitShell.displayGain) });
      const mesh = add(new THREE.PlaneGeometry(w, h).applyMatrix4(facePilot), mat);
      if (mat instanceof THREE.MeshBasicMaterial) mesh.onBeforeRender = (renderer) => {
        const adapted = Math.max(1, renderer.toneMappingExposure / 0.35);
        const hdr = renderer.getRenderTarget()?.texture.type === THREE.HalfFloatType;
        const dim = 0.62 + 0.38 / Math.sqrt(adapted);
        mat.color.setScalar(CockpitShell.displayGain * dim / (hdr ? adapted : 1));
      };
      mesh.position.set(x, y, z);
      mesh.rotation.y = lean;
      return mesh;
    };

    // ---- instrument panel, leaning back, and the glareshield over it
    const PX = ex + 0.72, PZ = ez + 0.38, LEAN = 0.3;
    rbox(0.05, 0.86, 0.5, PX, 0, PZ, panel, LEAN, 0.02);
    /** x of the panel face at height z, a little proud of it */
    const faceX = (z: number) => PX - 0.025 * Math.cos(LEAN) + ((z - PZ) / Math.cos(LEAN)) * Math.sin(LEAN) - 0.006;
    // the panel face: grain, screw heads, engraved outlines (behind the displays)
    screen(0.84, 0.48, faceX(PZ) + 0.003, 0, PZ, LEAN, panelTexture(panelColor), true).receiveShadow = true;
    // glareshield: a solid hood from the panel's top edge (a rounded lip overhanging it) forward to the windscreen,
    // its top sloping down; a profile in the x–z plane extruded across the cockpit. It shades the panel under it.
    {
      const lipX = ex + 0.6, lipZ = ez + 0.12;
      const prof = new THREE.Shape();
      // shape coordinates: (x forward, −z up) relative to the lip
      prof.moveTo(0, 0);
      prof.quadraticCurveTo(-0.02, -0.015, 0.0, -0.03); // the rounded lip
      prof.lineTo(0.06, -0.035);
      prof.lineTo(0.5, -0.0);
      prof.lineTo(0.5, -0.16);
      prof.lineTo(0.12, -0.2);
      prof.lineTo(0.02, -0.03);
      prof.closePath();
      const hood = new THREE.ExtrudeGeometry(prof, { depth: 0.74, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.012, bevelSegments: 3, curveSegments: 6 });
      // shape (x, y, extrude z) → body (x, y across, z down): x → x, shape y → −z, extrude → y
      hood.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)));
      hood.translate(lipX, -0.37, lipZ);
      add(hood, coaming, g, true);
    }
    // ---- HUD: body in the coaming, frame posts, two combiner glasses
    const hx = ex + 0.6;
    rbox(0.16, 0.17, 0.05, hx + 0.08, 0, ez + 0.11, black, 0, 0.012, g, true);
    for (const y of [-0.075, 0.075]) rbox(0.008, 0.007, 0.15, hx - 0.01, y, ez + 0.02, frame, 0.32, 0.003, g, true);
    rbox(0.008, 0.155, 0.007, hx - 0.035, 0, ez - 0.05, frame, 0, 0.003, g, true);
    const combiner = new THREE.MeshStandardMaterial({ color: 0x86b896, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.12, depthWrite: false, envMapIntensity: 0.8 });
    const addCombiner = (dx: number) => {
      const c = add(new THREE.PlaneGeometry(0.145, 0.13).applyMatrix4(facePilot), combiner);
      c.position.set(hx - 0.02 + dx, 0, ez + 0.015);
      c.rotation.y = 0.32;
      c.renderOrder = 3;
      return c;
    };
    this.combiner = addCombiner(0);
    this.combiner.name = 'hud:aperture';
    addCombiner(0.025);
    // ---- up-front controls under the HUD: data entry display and keypad
    this.ded = (() => { const { texture, g: cg } = canvasTexture(512, 256, () => {}); return { t: texture, g: cg }; })();
    this.drawDed(null);
    screen(0.17, 0.085, faceX(ez + 0.235), 0, ez + 0.235, LEAN, this.ded.t, true);
    // ---- MFDs (bezel + live screen), the RWR scope and the standby attitude indicator between them
    const bezel = bezelTexture();
    const zPage = ez + layout.drop;
    if (layout.panoramic) screen(2.5 * layout.page, 1.25 * layout.page, faceX(zPage) + 0.002, 0, zPage, LEAN, bezel, true).name = 'mfd:panoramic-bezel';
    const mfd = (y: number, name: string) => {
      if (!layout.panoramic) screen(1.25 * layout.page, 1.25 * layout.page, faceX(zPage) + 0.002, y, zPage, LEAN, bezel, true).name = 'mfd:bezel';
      const { texture, g: cg } = canvasTexture(512, 512, () => {});
      screen(layout.page, layout.page, faceX(zPage) - 0.002, y, zPage, LEAN, texture).name = name;
      return { t: texture, d: new TacticalDisplays(cg) };
    };
    const yPage = layout.page / 2 + layout.gap;
    this.fcr = mfd(-yPage, 'mfd:fcr');
    this.sa = mfd(yPage, 'mfd:sa');
    this.rwrScope = (() => {
      const z = ez + (layout.panoramic ? layout.drop : 0.338);
      const { texture, g: cg } = canvasTexture(256, 256, () => {});
      screen(layout.scope, layout.scope, faceX(z) - 0.002, layout.panoramic ? -0.293 : 0, z, LEAN, texture).name = 'mfd:rwr';
      return { t: texture, d: new TacticalDisplays(cg) };
    })();
    this.adi = (() => { const { texture, g: cg } = canvasTexture(128, 128, () => {}); return { t: texture, g: cg }; })();
    this.drawAdi(0, 0);
    const az = ez + (layout.panoramic ? layout.drop : 0.452);
    screen(0.07, 0.07, faceX(az) - 0.002, layout.panoramic ? 0.293 : 0, az, LEAN, this.adi.t).name = 'mfd:adi';
    // caution and warning lights, top left and right of the panel
    const lights = canvasTexture(256, 64, (cg) => {
      for (const [i, [label, col]] of [['MASTER CAUTION', '#5a4a10'], ['WARN', '#4a1410'], ['TF FAIL', '#3a3a14'], ['AOA', '#123a14']].entries()) {
        cg.fillStyle = col; cg.fillRect(4 + i * 63, 6, 58, 52);
        cg.fillStyle = 'rgba(255,255,255,0.55)'; cg.font = 'bold 10px monospace'; cg.textAlign = 'center';
        cg.fillText(label.split(' ')[0], 33 + i * 63, 30); if (label.includes(' ')) cg.fillText(label.split(' ')[1], 33 + i * 63, 44);
      }
    }).texture;
    for (const y of [-0.29, 0.29]) screen(0.12, 0.03, faceX(ez + 0.225), y, ez + 0.225, LEAN, lights, true);

    // ---- side consoles with switch panels
    const consoleTop = ez + 0.47;
    for (const s of [-1, 1]) {
      rbox(0.85, 0.17, 0.12, ex - 0.1, s * 0.335, consoleTop + 0.06, panel, 0, 0.015);
      const top = add(new THREE.PlaneGeometry(0.82, 0.16), new THREE.MeshStandardMaterial({ map: consoleTexture(s > 0 ? 7 : 3, panelColor), roughness: 0.8 }));
      top.rotation.x = Math.PI; // facing up (−z)
      top.position.set(ex - 0.1, s * 0.335, consoleTop - 0.001);
    }
    // ---- throttle on the left console (moves fore and aft with the lever)
    rbox(0.32, 0.03, 0.012, ex - 0.02, -0.3, consoleTop - 0.006, black, 0, 0.004); // its slot
    this.throttleX0 = ex - 0.13;
    rbox(0.02, 0.016, 0.07, 0, 0, -0.035, metal, 0, 0.006, this.throttle);
    rbox(0.07, 0.05, 0.05, 0.01, -0.005, -0.08, black, 0, 0.018, this.throttle, true);
    this.throttle.position.set(this.throttleX0, -0.3, consoleTop);
    g.add(this.throttle);
    // ---- stick: a right-hand side stick on the console, or a centre stick from the floor
    if (ck.stick === 'side') {
      this.stick.position.set(ex + 0.1, 0.33, consoleTop);
      rbox(0.026, 0.026, 0.1, 0, 0, -0.05, black, 0, 0.01, this.stick, true);
      rbox(0.045, 0.04, 0.06, 0.005, 0, -0.12, black, 0, 0.016, this.stick, true);
    } else {
      this.stick.position.set(ex + 0.42, 0, ez + 0.88);
      add(new THREE.CylinderGeometry(0.012, 0.016, 0.42, 10).rotateX(Math.PI / 2).translate(0, 0, -0.21), metal, this.stick, true);
      rbox(0.05, 0.045, 0.1, 0.005, 0, -0.45, black, 0, 0.018, this.stick, true);
    }
    g.add(this.stick);

    // ---- tub: side walls, floor and a bulkhead under the panel (the fuselage is drawn front faces only from the seat)
    const len = TUB.aft + TUB.fwd, cx = ex + (TUB.fwd - TUB.aft) / 2, wall = TUB.halfWidth + 0.01, w = 2 * wall + 0.02;
    for (const s of [-1, 1]) rbox(len, 0.02, 0.62, cx, s * wall, ez + TUB.floor - 0.31, coaming, 0, 0.008);
    rbox(len, w, 0.02, cx, 0, ez + TUB.floor, coaming, 0, 0.008);
    rbox(0.02, w, 0.42, ex + TUB.fwd, 0, ez + TUB.floor - 0.2, coaming, 0, 0.008);
    // ---- ejection seat: headrest, back, side bolsters, the yellow handle between the legs
    rbox(0.16, 0.34, 0.3, ex - 0.32, 0, ez - 0.02, cushion, 0, 0.04);
    rbox(0.2, 0.42, 0.22, ex - 0.34, 0, ez - 0.2, black, 0, 0.03);
    for (const s of [-1, 1]) rbox(0.1, 0.05, 0.6, ex - 0.27, s * 0.22, ez + 0.32, black, 0, 0.02);
    add(new THREE.TorusGeometry(0.04, 0.008, 8, 20, Math.PI).rotateY(-Math.PI / 2).translate(ex + 0.25, 0, ez + 0.6), yellow);

    // ---- canopy: sills, the rear arch behind the head, a windscreen bow where the type has one
    for (const s of [-1, 1]) rbox(1.5, 0.03, 0.035, ex - 0.1, s * 0.44, ez + 0.28, frame, 0, 0.01, g, true);
    const arch = (x0: number, x1: number, r: number, height = 0.6, z0 = ez + 0.28) => {
      // from the left sill over the top to the right sill; x leans from x0 (sills) to x1 (top)
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 16; i++) {
        const a = Math.PI * (i / 16);
        const up = Math.sin(a);
        pts.push(new THREE.Vector3(x0 + (x1 - x0) * up, -Math.cos(a) * 0.44, z0 - up * height));
      }
      add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 32, r, 8, false), frame, g, true);
    };
    arch(ex - 0.42, ex - 0.52, 0.03);
    // the windscreen bow rises from the glareshield to ~17° above the eye line
    if (ck.windscreenFrame) arch(ex + 0.72, ex + 0.56, 0.011, 0.33, ez + 0.16);
    // the glazing seen from inside: a filter over the outside view (multiplied), gold where the canopy is coated
    const tint = data.model?.canopy?.tint ?? [0.9, 0.95, 0.95];
    const t = new THREE.Color(tint[0], tint[1], tint[2]).lerp(new THREE.Color(1, 1, 1), 0.55);
    const glass = new THREE.MeshBasicMaterial({ color: t, side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor, toneMapped: false });
    const dome = add(new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), glass);
    // the sphere's +y pole → body −z (up); scaled to the canopy (half-length 1.1, half-width 0.44, height 0.62)
    dome.geometry.rotateX(Math.PI / 2).scale(1.1, 0.44, 0.62);
    dome.position.set(ex - 0.05, 0, ez + 0.28);
    dome.renderOrder = 4;
    dome.receiveShadow = false;
  }

  /** Canvas CSS pixels, in the physical glass's top-left, top-right, bottom-right, bottom-left order. */
  projectHudAperture(camera: THREE.PerspectiveCamera, width: number, height: number): HudAperture | null {
    if (width <= 0 || height <= 0) return null;
    camera.updateWorldMatrix(true, false);
    this.combiner.updateWorldMatrix(true, false);
    const vertices = this.combiner.geometry.getAttribute('position');
    const pixels: [Pixel, Pixel, Pixel, Pixel] = [[0, 0], [0, 0], [0, 0], [0, 0]];
    for (const [i, vertex] of [0, 1, 3, 2].entries()) {
      const p = this.corner.fromBufferAttribute(vertices, vertex).applyMatrix4(this.combiner.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      if (-p.z <= camera.near || -p.z >= camera.far) return null;
      p.applyMatrix4(camera.projectionMatrix);
      pixels[i] = [(1 + p.x) * width / 2, (1 - p.y) * height / 2];
    }
    if (pixels.every(([x]) => x < 0) || pixels.every(([x]) => x > width) || pixels.every(([, y]) => y < 0) || pixels.every(([, y]) => y > height)) return null;
    return pixels;
  }

  /**
   * Per frame: throttle and stick follow the pilot's controls; the displays redraw at DISPLAY_HZ from the pictures
   * the HUD uses.
   */
  update(ac: Aircraft, pic: TacticalPicture | null, rwr: RwrPicture | null, units: HudUnits): void {
    const th = ac.data.propulsion.throttle;
    this.throttle.position.x = this.throttleX0 + 0.2 * Math.min(ac.cmd.throttle / Math.max(th.max, 1e-3), 1);
    this.stick.rotation.set(ac.cmd.roll * 0.18, ac.cmd.pitch * -0.2, 0);
    const now = performance.now() / 1000;
    if (now - this.lastDraw < 1 / DISPLAY_HZ) return;
    this.lastDraw = now;
    this.fcr.d.drawPage('fcr', pic, rwr, PAGE, units); this.fcr.t.needsUpdate = true;
    this.sa.d.drawPage('sa', pic, rwr, PAGE, units); this.sa.t.needsUpdate = true;
    this.rwrScope.d.drawPage('rwr', pic, rwr, 200, units); this.rwrScope.t.needsUpdate = true;
    this.drawAdi(ac.obs.pitch, ac.obs.roll);
    this.drawDed(ac);
  }

  /** standby attitude indicator: the ball (sky over ground) turned by bank and moved by pitch, fixed aircraft symbol */
  private drawAdi(pitch: number, roll: number): void {
    const g = this.adi.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#050505';
    g.fillRect(0, 0, 128, 128);
    g.save();
    g.beginPath(); g.arc(64, 64, 56, 0, Math.PI * 2); g.clip();
    g.translate(64, 64); g.rotate(-roll);
    const off = Math.max(-50, Math.min(50, pitch * 120));
    g.fillStyle = '#3a6fa8'; g.fillRect(-90, -150 + off, 180, 150);
    g.fillStyle = '#6b4a2a'; g.fillRect(-90, off, 180, 150);
    g.strokeStyle = '#f2f2f2'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(-90, off); g.lineTo(90, off); g.stroke();
    g.lineWidth = 1;
    for (const p of [-20, -10, 10, 20]) { const y = off - p * 2.1; g.beginPath(); g.moveTo(-12, y); g.lineTo(12, y); g.stroke(); }
    g.restore();
    g.strokeStyle = '#ffb000'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(36, 64); g.lineTo(56, 64); g.moveTo(72, 64); g.lineTo(92, 64); g.stroke();
    g.fillStyle = '#ffb000'; g.beginPath(); g.arc(64, 64, 3, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#444'; g.lineWidth = 6; g.beginPath(); g.arc(64, 64, 59, 0, Math.PI * 2); g.stroke();
    this.adi.t.needsUpdate = true;
  }

  /** up-front controls: the data entry display (green lines) over the keypad */
  private drawDed(ac: Aircraft | null): void {
    const g = this.ded.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#26292c';
    g.fillRect(0, 0, 512, 256);
    g.fillStyle = '#020403';
    g.fillRect(120, 14, 272, 92);
    g.fillStyle = '#7dff62';
    g.font = 'bold 19px monospace';
    const fuel = ac ? Math.round(ac.massModel.fuelMass) : 0;
    const lines = ac
      ? [`UHF 251.00  STPT  1`, `FUEL ${String(fuel).padStart(5)} KG`, `M${ac.obs.mach.toFixed(2)}  ${String(Math.round(ac.obs.alt)).padStart(5)} M`]
      : ['UHF 251.00  STPT  1', 'FUEL', ''];
    lines.forEach((l, i) => g.fillText(l, 132, 40 + i * 26));
    // keypad
    g.font = 'bold 15px monospace';
    g.textAlign = 'center';
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) {
      const x = 150 + c * 62, y = 124 + r * 42;
      g.fillStyle = '#121416'; g.fillRect(x - 24, y, 48, 34);
      g.fillStyle = '#d8d8d8'; g.fillText(['1', '2', '3', 'RCL', '4', '5', '6', 'ENTR', '7', '8', '9', '0'][r * 4 + c], x, y + 22);
    }
    g.textAlign = 'left';
    this.ded.t.needsUpdate = true;
  }
}
