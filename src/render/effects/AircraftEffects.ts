/**
 * All per-aircraft visual effects — afterburner plumes, wing/LEX vapour, transonic vapour cone, wingtip
 * vortex trails, navigation lights — driven from the physics state each rendered frame. Visual only: nothing here feeds back into
 * the simulation. Strength laws live in `laws.ts`.
 */
import * as THREE from 'three';
import type { Aircraft } from '../../sim/Aircraft';
import type { AircraftVisual } from '../aircraft/AircraftVisual';
import type { FloatingOrigin } from '../FloatingOrigin';
import type { Sky } from '../sky/Sky';
import { RAD } from '../../sim/units';
import { AfterburnerEffect } from './Afterburner';
import { VapourEffect } from './Vapour';
import { WingtipVortexEffect } from './WingtipVortex';
import { NavLights } from './NavLights';
import { humidityAt, tipVortex, vapourCone, wingVapour } from './laws';
import { ContrailEffect, type ContrailQuality } from './Contrail';

export class AircraftEffects {
  /** sea-level relative humidity 0..1 for condensation effects (decreases with altitude) */
  humidity = 0.7;
  /** Upper-air moisture is independent of humidityAt's drying model for low-level wing condensation. */
  contrailHumidity = 0.65;
  contrailQuality: ContrailQuality = 'high';
  /** current strengths (debug panel) */
  readonly level = { humidity: 0, wingVapour: 0, vapourCone: 0, tipVortex: 0, contrail: 0 };
  private readonly afterburner: AfterburnerEffect;
  private readonly vapour: VapourEffect;
  private readonly vortex: WingtipVortexEffect;
  private readonly contrail: ContrailEffect;
  private readonly tips: THREE.Object3D[];
  private readonly tipStrengths: number[];
  private lastAircraftTime = -Infinity;
  /** position lights (on unless the owner switches them off for a fight) */
  readonly navLights: NavLights;
  private readonly root: THREE.Object3D;
  private readonly span: number;
  private readonly attached = new THREE.Group();
  private readonly ownAttached: THREE.Object3D[];
  private readonly trails = new THREE.Group();
  private visible = true;

  constructor(ac: Aircraft, visual: AircraftVisual, sky: Sky, scene: THREE.Object3D) {
    const beforeRoot = visual.root.children.length;
    scene.add(this.trails);
    // flame radiance relative to a white Lambertian surface under the unattenuated sun (E_TOA / π)
    this.afterburner = new AfterburnerEffect(ac, visual.root, () => sky.sunIntensity / Math.PI);
    this.vapour = new VapourEffect(ac.data, visual.root, sky, visual.drawn);
    const tips = Object.keys(visual.anchors)
      .filter((k) => k.startsWith('wingtip'))
      .map((k) => visual.anchors[k]);
    this.tips = tips; this.tipStrengths = tips.map(() => 0);
    this.vortex = new WingtipVortexEffect(tips, this.trails, sky);
    this.contrail = new ContrailEffect(ac, visual.root, this.trails, sky);
    // the white tail light: the data's position, else just behind the nozzles on the centre line
    const eng = ac.data.propulsion.engines;
    const tail = ac.data.effects?.tailLight_m
      ? new THREE.Vector3(...ac.data.effects.tailLight_m)
      : new THREE.Vector3(Math.min(...eng.map((e) => e.pos_m[0])) - 0.3, 0, eng.reduce((a, e) => a + e.pos_m[2], 0) / eng.length);
    this.navLights = new NavLights(visual.root, tips.map((t) => t.position.clone()), tail);
    this.ownAttached = visual.root.children.slice(beforeRoot);
    this.root = visual.root;
    this.span = ac.data.geometry.span_m;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (this.attached) this.attached.visible = visible;
    if (this.trails) this.trails.visible = visible;
    if (!visible && this.ownAttached) {
      for (const o of this.ownAttached) o.visible = false;
    }
  }

  setLocalLightsEnabled(on: boolean): void {
    this.afterburner.setLocalLightsEnabled(on);
  }

  dispose(): void {
    this.afterburner.dispose();
    this.vapour.dispose();
    this.vortex.dispose();
    this.contrail.dispose();
    this.navLights.dispose();
    this.trails.removeFromParent();
  }

  /** A spawn can reuse the same aircraft visual; old world-space trails must not survive that lifecycle. */
  reset(): void {
    this.vortex.reset(); this.contrail.reset(); this.lastAircraftTime = -Infinity;
    this.level.wingVapour = this.level.vapourCone = this.level.tipVortex = this.level.contrail = 0;
  }

  /**
   * Compile every effect shader up front (they are otherwise compiled the first time an effect appears,
   * which stalls that frame): briefly show all effect meshes and let the renderer compile the scene.
   */
  precompile(renderer: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera, root: THREE.Object3D): void {
    const hidden: THREE.Object3D[] = [];
    const show = (o: THREE.Object3D) => {
      if (/^(afterburner|vapour|vortex|contrail)/.test(o.name) && !o.visible) {
        o.visible = true;
        hidden.push(o);
      }
    };
    root.traverse(show);
    scene.traverse(show);
    renderer.compile(scene, camera);
    for (const o of hidden) o.visible = false;
  }

  update(ac: Aircraft, camera: THREE.Camera, origin: FloatingOrigin, time: number): void {
    const o = ac.obs;
    if (o.time < this.lastAircraftTime) this.reset();
    this.lastAircraftTime = o.time;
    const rh = humidityAt(this.humidity, o.alt);
    const L = this.level;
    L.humidity = rh;
    // condensation needs flight: nothing on the ground roll below rotation speeds
    const flying = ac.crashed ? 0 : Math.min(1, Math.max(0, (o.V - 40) / 30));
    const wing = flying * wingVapour(o.alpha * RAD, o.qbar, rh, o.mach);
    const vortex = flying * tipVortex(o.nz, o.qbar, rh);
    const left = ac.damage.leftWing, right = ac.damage.rightWing;
    L.wingVapour = wing * Math.max(left, right);
    L.vapourCone = flying * vapourCone(o.mach, rh, o.qbar);
    L.tipVortex = this.contrailQuality === 'off' ? 0 : vortex * Math.max(left, right);
    for (let i = 0; i < this.tips.length; i++) this.tipStrengths[i] = vortex * (this.tips[i].position.y < 0 ? left : right);
    this.afterburner.update(ac, camera, time);
    this.vapour.update(wing, L.vapourCone, time, left, right);
    this.vortex.update(this.tipStrengths, time, origin, camera, this.span, ac.world.windNED, o.V, this.contrailQuality);
    L.contrail = this.contrail.update(ac, time, origin, camera, this.contrailHumidity, this.contrailQuality);
    this.navLights.update(camera as THREE.PerspectiveCamera, this.root);
    if (!this.visible) {
      this.trails.visible = false;
      for (const o of this.ownAttached) o.visible = false;
    }
  }
}
