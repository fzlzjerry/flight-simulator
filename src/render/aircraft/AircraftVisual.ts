/**
 * Aircraft visual: loads public/models/<id>.glb (or builds a procedural stand-in), maps the model's nodes
 * to logical parts via the data file's `model.nodes`, inserts hinge pivots on the given hinge lines
 * (re-parenting the meshes without modifying the file) and drives every part from the physics state.
 *
 * Hierarchy: root (body FRD frame: pos = floating-origin-relative, quat = Q_nt ⊗ q_nb)
 *              └─ modelFrame (model axes → body axes, scale, offset)
 *                   └─ gltf scene (+ inserted pivots)
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { emptyPylonMesh, equipmentMesh, missileMesh, rackMesh, targetingPodMesh } from '../weapons/MissileMesh';
import { bombMesh } from '../weapons/BombMesh';
import { privateModelsVersion } from '../privateModels';
import type { AircraftData } from '../../sim/data/schema';
import type { Aircraft } from '../../sim/Aircraft';
import type { BodyState } from '../../sim/body/RigidBody6DOF';
import { axesToQuaternion, bodyQuatToThree } from '../frames';
import type { FloatingOrigin } from '../FloatingOrigin';
import { buildProceduralAircraft } from './ProceduralAircraft';
import { AirframeDetail } from './AirframeDetail';
import { fitGearTravel } from './GearDetail';
import { fitAirframeSkin } from './AirframeSkin';
import { refineShell } from './CurvedShell';
import { ExteriorLights } from './ExteriorLights';
import { canopySurface, CockpitShell, TUB, type HudAperture } from './CockpitShell';
import { buildPilotFigure } from './PilotFigure';
import type { RwrPicture, TacticalPicture } from '../../ui/TacticalDisplays';
import type { HudUnits } from '../../ui/Hud';
import { fromOffsets, placed, tipTrailingEdge, type DrawnSurfaces } from './placement';
import { RAD } from '../../sim/units';
import { DamageVisual } from './DamageVisual';
import { DragChuteView } from './DragChuteView';
import { WheelRig } from './WheelRig';
import { disposeObject, markShared } from '../dispose';
import { filterMaps } from '../textureQuality';

interface Part {
  name: string;
  pivot: THREE.Object3D;
  axis: THREE.Vector3 | null;
  drive: string;
  gain: number;
  range: [number, number] | null;
  angle: number | null;
  translate: THREE.Vector3 | null;
  scale: [number, number] | null;
  /** spinning part: rate (deg/s per unit drive) and the angle turned so far */
  spin: number | null;
  spinAngle: number;
  basePos: THREE.Vector3;
  baseQuat: THREE.Quaternion;
  baseScale: THREE.Vector3;
}

export class AircraftVisual {
  readonly root = new THREE.Group();
  readonly modelFrame = new THREE.Group();
  private parts: Part[] = [];
  private effIndex = new Map<string, number>();
  /** body-frame anchor objects for effects (nozzles, wingtips) */
  readonly anchors: Record<string, THREE.Object3D> = {};
  /** the stores drawn on their stations (body frame); internal ones only while their bay is open (no source model
   * has the bay interiors, and a store would otherwise show through the skin where a model's doors do not move) */
  private readonly storesGroup = new THREE.Group();
  private storesVersion = -1;
  private storesModels = -1;
  private readonly internalStores: { obj: THREE.Object3D; bay: string }[] = [];
  source: 'glb' | 'procedural' = 'procedural';
  missingNodes: string[] = [];
  /** where the model draws planform surfaces that differ from the aero planform (effects follow them) */
  drawn: DrawnSurfaces = undefined;
  /** generic cockpit (cockpit view only) and the exterior parts hidden from the seat */
  private cockpit: THREE.Group | null = null;
  private cockpitShell: CockpitShell | null = null;
  get panel(): CockpitShell | null { return this.cockpitShell; }
  private cockpitHidden: THREE.Object3D[] = [];
  private exteriorMaterials: THREE.Material[] = [];
  private cockpitView = false;
  /** the pilot seen from outside: the model's own figure or the generic one (gone after an ejection) */
  private crew: THREE.Object3D[] = [];
  private pilotAboard = true;
  /**
   * cockpit view: the exterior model is cut away inside the cockpit tub (CockpitShell's walls, floor, panel and the
   * space above the sills), where fused interior pieces of the converted models — a canopy rail in the F-16's
   * airframe mesh — showed through the generic cockpit. A box in the body frame, as world-space clipping planes.
   */
  private readonly tubLocal: THREE.Plane[];
  private readonly tubClip: THREE.Plane[];
  private damageVisual: DamageVisual | null = null;
  private readonly chuteView: DragChuteView | null;
  private detail?: AirframeDetail;
  private gearTravel?: (position: number) => void;
  private skin?: THREE.CanvasTexture;
  private lights?: ExteriorLights;
  private wheelRig?: WheelRig;

  constructor(private readonly data: AircraftData) {
    this.storesGroup.name = 'stores';
    this.root.add(this.storesGroup);
    this.chuteView = data.gear.dragChute ? new DragChuteView(data.gear.dragChute) : null;
    if (this.chuteView) this.root.add(this.chuteView.group);
    this.root.name = `aircraft:${data.id}`;
    this.root.add(this.modelFrame);
    data.effectors.forEach((e, i) => this.effIndex.set(e.id, i));
    const [ex, , ez] = data.geometry.pilotEye_m;
    const x0 = ex - TUB.aft, x1 = ex + TUB.fwd, y = TUB.halfWidth, z0 = ez - TUB.top, z1 = ez + TUB.floor;
    // normals outward: with clipIntersection a fragment goes only when it is inside all six
    this.tubLocal = [
      new THREE.Plane(new THREE.Vector3(1, 0, 0), -x1),
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), x0),
      new THREE.Plane(new THREE.Vector3(0, 1, 0), -y),
      new THREE.Plane(new THREE.Vector3(0, -1, 0), -y),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), -z1),
      new THREE.Plane(new THREE.Vector3(0, 0, -1), z0),
    ];
    this.tubClip = this.tubLocal.map((p) => p.clone());
  }

  /** `cockpit`: build the cockpit interior now (the player's aircraft); otherwise only if its view is ever entered —
   * a bot never needs its ten display canvases and per-pixel panel textures */
  async load(baseUrl: string, opts: { cockpit?: boolean } = {}): Promise<void> {
    const m = this.data.model;
    let scene: THREE.Object3D | null = null;
    if (m) {
      try {
        scene = cloneTemplate(await modelTemplate(baseUrl + m.path, !!m.authoredPbr, m.paint));
        this.source = 'glb';
      } catch (e) {
        console.warn(`[AircraftVisual] ${m.path} not loadable (${(e as Error).message}); using procedural model`);
      }
    }
    if (scene && m) {
      this.modelFrame.quaternion.copy(axesToQuaternion(m.transform.axes as [string, string, string]));
      // paint weathering streaks run along the airflow: the body x axis in model space
      const streak = new THREE.Vector3(1, 0, 0).applyQuaternion(this.modelFrame.quaternion.clone().invert());
      enhanceMaterials(scene, streak, m.canopy?.tint, m.paint?.maxAlbedo ?? 1);
      this.modelFrame.scale.setScalar(m.transform.scale);
      this.modelFrame.position.fromArray(m.transform.offset_m);
      for (const name of m.hide ?? []) {
        const n = scene.getObjectByName(name);
        if (n) n.visible = false;
      }
      this.drawn = m.drawnSurfaces;
      this.modelFrame.add(scene);
      this.buildParts(scene, m.nodes);
      if (m.petals) this.buildParts(scene, petalHinges(scene, m.petals, this.modelFrame.quaternion));
    } else {
      const proc = buildProceduralAircraft(this.data);
      this.modelFrame.add(proc.object);
      this.buildParts(proc.object, proc.nodes);
      this.source = 'procedural';
      this.drawn = fromOffsets(this.data.procedural?.surfaceOffsets_m);
    }
    if (opts.cockpit) {
      refineShell(this.modelFrame, this.source === 'glb');
      this.skin = fitAirframeSkin(this.modelFrame, this.data);
      this.detail = new AirframeDetail(this.modelFrame, this.data, this.source === 'glb');
      if (this.source === 'glb') this.gearTravel = fitGearTravel(this.data.id, this.parts);
      this.lights = new ExteriorLights(this.modelFrame, this.data, this.drawn, this.source === 'glb');
    } else this.wheelRig = new WheelRig(this.data.gear.units, this.parts);
    this.damageVisual = new DamageVisual(this.root, this.modelFrame, this.data, this.drawn);
    // cockpit view: generic cockpit around the pilot eye; canopy glazing, pilot figures and the models' own
    // (partial) interiors are hidden from the seat
    if (opts.cockpit) this.buildCockpit();
    const interior = /canopy|glass|windshield|windscreen|pilot|helmet|seat|hud|panel|cockpit|stick|throttle|mirror/i;
    const mats = new Set<THREE.Material>();
    let seat = false;
    this.modelFrame.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const label = `${mesh.name} ${(mesh.userData as { name?: string }).name ?? ''} ${mesh.parent?.name ?? ''}`;
      if (interior.test(label)) this.cockpitHidden.push(mesh);
      // a word of its own ("pilot", "proc:cockpit:pilot", "pilot_helmet"), not a decal like "LogoPilotRight"
      if (/(^|[^a-z])(pilot|helmet)/i.test(label)) this.crew.push(mesh);
      if (/seat/i.test(label)) seat = true;
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) mats.add(m);
    });
    this.exteriorMaterials = [...mats];
    // models with an empty cockpit get the generic pilot (and a seat where they have none)
    if (this.crew.length === 0) {
      const pilot = buildPilotFigure(this.data.geometry.pilotEye_m, {
        helmet: this.data.cockpit?.helmet ?? [0.16, 0.17, 0.15],
        centreStick: this.data.cockpit?.stick === 'center',
        seat: !seat,
      });
      this.root.add(pilot);
      this.crew.push(pilot);
    }
    // effect anchors in body frame
    for (const [i, e] of this.data.propulsion.engines.entries()) {
      const a = new THREE.Object3D();
      a.position.set(e.pos_m[0], e.pos_m[1], e.pos_m[2]);
      a.name = `nozzle${i}`;
      this.root.add(a);
      this.anchors[`nozzle${i}`] = a;
    }
    // wingtips move with the drawn wing (by the shift of its tip trailing edge)
    const wing = this.data.geometry.planform?.surfaces.find((s) => s.kind === 'wing');
    (this.data.effects?.wingtips_m ?? []).forEach((p, i) => {
      const side = p[1] < 0 ? -1 : 1;
      const d = wing ? tipTrailingEdge(placed(wing, this.drawn), side) : p;
      const w = wing ? tipTrailingEdge(wing, side) : p;
      const a = new THREE.Object3D();
      a.position.set(p[0] + d[0] - w[0], p[1] + d[1] - w[1], p[2] + d[2] - w[2]);
      this.root.add(a);
      this.anchors[`wingtip${i}`] = a;
    });
  }

  private buildCockpit(): void {
    this.cockpitShell = new CockpitShell(this.data);
    this.cockpit = this.cockpitShell.group;
    this.cockpit.visible = false;
    this.root.add(this.cockpit);
  }

  updateExteriorLights(on: boolean, time: number): void {
    this.lights?.update(this.root, on, time);
  }

  /** Cockpit view: throttle, stick and the cockpit displays (live radar, situation and RWR pages). */
  updateCockpit(ac: Aircraft, pic: TacticalPicture | null, rwr: RwrPicture | null, units: HudUnits): void {
    if (this.cockpitView) this.cockpitShell?.update(ac, pic, rwr, units);
  }

  projectHudAperture(camera: THREE.PerspectiveCamera, width: number, height: number): HudAperture | null {
    return this.cockpitView && this.pilotAboard ? this.cockpitShell?.projectHudAperture(camera, width, height) ?? null : null;
  }

  /**
   * Cockpit view: the exterior model stays visible but renders front faces only, so the fuselage around the
   * eye (seen from inside) drops out while wings, tails and effects remain; the generic cockpit is shown.
   */
  setCockpitView(on: boolean): void {
    if (on === this.cockpitView) return;
    this.cockpitView = on;
    if (on && !this.cockpitShell) this.buildCockpit();
    if (this.cockpit) this.cockpit.visible = on;
    for (const o of this.cockpitHidden) o.visible = !on;
    this.showCrew();
    if (on) this.placeTubClip();
    for (const m of this.exteriorMaterials) {
      const ud = m.userData as { sideOutside?: THREE.Side };
      if (on) {
        ud.sideOutside = m.side;
        m.side = THREE.FrontSide;
      } else if (ud.sideOutside !== undefined) m.side = ud.sideOutside;
      m.clippingPlanes = on ? this.tubClip : null;
      m.clipIntersection = on;
      m.needsUpdate = true;
    }
  }

  /** the tub box from the body frame to the world (the camera-relative frame of the floating origin) */
  private placeTubClip(): void {
    this.root.updateMatrix();
    for (let i = 0; i < this.tubLocal.length; i++) this.tubClip[i].copy(this.tubLocal[i]).applyMatrix4(this.root.matrix);
  }

  /** a bot's pilot has ejected: the seat and the figure are gone from the cockpit */
  setPilotAboard(aboard: boolean): void {
    if (aboard === this.pilotAboard) return;
    this.pilotAboard = aboard;
    this.showCrew();
  }

  private showCrew(): void {
    for (const o of this.crew) o.visible = this.pilotAboard && !this.cockpitView;
  }

  private buildParts(scene: THREE.Object3D, nodes: NonNullable<AircraftData['model']>['nodes']): void {
    // three.js sanitizes node names on load ("Rudder.001" → "Rudder001"); the original is in userData.name
    const byName = new Map<string, THREE.Object3D>();
    scene.traverse((o) => {
      if (o.name && !byName.has(o.name)) byName.set(o.name, o);
      const orig = (o.userData as { name?: string }).name;
      if (orig && !byName.has(orig)) byName.set(orig, o);
    });
    // make every world matrix (root → modelFrame → scene) current before converting hinge points
    this.root.updateMatrixWorld(true);
    // Entries are applied in file order; when an entry's nodes are already under an earlier entry's pivot,
    // the new pivot is nested inside it (earlier = outer rotation). All hinges are given in the unrotated
    // model frame, which equals every pivot's parent frame at build time (pivots start unrotated).
    for (const [name, spec] of Object.entries(nodes)) {
      const names = Array.isArray(spec.node) ? spec.node : [spec.node];
      const objs: THREE.Object3D[] = [];
      for (const n of names) {
        const o = byName.get(n);
        if (o) objs.push(o);
        else this.missingNodes.push(n);
      }
      if (objs.length === 0) continue;
      // group by current parent so nested pivots stay correct
      const groups = new Map<THREE.Object3D, THREE.Object3D[]>();
      for (const o of objs) {
        const par = o.parent ?? scene;
        const g = groups.get(par) ?? [];
        g.push(o);
        groups.set(par, g);
      }
      for (const [par, members] of groups) {
        const pivot = new THREE.Object3D();
        pivot.name = `pivot:${name}`;
        let axis: THREE.Vector3 | null = null;
        const p1 = new THREE.Vector3();
        if (spec.hinge) {
          p1.fromArray(spec.hinge[0]);
          const p2 = new THREE.Vector3().fromArray(spec.hinge[1]);
          if (!spec.scale) axis = p2.clone().sub(p1).normalize();
        }
        // place the pivot at the hinge point (model frame) inside its parent
        const isPivotParent = par.name.startsWith('pivot:');
        const host = isPivotParent ? par : scene;
        host.add(pivot);
        host.updateMatrixWorld(true);
        const world = p1.clone().applyMatrix4(scene.matrixWorld);
        pivot.position.copy(host.worldToLocal(world));
        pivot.updateMatrixWorld(true);
        for (const o of members) pivot.attach(o);
        this.parts.push({
          name,
          pivot,
          axis,
          drive: spec.drive,
          gain: spec.gain ?? 1,
          range: spec.range ?? null,
          angle: spec.angle_deg ?? null,
          translate: spec.translate_m ? new THREE.Vector3().fromArray(spec.translate_m) : null,
          scale: spec.scale ?? null,
          spin: spec.spinRate_degs ?? null,
          spinAngle: 0,
          basePos: pivot.position.clone(),
          baseQuat: pivot.quaternion.clone(),
          baseScale: pivot.scale.clone(),
        });
      }
    }
  }

  private readonly q = new THREE.Quaternion();

  private readonly cgW = new THREE.Vector3();

  /**
   * Place/orient the jet and animate all mapped parts. The state position is the CG; the root is the body
   * frame at the data datum, i.e. at pos − R·cg.
   */
  update(ac: Aircraft, s: Readonly<BodyState>, origin: FloatingOrigin, dt = 1 / 60): void {
    if (ac.stores.version !== this.storesVersion || privateModelsVersion() !== this.storesModels) this.syncStores(ac);
    for (const it of this.internalStores) it.obj.visible = (ac.stores.bays.find((b) => b.id === it.bay)?.open ?? 0) > 0.05;
    origin.place(s.pos.x, s.pos.y, s.pos.z, this.root.position);
    bodyQuatToThree(s.quat, this.root.quaternion);
    const cg = ac.massModel.cg;
    this.root.position.add(this.cgW.set(-cg.x, -cg.y, -cg.z).applyQuaternion(this.root.quaternion));
    if (this.chuteView && ac.chute) this.chuteView.update(ac.chute, ac, s, origin, dt);
    // stowed wheels/struts are hidden (FlightGear `select` equivalent); doors stay visible
    const gearHidden = ac.gearPos < 0.02;
    for (const p of this.parts) {
      if (p.drive === 'gear' && !/door/i.test(p.name)) p.pivot.visible = !gearHidden;
      const v = this.driveValue(ac, p.drive);
      if (p.spin !== null) {
        // a fan: turns at its rate × the drive, hidden while stopped (FlightGear shows the F-35B's only in STOVL)
        p.pivot.visible = v > 1e-3;
        p.spinAngle = (p.spinAngle + p.spin * v * dt) % 360;
      }
      if (p.axis) {
        let angleDeg: number;
        if (p.spin !== null) angleDeg = p.spinAngle;
        else if (p.angle !== null) {
          // 0..1 drives: gear parts are modelled extended (rotation zero at gear = 1); others rotate with t
          let t = v;
          if (p.range) t = THREE.MathUtils.clamp((v - p.range[0]) / Math.max(p.range[1] - p.range[0], 1e-6), 0, 1);
          angleDeg = p.drive === 'gear' ? p.angle * (1 - t) : p.angle * t;
        } else angleDeg = v * p.gain;
        this.q.setFromAxisAngle(p.axis, (angleDeg * Math.PI) / 180);
        p.pivot.quaternion.copy(p.baseQuat).multiply(this.q);
      }
      if (p.translate) p.pivot.position.copy(p.basePos).addScaledVector(p.translate, v);
      if (p.scale) p.pivot.scale.copy(p.baseScale).multiplyScalar(p.scale[0] + (p.scale[1] - p.scale[0]) * v);
      if (/^(stab|elev|canard)/.test(p.drive)) {
        if (/_L$/.test(p.drive)) p.pivot.visible = !ac.damage.module('leftTail').detached;
        if (/_R$/.test(p.drive)) p.pivot.visible = !ac.damage.module('rightTail').detached;
      }
    }
    this.gearTravel?.(ac.gearPos);
    this.detail?.update(ac, dt);
    this.wheelRig?.update(ac.gear);
    this.damageVisual?.update(ac.damage);
    if (this.cockpitView) this.placeTubClip();
  }

  /** detach and free what this aircraft owns: its materials, the cockpit, the pilot, procedural parts and effects under
   * the root (the model file's geometry and the store caches are shared and stay) */
  dispose(): void {
    this.skin?.dispose();
    this.chuteView?.dispose();
    this.root.removeFromParent();
    this.damageVisual?.dispose();
    disposeObject(this.root);
  }

  /** Drive value: effector deflection in DEGREES, 0..1 for gear/canopy/nozzle area, metres for strut compression. */
  /** the weapons on their stations (rebuilt when the stores change: a loadout, a launch) */
  private syncStores(ac: Aircraft): void {
    this.storesVersion = ac.stores.version; this.storesModels = privateModelsVersion();
    this.storesGroup.clear();
    this.internalStores.length = 0;
    const st = ac.data.stores?.stations ?? [];
    for (const s of ac.stores.stations) {
      const pylon = st.find((x) => x.id === s.id)?.pylon_m;
      if (s.rack) {
        const g = new THREE.Group(); g.name = `station:${s.id}`;
        g.add(rackMesh(s.rack.id, s.bay ? undefined : pylon));
        if (s.store) {
          const n = Math.min(s.count, s.rack.slots.length);
          for (let i = 0; i < n; i++) {
            const sub = s.weapon ? missileMesh(s.weapon) : s.bomb ? bombMesh(s.bomb, undefined, 'carried') : equipmentMesh(s.equipment!);
            const [ox, oy, oz] = s.rack.slots[i];
            sub.position.set(ox, oy, oz);
            g.add(sub);
          }
        }
        g.position.set(s.pos.x, s.pos.y, s.pos.z);
        this.storesGroup.add(g);
        if (s.bay) this.internalStores.push({ obj: g, bay: s.bay });
        continue;
      }
      if (!s.store) {
        // Empty external pylon stays visually mounted on the wing until jettisoned with pylon or cleared
        if (!s.bay && s.pylonMounted && pylon && pylon > 0) {
          const py = emptyPylonMesh(pylon);
          py.position.set(s.pos.x, s.pos.y, s.pos.z);
          this.storesGroup.add(py);
        }
        continue;
      }
      const m = s.weapon ? missileMesh(s.weapon, pylon) : s.bomb ? bombMesh(s.bomb, pylon, 'carried') : equipmentMesh(s.equipment!, pylon);
      m.position.set(s.pos.x, s.pos.y, s.pos.z);
      this.storesGroup.add(m);
      if (s.bay) this.internalStores.push({ obj: m, bay: s.bay });
    }
    if (ac.stores.upgrades.tgp && !ac.stores.stations.some((s) => s.equipment?.role === 'tgp')) {
      const pod = targetingPodMesh(), p = ac.stores.podPos;
      pod.position.set(p.x, p.y, p.z);
      this.storesGroup.add(pod);
    }
  }

  private driveValue(ac: Aircraft, drive: string): number {
    const i = this.effIndex.get(drive);
    if (i !== undefined) return ac.effPos[i] * RAD;
    switch (drive) {
      case 'gear':
        return ac.gearPos;
      case 'canopy':
        return ac.canopy;
      case 'stovl':
        return ac.lift?.conv ?? 0;
      case 'liftFan': {
        // the clutch couples the fan to the engine while converted: its speed follows the spool
        const ls = ac.lift;
        if (!ls || ls.conv <= 0) return 0;
        return ls.conv * (0.3 + 0.7 * THREE.MathUtils.clamp(ac.engines[ls.engineIndex].power / 50, 0, 1));
      }
      case 'nozzleArea': {
        // nozzle "openness" 0..1: 0 = most closed (MIL), 1 = full AB; idle sits in between
        const e = ac.engines[0];
        const r = e.data.nozzle.areaRatio;
        const pw = e.power;
        const ab = e.abFraction > 0;
        const ratio = pw <= 50 ? r.idle + (r.mil - r.idle) * (pw / 50) : ab ? r.mil + (r.maxAB - r.mil) * ((pw - 50) / 50) : r.mil;
        return THREE.MathUtils.clamp((ratio - r.mil) / Math.max(r.maxAB - r.mil, 1e-3), 0, 1);
      }
      default: {
        // strut compression (m) of one gear unit, up to its stroke (wheels and struts ride up with it)
        if (drive.startsWith('gearCompression:')) {
          const i = this.data.gear.units.findIndex((u) => u.id === drive.slice(16));
          if (i < 0 || (this.detail && (!ac.gear.wheels[i].contact || ac.gearPos < 1))) return 0;
          return Math.min(ac.gear.wheels[i].compression, this.data.gear.units[i].stroke_m);
        }
        // a weapon bay's doors, 0 closed … 1 open
        if (drive.startsWith('bay:')) return ac.stores.bays.find((b) => b.id === drive.slice(4))?.open ?? 0;
        return 0;
      }
    }
  }
}

/**
 * PBR pass for converted models (whose AC3D materials carry no physical parameters): painted skin is a
 * near-dielectric semi-matte coat, exhaust hardware is bare metal, glazing is smooth glass. Shared materials
 * are cloned where one mesh needs a different treatment.
 */
/**
 * A model file is loaded and prepared (shadows, texture filtering, material tuning) once; every aircraft of that type
 * gets its own copy of the node tree (its control surfaces are re-parented on their hinges) and of the materials (the
 * cockpit view changes the player's), sharing the geometry and textures.
 */
const templates = new Map<string, Promise<THREE.Object3D>>();
function modelTemplate(url: string, authoredPbr: boolean, paint?: { albedoScale: number; roughness?: number }): Promise<THREE.Object3D> {
  let t = templates.get(url);
  if (!t) {
    t = new GLTFLoader().loadAsync(url).then((gltf) => {
      gltf.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          // every aircraft of the type draws this geometry (cloneTemplate shares it)
          markShared(mesh.geometry);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (m) filterMaps(m);
          // three.js draws a transparent double-sided material in two passes, flagging needsUpdate on each — a
          // shader-program re-evaluation per pass of every canopy, decal and strut, every frame. One pass is enough
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (m?.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true;
          // no physical transmission (the F-22 file's canopy has 0.35): one transmissive material makes three.js draw
          // every opaque object a second time, at full resolution, into a mipmapped target each frame (an F-22 frame at
          // 3440×1300: 21 → 12 ms) and compile a second program for each. Glazing is blended with a Fresnel opacity
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if ((m as THREE.MeshPhysicalMaterial).transmission > 0) (m as THREE.MeshPhysicalMaterial).transmission = 0;
        }
      });
      if (!authoredPbr) tunePbr(gltf.scene, paint);
      else gltf.scene.traverse((o) => {
        // authored materials say what they are by name
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          if (/glass|canopy_glass|visor/i.test(mat.name)) mat.userData.kind = 'glass';
          else if (/^paint|canopy_frame/i.test(mat.name)) mat.userData.kind = 'paint';
        }
      });
      return gltf.scene;
    });
    templates.set(url, t);
    // a failed load is retried next time
    t.catch(() => templates.delete(url));
  }
  return t;
}

function cloneTemplate(template: THREE.Object3D): THREE.Object3D {
  const scene = template.clone(true);
  const copies = new Map<THREE.Material, THREE.Material>();
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const one = (mat: THREE.Material) => {
      let c = copies.get(mat);
      if (!c) copies.set(mat, (c = mat.clone()));
      return c;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(one) : one(mesh.material);
  });
  return scene;
}

export function tunePbr(scene: THREE.Object3D, paint?: { albedoScale: number; roughness?: number }): void {
  const metalRe = /nozzle|petal|exhaust|engine|burner|turbine/i;
  const byKind = new Map<string, THREE.MeshStandardMaterial>();
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const tune = (input: THREE.Material) => {
      const src = input as THREE.MeshStandardMaterial;
      if (!src?.isMeshStandardMaterial) return input;
      const node = `${mesh.name} ${mesh.parent?.name ?? ''}`;
      const surface = src.userData.canopySurface ?? canopySurface(node, src.name, src.opacity, src.transparent);
      const label = `${node} ${src.name}`;
      const unnamedGlazing = src.transparent && src.opacity < 0.6 && !/logo|decal|stencil|flame|smoke/i.test(label);
      const kind = surface ?? (unnamedGlazing ? 'glass' : /tyre|tire/i.test(node) ? 'tyre' : metalRe.test(label) ? 'metal' : 'paint');
      const key = `${src.uuid}:${surface === 'paint' ? 'frame' : kind}`;
      const cached = byKind.get(key);
      if (cached) return cached;
      const m = src.clone();
      if (surface === 'paint') { m.transparent = false; m.opacity = 1; m.depthWrite = true; }
      if (kind === 'tyre') {
        m.metalness = 0;
        m.roughness = 0.79;
      } else if (kind === 'metal') {
        m.metalness = 0.85;
        m.roughness = 0.35;
      } else if (kind === 'glass') {
        m.metalness = 0;
        m.roughness = 0.04;
      } else {
        // paint is a dielectric; scaled to the real paint's reflectance (data model.paint)
        m.metalness = Math.min(m.metalness, 0.05);
        m.roughness = paint?.roughness ?? Math.max(m.roughness, 0.5);
        if (paint) m.color.multiplyScalar(paint.albedoScale);
      }
      m.userData.kind = kind;
      byKind.set(key, m);
      return m;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(tune) : tune(mesh.material);
  });
}

/**
 * Hinges for a ring of nozzle petals from their geometry (model frame): the hinge is each petal's forward edge,
 * the axis the ring tangent, and opening (nozzle-area drive 0 → 1) swings the trailing edge outward.
 */
function petalHinges(
  scene: THREE.Object3D,
  spec: NonNullable<NonNullable<AircraftData['model']>['petals']>,
  modelToBody: THREE.Quaternion,
): NonNullable<AircraftData['model']>['nodes'] {
  scene.updateMatrixWorld(true);
  const toScene = new THREE.Matrix4().copy(scene.matrixWorld).invert();
  // body forward in model axes
  const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(modelToBody.clone().invert()).normalize();
  const petals: { name: string; verts: THREE.Vector3[]; c: THREE.Vector3 }[] = [];
  // three.js sanitizes node names on load ("Petal.009" → "Petal009"); the original is kept in userData.name
  const byName = new Map<string, THREE.Object3D>();
  scene.traverse((o) => {
    const orig = (o.userData as { name?: string }).name;
    if (orig && !byName.has(orig)) byName.set(orig, o);
    if (o.name && !byName.has(o.name)) byName.set(o.name, o);
  });
  for (const name of spec.nodes) {
    const o = byName.get(name);
    if (!o) continue;
    const verts: THREE.Vector3[] = [];
    o.traverse((m) => {
      const mesh = m as THREE.Mesh;
      if (!mesh.isMesh) return;
      const pos = mesh.geometry.getAttribute('position');
      const mat = new THREE.Matrix4().multiplyMatrices(toScene, mesh.matrixWorld);
      for (let i = 0; i < pos.count; i++) verts.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mat));
    });
    if (verts.length === 0) continue;
    const c = verts.reduce((a, v) => a.add(v), new THREE.Vector3()).multiplyScalar(1 / verts.length);
    petals.push({ name, verts, c });
  }
  const nodes: NonNullable<AircraftData['model']>['nodes'] = {};
  if (petals.length < 3) return nodes;
  const ring = petals.reduce((a, p) => a.add(p.c), new THREE.Vector3()).multiplyScalar(1 / petals.length);
  petals.forEach((p, i) => {
    // forward edge: vertices within 2 cm of the petal's most forward point
    const ax = p.verts.map((v) => v.dot(fwd));
    const top = Math.max(...ax);
    const edge = p.verts.filter((_, k) => ax[k] > top - 0.02);
    const hinge = edge.reduce((a, v) => a.add(v), new THREE.Vector3()).multiplyScalar(1 / edge.length);
    const rel = p.c.clone().sub(ring);
    const radial = rel.sub(fwd.clone().multiplyScalar(rel.dot(fwd))).normalize();
    const axis = new THREE.Vector3().crossVectors(fwd, radial).normalize();
    nodes[`petal_${String(i + 1).padStart(2, '0')}`] = {
      node: p.name,
      hinge: [hinge.toArray() as [number, number, number], hinge.clone().add(axis).toArray() as [number, number, number]],
      drive: 'nozzleArea',
      // rotation about fwd × radial moves the trailing edge inward for positive angles → open = negative
      gain: -spec.openDeg,
    };
  });
  return nodes;
}

/** 3-D value noise (hash of the lattice corners, smooth interpolation) for the paint weathering */
const NOISE3_GLSL = /* glsl */ `
float wHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float wNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(wHash(i), wHash(i + vec3(1, 0, 0)), f.x), mix(wHash(i + vec3(0, 1, 0)), wHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(wHash(i + vec3(0, 0, 1)), wHash(i + vec3(1, 0, 1)), f.x), mix(wHash(i + vec3(0, 1, 1)), wHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}`;

/**
 * Per-instance material touches the converted textures lack (applied to the clone's own materials; a hook does not
 * survive Material.clone):
 *  - paint: capped at the paint's brightest real reflectance (data model.paint.maxAlbedo), mottling at panel scale (±5 % albedo, ±0.06 roughness) and faint grime streaks along the airflow, in
 *    model space so they stay on the skin;
 *  - glass: tinted (gold on the ITO-coated canopies), and opaque toward grazing angles (Fresnel), so the sky reflects
 *    off the canopy at a glancing view while the pilot shows through head on.
 */
function enhanceMaterials(scene: THREE.Object3D, streak: THREE.Vector3, tint?: [number, number, number], maxAlbedo = 1): void {
  const done = new Set<THREE.Material>();
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const m = mat as THREE.MeshStandardMaterial;
      if (done.has(m) || !m.isMeshStandardMaterial) continue;
      done.add(m);
      if (m.userData.kind === 'paint') {
        m.customProgramCacheKey = () => 'paint-weathering';
        m.onBeforeCompile = function (this: THREE.Material, shader) {
          shader.uniforms.uStreakDir = { value: streak };
          shader.uniforms.uMaxAlbedo = { value: maxAlbedo };
          this.userData.uniforms = shader.uniforms;
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;');
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\nvarying vec3 vObjPos;\nuniform vec3 uStreakDir;\nuniform float uMaxAlbedo;\n${NOISE3_GLSL}`)
            .replace('#include <map_fragment>', `#include <map_fragment>
              diffuseColor.rgb = min(diffuseColor.rgb, vec3(uMaxAlbedo));
              float wPanel = wNoise(vObjPos * 0.9) * 0.6 + wNoise(vObjPos * 3.7 + 7.0) * 0.4;
              float wAlong = dot(vObjPos, uStreakDir);
              float wStreak = smoothstep(0.62, 0.92, wNoise((vObjPos - wAlong * uStreakDir) * 7.0 + wAlong * 0.25));
              diffuseColor.rgb *= 0.95 + 0.1 * wPanel - 0.06 * wStreak;`)
            .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
              roughnessFactor = clamp(roughnessFactor + 0.12 * (wPanel - 0.5) + 0.06 * wStreak, 0.08, 1.0);`);
        };
      } else if (m.userData.kind === 'glass') {
        if (tint) m.color.setRGB(tint[0], tint[1], tint[2]);
        m.transparent = true;
        m.opacity = Math.min(m.opacity, 0.32);
        m.depthWrite = false;
        m.envMapIntensity = 1.4;
        m.customProgramCacheKey = () => 'canopy-fresnel';
        m.onBeforeCompile = (shader) => {
          shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
            float fres = pow(1.0 - clamp(abs(dot(normalize(vViewPosition), normal)), 0.0, 1.0), 4.0);
            diffuseColor.a = mix(diffuseColor.a, 1.0, 0.85 * fres);
            #include <opaque_fragment>`);
        };
        m.needsUpdate = true;
      }
    }
  });
}
