import { describe, expect, it } from 'vitest';
import { CAMPAIGN, Sortie, emptyCareer, hoursMinutes, loadCareer, nextStage, stageOpen } from '../src/app/career';
import { scenarioDefinition } from '../src/sim/combat/Scenario';

describe('career record', () => {
  it('a sortie tallies airborne time, kills once each, a landing after flying, and its outcome into the record', () => {
    const c = emptyCareer(), s = new Sortie('f16c', 'dogfight', null);
    s.fly(30, true, false); s.fly(1, false, false); s.fly(5, false, true); // flew, rolled, stopped on the runway
    s.kill(4, false); s.kill(4, false); s.kill(9, true);
    s.outcome = 'ejected';
    s.close(c);
    expect(c).toMatchObject({ sorties: 1, time_s: 30, airKills: 1, groundKills: 1, landings: 1, ejections: 1, losses: 1 });
    expect(c.types.f16c).toMatchObject({ sorties: 1, time_s: 30, airKills: 1 });
    expect(hoursMinutes(3 * 3600 + 25 * 60 + 10)).toBe('3 h 25 min');
  });
  it('completing a mission counts it with its best time and marks the campaign stage at once; the next stage opens', () => {
    const c = emptyCareer();
    expect(nextStage(c)).toBe(0); expect(stageOpen(c, 1)).toBe(false);
    const first = new Sortie('f16c', CAMPAIGN[0].scenario, 0);
    first.complete(c, 42); first.complete(c, 10);
    expect(c.missions[CAMPAIGN[0].scenario]).toEqual({ completed: 1, best_s: 42 });
    expect(c.campaign).toEqual([0]); expect(stageOpen(c, 1)).toBe(true); expect(nextStage(c)).toBe(1);
    const again = new Sortie('f16c', CAMPAIGN[0].scenario, null);
    again.complete(c, 30);
    expect(c.missions[CAMPAIGN[0].scenario]).toEqual({ completed: 2, best_s: 30 });
    expect(new Sortie('f16c', 'free', null).completed).toBe(false);
  });
  it('the campaign runs through existing missions; without storage the record starts empty', () => {
    expect(CAMPAIGN.length).toBeGreaterThanOrEqual(8);
    for (const stage of CAMPAIGN) expect(scenarioDefinition(stage.scenario).id).toBe(stage.scenario);
    expect(loadCareer()).toEqual(emptyCareer());
  });
});
