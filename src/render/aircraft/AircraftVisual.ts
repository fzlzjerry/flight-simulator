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
import { equipmentMesh, missileMesh } from '../weapons/MissileMesh';
import type { AircraftData } from '../../sim/data/schema';
import type { Aircraft } from '../../sim/Aircraft';
import type { BodyState } from '../../sim/body/RigidBody6DOF';
import { axesToQuaternion, bodyQuatToThree } from '../frames';
import type { FloatingOrigin } from '../FloatingOrigin';
import { buildProceduralAircraft } from './ProceduralAircraft';
import { buildCockpitShell } from './CockpitShell';
import { fromOffsets, placed, tipTrailingEdge, type DrawnSurfaces } from './placement';
import { RAD } from '../../sim/units';
import { DamageVisual } from './DamageVisual';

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
  private readonly internalStores: { obj: THREE.Object3D; bay: string }[] = [];
  source: 'glb' | 'procedural' = 'procedural';
  missingNodes: string[] = [];
  /** where the model draws planform surfaces that differ from the aero planform (effects follow them) */
  drawn: DrawnSurfaces = undefined;
  /** generic cockpit (cockpit view only) and the exterior parts hidden from the seat */
  private cockpit: THREE.Group | null = null;
  private cockpitHidden: THREE.Object3D[] = [];
  private exteriorMaterials: THREE.Material[] = [];
  private cockpitView = false;
  private damageVisual: DamageVisual | null = null;

  constructor(private readonly data: AircraftData) {
    this.storesGroup.name = 'stores';
    this.root.add(this.storesGroup);
    this.root.name = `aircraft:${data.id}`;
    this.root.add(this.modelFrame);
    data.effectors.forEach((e, i) => this.effIndex.set(e.id, i));
  }

  async load(baseUrl: string): Promise<void> {
    const m = this.data.model;
    let scene: THREE.Object3D | null = null;
    if (m) {
      try {
        scene = cloneTemplate(await modelTemplate(baseUrl + m.path, !!m.authoredPbr));
        this.source = 'glb';
      } catch (e) {
        console.warn(`[AircraftVisual] ${m.path} not loadable (${(e as Error).message}); using procedural model`);
      }
    }
    if (scene && m) {
      this.modelFrame.quaternion.copy(axesToQuaternion(m.transform.axes as [string, string, string]));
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
    this.damageVisual = new DamageVisual(this.root, this.modelFrame, this.data, this.drawn);
    // cockpit view: generic cockpit around the pilot eye; canopy glazing, pilot figures and the models' own
    // (partial) interiors are hidden from the seat
    this.cockpit = buildCockpitShell(this.data);
    this.cockpit.visible = false;
    this.root.add(this.cockpit);
    const interior = /canopy|glass|windshield|windscreen|pilot|helmet|seat|hud|panel|cockpit|stick|throttle|mirror/i;
    const mats = new Set<THREE.Material>();
    this.modelFrame.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const label = `${mesh.name} ${(mesh.userData as { name?: string }).name ?? ''} ${mesh.parent?.name ?? ''}`;
      if (interior.test(label)) this.cockpitHidden.push(mesh);
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) mats.add(m);
    });
    this.exteriorMaterials = [...mats];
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

  /**
   * Cockpit view: the exterior model stays visible but renders front faces only, so the fuselage around the
   * eye (seen from inside) drops out while wings, tails and effects remain; the generic cockpit is shown.
   */
  setCockpitView(on: boolean): void {
    if (on === this.cockpitView) return;
    this.cockpitView = on;
    if (this.cockpit) this.cockpit.visible = on;
    for (const o of this.cockpitHidden) o.visible = !on;
    for (const m of this.exteriorMaterials) {
      const ud = m.userData as { sideOutside?: THREE.Side };
      if (on) {
        ud.sideOutside = m.side;
        m.side = THREE.FrontSide;
      } else if (ud.sideOutside !== undefined) m.side = ud.sideOutside;
      m.needsUpdate = true;
    }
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
    if (ac.stores.version !== this.storesVersion) this.syncStores(ac);
    for (const it of this.internalStores) it.obj.visible = (ac.stores.bays.find((b) => b.id === it.bay)?.open ?? 0) > 0.05;
    origin.place(s.pos.x, s.pos.y, s.pos.z, this.root.position);
    bodyQuatToThree(s.quat, this.root.quaternion);
    const cg = ac.massModel.cg;
    this.root.position.add(this.cgW.set(-cg.x, -cg.y, -cg.z).applyQuaternion(this.root.quaternion));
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
    this.damageVisual?.update(ac.damage);
  }

  dispose(): void { this.root.removeFromParent(); this.damageVisual?.dispose(); }

  /** Drive value: effector deflection in DEGREES, 0..1 for gear/canopy/nozzle area, metres for strut compression. */
  /** the weapons on their stations (rebuilt when the stores change: a loadout, a launch) */
  private syncStores(ac: Aircraft): void {
    this.storesVersion = ac.stores.version;
    this.storesGroup.clear();
    this.internalStores.length = 0;
    const st = ac.data.stores?.stations ?? [];
    for (const s of ac.stores.stations) {
      if (!s.store) continue;
      const m = s.weapon ? missileMesh(s.weapon, st.find((x) => x.id === s.id)?.pylon_m) : equipmentMesh(s.equipment!);
      m.position.set(s.pos.x, s.pos.y, s.pos.z);
      this.storesGroup.add(m);
      if (s.bay) this.internalStores.push({ obj: m, bay: s.bay });
    }
  }

  private driveValue(ac: Aircraft, drive: string): number {
    const i = this.effIndex.get(drive);
    if (i !== undefined) return ac.effPos[i] * RAD;
    switch (drive) {
      case 'gear':
        return ac.gearPos;
      case 'canopy':
        return 0;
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
          return i < 0 ? 0 : Math.min(ac.gear.wheels[i].compression, this.data.gear.units[i].stroke_m);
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
function modelTemplate(url: string, authoredPbr: boolean): Promise<THREE.Object3D> {
  let t = templates.get(url);
  if (!t) {
    t = new GLTFLoader().loadAsync(url).then((gltf) => {
      gltf.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          const mat = mesh.material as THREE.MeshStandardMaterial;
          if (mat && mat.isMeshStandardMaterial && mat.map) mat.map.anisotropy = 8;
          // three.js draws a transparent double-sided material in two passes, flagging needsUpdate on each — a
          // shader-program re-evaluation per pass of every canopy, decal and strut, every frame. One pass is enough
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (m?.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true;
        }
      });
      if (!authoredPbr) tunePbr(gltf.scene);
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

function tunePbr(scene: THREE.Object3D): void {
  const metalRe = /nozzle|petal|exhaust|engine|burner|turbine/i;
  const glassRe = /canopy|glass|window|windshield|hud/i;
  const byKind = new Map<string, THREE.Material>();
  const used = new Set<THREE.Material>();
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const src = mesh.material as THREE.MeshStandardMaterial;
    if (!src || !src.isMeshStandardMaterial) return;
    const label = `${mesh.name} ${mesh.parent?.name ?? ''} ${src.name}`;
    const kind = (src.transparent && src.opacity < 0.6) || glassRe.test(label) ? 'glass' : metalRe.test(label) ? 'metal' : 'paint';
    const key = `${src.uuid}:${kind}`;
    let m = byKind.get(key) as THREE.MeshStandardMaterial | undefined;
    if (!m) {
      // the first use edits the material in place, a second treatment of the same material gets a clone
      m = used.has(src) ? (src.clone() as THREE.MeshStandardMaterial) : src;
      used.add(src);
      if (kind === 'metal') {
        m.metalness = 0.85;
        m.roughness = 0.35;
      } else if (kind === 'glass') {
        m.metalness = 0;
        m.roughness = 0.06;
      } else {
        m.metalness = Math.min(m.metalness, 0.1);
        m.roughness = Math.max(m.roughness, 0.5);
      }
      byKind.set(key, m);
    }
    mesh.material = m;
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
