/**
 * Runway with procedurally drawn ICAO-style markings (canvas textures): threshold piano keys,
 * designation numbers, aiming-point blocks, touchdown-zone bars, centreline dashes and edge lines.
 */
import * as THREE from 'three';
import { RUNWAY, type Airfield } from '../../world/runway';
import { SKY_SAMPLE_GLSL } from '../sky/atmosphereGlsl';
import { CURVATURE_GLSL, NOISE_GLSL } from '../terrain/TerrainMaterial';
import { SHADOW_FRAGMENT_PARS, SHADOW_VERTEX, SHADOW_VERTEX_PARS, shadowUniforms } from '../shadowGlsl';
import type { Sky } from '../sky/Sky';
import { CLOUD_COMMON_GLSL, type CloudField } from '../sky/Clouds';

const PX_PER_M = 8;
export const PAVING_SPAN_M = 160;

function drawEnd(designation: string): HTMLCanvasElement {
  // covers the first 600 m of the runway: piano keys, number, TDZ bars, aiming point
  const W = RUNWAY.width,
    L = 600;
  const c = document.createElement('canvas');
  c.width = Math.round(W * PX_PER_M);
  c.height = Math.round(L * PX_PER_M);
  const g = c.getContext('2d')!;
  asphalt(g, c.width, c.height, Number(designation));
  const m = (v: number) => v * PX_PER_M;
  g.fillStyle = '#e8e8e2';
  // y in canvas grows downward = along the runway from the threshold
  // threshold piano keys: 30 m long starting 6 m in, 8 stripes 1.8 m wide
  const nKeys = 12;
  const keyW = 1.5,
    gap = (W - 6 - nKeys * keyW) / (nKeys - 1);
  for (let k = 0; k < nKeys; k++) g.fillRect(m(3 + k * (keyW + gap)), m(6), m(keyW), m(30));
  // designation: 9 m tall digits
  g.save();
  g.translate(m(W / 2), m(48));
  g.font = `bold ${m(9)}px Arial, Helvetica, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.scale(1, -1.6);
  g.fillText(designation, 0, 0);
  g.restore();
  // touchdown zone bars (pairs) at 150, 300, 450 m; aiming point at 300 m (two big blocks)
  for (const d of [150, 450]) {
    for (const s of [-1, 1]) {
      for (let b = 0; b < 3; b++) g.fillRect(m(W / 2 + s * (4 + b * 2.2) - (s < 0 ? 1.5 : 0)), m(d), m(1.5), m(22));
    }
  }
  for (const s of [-1, 1]) g.fillRect(m(W / 2 + s * 6 - (s < 0 ? 10 : 0)), m(300), m(10), m(45));
  edges(g, c.width, c.height);
  centreline(g, c.width, c.height, 60);
  return c;
}

function drawMiddle(): HTMLCanvasElement {
  // one 50 m period: 30 m dash + 20 m gap
  const c = document.createElement('canvas');
  c.width = Math.round(RUNWAY.width * PX_PER_M);
  c.height = Math.round(50 * PX_PER_M);
  const g = c.getContext('2d')!;
  asphalt(g, c.width, c.height);
  edges(g, c.width, c.height);
  centreline(g, c.width, c.height, 10);
  return c;
}

function asphalt(g: CanvasRenderingContext2D, w: number, h: number, designation = 0) {
  let seed = 821 + designation * 97;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  // weathered asphalt, reflectance ≈ 0.09 (fresh 0.05, aged 0.10–0.15): grey seen from the air, not black
  g.fillStyle = '#545557';
  g.fillRect(0, 0, w, h);
  // grain
  const img = g.getImageData(0, 0, w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (random() - 0.5) * 18;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  // rubber from the main wheels, either side of the centreline (the tracks ~2–4 m out), fading to the edges
  const rubber = g.createLinearGradient(0, 0, w, 0);
  for (const [x, a] of [[0.3, 0], [0.4, 0.2], [0.47, 0.12], [0.5, 0.08], [0.53, 0.12], [0.6, 0.2], [0.7, 0]] as const) rubber.addColorStop(x, `rgba(12,12,12,${a})`);
  g.fillStyle = rubber;
  g.fillRect(0, 0, w, h);
  for (let i = 1; i < 8; i++) {
    const x = w * i / 8;
    g.fillStyle = 'rgba(28,26,25,0.24)'; g.fillRect(x, 0, 1, h);
    g.fillStyle = 'rgba(160,157,152,0.12)'; g.fillRect(x + 1, 0, 1, h);
  }
  if (!designation) return;
  for (let i = 0; i < 120; i++) {
    const track = PX_PER_M * (1.4 + 1.9 * random());
    const x = w / 2 + PX_PER_M * (random() + random() - 1) * 2.8;
    const y = PX_PER_M * (105 + 205 * (random() + random()));
    const length = PX_PER_M * (4 + random() * 50);
    const smear = g.createLinearGradient(0, y, 0, y + length);
    smear.addColorStop(0, 'rgba(14,13,12,0)');
    smear.addColorStop(0.12, `rgba(14,13,12,${0.14 + 0.28 * random()})`);
    smear.addColorStop(1, 'rgba(14,13,12,0)');
    g.fillStyle = smear;
    for (const side of [-1, 1]) g.fillRect(x + side * track, y, 1.5 + random() * 1.8, length);
  }
}

function edges(g: CanvasRenderingContext2D, w: number, h: number) {
  g.fillStyle = '#e8e8e2';
  g.fillRect(PX_PER_M * 0.5, 0, PX_PER_M * 0.9, h);
  g.fillRect(w - PX_PER_M * 1.4, 0, PX_PER_M * 0.9, h);
}

function centreline(g: CanvasRenderingContext2D, w: number, h: number, start: number) {
  g.fillStyle = '#e8e8e2';
  for (let y = start; y < h / PX_PER_M; y += 50) g.fillRect(w / 2 - PX_PER_M * 0.45, y * PX_PER_M, PX_PER_M * 0.9, Math.min(30, h / PX_PER_M - y) * PX_PER_M);
}

/**
 * The material paint on the ground is drawn with (the runway, taxiways, aprons): its map lit by the sun and sky, under
 * the cloud shadows and the shadow map, seen through the aerial perspective, following the visual earth curvature.
 * Over the map, surface detail anchored to the ground (`fieldRel`: the camera's north/east from the field's
 * threshold, m, kept up to date by the owner): the aggregate and binder at ~0.3 m, patching and wear at ~2 m and
 * weathering at ~15 m, each faded out as it shrinks below a pixel — the canvas maps alone are smooth up close.
 */
export function groundPaint(sky: Sky, clouds: CloudField, map: THREE.Texture, elevation: number, fieldRel: THREE.IUniform<THREE.Vector2>, floodlights: THREE.Vector3[] = []): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    defines: { APRON_LAMPS: floodlights.length },
    uniforms: { ...shadowUniforms(), ...sky.shared, ...clouds.uniforms, uMap: { value: map }, uFieldRel: fieldRel, uFloodlights: { value: floodlights } },
    lights: true,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vUv;
      varying vec3 vRel;
      ${SHADOW_VERTEX_PARS}
      ${CURVATURE_GLSL}
      void main() {
        vUv = uv;
        vec4 wp = curve(modelMatrix * vec4(position, 1.0));
        vRel = wp.xyz;
        ${SHADOW_VERTEX('wp', 'normal')}
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${SKY_SAMPLE_GLSL}
      ${CLOUD_COMMON_GLSL}
      ${NOISE_GLSL}
      uniform sampler2D uMap;
      uniform vec2 uFieldRel;
      #if APRON_LAMPS > 0
        uniform vec3 uFloodlights[APRON_LAMPS];
      #endif
      ${SHADOW_FRAGMENT_PARS}
      varying vec2 vUv;
      varying vec3 vRel;
      void main() {
        #include <logdepthbuf_fragment>
        vec3 albedo = texture2D(uMap, vUv).rgb;
        vec2 p = vec2(-vRel.z, vRel.x) + uFieldRel;
        float fp = max(fwidth(p.x) + fwidth(p.y), 1e-3);
        float g = (vnoise(p * 3.1) - 0.5) * 0.34 * (1.0 - smoothstep(0.12, 0.45, fp))
                + (vnoise(p * 0.47 + 7.1) - 0.5) * 0.30 * (1.0 - smoothstep(0.8, 3.0, fp))
                + (vnoise(p * 0.065 + 3.3) - 0.5) * 0.36 * (1.0 - smoothstep(6.0, 30.0, fp));
        if (fp < 0.07) {
          g += (vnoise(p * 27.0) - 0.5) * 0.26 * (1.0 - smoothstep(0.012, 0.07, fp));
          g += (vnoise(p * 117.0) - 0.5) * 0.49 * (1.0 - smoothstep(0.002, 0.012, fp));
        }
        albedo *= 1.0 + g;
        vec3 N = vec3(0.0, 1.0, 0.0);
        float ndl = max(dot(N, uSunDir), 0.0);
        vec3 lit = albedo * (uSunColor * ndl * getShadowMask() * cloudShadow(vec2(-vRel.z, vRel.x), ${elevation.toFixed(1)}) + uAmbientUp);
        #if APRON_LAMPS > 0
          for (int i = 0; i < APRON_LAMPS; ++i) {
            vec2 delta = (p - uFloodlights[i].xy) / 56.0;
            float beam = max(0.0, 1.0 - dot(delta, delta));
            lit += albedo * vec3(0.005, 0.0038, 0.0024) * (uFloodlights[i].z * beam * beam * beam);
          }
        #endif
        float dist = length(vRel);
        lit = wetPavement(lit, vRel / max(dist, 1e-3), g);
        vec3 T;
        vec3 ins = aerialPerspective(vRel / max(dist, 1e-3), dist, uCamAlt, ${elevation.toFixed(1)}, T);
        gl_FragColor = vec4(lit * T + ins, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  return m;
}

export class RunwayMesh {
  readonly group = new THREE.Group();
  private readonly materials: THREE.ShaderMaterial[] = [];
  /** the camera's north/east from the threshold, for the ground-anchored surface detail */
  private readonly fieldRel = { value: new THREE.Vector2() };

  constructor(sky: Sky, clouds: CloudField, renderer: THREE.WebGLRenderer, readonly field: Airfield = RUNWAY) {
    const aniso = renderer.capabilities.getMaxAnisotropy();
    const tex = (c: HTMLCanvasElement, repeatY = 1) => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = aniso;
      t.wrapS = THREE.ClampToEdgeWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(1, repeatY);
      return t;
    };
    const L = this.field.length,
      W = this.field.width;
    const endLen = 600;
    // segments along the runway (u from threshold): [0,600] end A, [600, L-600] middle, [L-600, L] end B
    const seg = (u0: number, u1: number, map: THREE.Texture, flip: boolean, repeat: number) => {
      const mat = this.makeMaterial(sky, clouds, map);
      const geo = new THREE.PlaneGeometry(W, u1 - u0, 1, Math.ceil((u1 - u0) / PAVING_SPAN_M));
      // plane in x (width) / y (length) → lay it flat: three x = east (runway right), −z = north (along)
      geo.rotateX(-Math.PI / 2);
      const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        let v = uv.getY(i);
        let u = uv.getX(i);
        if (!flip) v = 1 - v;
        else u = 1 - u;
        uv.setXY(i, u, v * repeat);
      }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      mesh.userData.u = (u0 + u1) / 2;
      this.group.add(mesh);
    };
    seg(0, endLen, tex(drawEnd(this.field.numbers[0])), false, 1);
    seg(endLen, L - endLen, tex(drawMiddle(), 1), false, (L - 2 * endLen) / 50);
    seg(L - endLen, L, tex(drawEnd(this.field.numbers[1])), true, 1);
    this.group.name = `runway:${this.field.id}`;
  }

  private makeMaterial(sky: Sky, clouds: CloudField, map: THREE.Texture): THREE.ShaderMaterial {
    const m = groundPaint(sky, clouds, map, this.field.elevation, this.fieldRel);
    this.materials.push(m);
    return m;
  }

  /** Position the runway segments relative to the floating origin. */
  update(originN: number, originE: number, originD: number): void {
    this.fieldRel.value.set(originN - this.field.north0, originE - this.field.east0);
    const range = Math.hypot(this.field.distance(originN, originE), this.field.elevation + originD);
    const lift = THREE.MathUtils.lerp(0.014, 0.08, THREE.MathUtils.smoothstep(range, 120, 900));
    const c = Math.cos(this.field.heading),
      s = Math.sin(this.field.heading);
    for (const mesh of this.group.children) {
      const u = mesh.userData.u as number;
      const n = this.field.north0 + u * c,
        e = this.field.east0 + u * s;
      mesh.position.set(e - originE, this.field.elevation + lift + originD, -(n - originN));
      mesh.rotation.y = -this.field.heading;
    }
  }
}
