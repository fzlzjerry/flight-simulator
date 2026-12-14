import * as THREE from 'three';
import { Vec3 } from '../../sim/math/vec3';
import type { WeatherFront } from '../../sim/weather/Weather';
import type { World } from '../../sim/World';
import type { FloatingOrigin } from '../FloatingOrigin';
import type { Sky } from '../sky/Sky';

const DROPS = 5400;
const SIDE = 76;

function rainGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array(DROPS * 6);
  let seed = 127;
  for (let i = 0; i < positions.length; i += 6) {
    for (let j = 0; j < 3; j++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      positions[i + j] = positions[i + j + 3] = SIDE * seed / 4294967296;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geometry;
}

export class WeatherEffects {
  readonly rain: THREE.LineSegments;
  private readonly weather = new THREE.Vector3(0, 1, 0);
  private readonly offset = new THREE.Vector3();
  private readonly streak = new THREE.Vector3();
  private readonly drift = new THREE.Vector3();
  private readonly cameraNED = new Vec3();
  private readonly wind = new Vec3();
  private time = NaN;

  constructor(sky: Sky) {
    const uWeather = { value: this.weather };
    Object.assign(sky.shared, { uWeather });
    (sky.background.material as THREE.ShaderMaterial).uniforms.uWeather = uWeather;
    this.rain = new THREE.LineSegments(rainGeometry(), new THREE.ShaderMaterial({
      uniforms: {
        uOffset: { value: this.offset }, uStreak: { value: this.streak },
        uAmbientUp: sky.shared.uAmbientUp, uSunColor: sky.shared.uSunColor,
      },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        uniform vec3 uOffset, uStreak;
        varying float vAlpha;
        void main() {
          vec3 p = mod(position + uOffset, ${SIDE}.0) - ${SIDE / 2}.0;
          float d = length(p);
          float tail = float(gl_VertexID % 2);
          vAlpha = (0.56 - 0.49 * tail) * smoothstep(2.0, 5.0, d) * (1.0 - smoothstep(22.0, 38.0, d));
          p -= tail * uStreak * (0.7 + 0.6 * fract(position.x));
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        #include <logdepthbuf_pars_fragment>
        uniform vec3 uAmbientUp, uSunColor;
        varying float vAlpha;
        void main() {
          #include <logdepthbuf_fragment>
          gl_FragColor = vec4(1.8 * uAmbientUp + 0.32 * uSunColor, vAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
    }));
    this.rain.name = 'rain';
    this.rain.visible = false;
    this.rain.frustumCulled = false;
    this.rain.renderOrder = 6;
  }

  reset(): void {
    this.drift.set(0, 0, 0);
    this.time = NaN;
    this.rain.visible = false;
    this.weather.set(0, 1, 0);
  }

  update(front: WeatherFront, origin: FloatingOrigin, world: World, time: number): void {
    this.weather.set(3.912 / front.visibility_m, front.preset === 'fog' ? 185 : 1600, front.wetness);
    const count = Math.round(DROPS * front.rainAt(-origin.d));
    this.rain.visible = count > 0;
    if (!count) { this.time = NaN; return; }
    this.rain.geometry.setDrawRange(0, count * 2);
    const dt = Number.isFinite(this.time) ? time - this.time : -1;
    const { n, e, d } = origin;
    const prev = this.cameraNED;
    if (dt !== 0) {
      if (dt > 0) this.streak.set((prev.y - e) / dt, (d - prev.z) / dt, (n - prev.x) / dt);
      else this.streak.set(0, 0, 0);
      const v = this.wind.set(0, 0, 0);
      prev.set(n, e, d);
      world.wind?.velocityAt(prev, -d - world.terrain.heightAt(n, e), v);
      if (dt > 0) {
        this.drift.x += v.y * dt;
        this.drift.y -= (12 + v.z) * dt;
        this.drift.z -= v.x * dt;
      }
      this.streak.x += v.y;
      this.streak.y -= 12 + v.z;
      this.streak.z -= v.x;
      this.streak.clampLength(0, 165).multiplyScalar(0.016);
    } else prev.set(n, e, d);
    this.time = time;
    this.offset.set((this.drift.x - e) % SIDE, (this.drift.y + d) % SIDE, (this.drift.z + n) % SIDE);
  }
}
