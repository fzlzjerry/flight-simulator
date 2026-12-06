import { describe, expect, it, vi } from 'vitest';
import { CAMPAIGN, Sortie, emptyCareer, hoursMinutes, loadCareer, nextStage, saveCareer, stageOpen } from '../src/app/career';
import { scenarioDefinition } from '../src/sim/combat/Scenario';

describe('career record', () => {
  it('separates friendly losses from positive air and ground kills in both totals and per-type records', () => {
    const c = emptyCareer(), first = new Sortie('f16c', 'intercept', null), second = new Sortie('su27', 'intercept', null);
    first.fly(9, true, false); first.fly(1, false, true);
    first.kill(1, false, true); first.kill(1, false); first.kill(2, true, true); first.kill(3, false); first.kill(4, true);
    first.outcome = 'ejected'; first.close(c); first.close(c);
    second.outcome = 'ditched'; second.close(c);
    expect(c).toMatchObject({ sorties: 2, airKills: 1, groundKills: 1, friendlyKills: 2, losses: 2, landings: 1, ejections: 1, ditchings: 1 });
    expect(c.types.f16c).toMatchObject({ sorties: 1, time_s: 9, airKills: 1, groundKills: 1, friendlyKills: 2, losses: 1, ejections: 1, ditchings: 0, landings: 1 });
    expect(c.types.su27).toMatchObject({ sorties: 1, friendlyKills: 0, losses: 1, ejections: 0, ditchings: 1, landings: 0 });
  });
  it('keeps standard and assisted times independent; a standalone completion never changes the stage record', () => {
    const c = emptyCareer(), id = CAMPAIGN[0].scenario;
    new Sortie('f16c', id, 0).complete(c, 40);
    new Sortie('f16c', id, 0, 'assisted').complete(c, 13);
    new Sortie('f16c', id, null, 'assisted').complete(c, 8);
    new Sortie('su27', id, 0).complete(c, 25);
    expect(c.campaignByRule[0]).toEqual({ standard: { completed: 2, best_s: 25 }, assisted: { completed: 1, best_s: 13 } });
    expect(c.missionsByRule[id]?.assisted).toEqual({ completed: 2, best_s: 8 });
    expect(c.types.f16c.missionsByRule[id]).toEqual({ standard: { completed: 1, best_s: 40 }, assisted: { completed: 2, best_s: 8 } });
    expect(c.types.su27.missions[id]).toEqual({ completed: 1, best_s: 25 });
  });
  it('migrates old aircraft totals without classifying historical best times and round-trips new rule labels', () => {
    let data = JSON.stringify({ missions: { intercept: { completed: 2, best_s: 11 } }, campaign: [0], types: { f16c: { sorties: 3, groundKills: 2 } } });
    vi.stubGlobal('localStorage', { getItem: () => data, setItem: (_key: string, value: string) => { data = value; } });
    try {
      const c = loadCareer();
      expect(c.missions.intercept).toEqual({ completed: 2, best_s: 11 }); expect(c.missionsByRule).toEqual({}); expect(c.campaignByRule).toEqual({});
      expect(c.types.f16c).toMatchObject({ sorties: 3, groundKills: 2, friendlyKills: 0, losses: 0, ejections: 0, landings: 0, ditchings: 0 });
      new Sortie('f16c', CAMPAIGN[0].scenario, 0, 'assisted').complete(c, 12);
      saveCareer(c); expect(loadCareer()).toEqual(c);
    } finally { vi.unstubAllGlobals(); }
  });
  it('briefs the actual encounter and wave objectives, not an identification gate or a survival timer', () => {
    expect(CAMPAIGN[3].scenario).toBe('intercept'); expect(CAMPAIGN[3].briefing).toMatch(/defeat/i); expect(CAMPAIGN[3].briefing).not.toMatch(/identify/i);
    expect(CAMPAIGN[8].scenario).toBe('airspace-defense'); expect(CAMPAIGN[8].briefing).toMatch(/both waves within 180 seconds/);
  });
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
