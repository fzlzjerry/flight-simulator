/**
 * Wingtip vortex condensation trails. Each wingtip emits a point per rendered frame while the vortex is strong
 * enough (`tipVortex`: load factor, q̄, humidity); points are stored in world NED (float64) with their birth
 * time and strength, and the ribbon is rebuilt every frame relative to the floating origin (three positions
 * cannot be kept across frames). Camera-facing strip, widening and fading with age.
 */
import * as THREE from 'three';
import type { FloatingOrigin } from '../FloatingOrigin';
import type { Sky } from '../sky/Sky';
import { VAPOUR_LIGHT_GLSL } from './Vapour';

const LIFE = 2.2; // s
const MAX = 256;

interface Trail {
  n: Float64Array;
  e: Float64Array;
  d: Float64Array;
  t: Float64Array;
  w: Float64Array;
  head: number;
  count: number;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
}

const VERT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  attribute float aAlpha;
  varying float vAlpha;
  varying float vAcross;
  varying vec3 vWorld;
  void main() {
    vAlpha = aAlpha;
    vAcross = uv.y;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
    #include <logdepthbuf_vertex>
  }`;

const FRAG = /* glsl */ `
  precision highp float;
  #include <common>
  #include <logdepthbuf_pars_fragment>
  ${VAPOUR_LIGHT_GLSL}
  varying float vAlpha;
  varying float vAcross;
  varying vec3 vWorld;
  void main() {
    #include <logdepthbuf_fragment>
    float edge = 1.0 - pow(abs(vAcross * 2.0 - 1.0), 2.0); // soft tube look
    float a = vAlpha * edge;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vapourLight(normalize(vWorld - cameraPosition)), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export class WingtipVortexEffect {
  private readonly trails: Trail[] = [];
  private readonly p = new THREE.Vector3();
  private readonly tmp = { a: new THREE.Vector3(), b: new THREE.Vector3(), side: new THREE.Vector3(), toCam: new THREE.Vector3() };

  constructor(
    private readonly tips: THREE.Object3D[],
    scene: THREE.Object3D,
    sky: Sky,
  ) {
    for (let i = 0; i < tips.length; i++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(MAX * 2), 1).setUsage(THREE.DynamicDrawUsage));
      const uv = new Float32Array(MAX * 2 * 2);
      for (let k = 0; k < MAX; k++) {
        uv[4 * k + 1] = 0;
        uv[4 * k + 3] = 1;
      }
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      const idx: number[] = [];
      for (let k = 0; k < MAX - 1; k++) {
        const a = 2 * k;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      geo.setIndex(idx);
      const mat = new THREE.ShaderMaterial({
        uniforms: { uSunDir: sky.shared.uSunDir, uSunColor: sky.shared.uSunColor, uAmbientUp: sky.shared.uAmbientUp },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `vortex${i}`;
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = 13;
      scene.add(mesh);
      this.trails.push({ n: new Float64Array(MAX), e: new Float64Array(MAX), d: new Float64Array(MAX), t: new Float64Array(MAX), w: new Float64Array(MAX), head: 0, count: 0, mesh });
    }
  }

  dispose(): void {
    for (const tr of this.trails) {
      tr.mesh.removeFromParent();
      tr.mesh.geometry.dispose();
      tr.mesh.material.dispose();
    }
  }

  /** Call after the aircraft visual has been placed for this frame. */
  update(strength: number, time: number, origin: FloatingOrigin, camera: THREE.Camera, span: number): void {
    const camPos = camera.getWorldPosition(this.tmp.toCam.clone());
    for (let i = 0; i < this.trails.length; i++) {
      const tr = this.trails[i];
      // emit (world NED from the anchor's three position and the current origin)
      if (strength > 0.01) {
        this.tips[i].getWorldPosition(this.p);
        const k = tr.head;
        tr.n[k] = origin.n - this.p.z;
        tr.e[k] = origin.e + this.p.x;
        tr.d[k] = origin.d - this.p.y;
        tr.t[k] = time;
        tr.w[k] = strength;
        tr.head = (k + 1) % MAX;
        tr.count = Math.min(tr.count + 1, MAX);
      }
      // drop expired points
      while (tr.count > 0) {
        const oldest = (tr.head - tr.count + MAX) % MAX;
        if (time - tr.t[oldest] <= LIFE && tr.t[oldest] <= time) break;
        tr.count--;
      }
      tr.mesh.visible = tr.count >= 2;
      if (!tr.mesh.visible) continue;
      const pos = tr.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const al = tr.mesh.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
      const P = (j: number, out: THREE.Vector3) => {
        const k = (tr.head - tr.count + j + MAX) % MAX;
        return origin.place(tr.n[k], tr.e[k], tr.d[k], out);
      };
      for (let j = 0; j < tr.count; j++) {
        const k = (tr.head - tr.count + j + MAX) % MAX;
        const age = time - tr.t[k];
        P(j, this.p);
        P(Math.max(j - 1, 0), this.tmp.a);
        P(Math.min(j + 1, tr.count - 1), this.tmp.b);
        const tangent = this.tmp.b.sub(this.tmp.a);
        const toCam = this.tmp.toCam.copy(camPos).sub(this.p);
        const side = this.tmp.side.crossVectors(tangent, toCam);
        const len = side.length();
        if (len > 1e-9) side.multiplyScalar(1 / len);
        // core diameter grows by diffusion; very thin right at the tip
        const half = 0.5 * (0.12 + 0.02 * span + 0.9 * age) * Math.min(1, 0.4 + 2 * age);
        pos.setXYZ(2 * j, this.p.x - side.x * half, this.p.y - side.y * half, this.p.z - side.z * half);
        pos.setXYZ(2 * j + 1, this.p.x + side.x * half, this.p.y + side.y * half, this.p.z + side.z * half);
        const fade = Math.max(0, 1 - age / LIFE);
        const a = 0.55 * tr.w[k] * fade * fade * Math.min(1, j / 3);
        al.setX(2 * j, a);
        al.setX(2 * j + 1, a);
      }
      pos.needsUpdate = true;
      al.needsUpdate = true;
      tr.mesh.geometry.setDrawRange(0, (tr.count - 1) * 6);
    }
  }
}
