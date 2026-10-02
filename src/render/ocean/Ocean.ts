/**
 * Ocean: a camera-centred polar grid at sea level (radii growing geometrically to the horizon),
 * analytic wave normals in world coordinates, Fresnel reflection of the sky LUT, sun glint,
 * aerial perspective and the same visual curvature as the terrain.
 */
import * as THREE from 'three';
import { SKY_SAMPLE_GLSL } from '../sky/atmosphereGlsl';
import { CURVATURE_GLSL } from '../terrain/TerrainMaterial';
import type { Sky } from '../sky/Sky';

export class Ocean {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;

  constructor(sky: Sky) {
    const rings = 96,
      segs = 160;
    const r0 = 2,
      r1 = 600000;
    const pos: number[] = [0, 0, 0];
    for (let i = 1; i <= rings; i++) {
      const r = r0 * Math.pow(r1 / r0, (i - 1) / (rings - 1));
      for (let j = 0; j < segs; j++) {
        const a = (j / segs) * Math.PI * 2;
        pos.push(Math.cos(a) * r, 0, Math.sin(a) * r);
      }
    }
    const idx: number[] = [];
    for (let j = 0; j < segs; j++) idx.push(0, 1 + ((j + 1) % segs), 1 + j);
    for (let i = 0; i < rings - 1; i++)
      for (let j = 0; j < segs; j++) {
        const a = 1 + i * segs + j,
          b = 1 + i * segs + ((j + 1) % segs),
          c = a + segs,
          d = b + segs;
        idx.push(a, b, c, b, d, c);
      }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    this.material = new THREE.ShaderMaterial({
      uniforms: { ...sky.shared, uOriginNE: { value: new THREE.Vector2() }, uTime: { value: 0 }, uSeaY: { value: 0 }, uPixelAngle: { value: 0.001 } },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        uniform vec2 uOriginNE;
        uniform float uSeaY;
        varying vec3 vRel;
        varying vec2 vNE;
        ${CURVATURE_GLSL}
        void main() {
          vec4 wp = vec4(position.x, uSeaY, position.z, 1.0);
          vNE = vec2(-wp.z, wp.x) + uOriginNE;
          wp = curve(wp);
          vRel = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        #include <common>
        #include <logdepthbuf_pars_fragment>
        ${SKY_SAMPLE_GLSL}
        uniform float uTime;
        varying vec3 vRel;
        varying vec2 vNE;
        // sum of directional waves → slope (dh/dn, dh/de)
        // each wave fades out once the pixel footprint approaches its wavelength (no aliasing / moiré)
        vec2 waveSlope(vec2 p, float t, float footprint) {
          vec2 s = vec2(0.0);
          const int K = 9;
          for (int i = 0; i < K; i++) {
            float fi = float(i);
            float ang = fi * 2.399 + 0.3;
            vec2 dir = vec2(cos(ang), sin(ang));
            float lambda = 220.0 * pow(0.6, fi);
            float k = 2.0 * PI / lambda;
            float w = sqrt(9.81 * k);
            float amp = 0.022 * lambda / (1.0 + fi * 0.35);
            float ph = dot(dir, p) * k - w * t;
            float wf = 1.0 - smoothstep(0.12 * lambda, 0.45 * lambda, footprint);
            s += dir * (amp * k * cos(ph)) * wf;
          }
          return s;
        }
        void main() {
          #include <logdepthbuf_fragment>
          float dist = length(vRel);
          vec3 vd = vRel / max(dist, 1e-3);
          // analytic, continuous pixel footprint (fwidth is constant per triangle → ring banding on the polar grid)
          float footprint = dist * uPixelAngle / max(abs(vd.y), 0.03);
          vec2 sl = waveSlope(vNE, uTime, footprint);
          // three axes: x = east, z = −north → normal from slopes
          vec3 N = normalize(vec3(-sl.y, 1.0, sl.x));
          vec3 R = reflect(vd, N);
          R.y = abs(R.y);
          vec3 refl = skyLut(R).rgb;
          float cosT = max(dot(-vd, N), 0.0);
          float F = 0.02 + 0.98 * pow(1.0 - cosT, 5.0);
          vec3 deep = vec3(0.004, 0.018, 0.035) * (uAmbientUp * 1.6 + uSunColor * 0.25 * max(uSunDir.y, 0.0));
          vec3 col = mix(deep, refl, F);
          float spec = pow(max(dot(R, uSunDir), 0.0), 600.0) * 40.0 + pow(max(dot(R, uSunDir), 0.0), 60.0) * 0.6;
          col += uSunColor * spec * F * 4.0;
          vec3 T;
          vec3 ins = aerialPerspective(vd, dist, uCamAlt, 0.0, T);
          gl_FragColor = vec4(col * T + ins, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.name = 'ocean';
  }

  update(time: number, camAlt: number, originN: number, originE: number, camera?: THREE.PerspectiveCamera, viewportH?: number): void {
    const u = this.material.uniforms;
    if (camera && viewportH) u.uPixelAngle.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / viewportH;
    u.uTime.value = time;
    u.uSeaY.value = -camAlt;
    (u.uOriginNE.value as THREE.Vector2).set(originN, originE);
  }
}
