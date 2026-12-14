import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as THREE from 'three';
import { CLOUD_COVER, DEFAULT_WEATHER, loadWeather, roomWeather, saveWeather, windSettings } from '../src/app/weather';
import { FloatingOrigin } from '../src/render/FloatingOrigin';
import { Sky } from '../src/render/sky/Sky';
import { WeatherEffects } from '../src/render/weather/WeatherEffects';
import { Aircraft } from '../src/sim/Aircraft';
import { newBodyState } from '../src/sim/body/RigidBody6DOF';
import { neutralCommand } from '../src/sim/control';
import { Vec3 } from '../src/sim/math/vec3';
import { trimGround } from '../src/sim/trim';
import { WeatherFront, WingIce, type WeatherPreset } from '../src/sim/weather/Weather';
import { Turbulence, WindField } from '../src/sim/weather/Wind';
import { defaultWorld } from '../src/sim/World';
import { loadAircraftData } from './helpers/load';
import { DT } from './helpers/sim';

const initial = (preset: WeatherPreset) => ({ ...DEFAULT_WEATHER, ...CLOUD_COVER.scattered, preset });

describe('offline weather patterns', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts dry with legacy or unknown settings and keeps local weather out of rooms', () => {
    let json = '{"hour":10,"clouds":"few"}';
    vi.stubGlobal('localStorage', { getItem: () => json, setItem: (_: string, value: string) => { json = value; } });
    expect(loadWeather()).toMatchObject({ preset: 'manual', hour: 10, clouds: 'few' });
    json = '{"preset":"other","clouds":"constructor"}';
    expect(loadWeather()).toEqual(DEFAULT_WEATHER);
    saveWeather({ ...DEFAULT_WEATHER, preset: 'storm' });
    const w = loadWeather();
    expect(w.preset).toBe('storm');
    expect(windSettings(w).speed_ms).toBeGreaterThan(0);
    expect(roomWeather(w)).toEqual(roomWeather(DEFAULT_WEATHER));
    expect(roomWeather(w)).not.toHaveProperty('preset');
    expect(loadWeather()).toEqual(w);
  });

  it('evolves on simulation time, leaves wet pavement after rain and starts over on reset', () => {
    const front = new WeatherFront(initial('showers'));
    const opening = front.rain;
    expect(opening).toBeGreaterThan(0.5);
    front.step(120);
    expect(front.hour).toBeCloseTo(DEFAULT_WEATHER.hour + 0.4);
    expect(front.rain).toBe(0);
    expect(front.wetness).toBeGreaterThan(0);
    expect(front.coverage).toBe(CLOUD_COVER.scattered.coverage);
    front.reset();
    expect(front.rain).toBe(opening);
    front.reset(initial('fog'));
    expect(front.visibility_m).toBeLessThan(1000);
    front.step(120);
    expect(front.visibility_m).toBeGreaterThan(4000);
    front.reset(initial('manual'));
    front.step(300);
    expect(front).toMatchObject({ rain: 0, wetness: 0, time: 0, visibility_m: Infinity, hour: DEFAULT_WEATHER.hour });
  });

  it('adds deterministic, bounded storm gusts below the top of the weather', () => {
    const f = new WeatherFront(initial('storm')), wind = new WindField();
    wind.registerSource('storm', f);
    const p = new Vec3(0, 0, -300);
    const start = wind.velocityAt(p, 300);
    f.step(8);
    const gust = wind.velocityAt(p, 300);
    expect(gust).not.toEqual(start);
    expect(gust.length()).toBeLessThan(8);
    expect(wind.velocityAt(new Vec3(0, 0, -8000), 8000).length()).toBe(0);
    f.reset();
    for (let i = 0; i < 8 * 240; i++) f.step(1 / 240);
    expect(Vec3.sub(wind.velocityAt(p, 300), gust).length()).toBeLessThan(1e-9);
    f.reset(initial('manual'));
    expect(wind.velocityAt(p, 300).length()).toBe(0);
  });

  it('restarts the same turbulence sequence after respawn', () => {
    const turbulence = new Turbulence(11);
    const sample = () => turbulence.step(DT, 2, 120, 500).clone();
    const first = sample();
    expect(sample()).not.toEqual(first);
    turbulence.reset();
    expect(sample()).toEqual(first);
  });

  it('only accretes ice in cold precipitation and caps the lift and drag changes', () => {
    const ice = new WingIce(), front = new WeatherFront(initial('storm'));
    ice.step(500, front, 500, 285);
    ice.step(500, front, 8000, 264);
    expect(ice.amount).toBe(0);
    ice.step(500, front, 3000, 266);
    expect(ice.amount).toBeGreaterThan(0.8);
    expect(ice.amount).toBeLessThanOrEqual(1);
    const f = new Vec3(-100, 0, -1000);
    ice.apply(f, new Vec3(130, 0, 0), 10000, 130);
    expect(f.z).toBeGreaterThan(-1000);
    expect(f.z).toBeLessThanOrEqual(-920);
    expect(f.x).toBeLessThan(-100);
    expect(f.x).toBeGreaterThanOrEqual(-160);
    ice.step(90, front, 100, 288);
    expect(ice.amount).toBeLessThan(0.01);
    ice.step(DT, undefined, 3000, 265);
    expect(ice.amount).toBe(0);
  });

  it('lengthens the braking roll on wet pavement and recovers when dry', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    const front = new WeatherFront(initial('manual'));
    ac.gear.weather = front;
    const stop = () => {
      trimGround(ac, { north: 0, east: 0, heading: 0, fuelFraction: 0.5 });
      const s = ac.readState(newBodyState());
      s.quat.rotateInverse(new Vec3(42, 0, 0), s.vel);
      ac.body.spawn(s); ac.observe(0);
      const cmd = { ...neutralCommand(), throttle: 0, gearDown: true, brakeL: 1, brakeR: 1 };
      for (let i = 0; i < 25 / DT && ac.obs.vn > 0.5; i++) ac.step(DT, cmd);
      expect(ac.crashed).toBe(false);
      expect(Math.abs(ac.obs.vn)).toBeLessThan(0.6);
      return ac.readState(s).pos.x;
    };
    const dry = stop();
    front.reset(initial('storm'));
    expect(stop()).toBeGreaterThan(1.25 * dry);
    front.reset(initial('manual'));
    expect(stop()).toBeCloseTo(dry, 3);
  });

  it('reduces lateral grip without treating wet pavement like unpaved ground', () => {
    const ac = new Aircraft(loadAircraftData('f16c'));
    trimGround(ac, { north: 0, east: 0, heading: 0, fuelFraction: 0.5 });
    const s = ac.readState(newBodyState());
    s.quat.rotateInverse(new Vec3(40, 4, 0), s.vel);
    const reaction = (wetness: number) => {
      const f = new Vec3();
      ac.gear.weather = { wetness };
      ac.gear.evaluate(s, ac.massModel.cg, ac.world.terrain, { steer: 0, brakeL: 0, brakeR: 0 }, f, new Vec3(), false);
      return s.quat.rotate(f);
    };
    const dry = reaction(0), wet = reaction(1);
    expect(Math.abs(wet.y)).toBeLessThan(0.7 * Math.abs(dry.y));
    expect(wet.x).toBeCloseTo(dry.x, 5);
    expect(wet.z).toBeCloseTo(dry.z, 5);
    ac.world.terrain.surfaceAt = () => 'grass';
    expect(reaction(1)).toEqual(reaction(0));
  });

  it('draws one wind-aligned rain field, stops its clock while paused and hides above cloud', () => {
    const sky = new Sky(), fx = new WeatherEffects(sky), origin = new FloatingOrigin();
    const front = new WeatherFront(initial('showers')), world = defaultWorld();
    world.wind = new WindField({ speed_ms: 8, from_deg: 270, turbulence: 0 });
    origin.set(0, 0, -10);
    fx.update(front, origin, world, 0);
    expect(fx.rain.visible).toBe(true);
    const u = (fx.rain.material as THREE.ShaderMaterial).uniforms;
    expect(u.uStreak.value.x).toBeGreaterThan(0);
    expect(u.uStreak.value.y).toBeLessThan(0);
    const initialOffset = u.uOffset.value.clone();
    fx.update(front, origin, world, 0);
    expect(u.uOffset.value).toEqual(initialOffset);
    fx.update(front, origin, world, 0.5);
    expect(u.uOffset.value.x).toBeCloseTo(4);
    origin.set(0, 0, -7000);
    fx.update(front, origin, world, 1);
    expect(fx.rain.visible).toBe(false);
    fx.reset();
    expect((sky.background.material as THREE.ShaderMaterial).uniforms.uWeather.value.x).toBe(0);
  });
});
