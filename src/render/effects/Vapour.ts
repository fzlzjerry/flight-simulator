/**
 * Condensation effects attached to the airframe (body frame, children of the aircraft visual root):
 *  - wing / LEX vapour: thin animated sheets over the upper surfaces built from the data file's planform,
 *    lifting off aft of the leading edge, densest inboard; opacity from `wingVapour` (α, q̄, humidity, Mach);
 *  - transonic vapour cone: a conical shell around the fuselage at the wing (Prandtl–Glauert shock collar),
 *    opacity from `vapourCone` (Mach band, humidity, q̄).
 * Lit like small water droplets with the sky's sun/ambient terms (strong forward scattering) and tone-mapped
 * like every other material.
 */
import * as THREE from 'three';
import type { AircraftData } from '../../sim/data/schema';
import type { Sky } from '../sky/Sky';
import { placed, type DrawnSurfaces } from '../aircraft/placement';

type Planform = NonNullable<AircraftData['geometry']['planform']>;
type Surface = Planform['surfaces'][number];

/** Droplet lighting (three/world space vectors): sun with a Henyey–Greenstein forward lobe + sky ambient. */
export const VAPOUR_LIGHT_GLSL = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uAmbientUp;
  vec3 vapourLight(vec3 viewDir) {
    float mu = dot(viewDir, uSunDir); // looking toward the sun → forward scattering
    float g = 0.6;
    float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5);
    return 0.9 * (uSunColor * (0.35 + 0.25 * hg) + uAmbientUp * 1.1);
  }`;

export const VAPOUR_NOISE_GLSL = /* glsl */ `
  float vh(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float vn(vec2 p) {
    vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(vh(i), vh(i + vec2(1.0, 0.0)), u.x), mix(vh(i + vec2(0.0, 1.0)), vh(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float vfbm(vec2 p) { return 0.55 * vn(p) + 0.3 * vn(p * 2.03 + 7.1) + 0.15 * vn(p * 4.1 + 3.3); }`;

const SHEET_VERT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
    #include <logdepthbuf_vertex>
  }`;

const SHEET_FRAG = /* glsl */ `
  precision highp float;
  #include <common>
  #include <logdepthbuf_pars_fragment>
  ${VAPOUR_LIGHT_GLSL}
  ${VAPOUR_NOISE_GLSL}
  uniform float uIntensity;
  uniform float uTime;
  uniform float uLex; // 1 for strakes / LEVCONs (vortex vapour all over), 0 for wings
  varying vec2 vUv;   // x = chord fraction (0 = LE), y = span fraction (0 = root)
  varying vec3 vWorld;
  void main() {
    #include <logdepthbuf_fragment>
    float f = vUv.x, s = vUv.y;
    // suction-peak vapour: starts just behind the LE, densest inboard, streaks stream aft
    float chord = smoothstep(0.0, 0.08, f) * (1.0 - smoothstep(mix(0.5, 0.8, uLex), 1.0, f));
    float span = mix(1.0 - smoothstep(0.55, 0.95, s), 1.0 - smoothstep(0.8, 1.0, s), uLex) * smoothstep(0.0, 0.06, s);
    float streaks = vfbm(vec2(f * 3.0 - uTime * 2.2, s * 9.0)) * 0.7 + vfbm(vec2(f * 7.0 - uTime * 3.7, s * 23.0)) * 0.5;
    float d = uIntensity * chord * span * smoothstep(0.35, 0.95, streaks + 0.35 * uIntensity);
    if (d < 0.004) discard;
    vec3 vd = normalize(vWorld - cameraPosition);
    gl_FragColor = vec4(vapourLight(vd), clamp(d * 0.85, 0.0, 0.9));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const CONE_FRAG = /* glsl */ `
  precision highp float;
  #include <common>
  #include <logdepthbuf_pars_fragment>
  ${VAPOUR_LIGHT_GLSL}
  ${VAPOUR_NOISE_GLSL}
  uniform float uIntensity;
  uniform float uTime;
  varying vec2 vUv;   // x = around, y = along (0 = front edge at the shock, 1 = aft)
  varying vec3 vWorld;
  void main() {
    #include <logdepthbuf_fragment>
    float a = vUv.y;
    // sharp front (the shock), soft rear; patchy, slowly churning
    float along = smoothstep(0.0, 0.06, a) * (1.0 - smoothstep(0.35, 1.0, a));
    float n = vfbm(vec2(vUv.x * 24.0, a * 4.0 - uTime * 0.8));
    float d = uIntensity * along * smoothstep(0.25, 0.85, n + 0.3 * uIntensity);
    if (d < 0.004) discard;
    vec3 vd = normalize(vWorld - cameraPosition);
    gl_FragColor = vec4(vapourLight(vd), clamp(d * 0.75, 0.0, 0.85));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const naca = (t: number, x: number) => 5 * t * (0.2969 * Math.sqrt(Math.max(x, 0)) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);

/** Sheet over the upper surface of one panel side: grid in (chord fraction, span fraction), lifted off aft. */
function upperSheet(s: Surface, side: 1 | -1): THREE.BufferGeometry {
  const g = (s.dihedral_deg * Math.PI) / 180;
  const tanLE = Math.tan((s.sweepLE_deg * Math.PI) / 180);
  const [x0, y0, z0] = s.rootLE_m;
  const es = [0, side * Math.cos(g), -Math.sin(g)];
  const up = [0, -side * Math.sin(g), -Math.cos(g)]; // body frame: −z is up
  const NC = 14,
    NS = 10;
  const pos: number[] = [],
    uv: number[] = [],
    idx: number[] = [];
  for (let j = 0; j <= NS; j++) {
    const eta = j / NS;
    const sp = eta * s.span_m;
    const c = s.rootChord_m + (s.tipChord_m - s.rootChord_m) * eta;
    const le = [x0 - sp * tanLE, side * Math.abs(y0) + sp * es[1], z0 + sp * es[2]];
    for (let i = 0; i <= NC; i++) {
      const f = i / NC;
      // on the upper surface + a lift-off that grows aft (the vapour sheet leaves the surface)
      const h = naca(s.thickness, f) * c + 0.03 + 0.18 * f * Math.min(c / 4, 1);
      pos.push(le[0] - f * c + h * up[0], le[1] + h * up[1], le[2] + h * up[2]);
      uv.push(f, eta);
    }
  }
  for (let j = 0; j < NS; j++)
    for (let i = 0; i < NC; i++) {
      const a = j * (NC + 1) + i,
        b = a + 1,
        c = a + NC + 1,
        d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

export class VapourEffect {
  private readonly sheets: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  private cone: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;

  /** `drawn`: where the visual model draws the surfaces (the sheets follow the visible wing) */
  constructor(data: AircraftData, parent: THREE.Object3D, sky: Sky, drawn?: DrawnSurfaces) {
    const pf0 = data.geometry.planform;
    if (!pf0) return;
    const pf = { ...pf0, surfaces: pf0.surfaces.map((s) => placed(s, drawn)) };
    const light = { uSunDir: sky.shared.uSunDir, uSunColor: sky.shared.uSunColor, uAmbientUp: sky.shared.uAmbientUp };
    const listed = data.effects?.vaporSurfaces;
    const surfaces = pf.surfaces.filter((s) => (listed ? listed.includes(s.id) : s.kind === 'wing' || s.kind === 'lex' || s.kind === 'levcon'));
    for (const s of surfaces) {
      const sides: (1 | -1)[] = s.mirrored ? [1, -1] : [s.rootLE_m[1] < 0 ? -1 : 1];
      for (const side of sides) {
        const mat = new THREE.ShaderMaterial({
          uniforms: { ...light, uIntensity: { value: 0 }, uTime: { value: 0 }, uLex: { value: s.kind === 'wing' ? 0 : 1 } },
          vertexShader: SHEET_VERT,
          fragmentShader: SHEET_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          forceSinglePass: true,
        });
        const m = new THREE.Mesh(upperSheet(s, side), mat);
        m.name = `vapour:${s.id}_${side > 0 ? 'R' : 'L'}`;
        m.userData.side = side;
        m.visible = false;
        m.renderOrder = 11;
        parent.add(m);
        this.sheets.push(m);
      }
    }
    // transonic cone around the fuselage over the wing root
    const wing = pf.surfaces.find((s) => s.kind === 'wing');
    if (wing) {
      const st = [...pf.fuselage.stations].sort((a, b) => b.x_m - a.x_m);
      const halfW = Math.max(...st.map((x) => x.width_m)) / 2;
      const semi = Math.abs(wing.rootLE_m[1]) + wing.span_m;
      const xFront = wing.rootLE_m[0] - 0.25 * wing.rootChord_m;
      // no further aft than the fuselage (a drawn wing's root chord extrapolated to the centre line is long)
      const xBack = Math.max(wing.rootLE_m[0] - 1.25 * wing.rootChord_m, st[st.length - 1].x_m);
      const r0 = halfW + 0.4,
        r1 = 0.8 * semi;
      const geo = new THREE.CylinderGeometry(r0, r1, xFront - xBack, 48, 6, true);
      geo.rotateZ(-Math.PI / 2); // axis y → x (top = front)
      const xc = 0.5 * (xFront + xBack);
      const near = st.reduce((b, x) => (Math.abs(x.x_m - xc) < Math.abs(b.x_m - xc) ? x : b), st[0]);
      geo.translate(xc, 0, near.zc_m);
      // uv.y: 0 at the front edge (cylinder top) → 1 aft
      const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...light, uIntensity: { value: 0 }, uTime: { value: 0 } },
        vertexShader: SHEET_VERT,
        fragmentShader: CONE_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
      });
      const m = new THREE.Mesh(geo, mat);
      m.name = 'vapour:cone';
      m.visible = false;
      m.renderOrder = 12;
      parent.add(m);
      this.cone = m;
    }
  }

  dispose(): void {
    for (const m of [...this.sheets, ...(this.cone ? [this.cone] : [])]) {
      m.removeFromParent();
      m.geometry.dispose();
      m.material.dispose();
    }
  }

  update(wing: number, cone: number, time: number, leftHealth = 1, rightHealth = 1): void {
    for (const m of this.sheets) {
      const intensity = wing * (m.userData.side < 0 ? leftHealth : rightHealth);
      m.visible = intensity > 0.01;
      m.material.uniforms.uIntensity.value = intensity;
      m.material.uniforms.uTime.value = time;
    }
    if (this.cone) {
      this.cone.visible = cone > 0.01;
      this.cone.material.uniforms.uIntensity.value = cone;
      this.cone.material.uniforms.uTime.value = time;
    }
  }
}
