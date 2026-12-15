/** Optional observation camera. Reads projectile state; never advances or changes the simulation. */
import * as THREE from 'three';
import { Vec3 } from '../../sim/math/vec3';
import { Quat } from '../../sim/math/quat';
import { isa, newAtmosphereState } from '../../sim/atmosphere';
import { clamp } from '../../sim/units';
import type { AircraftEntity, Battlespace } from '../../sim/combat/Battlespace';
import type { Missile } from '../../sim/combat/Missile';
import { nedToThree } from '../frames';

type CameraWorld = Readonly<Pick<Battlespace, 'time' | 'aircraft' | 'missiles'>>;

export interface MissileCameraHud {
  readonly missileId: number;
  readonly weapon: string;
  readonly age_s: number;
  readonly speed_ms: number;
  readonly mach: number;
  readonly phase: string;
  readonly status: string;
  /** Distance to a current reported estimate, never to an entity's hidden true position. */
  readonly targetRange_m: number | null;
  readonly rangeEstimated: boolean;
  /** One-based position among this player's live missiles, newest first. */
  readonly index: number;
  readonly count: number;
  readonly ending: boolean;
}

interface CameraSession {
  world: CameraWorld;
  owner: AircraftEntity;
  missile: Missile;
  lastWorldTime: number;
  endingAt: number | null;
}

export class MissileCamera {
  /** NED, like CameraRig. App may use pos as the floating origin and copy fwd/up to the active rig. */
  readonly pos = new Vec3();
  readonly fwd = new Vec3(1, 0, 0);
  readonly up = new Vec3(0, 0, -1);
  private session: CameraSession | null = null;
  private currentHud: MissileCameraHud | null = null;
  private readonly focus = new Vec3();
  private readonly offset = new Vec3();
  private readonly wantedOffset = new Vec3();
  private readonly bodyFwd = new Vec3(1, 0, 0);
  private readonly bodyUp = new Vec3(0, 0, -1);
  private readonly wantedFwd = new Vec3();
  private readonly attitude = new Quat();
  private readonly smoothedAttitude = new Quat();
  private readonly atmosphere = newAtmosphereState();
  private readonly matrix = new THREE.Matrix4();
  private readonly threeFwd = new THREE.Vector3();
  private readonly threeUp = new THREE.Vector3();
  private readonly threeRight = new THREE.Vector3();
  private readonly threeBack = new THREE.Vector3();

  /** The last frame remains for this many SIMULATION seconds; pause does not consume the hold. */
  constructor(readonly endHold_s = 1) {}

  get active(): boolean { return this.session !== null; }
  get missileId(): number | null { return this.session?.missile.id ?? null; }
  get hud(): MissileCameraHud | null { return this.currentHud; }

  /** Start with the newest live missile belonging to this exact player entity (not every friendly launch). */
  enter(world: CameraWorld, owner: AircraftEntity | null): boolean {
    const missiles = this.available(world, owner);
    if (!owner || !missiles.length) { this.exit(); return false; }
    this.select(world, owner, missiles[0], missiles);
    return true;
  }

  /** Next is the next older live own missile, wrapping. From an inactive session, enter the newest. */
  cycle(world: CameraWorld, owner: AircraftEntity | null, direction = 1): boolean {
    const missiles = this.available(world, owner);
    if (!owner || !missiles.length) { this.exit(); return false; }
    const sameSession = this.session?.world === world && this.session.owner === owner;
    const at = sameSession ? missiles.indexOf(this.session!.missile) : -1;
    const next = at < 0 ? 0 : (at + (direction < 0 ? -1 : 1) + missiles.length) % missiles.length;
    if (missiles[next] !== this.session?.missile || this.session?.endingAt !== null) this.select(world, owner, missiles[next], missiles);
    return true;
  }

  exit(): void { this.session = null; this.currentHud = null; }

  reset(): void {
    this.exit(); this.pos.set(0, 0, 0); this.fwd.set(1, 0, 0); this.up.set(0, 0, -1);
    this.offset.set(0, 0, 0); this.smoothedAttitude.set(1, 0, 0, 0);
  }

  /**
   * dtReal smooths the view; world.time controls the ending hold. Alpha matches the projectile renderer's
   * prev/current interpolation. False tells App to return to its regular aircraft rig.
   */
  update(dtReal: number, world: CameraWorld, owner: AircraftEntity | null, alpha = 1): boolean {
    const session = this.session;
    if (!session) return false;
    if (session.world !== world || session.owner !== owner || !owner || !world.aircraft.includes(owner)
      || !Number.isFinite(world.time) || world.time < session.lastWorldTime) { this.reset(); return false; }
    session.lastWorldTime = world.time;
    if (session.endingAt !== null) {
      if (world.time - session.endingAt >= Math.max(0, this.endHold_s)) { this.exit(); return false; }
      return true;
    }
    const missiles = this.available(world, owner), missile = session.missile;
    if (!missiles.includes(missile)) {
      // Stay at the last rendered pose. No automatic jump to a different projectile or a hidden impact target.
      session.endingAt = world.time;
      if (this.currentHud) this.currentHud = { ...this.currentHud, ending: true, targetRange_m: null };
      if (this.endHold_s <= 0) { this.exit(); return false; }
      return true;
    }
    this.follow(missile, dtReal, alpha, false);
    this.readHud(missile, missiles);
    return true;
  }

  /** Same NED-to-three camera convention as CameraRig, without changing the aircraft rig's view mode. */
  applyTo(camera: THREE.PerspectiveCamera): void {
    nedToThree(this.fwd.x, this.fwd.y, this.fwd.z, this.threeFwd).normalize();
    nedToThree(this.up.x, this.up.y, this.up.z, this.threeUp);
    this.threeRight.crossVectors(this.threeFwd, this.threeUp).normalize();
    this.threeUp.crossVectors(this.threeRight, this.threeFwd).normalize();
    this.matrix.makeBasis(this.threeRight, this.threeUp, this.threeBack.copy(this.threeFwd).negate());
    camera.quaternion.setFromRotationMatrix(this.matrix);
    camera.position.set(0, 0, 0); camera.updateMatrixWorld(true);
  }

  private available(world: CameraWorld, owner: AircraftEntity | null): Missile[] {
    if (!owner || !world.aircraft.includes(owner)) return [];
    return world.missiles.filter((m) => m.owner === owner && !m.dead && finiteVector(m.pos)).sort((a, b) => b.id - a.id);
  }

  private select(world: CameraWorld, owner: AircraftEntity, missile: Missile, missiles: Missile[]): void {
    this.session = { world, owner, missile, lastWorldTime: world.time, endingAt: null };
    this.follow(missile, 0, 1, true); this.readHud(missile, missiles);
  }

  private follow(missile: Missile, dt: number, alpha: number, snap: boolean): void {
    const t = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1;
    if (finiteVector(missile.prevPos)) Vec3.lerp(missile.prevPos, missile.pos, t, this.focus);
    else this.focus.copy(missile.pos);
    if (finiteAttitude(missile.quat) && finiteAttitude(missile.prevQuat)) Quat.slerp(missile.prevQuat, missile.quat, t, this.attitude);
    else if (finiteAttitude(missile.quat)) this.attitude.copy(missile.quat).normalize();
    else {
      const forward = finiteVector(missile.vel) && missile.vel.lengthSq() > 1e-8 ? this.bodyFwd.copy(missile.vel).normalize() : this.bodyFwd.set(1, 0, 0);
      Quat.fromTo(this.wantedFwd.set(1, 0, 0), forward, this.attitude);
    }
    const seconds = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
    const orientationBlend = 1 - Math.exp(-seconds / 0.09), offsetBlend = 1 - Math.exp(-seconds / 0.07);
    if (snap) this.smoothedAttitude.copy(this.attitude);
    else Quat.slerp(this.smoothedAttitude, this.attitude, orientationBlend, this.smoothedAttitude);
    this.smoothedAttitude.rotate(this.bodyFwd.set(1, 0, 0), this.bodyFwd).normalize();
    this.smoothedAttitude.rotate(this.bodyUp.set(0, 0, -1), this.bodyUp).normalize();
    const length = Number.isFinite(missile.data.length_m) ? missile.data.length_m : 4;
    const distance = clamp(length * 2.6 + 3, 9, 20);
    this.wantedOffset.copy(this.bodyFwd).scale(-distance).addScaled(this.bodyUp, distance * 0.22);
    if (snap) this.offset.copy(this.wantedOffset);
    else Vec3.lerp(this.offset, this.wantedOffset, offsetBlend, this.offset);
    // Smooth the relative boom, not absolute world position: a fast projectile cannot leave the camera behind.
    this.pos.copy(this.focus).add(this.offset);
    this.wantedFwd.copy(this.bodyFwd).scale(distance * 0.75).sub(this.offset).normalize();
    if (snap) this.fwd.copy(this.wantedFwd);
    else {
      Vec3.lerp(this.fwd, this.wantedFwd, orientationBlend, this.fwd);
      if (this.fwd.lengthSq() < 1e-8) this.fwd.copy(this.wantedFwd);
      this.fwd.normalize();
    }
    orthogonalUp(this.fwd, this.bodyUp, this.up);
  }

  private readHud(missile: Missile, missiles: Missile[]): void {
    const playerStatus = missile.playerStatus();
    const speed = finiteVector(missile.vel) ? missile.vel.length() : 0;
    const soundSpeed = isa(-this.focus.z, this.atmosphere).a;
    let targetRange: number | null = null;
    const currentReport = missile.hasObservation && missile.guidance !== 'lost'
      && (playerStatus.tracking === 'track' || missile.guidance === 'midcourse' || (playerStatus.estimated && missile.guidance === 'active'));
    if (playerStatus.positionKnown && currentReport && missile.decoy === null && finiteVector(missile.targetPos)) {
      targetRange = Vec3.sub(missile.targetPos, missile.pos, this.wantedFwd).length();
    }
    this.currentHud = {
      missileId: missile.id, weapon: missile.data.name, age_s: Math.max(0, Number.isFinite(missile.age) ? missile.age : 0), speed_ms: speed,
      mach: Number.isFinite(soundSpeed) && soundSpeed > 0 ? speed / soundSpeed : 0,
      phase: playerStatus.positionKnown ? missile.flightPhase.toUpperCase() : 'IN FLIGHT', status: playerStatus.status,
      targetRange_m: targetRange, rangeEstimated: targetRange !== null, index: missiles.indexOf(missile) + 1, count: missiles.length, ending: false,
    };
  }
}

function finiteVector(v: Vec3): boolean { return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z); }
function finiteAttitude(q: Quat): boolean { const norm = q.norm(); return Number.isFinite(norm) && norm > 1e-8; }
function orthogonalUp(forward: Vec3, hint: Vec3, out: Vec3): void {
  out.copy(hint).addScaled(forward, -hint.dot(forward));
  if (out.lengthSq() < 1e-8 || !finiteVector(out)) {
    // Use the least parallel world axis, including straight-up/down flight and invalid attitude fallbacks.
    const x = Math.abs(forward.x), y = Math.abs(forward.y), z = Math.abs(forward.z);
    out.set(x <= y && x <= z ? 1 : 0, y < x && y <= z ? 1 : 0, z < x && z < y ? 1 : 0);
    out.addScaled(forward, -out.dot(forward));
  }
  out.normalize();
}
