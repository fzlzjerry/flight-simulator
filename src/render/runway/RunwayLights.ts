/**
 * Airfield lighting: taxiway edge lights (blue), runway edge lights (white, every 60 m; amber over the last 600 m), threshold lights (green, across
 * the threshold), runway end lights (red), an approach lighting system of centreline bars every 30 m out to 900 m with
 * a crossbar at 300 m, and the PAPI (four units left of each runway end: white above its angle, red below — the colour
 * of each is worked out every frame from where the camera is).
 * Each light is a point sprite of a fixed apparent size whose brightness is a radiance in the sky's units: by day they
 * are faint beside the daylight (the PAPI, being far brighter, still shows); at dusk and at night, with the eye adapted,
 * they glow.
 */
import * as THREE from 'three';
import { RUNWAY, type Airfield } from '../../world/runway';
import { papiUnits } from '../../world/ils';
import { layoutOf } from '../../world/airfieldLayout';
import type { FloatingOrigin } from '../FloatingOrigin';
import { CURVATURE_GLSL } from '../terrain/TerrainMaterial';

interface Light { n: number; e: number; color: [number, number, number]; size: number; radiance?: number; height?: number }

const WHITE: [number, number, number] = [1, 0.95, 0.85];
const AMBER: [number, number, number] = [1, 0.7, 0.25];
const GREEN: [number, number, number] = [0.25, 1, 0.45];
const RED: [number, number, number] = [1, 0.12, 0.08];
const BLUE: [number, number, number] = [0.25, 0.4, 1];
const FLOOD: [number, number, number] = [1, 0.86, 0.62];
/** radiance of an ordinary airfield light / a PAPI unit (sky units) */
const EDGE = 0.05, PAPI = 3;

export class RunwayLights {
  readonly points: THREE.Points;
  private readonly lights: Light[] = [];
  private readonly papi: ReturnType<typeof papiUnits>;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly papiStart: number;

  constructor(readonly field: Airfield = RUNWAY) {
    this.papi = papiUnits(field);
    const c = Math.cos(this.field.heading), s = Math.sin(this.field.heading);
    const at = (u: number, v: number, color: [number, number, number], size = 3) =>
      this.lights.push({ n: this.field.north0 + u * c - v * s, e: this.field.east0 + u * s + v * c, color, size });
    const L = this.field.length, hw = this.field.width / 2 + 1.5;
    for (let u = 0; u <= L + 0.1; u += 60) for (const v of [-hw, hw]) at(u, v, u > L - 600 ? AMBER : WHITE);
    for (let v = -hw; v <= hw + 0.1; v += 3) { at(-1, v, GREEN); at(L + 1, v, RED); at(1, v, RED); at(L - 1, v, GREEN); }
    // approach lights before each threshold: centreline bars of five every 30 m, a crossbar at 300 m
    for (const [uThr, dir] of [[0, -1], [L, 1]] as const) {
      for (let d = 30; d <= 900; d += 30) for (let k = -2; k <= 2; k++) at(uThr + dir * d, k * 1.05, WHITE, 3.5);
      for (let v = -15; v <= 15; v += 1.5) at(uThr + dir * 300, v, WHITE, 3.5);
    }
    // the taxiways' blue edge lights, the apron floodlights on their masts
    for (const [u, v] of layoutOf(field).lights) at(u, v, BLUE, 2.5);
    for (const p of layoutOf(field).props) if (p.kind === 'floodlight') for (const dv of [-0.8, 0.8]) {
      at(p.u + dv, p.v, FLOOD, 8);
      Object.assign(this.lights[this.lights.length - 1], { radiance: 0.5, height: 20 });
    }
    this.papiStart = this.lights.length;
    for (const p of this.papi) this.lights.push({ n: p.n, e: p.e, color: RED, size: 6 });
    const n = this.lights.length;
    this.pos = new Float32Array(n * 3); this.col = new Float32Array(n * 4);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4));
    this.lights.forEach((l, i) => this.paint(i, l.color, i >= this.papiStart ? PAPI : l.radiance ?? EDGE, l.size));
    const material = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        ${CURVATURE_GLSL}
        attribute vec4 aColor;
        varying vec3 vColor;
        uniform float uPixelRatio;
        void main() {
          vColor = aColor.rgb;
          vec4 mv = viewMatrix * curve(modelMatrix * vec4(position, 1.0));
          gl_Position = projectionMatrix * mv;
          #include <logdepthbuf_vertex>
          // a few pixels across at any distance (a lamp is far smaller than a pixel beyond a few hundred metres)
          gl_PointSize = aColor.a * uPixelRatio * clamp(400.0 / max(-mv.z, 1.0), 0.6, 2.5);
        }`,
      fragmentShader: /* glsl */ `
        #include <logdepthbuf_pars_fragment>
        varying vec3 vColor;
        void main() {
          #include <logdepthbuf_fragment>
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float a = 1.0 - smoothstep(0.0, 1.0, r);
          gl_FragColor = vec4(vColor * a * a, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      uniforms: { uPixelRatio: { value: 1 } },
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    this.points = new THREE.Points(geo, material);
    this.points.frustumCulled = false;
    this.points.name = 'runway-lights';
  }

  private paint(i: number, color: [number, number, number], radiance: number, size: number): void {
    this.col.set([color[0] * radiance, color[1] * radiance, color[2] * radiance, size], i * 4);
  }

  /** Per frame: positions relative to the floating origin, and the PAPI colours as seen from the camera. */
  update(origin: FloatingOrigin, camN: number, camE: number, camAlt: number, pixelRatio: number): void {
    const v = new THREE.Vector3();
    this.lights.forEach((l, i) => { origin.place(l.n, l.e, -this.field.elevation - (l.height ?? 0.4), v); this.pos.set([v.x, v.y, v.z], i * 3); });
    this.papi.forEach((p, k) => {
      const d = Math.hypot(camN - p.n, camE - p.e);
      const angle = (Math.atan2(camAlt - this.field.elevation, Math.max(d, 1)) * 180) / Math.PI;
      // a unit seen within ±0.1° of its angle is in transition (pink)
      const t = Math.min(1, Math.max(0, (angle - p.angle + 0.1) / 0.2));
      this.paint(this.papiStart + k, [RED[0] + (WHITE[0] - RED[0]) * t, RED[1] + (WHITE[1] - RED[1]) * t, RED[2] + (WHITE[2] - RED[2]) * t], PAPI, 6);
    });
    const geo = this.points.geometry;
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    (this.points.material as THREE.ShaderMaterial).uniforms.uPixelRatio.value = pixelRatio;
  }
}
