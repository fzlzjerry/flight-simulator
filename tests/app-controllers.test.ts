import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/Simulation';
import { Battlespace } from '../src/sim/combat/Battlespace';
import { TimeScaleController } from '../src/app/TimeScaleController';
import { CombatController } from '../src/app/CombatController';
import {
  buildCombatPicture,
  buildGroundPicture,
  buildRefuelPicture,
  buildRwrPicture,
  buildTacticalPicture,
  guidanceStatus,
} from '../src/app/AvionicsPresenter';
import type { BombData } from '../src/sim/data/weaponSchema';
import { catalog, jet, run } from './helpers/combat';

describe('TimeScaleController', () => {
  it('cycles 1× -> 2× -> 4× -> 1× and preserves manual slow-motion when inactive', () => {
    const battle = new Battlespace();
    const player = jet(battle, 'f16c', 0, 0, 0, 0, 5000);
    const sim = new Simulation(player.ac);
    const ctrl = new TimeScaleController();

    sim.timeScale = 0.25;
    expect(
      ctrl.sync({ sim, battle, player, menuVisible: false, photoActive: false, replayActive: false }),
    ).toEqual({ scale: 0.25, droppedReason: null });
    expect(sim.timeScale).toBe(0.25);

    expect(ctrl.cycle(sim)).toBe(2);
    expect(ctrl.cycle(sim)).toBe(4);
    expect(
      ctrl.sync({ sim, battle, player, menuVisible: false, photoActive: false, replayActive: false }),
    ).toEqual({ scale: 4, droppedReason: null });
    expect(sim.timeScale).toBe(4);

    expect(ctrl.cycle(sim)).toBe(1);
    expect(
      ctrl.sync({ sim, battle, player, menuVisible: false, photoActive: false, replayActive: false }),
    ).toEqual({ scale: 1, droppedReason: null });
    expect(sim.timeScale).toBe(1);
  });

  it('drops cruise acceleration back to 1× on online lock, close hostile contact, or threat warnings', () => {
    const battle = new Battlespace();
    const player = jet(battle, 'f22a', 0, 0, 0, 0, 8000);
    const sim = new Simulation(player.ac);
    const ctrl = new TimeScaleController();

    // Online lock drops acceleration immediately.
    ctrl.set(4, sim);
    sim.locked = true;
    expect(
      ctrl.sync({ sim, battle, player, menuVisible: false, photoActive: false, replayActive: false }),
    ).toEqual({ scale: 1, droppedReason: 'ONLINE GAME' });
    expect(ctrl.targetScale).toBe(1);
    sim.locked = false;

    // Distant hostile (> 18 km) allows 4× cruise.
    const farEnemy = jet(battle, 'su27', 1, 80000, 0, Math.PI, 8000);
    battle.knownHostiles.add(farEnemy.id);
    run(battle, 1.5);
    ctrl.set(4, sim);
    expect(
      ctrl.sync({ sim, battle, player, menuVisible: false, photoActive: false, replayActive: false }),
    ).toEqual({ scale: 4, droppedReason: null });

    // Close hostile (< 18 km) tracked by radar snaps back to 1×.
    const nearEnemy = jet(battle, 'su27', 1, player.curr.pos.x + 12000, player.curr.pos.y, Math.PI, 8000);
    battle.knownHostiles.add(nearEnemy.id);
    run(battle, 1.5);
    const dropped = ctrl.sync({ sim, battle, player, menuVisible: false, photoActive: false, replayActive: false });
    expect(dropped.scale).toBe(1);
    expect(dropped.droppedReason).toBe('CLOSE CONTACT');
    expect(sim.timeScale).toBe(1);
  });

  it('drops cruise acceleration when approaching a tanker for aerial refuelling', () => {
    const battle = new Battlespace();
    const player = jet(battle, 'f16c', 0, 0, 0, 0, 6000);
    battle.addTanker(0, 300, 0, 6000, 0, 220);
    const sim = new Simulation(player.ac);
    const ctrl = new TimeScaleController();
    ctrl.set(2, sim);
    const res = ctrl.sync({ sim, battle, player, menuVisible: false, photoActive: false, replayActive: false });
    expect(res).toEqual({ scale: 1, droppedReason: 'AERIAL REFUELLING' });
  });
});

describe('CombatController & AvionicsPresenter', () => {
  it('cycles ground targets, queues internal-bay A/G release until doors open, and updates laser status', () => {
    const battle = new Battlespace();
    const player = jet(battle, 'f35a', 0, 0, 0, 0, 4000);
    player.ac.loadStores('laser strike', catalog);
    const terrain = player.ac.world.terrain;
    const t1 = battle.ground.addTarget({ name: 'RADAR', kind: 'sam-radar', team: 1, north: 8000, east: 0 }, terrain);
    const t2 = battle.ground.addTarget({ name: 'TANK', kind: 'tank', team: 1, north: 9000, east: 200 }, terrain);

    const combat = new CombatController();
    const notices: string[] = [];
    const notify = (m: string) => notices.push(m);

    combat.toggleGroundMode(player, notify);
    expect(combat.groundMode).toBe(true);
    combat.selectGroundTarget(battle, 1);
    expect(combat.groundTargetId).toBe(t1.id);
    combat.selectGroundTarget(battle, 1);
    expect(combat.groundTargetId).toBe(t2.id);
    combat.selectGroundTarget(battle, -1);
    expect(combat.groundTargetId).toBe(t1.id);

    // Internal bay is closed: releaseGround opens the bay and queues the release.
    combat.releaseGround(battle, player, 1.0, notify);
    expect(notices.at(-1)).toBe('OPENING BAY');
    expect(combat.pendingGround).not.toBeNull();
    expect(battle.ground.bombs).toHaveLength(0);

    // Once bay opens fully, updateGroundAttack releases the bomb and turns laser on while falling.
    for (const bay of player.ac.stores.bays) bay.open = 1;
    combat.updateGroundAttack(battle, player, 1.5, false, notify);
    expect(combat.pendingGround).toBeNull();
    expect(battle.ground.bombs).toHaveLength(1);
    expect(combat.laserOn).toBe(true);
    expect(battle.ground.lasers.has(player.id)).toBe(true);

    const gbu12 = catalog['gbu12'] as BombData;
    expect(guidanceStatus(battle, player, gbu12, combat)).toContain('LASER ON');
    const groundPic = buildGroundPicture(battle, player, player.curr.pos, combat, {
      menuVisible: false,
      photoActive: false,
      replayActive: false,
    });
    expect(groundPic.active).toBe(true);
    expect(groundPic.selected?.id).toBe(t1.id);
    expect(combat.observedGround).toHaveLength(1);
  });

  it('builds consistent combat, tactical, RWR, and refuel view models headlessly', () => {
    const battle = new Battlespace();
    const player = jet(battle, 'f22a', 0, 0, 0, 0, 6000);
    const enemy = jet(battle, 'su27', 1, 30000, 0, Math.PI, 6000);
    battle.knownHostiles.add(enemy.id);
    battle.addTanker(0, 5000, 0, 6000, 0, 220);
    battle.updateSensors();

    const combat = new CombatController();
    const cPic = buildCombatPicture(battle, player);
    const tPic = buildTacticalPicture(battle, player, combat);
    const rPic = buildRwrPicture(player);
    const fPic = buildRefuelPicture(battle, player);

    expect(cPic.name).toBe('AIM120D');
    expect(cPic.count).toBe(6);
    expect(tPic.radar?.name).toBe('AN/APG-77');
    expect(tPic.datalink.name).toBe('IFDL');
    expect(rPic?.name).toBe('AN/ALR-94');
    expect(fPic?.point).toBe('BOOM');
    expect(fPic?.range).toBeCloseTo(5000, -1);
  });
});
