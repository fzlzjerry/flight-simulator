/**
 * Afterburner plume: one emissive volume per engine, parented to the aircraft's body frame at the nozzle exit
 * and aligned with the (vectored) exhaust direction. The fragment shader intersects the view ray with the
 * plume's bounding cylinder and integrates the emission of a bright core (blue near the exit, turning
 * yellow-white), shock diamonds and a turbulent orange outer flame — so the plume looks right from any angle,
 * including straight up the axis. Radiance is expressed in the sky's radiometric units (relative to the
 * top-of-atmosphere sun irradiance), tone-mapped like every other material and blended additively.
 */
import * as THREE from 'three';
import type { Aircraft } from '../../sim/Aircraft';
import { isa, newAtmosphereState } from '../../sim/atmosphere';
import { Vec3 } from '../../sim/math/vec3';
import { plumeParams } from './laws';

const VERT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  varying vec3 vLocal;
  void main() {
    vLocal = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    #include <logdepthbuf_vertex>
  }`;

const FRAG = /* glsl */ `
  precision highp float;
  #include <common>
  #include <logdepthbuf_pars_fragment>
  uniform vec3 uCam;      // camera position in the plume's unit space
  uniform vec3 uScale;    // unit space → metres (length, Rmax, Rmax)
  uniform float uRad0;    // exit radius / Rmax
  uniform float uSpacing; // shock-diamond spacing / length
  uniform float uFlame;
  uniform float uDiam;
  uniform float uUnit;    // radiance unit
  uniform float uTime;
  uniform float uDm;      // exit diameter (m)
  varying vec3 vLocal;
  float h1(float n) { return fract(sin(n) * 43758.5453); }
  float n1(float x) { float i = floor(x), f = fract(x); return mix(h1(i), h1(i + 1.0), f * f * (3.0 - 2.0 * f)); }
  void main() {
    #include <logdepthbuf_fragment>
    vec3 ro = uCam;
    vec3 rd = normalize(vLocal - uCam);
    // bounding cylinder y² + z² ≤ 1, 0 ≤ x ≤ 1
    float a = dot(rd.yz, rd.yz), b = dot(ro.yz, rd.yz), c = dot(ro.yz, ro.yz) - 1.0;
    float t0 = -1e9, t1 = 1e9;
    if (a > 1e-9) {
      float disc = b * b - a * c;
      if (disc <= 0.0) discard;
      float sq = sqrt(disc);
      t0 = (-b - sq) / a;
      t1 = (-b + sq) / a;
    } else if (c > 0.0) discard;
    if (abs(rd.x) > 1e-9) {
      float ta = -ro.x / rd.x, tb = (1.0 - ro.x) / rd.x;
      t0 = max(t0, min(ta, tb));
      t1 = min(t1, max(ta, tb));
    } else if (ro.x < 0.0 || ro.x > 1.0) discard;
    t0 = max(t0, 0.0);
    if (t1 <= t0) discard;
    const int N = 20;
    float dt = (t1 - t0) / float(N);
    float ds = length(rd * uScale) * dt; // metres per step
    vec3 sum = vec3(0.0);
    float flick = 0.93 + 0.07 * n1(uTime * 40.0);
    for (int i = 0; i < N; i++) {
      vec3 p = ro + rd * (t0 + (float(i) + 0.5) * dt);
      float u = clamp(p.x, 0.0, 1.0);
      float rad = mix(uRad0, 1.0, pow(u, 0.6));
      float rr = length(p.yz) / rad;
      if (rr > 1.0) continue;
      float turb = 0.7 + 0.6 * n1(u * uScale.x * 1.7 - uTime * 23.0 + rr * 3.0);
      // outer flame: orange, turbulent, fading downstream and toward the edge
      float eo = smoothstep(0.0, 0.05, u) * pow(1.0 - u, 1.8) * (1.0 - smoothstep(0.35, 1.0, rr)) * turb;
      // potential core: bluish just behind the exit
      float ec = (1.0 - smoothstep(0.0, 0.3, u)) * exp(-rr * rr * 8.0);
      // shock diamonds: sharp bright discs at the expansion–compression spacing, decaying downstream
      float k = u / max(uSpacing, 1e-3);
      float ed = pow(max(0.0, cos(6.2831853 * (k - 0.55))), 18.0) * exp(-k * 0.28) * exp(-rr * rr * 10.0) * step(0.1, k) * (1.0 - smoothstep(0.55, 0.85, u));
      vec3 cCore = mix(vec3(0.45, 0.55, 1.0), vec3(1.0, 0.85, 0.65), smoothstep(0.0, 0.3, u));
      vec3 cOut = mix(vec3(1.0, 0.5, 0.15), vec3(0.8, 0.2, 0.04), u);
      sum += (uFlame * (1.0 / uDm) * ec * cCore + uFlame * (0.3 / uDm) * eo * cOut + uDiam * (3.5 / uDm) * ed * vec3(1.0, 0.85, 0.55)) * ds;
    }
    gl_FragColor = vec4(sum * uUnit * flick, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export class AfterburnerEffect {
  private readonly plumes: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  private readonly atm = newAtmosphereState();
  private readonly dir = new Vec3();
  private readonly pt = new Vec3();
  private readonly v = new THREE.Vector3();
  private readonly camLocal = new THREE.Vector3();
  private readonly nozzleWorld = new THREE.Vector3();
  private light: THREE.PointLight | null = null;
  private lightsEnabled = false;
  private static readonly X = new THREE.Vector3(1, 0, 0);

  constructor(
    ac: Aircraft,
    parent: THREE.Object3D,
    /** radiance of a white Lambertian surface under the unattenuated sun (scene units) */
    private readonly unit: () => number,
  ) {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 24, 1, false);
    geo.rotateZ(-Math.PI / 2); // axis y → x
    geo.translate(0.5, 0, 0); // x ∈ [0, 1]
    for (let i = 0; i < ac.engines.length; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uCam: { value: new THREE.Vector3() },
          uScale: { value: new THREE.Vector3(1, 1, 1) },
          uRad0: { value: 0.7 },
          uSpacing: { value: 0.2 },
          uFlame: { value: 0 },
          uDiam: { value: 0 },
          uUnit: { value: 1 },
          uTime: { value: 0 },
          uDm: { value: 1 },
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.FrontSide,
      });
      const m = new THREE.Mesh(geo, mat);
      m.name = `afterburner${i}`;
      m.frustumCulled = true;
      m.visible = false;
      m.renderOrder = 10;
      parent.add(m);
      this.plumes.push(m);
    }
  }

  dispose(): void {
    this.light?.removeFromParent();
    this.light?.dispose();
    this.light = null;
    for (const m of this.plumes) {
      m.removeFromParent();
      m.material.dispose();
    }
    this.plumes[0]?.geometry.dispose();
  }

  setLocalLightsEnabled(on: boolean): void {
    this.lightsEnabled = on;
    if (!on && this.light) this.light.visible = false;
  }

  update(ac: Aircraft, camera: THREE.Camera, time: number): void {
    isa(ac.obs.alt, this.atm);
    const pRatio = this.atm.P / 101325;
    camera.getWorldPosition(this.v);
    if (this.light) this.light.visible = false;
    let brightest = 0;
    for (let i = 0; i < this.plumes.length; i++) {
      const m = this.plumes[i];
      const e = ac.engines[i];
      const r = e.data.nozzle.areaRatio;
      const pw = e.power;
      const area = pw <= 50 ? r.idle + (r.mil - r.idle) * (pw / 50) : r.mil + (r.maxAB - r.mil) * ((pw - 50) / 50) * e.abFraction;
      const p = plumeParams(e.abFraction, pw, pRatio, ac.obs.mach, e.data.nozzle.radius_m, area / Math.max(r.maxAB, 1e-3));
      m.visible = p.flame > 0.01 && e.thrust > 0;
      if (!m.visible) continue;
      ac.thrustDirection(i, this.dir);
      // at the nozzle exit as vectored (a swivelling nozzle moves its exit about the pivot)
      ac.thrustPointOf(i, this.pt);
      m.position.set(this.pt.x, this.pt.y, this.pt.z);
      m.quaternion.setFromUnitVectors(AfterburnerEffect.X, new THREE.Vector3(-this.dir.x, -this.dir.y, -this.dir.z));
      const rMax = p.rExit * p.expand;
      m.scale.set(p.length, rMax, rMax);
      m.updateWorldMatrix(true, false);
      const u = m.material.uniforms;
      this.camLocal.copy(this.v);
      m.worldToLocal(this.camLocal);
      (u.uCam.value as THREE.Vector3).copy(this.camLocal);
      (u.uScale.value as THREE.Vector3).set(p.length, rMax, rMax);
      u.uRad0.value = 1 / p.expand;
      u.uSpacing.value = p.spacing / p.length;
      u.uFlame.value = p.flame;
      u.uDiam.value = p.diamonds;
      u.uUnit.value = this.unit();
      u.uTime.value = time;
      u.uDm.value = 2 * p.rExit;
      if (this.lightsEnabled) {
        this.nozzleWorld.setFromMatrixPosition(m.matrixWorld);
        const distanceSq = this.nozzleWorld.distanceToSquared(this.v);
        const intensity = u.uUnit.value * p.flame * 55 * Math.max(0, 1 - distanceSq / 140 ** 2);
        if (intensity > brightest) {
          if (!this.light) {
            this.light = new THREE.PointLight(0xffa15c, 0, 20);
            this.light.name = 'nozzle-local-light';
            this.light.position.set(0.14, 0, 0);
          }
          if (this.light.parent !== m) m.add(this.light);
          this.light.visible = true;
          this.light.intensity = brightest = intensity;
        }
      }
    }
  }
}
