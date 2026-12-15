/**
 * Timed, in-place game ground service. No spawn, world reset, teleport or aircraft replacement.
 * Call step with simulation dt (never advance it while paused). While active the caller holds both wheel brakes;
 * keep the pilot's actual throttle/fire intent visible so it can cancel the service. Reset the old service
 * before respawning/replacing its aircraft, so temporary engine cutoffs cannot survive into a new flight.
 */
import type { AircraftEntity } from '../combat/Battlespace';
import type { AirfieldStructures, FieldIntegrity } from '../combat/AirfieldStructures';
import { CarrierTerrain, type Carrier } from '../Carrier';
import type { WeaponCatalog } from '../data/weaponSchema';
import type { EquipmentFit } from '../stores/Stores';
import { resolveFuelSelection } from '../FuelStatus';
import { isa } from '../atmosphere';
import { COMBAT } from '../combat/tuning';
import { airfieldAt } from '../../world/runway';
import { Vec3 } from '../math/vec3';

export interface GroundServiceChoice {
  fuelFraction?: number;
  loadout?: string | Record<string, string>;
  equipment?: EquipmentFit;
}
export interface GroundServiceAvailability { ready: boolean; reason: string }
export interface GroundServicePolicy {
  teams?: ReadonlyMap<string, number>;
  structures?: AirfieldStructures;
  neutral?: 'team-zero' | 'all' | 'none';
  degradeFacilities?: boolean;
  /** Friendly STOVL carrier (HMS Queen Elizabeth) enabling shipboard deck refuel/rearm/repair. */
  carrier?: Carrier | null;
  carrierTeam?: number;
}
export interface GroundServiceSnapshot {
  state: 'idle' | 'servicing' | 'complete' | 'cancelled';
  active: boolean; progress: number; remaining_s: number; message: string;
  availability: GroundServiceAvailability;
  fieldIntegrity: FieldIntegrity | null;
  duration_s: number;
}
interface ServicePlan {
  fuelFraction: number; loadout: Record<string, string>; equipment: EquipmentFit; catalog: WeaponCatalog;
}
interface Session {
  origin: Vec3;
  /** When servicing on a steaming carrier deck, stores ship-frame [x, y] so deck drift is measured relative to the hull. */
  shipOrigin?: [number, number];
  fuel: { id: string; initial: number; target: number }[];
  cutoff: boolean[]; automatic: 'off' | 'auto'; selectedWeapon: string | null;
  damageVersion: number; lastDamage: AircraftEntity['lastDamage'];
}

/** All limits below are game interaction rules, not maintenance requirements for a real aircraft. */
export class GroundService {
  state: GroundServiceSnapshot['state'] = 'idle';
  message = '';
  private elapsed = 0;
  private durationFactor = 1;
  private plan: ServicePlan | null = null;
  private session: Session | null = null;
  static readonly MAX_GROUND_SPEED = 0.5;
  static readonly IDLE_LEVER = 0.05;
  static readonly MAX_DRIFT = 1;

  constructor(readonly self: AircraftEntity, readonly duration_s = 30, private policy: GroundServicePolicy = {}) {
    if (!Number.isFinite(duration_s) || duration_s <= 0) throw new Error('Ground service duration must be positive.');
  }
  get active(): boolean { return this.state === 'servicing' && this.session !== null; }
  private get sessionDuration(): number { return this.duration_s * this.durationFactor; }
  get progress(): number { return Math.min(1, this.elapsed / this.sessionDuration); }
  get remaining_s(): number { return this.active ? Math.max(0, this.sessionDuration - this.elapsed) : 0; }

  configurePolicy(policy: GroundServicePolicy): void {
    if (this.active) this.cancel('SERVICE CANCELLED — BASE POLICY CHANGED');
    this.policy = policy;
  }

  private fieldIntegrity(): FieldIntegrity | null {
    const field = airfieldAt(this.self.curr.pos.x, this.self.curr.pos.y);
    return field ? this.policy.structures?.fieldIntegrity(field.id) ?? null : null;
  }

  configure(choice: GroundServiceChoice, catalog: WeaponCatalog): void {
    const ac = this.self.ac;
    const fuel = resolveFuelSelection(ac.data.mass, choice);
    const equipment = { ...(choice.equipment ?? ac.stores.upgrades) };
    // Validate the entire replacement fit before changing any current stores or active service.
    const loadout = ac.stores.validate(choice.loadout, catalog, equipment);
    if (this.active) this.cancel('SERVICE CANCELLED — LOADOUT CHANGED');
    this.plan = { fuelFraction: fuel.fuelFraction, equipment, loadout: { ...loadout }, catalog };
    this.state = 'idle'; this.message = ''; this.elapsed = 0; this.durationFactor = 1;
  }

  private activeCarrier(): Carrier | null {
    if (this.policy.carrier !== undefined) return this.policy.carrier;
    const t = this.self.ac.world.terrain;
    return t instanceof CarrierTerrain ? t.carrier : null;
  }

  eligibility(): GroundServiceAvailability {
    const ac = this.self.ac;
    const no = (reason: string): GroundServiceAvailability => ({ ready: false, reason });
    if (!this.plan) return no('SERVICE NOT CONFIGURED');
    if (!this.self.alive || ac.damage.health('cockpit') <= 0) return no('AIRCRAFT LOST — SERVICE UNAVAILABLE');
    if (ac.damage.modules.some((m) => m.detached)) return no('DETACHED STRUCTURE — CANNOT SERVICE THIS AIRCRAFT');
    const field = airfieldAt(this.self.curr.pos.x, this.self.curr.pos.y);
    const carrier = this.activeCarrier();
    const onCarrier = !field && !!carrier && carrier.onDeck(this.self.curr.pos.x, this.self.curr.pos.y);
    if (!field && !onCarrier) return no('LAND ON BASE RUNWAY');
    if (onCarrier) {
      const cTeam = this.policy.carrierTeam ?? 0;
      if (cTeam !== this.self.team) return no('ENEMY CARRIER — SERVICE UNAVAILABLE');
    } else if (field) {
      const team = this.policy.teams?.get(field.id) ?? this.policy.structures?.teams.get(field.id);
      if (team !== undefined && team !== this.self.team) return no('ENEMY BASE — SERVICE UNAVAILABLE');
      const neutral = this.policy.neutral ?? 'team-zero';
      if (team === undefined && (neutral === 'none' || neutral === 'team-zero' && this.self.team !== 0)) return no('FRIENDLY BASE SERVICE ONLY');
    }
    if (ac.wow <= 0 || ac.gearPos < 0.99) return no(onCarrier ? 'WHEELS MUST BE ON THE DECK' : 'WHEELS MUST BE ON THE RUNWAY');
    const relSpeed = onCarrier
      ? Math.hypot(ac.obs.vn - carrier!.velocity[0], ac.obs.ve - carrier!.velocity[1])
      : Math.hypot(ac.obs.vn, ac.obs.ve);
    const maxSpeed = onCarrier && carrier!.seaState > 0 ? 0.8 : GroundService.MAX_GROUND_SPEED;
    if (!Number.isFinite(ac.obs.vn) || !Number.isFinite(ac.obs.ve) || relSpeed > maxSpeed) return no('STOP THE AIRCRAFT');
    if (!Number.isFinite(ac.cmd.throttle) || ac.cmd.throttle > GroundService.IDLE_LEVER) return no('THROTTLE TO IDLE');
    if (this.self.gun.trigger || this.self.gun.firing || this.self.weapons.pending) return no('RELEASE WEAPON CONTROLS');
    return { ready: true, reason: onCarrier ? 'ON CARRIER DECK · IDLE · STOPPED' : 'ON BASE RUNWAY · IDLE · STOPPED' };
  }

  request(): boolean {
    if (this.active) { this.message = 'GROUND SERVICE ALREADY IN PROGRESS'; return false; }
    const available = this.eligibility();
    if (!available.ready || !this.plan) { this.message = available.reason; return false; }
    const ac = this.self.ac;
    // A second validation keeps a changed catalog from partially applying an obsolete plan at completion.
    try { ac.stores.validate(this.plan.loadout, this.plan.catalog, this.plan.equipment); }
    catch (error) { this.message = `SERVICE UNAVAILABLE — ${error instanceof Error ? error.message : String(error)}`; return false; }
    const tanks = ac.massModel.tanks, internal = tanks.filter((t) => !t.external);
    const capacity = internal.reduce((sum, t) => sum + t.capacity, 0), current = internal.reduce((sum, t) => sum + t.mass, 0);
    const fill = current < capacity ? Math.max(0, capacity * this.plan.fuelFraction - current) / (capacity - current) : 0;
    const integrity = this.fieldIntegrity();
    this.durationFactor = this.policy.degradeFacilities && (integrity?.fuelDegraded || integrity?.repairDegraded) ? 2 : 1;
    const carrier = this.activeCarrier();
    const onCarrier = !airfieldAt(this.self.curr.pos.x, this.self.curr.pos.y) && !!carrier?.onDeck(this.self.curr.pos.x, this.self.curr.pos.y);
    this.session = {
      origin: this.self.curr.pos.clone(),
      shipOrigin: onCarrier && carrier ? carrier.toShip(this.self.curr.pos.x, this.self.curr.pos.y) : undefined,
      fuel: tanks.map((t) => ({
        id: t.id, initial: t.mass, target: t.external ? t.capacity : t.mass + fill * (t.capacity - t.mass),
      })),
      cutoff: ac.engines.map((e) => e.cutoff), automatic: this.self.defense.automatic,
      selectedWeapon: this.self.weapons.selectedId, damageVersion: ac.damage.version, lastDamage: this.self.lastDamage,
    };
    this.elapsed = 0; this.state = 'servicing'; this.message = 'GROUND SERVICE · ENGINES STOPPED';
    this.self.weapons.cancel('');
    if (this.self.weapons.seekerOn) this.self.weapons.toggleSeeker();
    this.self.gun.stop(); this.self.countermeasures.stop();
    this.self.defense.automatic = 'off'; this.self.defense.jammerRequested = false;
    this.stopEngines(); ac.observe(0);
    return true;
  }

  step(dt: number): void {
    if (!this.active || !this.session || !this.plan || !Number.isFinite(dt) || dt <= 0) return;
    const session = this.session, ac = this.self.ac;
    if (ac.damage.version !== session.damageVersion || this.self.lastDamage !== session.lastDamage) {
      this.cancel('SERVICE CANCELLED — NEW DAMAGE OR DAMAGE STATE CHANGE'); return;
    }
    const available = this.eligibility();
    if (!available.ready) { this.cancel(`SERVICE CANCELLED — ${available.reason}`); return; }
    let drift: number;
    const carrier = this.activeCarrier();
    if (session.shipOrigin && carrier) {
      const [sx, sy] = carrier.toShip(this.self.curr.pos.x, this.self.curr.pos.y);
      drift = Math.hypot(sx - session.shipOrigin[0], sy - session.shipOrigin[1]);
    } else {
      drift = Math.hypot(this.self.curr.pos.x - session.origin.x, this.self.curr.pos.y - session.origin.y);
    }
    const maxDrift = session.shipOrigin && carrier && carrier.seaState > 0 ? 1.5 : GroundService.MAX_DRIFT;
    if (drift > maxDrift) {
      this.cancel('SERVICE CANCELLED — AIRCRAFT MOVED'); return;
    }
    this.stopEngines(); this.self.defense.automatic = 'off'; this.self.defense.jammerRequested = false;
    this.self.countermeasures.stop();
    this.elapsed = Math.min(this.sessionDuration, this.elapsed + dt);
    for (const tank of ac.massModel.tanks) {
      const plan = session.fuel.find((p) => p.id === tank.id);
      if (plan) tank.mass = Math.max(tank.mass, plan.initial + (plan.target - plan.initial) * this.progress);
    }
    ac.massModel.update();
    // Crews suppress an existing fire progressively. Natural fire damage does not alter DamageState.version;
    // an external hit/manual damage action does and cancels before any completion repair can erase it.
    let fireChanged = false;
    for (const module of ac.damage.modules) if (module.fire > 0) { module.fire = Math.max(0, module.fire - dt * 0.5); fireChanged = true; }
    if (fireChanged) ac.damage.version++;
    session.damageVersion = ac.damage.version;
    this.message = `GROUND SERVICE · ${Math.ceil(this.remaining_s)}s REMAINING`;
    if (this.elapsed >= this.sessionDuration) this.complete();
    else ac.observe(0);
  }

  cancel(reason = 'GROUND SERVICE CANCELLED'): void {
    if (!this.active || !this.session) return;
    const session = this.session;
    this.state = 'cancelled'; this.message = reason; this.session = null;
    this.restoreEngines(session);
  }

  reset(): void {
    this.cancel(''); this.state = 'idle'; this.message = ''; this.elapsed = 0; this.durationFactor = 1; this.plan = null;
  }

  snapshot(): GroundServiceSnapshot {
    return { state: this.state, active: this.active, progress: this.progress, remaining_s: this.remaining_s, message: this.message,
      availability: this.eligibility(), fieldIntegrity: this.fieldIntegrity(), duration_s: this.sessionDuration };
  }

  private stopEngines(): void {
    const ac = this.self.ac, atmosphere = isa(ac.obs.alt);
    for (const engine of ac.engines) { engine.cutoff = true; engine.step(0, atmosphere, ac.obs.mach, 0, false); }
  }

  private restoreEngines(session: Session): void {
    const ac = this.self.ac, atmosphere = isa(ac.obs.alt);
    ac.engines.forEach((engine, i) => {
      engine.cutoff = session.cutoff[i]; engine.reset(0);
      if (!this.self.alive || ac.massModel.fuelMass <= 0 || ac.damage.health(`engine${i}`) <= 0) engine.running = false;
      engine.evaluate(atmosphere, ac.obs.mach);
      engine.thrust *= ac.damage.engineScale(i); engine.fuelFlow *= ac.damage.engineScale(i);
    });
    this.self.defense.automatic = session.automatic;
    if (this.state === 'complete') ac.systems.reset();
    ac.observe(0);
  }

  private complete(): void {
    const plan = this.plan!, session = this.session!, self = this.self, ac = self.ac;
    // loadStores validates atomically; repair and replenishment happen only after the full service time.
    try { ac.loadStores(plan.loadout, plan.catalog, plan.equipment); }
    catch (error) { this.cancel(`SERVICE CANCELLED — ${error instanceof Error ? error.message : String(error)}`); return; }
    ac.damage.reset(); ac.gearDamaged = false; ac.chute?.reset(); self.damageRank = 0; self.severeFor = 0; self.lastDamage = null; self.lastGroundDamage = null;
    self.weapons.reset(); if (session.selectedWeapon) self.weapons.select(session.selectedWeapon);
    self.gun.stop(); self.countermeasures.stop(); self.countermeasures.cooldown = 0;
    self.countermeasures.flares = self.sensors.config.countermeasures.flares;
    self.countermeasures.chaff = self.sensors.config.countermeasures.chaff;
    if (self.defense.towed) self.defense.towed.age = self.defense.towed.life;
    self.defense.towed = null; self.defense.towedRemaining = COMBAT.defense.towedCount;
    self.defense.heat = 0; self.defense.cooling = false; self.defense.jammerRequested = false;
    ac.massModel.update(); this.state = 'complete'; this.session = null;
    this.message = 'GROUND SERVICE COMPLETE · FUEL, STORES AND REPAIRS READY';
    this.restoreEngines(session);
  }
}
