import { COURSES, type CourseId, type FlightCourse } from '../sim/FlightCourse';
import { KMH } from '../sim/units';
import type { SpawnChoice } from '../ui/Menu';
import { AIRFIELDS, RUNWAY } from '../world/runway';
import { DEFAULT_WEATHER, type WeatherSettings } from './weather';

export function soloChoice(choice: SpawnChoice, via: string, course?: CourseId): SpawnChoice {
  const solo: SpawnChoice = {
    ...choice, scenario: 'free', campaignStage: undefined,
    opponents: { count: 0, wingmen: 0, type: 'same', behaviour: 'patrol' },
    flightTest: { via: course || via === choice.airfield ? '' : via, course },
  };
  if (!course) return solo;
  const { start } = COURSES[course];
  return {
    ...solo, start: 'air', airfield: RUNWAY.id, heading: 0, alt: start.alt, speedKmh: start.speed / KMH,
    fuelFraction: 0.35, bingoFuelFraction: 0.15, loadout: {}, equipment: undefined,
  };
}

export function airStart(choice: SpawnChoice, heading: number): [number, number] {
  const test = choice.flightTest;
  if (test?.course) {
    const { north, east } = COURSES[test.course].start;
    return [north, east];
  }
  const field = test && AIRFIELDS.find(f => f.id === choice.airfield) || RUNWAY;
  return [field.north0 - 12000 * Math.cos(heading), field.east0 - 12000 * Math.sin(heading)];
}

export function courseWeather(id: CourseId): WeatherSettings {
  return { ...DEFAULT_WEATHER, hour: COURSES[id].hour, cloudBase_m: id === 'ridge' ? 3200 : 1600, clouds: id === 'dusk' ? 'few' : 'scattered' };
}

interface CourseRecord { score: number; time: number }

function recordKey(id: CourseId, aircraft: string): string { return `flightsim.course.${id}.${aircraft}`; }

export function courseBest(id: CourseId, aircraft: string): CourseRecord | null {
  try {
    const r = JSON.parse(localStorage.getItem(recordKey(id, aircraft)) ?? 'null');
    if (r && Number.isInteger(r.score) && r.score > 0 && r.score <= 1000 && Number.isFinite(r.time) && r.time > 0 && r.time <= COURSES[id].limit) return r;
  } catch { return null; }
  return null;
}

export function recordCourse(run: FlightCourse, aircraft: string): boolean {
  if (run.state !== 'complete') return false;
  const best = courseBest(run.id, aircraft);
  if (best && (best.score > run.score || best.score === run.score && best.time <= run.elapsed)) return false;
  try {
    localStorage.setItem(recordKey(run.id, aircraft), JSON.stringify({ score: run.score, time: run.elapsed }));
    return true;
  } catch { return false; }
}
