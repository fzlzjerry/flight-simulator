/**
 * Basic fighter manoeuvres for the AI inside ~3 km, decided on the observed geometry each step:
 *  - angles: ATA (own velocity to the line of sight), the target's ATA on us (is it pointing at us), aspect (are we
 *    behind it), range, closure and the target's turn rate (from its observed velocity);
 *  - defensive (it is behind us and pointing at us): a maximum-rate BREAK turn toward it, so it overshoots or has to
 *    pull lead it cannot; once it comes forward of our 3–9 line close aboard (an overshoot), a REVERSAL into it —
 *    repeated as it crosses again, that is the flat scissors, flown slow (throttle back, speedbrake) to drop behind
 *    its wing line;
 *  - offensive (we are behind it): pursuit — lead to shoot, lag to keep from overshooting; closing too fast inside
 *    1.2 km, a HIGH YO-YO (pull up out of its turn plane, trading speed for height and angle, then back down onto it);
 *    falling behind it in a hard turn at range, a LOW YO-YO (nose down inside its turn to cut across the circle and
 *    gain speed, then up onto it);
 *  - neutral, meeting head-on with lateral room: a LEAD TURN toward its tail before the pass, to take angles at the
 *    merge; after the pass with more speed than it, a two-circle fight (turn for its tail).
 * Skill gates the refinements: a rookie only breaks and pursues.
 */
import { Vec3 } from '../sim/math/vec3';
import { DEG, clamp } from '../sim/units';

export type BfmPhase =
  | 'none'
  | 'pursuit'
  | 'lag'
  | 'high-yoyo'
  | 'low-yoyo'
  | 'break'
  | 'scissors'
  | 'rolling-scissors'
  | 'lead-turn'
  | 'one-circle'
  | 'two-circle'
  | 'immelmann'
  | 'split-s'
  | 'tvc-snap';
export interface BfmInput {
  time: number;
  position: Vec3; velocity: Vec3;
  /** the observed target */
  target: { id: number; position: Vec3; velocity: Vec3 };
  /** 0 rookie … 2 ace */
  skill: number;
  /** Aircraft has thrust-vectoring pitch/yaw nozzles (F-22, Su-57, Su-27SM3) enabling low-speed post-stall snapshots. */
  hasTvc?: boolean;
  /** Aircraft carries usable cannon ammunition (false for gunless F-35B / J-20A). */
  hasGun?: boolean;
  /** Current thrust-to-weight ratio (high T/W favours vertical & sustained two-circle fights). */
  twr?: number;
  /** Height above terrain (m) for safe vertical Split-S clearance. */
  agl?: number;
}
export interface BfmAction {
  phase: BfmPhase;
  aim: Vec3;
  speed: number;
  throttle: 'idle' | 'max' | null;
  speedbrake: boolean;
  /** True during a brief low-speed TVC post-stall nose-pointing snapshot. */
  alphaLimiterOff?: boolean;
  reason: string;
}

export class Bfm {
  phase: BfmPhase = 'none';
  private targetId = -1;
  private lastVelocity: Vec3 | null = null;
  private lastTime = 0;
  private turnRate = 0;
  private until = 0;
  private readonly los = new Vec3();
  private readonly action: BfmAction = { phase: 'none', aim: new Vec3(1, 0, 0), speed: 200, throttle: null, speedbrake: false, reason: '' };

  reset(): void { this.phase = 'none'; this.targetId = -1; this.lastVelocity = null; this.turnRate = 0; this.until = 0; }

  /** the manoeuvre, or null outside BFM range (the caller's intercept logic flies then) */
  update(input: BfmInput): BfmAction | null {
    const { position: p, velocity: v, target: t, time } = input;
    if (t.id !== this.targetId) { this.reset(); this.targetId = t.id; }
    // the target's turn rate from its observed velocity (smoothed)
    if (this.lastVelocity && time > this.lastTime) {
      const a = this.lastVelocity.clone().normalize(), b = t.velocity.clone().normalize();
      const rate = Math.acos(clamp(a.dot(b), -1, 1)) / (time - this.lastTime);
      this.turnRate += (rate - this.turnRate) * Math.min(1, (time - this.lastTime) / 0.5);
    }
    this.lastVelocity = t.velocity.clone(); this.lastTime = time;
    const los = this.los.copy(t.position).sub(p), range = los.length();
    if (range > 3000) { this.phase = 'none'; return null; }
    const dir = los.clone().scale(1 / Math.max(range, 1));
    const speed = Math.max(v.length(), 1), tSpeed = Math.max(t.velocity.length(), 1);
    const fwd = v.clone().scale(1 / speed), tFwd = t.velocity.clone().scale(1 / tSpeed);
    const ata = Math.acos(clamp(fwd.dot(dir), -1, 1));
    // its nose on us, and the aspect: 0 = we sit on its tail
    const tAta = Math.acos(clamp(tFwd.dot(dir.clone().scale(-1)), -1, 1));
    const aspect = Math.acos(clamp(tFwd.dot(dir), -1, 1));
    const closure = Vec3.sub(v, t.velocity).dot(dir);
    // which side of our flight path it is on (right +), in the horizontal
    const side = Math.sign(fwd.x * dir.y - fwd.y * dir.x) || 1;
    const act = this.action;
    act.throttle = null; act.speedbrake = false; act.alphaLimiterOff = false;
    const set = (phase: BfmPhase, aim: Vec3, wanted: number, reason: string): BfmAction => {
      this.phase = act.phase = phase; act.aim.copy(aim).normalize(); act.speed = wanted; act.reason = reason; return act;
    };
    const behindUs = ata > 100 * DEG && tAta < 50 * DEG;
    const wasDefensive = (this.phase === 'break' || this.phase === 'scissors' || this.phase === 'rolling-scissors') && time < this.until;
    // ---- defensive ----
    if (behindUs) {
      this.until = time + 3;
      // High-altitude slow defensive jet executes a Split-S to recover corner energy (ace skill, safe AGL)
      if (input.skill >= 2 && (input.agl ?? 0) > 2500 && speed < 185 && range > 1200) {
        const aim = fwd.clone().scale(-0.45).add(new Vec3(-fwd.y * side * 0.4, fwd.x * side * 0.4, 0.78));
        act.throttle = 'max';
        return set('split-s', aim, 270, 'SPLIT-S · DIVING TO RECOVER CORNER ENERGY');
      }
      // the break: the lift vector on it — a horizontal turn toward its side, a little nose low to hold speed
      const turn = new Vec3(-fwd.y * side, fwd.x * side, 0).normalize();
      const aim = fwd.clone().scale(0.25).add(turn).addScaled(dir, 0.35);
      aim.z += speed < 200 ? 0.15 : 0.05;
      act.throttle = 'max';
      return set('break', aim, 300, 'BREAK · ATTACKER ON THE SIX');
    }
    // Overshoot reversal: rolling scissors when vertical separation exists (ace), else flat scissors
    if (wasDefensive && range < 1500 && aspect > 60 * DEG && input.skill >= 1) {
      this.until = time + 3;
      act.throttle = 'idle'; act.speedbrake = speed > tSpeed - 10;
      const vertSep = Math.abs(t.position.z - p.z);
      if (input.skill >= 2 && vertSep > 180) {
        const aim = dir.clone().addScaled(tFwd, -0.5);
        aim.z -= Math.sin(time * 2.1) * 0.55;
        return set('rolling-scissors', aim, Math.max(145, tSpeed - 25), 'ROLLING SCISSORS · 3D BARREL REVERSAL');
      }
      const aim = dir.clone().addScaled(tFwd, -0.6);
      return set('scissors', aim, Math.max(140, tSpeed - 30), 'SCISSORS · REVERSING INTO THE OVERSHOOT');
    }
    // ---- low-speed TVC post-stall nose-pointing snapshot (F-22 / Su-57 / Su-27SM3) ----
    if (input.hasTvc && input.skill >= 1 && speed < 195 && speed > 85 && range < 1100 && ata > 22 * DEG && ata < 78 * DEG && aspect < 155 * DEG && (input.agl ?? 3000) > 700) {
      act.throttle = 'max';
      act.alphaLimiterOff = true;
      return set('tvc-snap', dir, 175, 'TVC SNAP · POST-STALL NOSE POINTING');
    }
    // ---- offensive ----
    if (ata < 70 * DEG && aspect < 70 * DEG) {
      // high yo-yo: overtaking fast inside 1.2 km with the target turning — up out of its plane, then back down
      if ((this.phase === 'high-yoyo' && time < this.until || closure > 70 && range < 1200 && this.turnRate > 4 * DEG && ata > 15 * DEG) && input.skill >= 1) {
        if (this.phase !== 'high-yoyo') this.until = time + clamp(range / Math.max(closure, 1), 2, 5);
        const aim = dir.clone(); aim.z -= 0.75; // ~35° above the line of sight
        act.throttle = 'idle';
        return set('high-yoyo', aim, Math.max(tSpeed, 180), 'HIGH YO-YO · KILLING THE OVERTAKE');
      }
      // low yo-yo: behind it and not closing while it turns hard: nose low inside its turn to cut across
      if ((this.phase === 'low-yoyo' && time < this.until || range > 1300 && closure < 20 && this.turnRate > 6 * DEG) && input.skill >= 1) {
        if (this.phase !== 'low-yoyo') this.until = time + 4;
        const lead = clamp(range / Math.max(speed, 1), 0.5, 3);
        const aim = Vec3.sub(Vec3.add(t.position, Vec3.scale(t.velocity, lead)), p).normalize(); aim.z += 0.4;
        act.throttle = 'max';
        return set('low-yoyo', aim, Math.max(speed, tSpeed + 40), 'LOW YO-YO · CUTTING ACROSS ITS TURN');
      }
      // pursuit: gunless aircraft (F-35B without gun pod, J-20A) hold standoff lag for missile separation instead of closing to gun range
      const gunlessStandoff = input.hasGun === false && range < 1100;
      const overtaking = gunlessStandoff || (range < 900 && closure > 40);
      const lead = overtaking ? -0.6 : clamp(range / Math.max(speed, 1), 0.3, 1.5);
      const aim = Vec3.sub(Vec3.add(t.position, Vec3.scale(t.velocity, lead)), p);
      return set(overtaking ? 'lag' : 'pursuit', aim, Math.max(150, tSpeed + clamp(0.03 * (range - 500), -40, 60)), gunlessStandoff ? 'STANDOFF LAG · NO CANNON' : overtaking ? 'LAG PURSUIT · HOLDING POSITION' : 'LEAD PURSUIT');
    }
    // ---- vertical Immelmann: high-TWR ace converting excess merge speed into altitude & nose-back ----
    if (input.skill >= 2 && (input.twr ?? 0) >= 1.05 && speed > 280 && ata > 85 * DEG && range > 1100 && range < 2600 && (this.phase === 'immelmann' ? time < this.until : true)) {
      if (this.phase !== 'immelmann') this.until = time + 3.5;
      const aim = dir.clone().scale(0.45).add(new Vec3(0, 0, -0.88));
      act.throttle = 'max';
      return set('immelmann', aim, 230, 'IMMELMANN · VERTICAL ENERGY REVERSAL');
    }
    // ---- neutral: nose to nose before the pass — turn early toward its tail ----
    if (aspect > 120 * DEG && ata < 50 * DEG && range < 2500 && closure > 100 && input.skill >= 1) {
      // the miss distance at the closest approach on the present tracks: the room for a lead turn
      const w = Vec3.sub(t.velocity, v), tca = Math.max(0, -los.dot(w) / Math.max(w.lengthSq(), 1));
      const miss = los.clone().addScaled(w, tca).length();
      if (miss > 250 || this.phase === 'lead-turn') {
        // turn early toward where it will pass, to come round behind it as it goes by
        const lead = clamp((range / (speed + tSpeed)) * 1.6, 1, 6);
        const aim = Vec3.sub(Vec3.add(t.position, Vec3.scale(t.velocity, lead)), p);
        return set('lead-turn', aim, Math.max(speed, 240), 'LEAD TURN · TAKING ANGLES AT THE MERGE');
      }
    }
    // after the pass: TVC/slow-radius jets fight nose-to-nose one-circle; fast high-rate jets fight two-circle
    if (ata > 90 * DEG && input.skill >= 1) {
      if (input.hasTvc && speed < tSpeed + 20) {
        const aim = dir.clone().addScaled(tFwd, 0.35);
        act.throttle = 'max';
        return set('one-circle', aim, Math.max(165, speed - 15), 'ONE-CIRCLE · MINIMUM RADIUS TURN');
      }
      if (speed > tSpeed + 25) {
        const aim = Vec3.sub(Vec3.sub(t.position, Vec3.scale(t.velocity, 1.5)), p);
        act.throttle = 'max';
        return set('two-circle', aim, speed, 'TWO-CIRCLE · TURNING FOR ITS TAIL');
      }
    }
    this.phase = 'none';
    return null;
  }
}
