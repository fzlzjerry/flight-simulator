/**
 * Mouse-Aim instructor (War Thunder style). Converts a world-space aim direction into stick/pedal
 * commands for the aircraft's own FCS. It never touches the aircraft state.
 *
 *  1. target into body axes: angle off the nose θe, lift-plane roll error φ_lp = atan2(y, −z)
 *  2. large errors: roll the target into the lift plane, pull proportionally to the part already in it;
 *     a target mostly below the nose and within ~35° (push cone) is flown to on the flight path with negative g
 *     instead of rolling inverted and pulling
 *     small errors (θe ≲ 3–10°, smoothly blended): stop chasing the lift plane (no roll hunting), hold
 *     wings level and correct with pitch (push allowed) + pedal. The lift-plane roll fades out as θe → 0
 *     (the plane of a vanishing offset is meaningless), and the regime starts from the current error
 *  3. square-root approach laws (sized by the achievable roll/pitch acceleration) → no overshoot
 *  4. predicted α and Nz kept inside the aircraft's limits (FCS limiters are the backstop)
 *  5. outputs mapped through the FCS's inverse stick maps, then rate-limited/low-passed
 * Bandwidth: ~1 rad/s, well below the FCS outer (~2–3 rad/s) and inner (4–8 rad/s) loops.
 */
import { Vec3 } from '../sim/math/vec3';
import { Quat } from '../sim/math/quat';
import type { Aircraft } from '../sim/Aircraft';
import { DEG, G0, clamp, smoothstep, wrapPi } from '../sim/units';

/**
 * Angle of attack the jet would fly at 1 g on its current path: lift ∝ α at high load (the local lift slope there is
 * flat and would put it far below zero), the local lift slope near 1 g.
 */
export function alphaOneG(o: { alpha: number; nz: number; gRatio: number; gamma: number }, nzPerAlpha: number): number {
  const n1 = o.gRatio * Math.cos(o.gamma);
  const a = o.nz > 1.5 ? (o.alpha * n1) / o.nz : o.alpha - (o.nz - n1) / Math.max(nzPerAlpha, 0.5);
  return clamp(a, -5 * DEG, 25 * DEG);
}

export interface InstructorOutput {
  pitch: number;
  roll: number;
  yaw: number;
}

export interface InstructorDebug {
  eElev: number;
  eHdg: number;
  bankDes: number;
  nzSmall: number;
  nzLarge: number;
  thetaErr: number;
  rollErr: number;
  phiLift: number;
  weight: number;
  pDes: number;
  qDes: number;
  nzDes: number;
  betaDes: number;
}

export class Instructor {
  constructor(public reference: 'nose' | 'track' = 'nose') {}
  /** gains (live-tunable) */
  readonly gains = {
    kRoll: 2.2, // rad/s per rad of roll error
    kPitch: 1.3, // rad/s per rad of pitch/elevation error
    kHdg: 0.6, // rad/s of heading rate per rad of heading error (small regime), at 130 m/s and below
    kHdgFast: 1.0, // the same from 230 m/s up
    kYaw: 0.9, // rad of β per rad of lateral error
    leadRoll: 0.22, // s, roll-rate lead (compensates the FCS roll mode lag)
    leadPitch: 0.55, // s, path-rate lead (compensates the Nz response lag)
    offsetTau: 1.2, // s, low-pass of the nose-to-flight-path offset (small regime)
    oneGTau: 0.3, // s, low-pass of the 1-g α estimate
    blendTauIn: 0.35, // s, regime weight filter toward the fine (small-error) regime
    blendTauOut: 0.9, // s, … back toward the lift-plane regime
    blend0: 4 * DEG, // below: small-error regime
    blend1: 15 * DEG, // above: lift-plane regime
    pushEnter: 35 * DEG, // push cone: targets below the nose closer than this are pushed to (left beyond pushExit)
    pushExit: 45 * DEG,
    nzPush: -1.5, // load factor floor of a push (g)
    alphaPush: -2 * DEG, // … and the α a push goes no lower than (at altitude it binds long before nzPush)
    alphaMargin: 1.5 * DEG,
    nzMargin: 0.15,
    betaMax: 4 * DEG,
    outTau: 0.1, // s, output low-pass
  };
  readonly debug: InstructorDebug = { eElev: 0, eHdg: 0, bankDes: 0, nzSmall: 1, nzLarge: 1, thetaErr: 0, rollErr: 0, phiLift: 0, weight: 0, pDes: 0, qDes: 0, nzDes: 1, betaDes: 0 };
  private out: InstructorOutput = { pitch: 0, roll: 0, yaw: 0 };
  private liftSign = 1;
  private turnSign = 1;
  /** target in the push cone (mostly below the nose, not far off): fly to it on the flight path, pushing */
  private push = false;
  private wFromTarget = true;
  private alphaF = 0;
  private w = 1;
  private alpha1g = 0;
  private betaF = 0;
  private initialized = false;
  /**
   * the aim is being moved with the jet (the mixer carries it with the nose while keys are held, or lets it ride with
   * the settling point): its motion is the jet's own, and feeding it forward would chase the nose with itself
   */
  aimFollowsJet = false;
  /** a loop is being flown: the aim's frame went over the top (the mouse, or the keys, took it through the vertical) and
   * the jet has not come back upright yet (set by the Mouse-Aim mixer) */
  aimOverTop = false;
  /** the aim's own heading / elevation rates (filtered), fed forward in the fine regime */
  private prevAimHdg = NaN;
  private prevAimPitch = 0;
  private aimHdgRate = 0;
  private aimPitchRate = 0;
  private readonly q = new Quat();
  private readonly db = new Vec3();
  private readonly vW = new Vec3();
  private readonly tP = new Vec3();
  private readonly gP = new Vec3();
  private readonly aD = new Vec3();
  private readonly st = { pos: new Vec3(), vel: new Vec3(), quat: new Quat(), omega: new Vec3() };

  /** Continue one stick axis from a given value (the pilot's keys held it until now). */
  seed(axis: keyof InstructorOutput, value: number): void {
    this.out[axis] = value;
  }

  /** Restart (spawn, mode change); `stick` = the stick it takes over from (default centred). */
  reset(stick?: InstructorOutput): void {
    this.out = stick ? { ...stick } : { pitch: 0, roll: 0, yaw: 0 };
    this.initialized = false;
    this.wFromTarget = true;
    this.push = false;
    this.prevAimHdg = NaN;
    this.aimHdgRate = this.aimPitchRate = 0;
  }

  update(aimNED: Vec3, ac: Aircraft, dt: number, limiterOn = true, mouseDamping = 0): InstructorOutput {
    const g = this.gains;
    const o = ac.obs;
    const fcs = ac.fcs;
    const L = fcs.data.limits;
    ac.readState(this.st);
    const nzPerA = Math.max(ac.nzPerAlpha(), 0.5);
    const a1g = alphaOneG(o, nzPerA);
    if (!this.initialized) {
      this.alphaF = o.alpha;
      this.betaF = o.beta;
      // the 1-g α estimate, not the current α (a restart in the middle of a hard pull would aim the path low)
      this.alpha1g = a1g;
      this.w = 1;
      this.initialized = true;
    }
    this.q.copy(this.st.quat);
    const d = this.q.rotateInverse(aimNED, this.db).normalize();

    // 1-g angle of attack estimate (linearized lift), filtered
    this.alpha1g += (a1g - this.alpha1g) * (1 - Math.exp(-dt / g.oneGTau));
    // virtual pointer = velocity vector offset by the LOW-PASSED α/β → equals the nose in steady state but
    // does not jump when α changes quickly (prevents a fast nose↔α loop)
    // the α the instructor plans to: the FCS's ACTIVE limit (data, g-dependent, authority ceilings) capped by the
    // aircraft's Mouse-Aim α (post-stall manoeuvring is left to Full Real or the held pitch keys)
    const maCap = L.mouseAimAlphaMax_deg !== undefined ? L.mouseAimAlphaMax_deg * DEG : Infinity;
    const aActive = Math.min(limiterOn ? fcs.status.alphaLimit : fcs.alphaLimit(o.mach, true), maCap);
    const kOffA = 1 - Math.exp(-dt / g.offsetTau);
    this.alphaF += (o.alpha - this.alphaF) * kOffA;
    // past the planning limit (a post-stall manoeuvre the keys flew, a Cobra) the pointer is the nose itself: the
    // filter would trail α's fast recovery by tens of degrees and put the target far "below" the pointer
    if (o.alpha > aActive) this.alphaF = o.alpha;
    // in a push the pointer is where the nose settles (the path plus the 1-g α, as the fine regime flies it): the
    // unloaded α swings 10–15° at altitude, and the filter trailing it put the pointer on the aim while the path had
    // still to bend — the push let go, the nose came back up below an aim 9° "above" the trailing pointer, and the
    // lift-plane regime rolled the jet ±30° to chase it
    else if (this.push) this.alphaF = this.alpha1g;
    this.betaF += (o.beta - this.betaF) * kOffA;
    const da = o.alpha - this.alphaF,
      dbb = o.beta - this.betaF;
    const px = Math.cos(da) * Math.cos(dbb),
      py = Math.sin(dbb),
      pz = Math.sin(da) * Math.cos(dbb);
    // "up" (lift side) axis perpendicular to the pointer in the body x-z plane (the pointer sits da below the nose)
    const ux = Math.sin(da),
      uz = -Math.cos(da);
    const thetaE = Math.acos(clamp(d.x * px + d.y * py + d.z * pz, -1, 1));
    // target elevation above the pointer in its lift plane (negative = below)
    const ePitchBody = Math.atan2(d.x * ux + d.z * uz, d.x * px + d.y * py + d.z * pz);
    // lift-plane roll error (target relative to the pointer), with hysteresis near ±180° (target "below")
    let phiLift = Math.atan2(d.y, d.x * ux + d.z * uz);
    if (Math.abs(phiLift) > 170 * DEG && Math.sign(phiLift) !== this.liftSign) phiLift = this.liftSign * Math.abs(phiLift);
    else this.liftSign = phiLift >= 0 ? 1 : -1;

    // Small-error regime works on the FLIGHT PATH: the velocity vector is steered toward the aim rotated
    // down by the (filtered) 1-g angle of attack, so the nose ends on the aim when wings are level.
    // The velocity vector does not move when the FCS rolls about it (the nose does, by up to α·Δφ),
    // which removes the roll↔heading feedback that otherwise limit-cycles at low dynamic pressure.
    const aimPitch = Math.asin(clamp(-aimNED.z, -1, 1));
    const aimHdg = Math.atan2(aimNED.y, aimNED.x);
    let pathHdg = o.track, pathGamma = o.gamma;
    if (this.reference === 'nose' && ac.world.wind && !ac.world.wind.calm && !o.onGround) {
      const air = this.q.rotate(ac.airVelocity(this.st, this.vW), this.vW);
      pathHdg = Math.atan2(air.y, air.x);
      pathGamma = Math.atan2(-air.z, Math.hypot(air.x, air.y));
    }
    const eElev = wrapPi(aimPitch - this.alpha1g - pathGamma);
    const eHdg = wrapPi(aimHdg - pathHdg) * Math.cos(aimPitch);
    const pathErr = Math.hypot(eElev, eHdg);
    // near-vertical geometry makes headings meaningless → stay in the lift-plane regime
    const vertical = Math.max(Math.abs(o.gamma), Math.abs(aimPitch)) > 70 * DEG;
    // regime weight is a filtered state (enters the fine regime faster than it leaves it), so fast
    // α/attitude transients near the transition cannot flip the roll command back and forth
    // on the ground: flight-path director only (no lift-plane rolling)
    // a target mostly below the nose and not far off is pushed to on the flight path (fine regime) rather than
    // reached by rolling inverted and pulling (hysteresis on both edges); entered only from the fine regime, so a
    // lift-plane manoeuvre in progress is not interrupted when the nose passes the target
    const below = Math.abs(phiLift);
    if (this.push) this.push = thetaE < g.pushExit && below > 130 * DEG;
    else this.push = (this.wFromTarget || this.w < 0.5) && thetaE > g.blend0 && thetaE < g.pushEnter && below > 150 * DEG;
    // a target behind the pull and not far off: the nose has swung past it. At low speed the flight path lags the
    // nose by the excess α and is still turning toward the target — the fine regime (which flies the path) finishes
    // the turn, and the path error no longer holds the lift-plane regime (which would keep the banked pull going,
    // carry the nose further past and then roll the lift plane round toward a target a few degrees away)
    const behind = Math.cos(phiLift) < 0 && thetaE < g.pushEnter;
    const wTarget = o.onGround ? 0 : vertical ? 1 : this.push ? 0 : smoothstep(g.blend0, g.blend1, behind ? thetaE : Math.max(thetaE, pathErr));
    const tauW = wTarget < this.w ? g.blendTauIn : g.blendTauOut;
    // a (re)started instructor begins in the regime of the current error; the push cone takes over at once
    if (this.wFromTarget || (this.push && !vertical)) this.w = wTarget;
    else this.w += (wTarget - this.w) * (1 - Math.exp(-dt / tauW));
    this.wFromTarget = false;
    const w = this.w;

    const V = Math.max(o.V, 40);
    const pMax = Math.max(fcs.pMax(o), 10 * DEG);
    // achievable roll acceleration: the roll-mode limit p_max/0.35 or the controls' authority, whichever is lower
    const rollAcc = Math.min(pMax / 0.35, 0.7 * fcs.rollAccel);
    // roll lead ≈ the FCS roll-mode time constant (1/kp) — slower-rolling airframes need more anticipation
    const leadRoll = Math.max(g.leadRoll, 0.9 / fcs.gains.kp);
    const sqrtLaw = (e: number, k: number, acc: number) => Math.sign(e) * Math.min(k * Math.abs(e), Math.sqrt(2 * acc * Math.abs(e)));
    // the limit the FCS enforces now (gear down, battle damage), not the clean airframe's: planning a bank for 5.7 g
    // that the FCS holds to 4 g left the jet sinking through a gear-down turn
    const nzMax = fcs.nzMaxNow(o) - g.nzMargin;
    const nzMin = Math.max(L.nzMin + g.nzMargin, -2);
    // load factor actually available now (lift-limited at low q̄, G-limited at high q̄)
    const aLimNow = aActive - g.alphaMargin;
    const nzAvail = clamp(o.nz + (aLimNow - o.alpha) * nzPerA, 1.05, nzMax);
    const qAcc = Math.max((G0 * (nzAvail - 1)) / V / 0.6, 0.05);
    const n0 = fcs.pathHoldNz(o);
    // an aim straight behind the pointer (thetaE → 180°) lies in every lift plane: its roll angle is noise, and far
    // behind in a steep turn (a loop, the aim swept well ahead over the top) the plane to it swings with every degree of
    // attitude — the jet pulls on in the plane it is in, and rolls once the nose has come round within ~135°
    // — measured from the nose and from the flight path as well as the pointer: after a tail slide α swings by 100°
    // in a second, the filtered pointer trails it, and the aim straight up looked 40° nearer than it was
    const cosB = Math.cos(o.beta);
    const offNose = Math.acos(clamp(d.x, -1, 1));
    const offPath = Math.acos(clamp(d.x * Math.cos(o.alpha) * cosB + d.y * Math.sin(o.beta) + d.z * Math.sin(o.alpha) * cosB, -1, 1));
    const antipodal = smoothstep(135 * DEG, 165 * DEG, Math.max(thetaE, offNose, offPath));
    const phiTurn = this.turnPlane(aimNED, nzAvail, ux, uz, phiLift, eHdg, eElev, Math.max(Math.abs(o.gamma), Math.abs(aimPitch)), antipodal);

    // ---- large-error regime: roll the target into the lift plane, pull for the part already in it ----
    const pStab = o.p * Math.cos(o.alpha) + o.r * Math.sin(o.alpha); // FCS rolls about the velocity vector
    // the lift plane of a vanishing offset is meaningless: its roll fades out below a few degrees. A target behind
    // the pull and not far off is reached by easing the pull (below the bank's level-turn g if need be), never by
    // rolling the lift plane round toward it.
    const rollGate = behind ? smoothstep(g.blend1, g.pushEnter, thetaE) : smoothstep(1 * DEG, 5 * DEG, thetaE);
    const eRollLarge = ((behind ? phiLift : phiTurn) - leadRoll * pStab) * rollGate;
    const pullLift = behind ? thetaE * Math.cos(phiLift) : Math.max(thetaE * Math.cos(phiTurn), 0);
    const qPath = o.q * Math.cos(o.alpha); // body pitch rate ≈ path rotation in the lift plane
    const qDesL = sqrtLaw(pullLift - g.leadPitch * qPath, g.kPitch, qAcc);
    const nzLarge = n0 + ((behind ? qDesL : Math.max(qDesL, 0)) * V) / G0;

    // ---- small-error regime: coordinated flight director on the FLIGHT PATH (heading/elevation of the
    // velocity vector, plus the slowly-filtered nose-to-path offset so the nose ends on the aim). Using the
    // path instead of the nose avoids a fast nose↔α feedback loop against the FCS's Nz dynamics.
    const cphi = Math.cos(o.roll),
      sphi = Math.sin(o.roll);
    const cg = Math.max(Math.cos(o.gamma), 0.2);
    const pathElevRate = (G0 / V) * (o.nz * cphi - o.gRatio * Math.cos(o.gamma));
    const pathHdgRate = ((G0 / V) * o.nz * sphi) / cg;
    const eElevP = eElev;
    const eHdgP = eHdg;
    // the aim's own motion (the mouse sweeping it across a target) is fed forward, filtered over 0.15 s: without it the
    // nose trailed an aim moving at 5°/s by ~8°
    if (Number.isNaN(this.prevAimHdg) || this.aimFollowsJet) { this.prevAimHdg = aimHdg; this.prevAimPitch = aimPitch; }
    if (this.aimFollowsJet) this.aimHdgRate = this.aimPitchRate = 0;
    const kf = 1 - Math.exp(-dt / 0.15);
    this.aimHdgRate += (clamp(wrapPi(aimHdg - this.prevAimHdg) / dt, -1, 1) - this.aimHdgRate) * kf;
    this.aimPitchRate += (clamp((aimPitch - this.prevAimPitch) / dt, -1, 1) - this.aimPitchRate) * kf;
    this.prevAimHdg = aimHdg; this.prevAimPitch = aimPitch;
    const fine = mouseDamping * (1 - smoothstep(g.blend0, g.blend1, pathErr));
    const fineRoll = fine * (1 - smoothstep(4 * DEG, 9 * DEG, Math.abs(this.aimHdgRate)));
    const ffW = (1 - w) * (1 - fineRoll * (1 - 0.72 * smoothstep(0.15 * DEG, 1.2 * DEG, Math.abs(eHdg))));
    // heading gain rises with speed (at low speed the higher gain overshot 30° turns by 9–11° instead of 5–7°)
    const fast = smoothstep(130, 230, V);
    const KH = g.kHdg + (g.kHdgFast - g.kHdg) * fast;
    const hdgDes = sqrtLaw(eHdgP - g.leadPitch * pathHdgRate * Math.cos(aimPitch), KH, qAcc) + ffW * this.aimHdgRate * Math.cos(aimPitch);
    // never ask for more bank than the available load factor can hold level (n = 1/cos φ). Small heading errors get a
    // small bank (rolling moves the nose by α·Δφ: a big bank for a small error limit-cycled at low q̄) — but at least
    // the bank whose level turn gives the k·e heading rate when the error is mostly in heading, else at speed the cap
    // (6° + 5·e: 31° for 5°, a 1°/s turn at M0.9) took 5 s to close a 5° step
    const bankAvail = Math.acos(clamp(1 / (0.85 * nzAvail), 0, 1));
    // (the aim's own turn rate always gets its bank on top)
    const eH = Math.abs(eHdgP);
    const turnRate = (eH > Math.abs(eElevP) ? KH * eH * 1.3 * smoothstep(0.5 * DEG, 2 * DEG, eH) * fast : 0) + Math.abs(ffW * this.aimHdgRate);
    const bankCap = Math.min(75 * DEG, bankAvail, Math.max(6 * DEG + 5 * eH, Math.atan((V * turnRate) / G0)));
    const bankDes = clamp(Math.atan((V * hdgDes) / G0), -bankCap, bankCap);
    const elevDes = sqrtLaw(eElevP - g.leadPitch * pathElevRate - 0.12 * fine * o.q * cphi, g.kPitch, qAcc)
      + (1 - w) * (1 - 0.85 * fine) * this.aimPitchRate;
    const cb = Math.max(Math.cos(bankDes + fine * wrapPi(o.roll - bankDes) * 0.7), 0.5);
    const nzSmall = (o.gRatio * Math.cos(o.gamma) + (elevDes * V) / G0) / cb;
    const eRollSmall = wrapPi(bankDes - o.roll) - leadRoll * pStab;

    // ---- blend ----
    let eRoll: number;
    if (w >= 1) eRoll = eRollLarge;
    else if (w <= 0) eRoll = eRollSmall;
    else {
      const a = eRollLarge;
      let b = eRollSmall;
      if (Math.abs(a - b) > Math.PI) b += a > b ? 2 * Math.PI : -2 * Math.PI;
      eRoll = wrapPi(w * a + (1 - w) * b);
    }
    // roll demand fades as α approaches the planning limit (lateral authority and stability shrink at high α), and
    // goes to zero past it: after a post-stall manoeuvre the keys flew (Cobra) the FCS brings the nose down by itself,
    // and a lift-plane roll toward a target "below" a nose at 90° α would roll the jet over
    const pFade = (1 - 0.6 * smoothstep(0.5, 0.95, o.alpha / Math.max(aActive, 5 * DEG))) * (1 - smoothstep(aActive + 3 * DEG, aActive + 10 * DEG, o.alpha));
    const pDes = clamp(sqrtLaw(eRoll, g.kRoll, rollAcc * pFade), -pMax * pFade, pMax * pFade);
    let nzDes = w * nzLarge + (1 - w) * nzSmall;
    const qDes = ((nzDes - n0) * G0) / V;
    // α protection: predict α from the current lift slope
    const aLim = Math.min(aActive, limiterOn ? fcs.alphaLimitForNz(Math.max(nzDes, 1)) * DEG : Infinity) - g.alphaMargin;
    const nzAtLimit = o.nz + (aLim - o.alpha) * nzPerA;
    // at the FCS limit the FCS itself protects α, so never ask for less than flight-path hold; when the (lower)
    // Mouse-Aim cap binds, the cap is strict — at low speed even the neutral (bank-compensated) Nz needs too much α
    const capBinds = maCap < (limiterOn ? fcs.status.alphaLimit : Infinity) - 0.5 * DEG;
    if (nzDes > nzAtLimit) nzDes = capBinds ? nzAtLimit : Math.max(nzAtLimit, Math.min(n0, nzDes));
    // tracking never pushes below ~0 g unless the target is genuinely below the nose (push cone, or beyond the
    // blend band)
    const allowPush = this.push || ePitchBody < -g.blend1;
    // a push is held to the α it costs (predicted from the lift slope): at 15 km, M0.7, −1.5 g took the F-22 from
    // α +11° to −14° for an aim lowered 8° — the nose fell far below the aim before the path had bent, the push cone
    // let go and the lift-plane regime rolled the jet inverted to chase an aim that was "above" the nose again
    const pushFloor = Math.min(Math.max(nzMin, g.nzPush, o.nz + (g.alphaPush - o.alpha) * nzPerA), 0);
    nzDes = clamp(nzDes, allowPush ? pushFloor : 0, nzMax);

    // ---- yaw: small residual lateral errors only ----
    const betaDes = clamp(-g.kYaw * eHdg * (1 - w) * (1 - smoothstep(1 * DEG, 3 * DEG, Math.abs(eHdg))), -g.betaMax, g.betaMax);

    // ---- map through the FCS inverse stick functions, smooth ----
    const target: InstructorOutput = {
      pitch: fcs.stickForNz(nzDes, o),
      roll: fcs.stickForRollRate(pDes, o),
      yaw: fcs.pedalForBeta(betaDes, o),
    };
    if (o.onGround) {
      // weight on wheels: wings level, nose-wheel steering (pedal) toward the aim heading
      target.roll = 0;
      target.yaw = clamp(3 * wrapPi(aimHdg - o.heading), -1, 1);
    }
    const k = 1 - Math.exp(-dt / g.outTau);
    this.out.pitch += (target.pitch - this.out.pitch) * k;
    this.out.roll += (target.roll - this.out.roll) * k;
    this.out.yaw += (target.yaw - this.out.yaw) * k;

    const dbg = this.debug;
    dbg.eElev = eElevP;
    dbg.eHdg = eHdgP;
    dbg.bankDes = bankDes;
    dbg.nzSmall = nzSmall;
    dbg.nzLarge = nzLarge;
    dbg.thetaErr = thetaE;
    dbg.rollErr = eRoll;
    dbg.phiLift = phiLift;
    dbg.weight = w;
    dbg.pDes = pDes;
    dbg.qDes = qDes;
    dbg.nzDes = nzDes;
    dbg.betaDes = betaDes;
    return this.out;
  }

  /**
   * Roll angle (like φ_lp) that puts the lift along the turn toward the aim PLUS the share of 1 g the lift carries:
   * a turn toward a level aim then stays level instead of spiralling down (lift aimed straight at the target leaves
   * gravity unopposed). The turn direction comes from the heading and elevation errors of the flight path, so a target
   * behind is reached by a level reversal on its side — the great-circle direction to a target near 180° is set by tiny
   * attitude deviations and climbed into an oblique loop that bled the jet to its α cap. Near the vertical, where
   * headings mean nothing, it is the great circle. Turns toward targets well below the path keep the plain lift plane
   * (there gravity helps), and at low speed the bank stays shallow because little lift is spare.
   */
  private turnPlane(aimNED: Vec3, nzAvail: number, ux: number, uz: number, phiLift: number, hdgErr: number, elevErr: number, steepest: number, antipodal: number): number {
    // without a usable flight path (a tail slide, a vertical path) only the lift plane says where to turn — and with
    // the aim straight behind not even that: the jet pulls through in the plane it is in. Falling nose-down out of a
    // tail slide with the aim still straight up, the roll command flipped ±1 with the noise and the jet corkscrewed
    // down at 100–160°/s
    const v = this.q.rotate(this.st.vel, this.vW);
    if (v.lengthSq() < 1) return phiLift * (1 - antipodal);
    v.normalize();
    // "up" (NED −z) perpendicular to the flight path, and the horizontal to its right
    const gp = this.gP.set(0, 0, -1).addScaled(v, v.z);
    const gl = gp.length();
    if (gl < 0.05) return phiLift * (1 - antipodal);
    const up = this.aD.copy(gp).scale(1 / gl);
    const right = this.tP.copy(v).cross(up);
    // the same path errors as the fine regime (elevation net of the 1-g α, so the nose — not the path — ends on the aim)
    let eH = hdgErr;
    if (Math.abs(eH) > 160 * DEG && Math.sign(eH) !== this.turnSign) eH = this.turnSign * Math.abs(eH);
    else this.turnSign = eH >= 0 ? 1 : -1;
    const tx = right.x * eH + up.x * elevErr, ty = right.y * eH + up.y * elevErr, tz = right.z * eH + up.z * elevErr;
    const t = this.tP.set(tx, ty, tz);
    if (t.lengthSq() < 1e-8) return phiLift;
    t.normalize();
    // steep geometry, or an aim the mouse pushed over the top (a loop): the turn follows the great circle — an aim behind
    // and above after it went over the vertical means "keep pulling over", not a level reversal on the jet's side
    const wv = this.aimOverTop ? 1 : smoothstep(60 * DEG, 75 * DEG, steepest);
    if (wv > 0) {
      // the great-circle direction: the part of the aim perpendicular to the path
      const gx = aimNED.x - v.x * aimNED.dot(v), gy = aimNED.y - v.y * aimNED.dot(v), gz = aimNED.z - v.z * aimNED.dot(v);
      const gn = Math.hypot(gx, gy, gz);
      if (gn > 1e-4) t.set(t.x + wv * (gx / gn - t.x), t.y + wv * (gy / gn - t.y), t.z + wv * (gz / gn - t.z)).normalize();
    }
    const s = t.dot(up);
    const k = s >= 0 ? 1 : clamp(1 + 2 * s, 0, 1);
    const a = t.scale(Math.sqrt(Math.max(nzAvail * nzAvail - gl * gl, 0.25))).addScaled(gp, k);
    const b = this.q.rotateInverse(a, this.aD);
    // the great circle to an aim straight behind is noise too
    return Math.atan2(b.y, b.x * ux + b.z * uz) * (1 - antipodal * wv);
  }
}
