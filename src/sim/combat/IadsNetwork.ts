/**
 * Integrated Air Defense System (IADS) network coordinator.
 *
 * Connects same-team SAM batteries, long-range VHF early-warning radars (Nebo-M), and friendly AWACS:
 *  1. Early-Warning Cue Handoff: VHF Nebo-M radars and alive friendly AWACS push detected hostile tracks to
 *     networked shooter batteries (S-400, S-300, Patriot, SA-11, SA-15, Pantsir) within 240 km.
 *  2. Pop-Up Ambush EMCON: When an alive friendly EW radar (`nebo`) or AWACS covers a sector, networked shooter
 *     batteries hold their search radars dark (`iadsAmbushHold`) until a cued hostile enters 90% of their
 *     engagement envelope — then snap active for a short-warning ambush.
 *  3. Radar Blinking: When an anti-radiation missile threatens one radar in a networked sector, it goes EMCON
 *     while an alternate networked site in the same sector immediately drops ambush hold to maintain coverage.
 */
import { Vec3 } from '../math/vec3';
import type { Battlespace } from './Battlespace';
import type { SamSite } from './SamSite';

const LINK_RANGE_M = 240000;

export class IadsNetwork {
  /** Number of early-warning cue handoffs delivered (diagnostics / tests). */
  handoffCount = 0;
  /** Number of sector radar-blinking handovers executed (diagnostics / tests). */
  blinkHandovers = 0;

  reset(): void {
    this.handoffCount = 0;
    this.blinkHandovers = 0;
  }

  update(world: Battlespace): void {
    if (world.sams.length === 0) return;
    const teams = new Set<number>();
    for (const s of world.sams) if (!s.destroyed) teams.add(s.team);

    for (const team of teams) {
      const teamSams = world.sams.filter((s) => s.team === team && !s.destroyed);
      if (teamSams.length < 1) continue;
      const ewNodes = teamSams.filter((s) => s.system.id === 'nebo' && s.searchRadarOn);
      const teamAwacs = world.awacs.filter((a) => a.team === team && a.radarActive);
      const hasEwCoverage = ewNodes.length > 0 || teamAwacs.length > 0;

      // Collect sector-wide early-warning picture from active Nebo-M VHF radars, friendly AWACS, and active strategic search radars
      const cues: { target: typeof world.aircraft[number]; pos: Vec3; vel: Vec3; origin: Vec3 }[] = [];
      for (const s of teamSams) {
        if (!s.searchRadarOn || !s.radarPos) continue;
        for (const c of s.searchContacts()) cues.push({ target: c.target, pos: c.pos, vel: c.vel, origin: s.radarPos });
      }
      for (const a of teamAwacs) {
        for (const t of a.tracks) cues.push({ target: t.target, pos: t.position, vel: t.velocity, origin: a.pos });
      }

      // Check which radars are currently under active ARM attack or EMCON blink
      const armThreatened = new Set<SamSite>();
      for (const bomb of world.ground.bombs) {
        if (bomb.dead || bomb.data.guidance?.type !== 'arm' || !bomb.locked) continue;
        const victim = teamSams.find((s) => s.parts.some((p) => p.target === bomb.locked));
        if (victim) armThreatened.add(victim);
      }

      // Coordinate shooter batteries: cue handoff + pop-up ambush EMCON + radar blinking handover
      const shooters = teamSams.filter((s) => s.system.maxTracks > 0 && !s.system.passiveIr);
      for (const site of shooters) {
        const sitePos = site.radarPos;
        if (!sitePos) continue;
        let hostileInKillZone = false;
        let receivedCue = false;
        for (const cue of cues) {
          if (Vec3.sub(cue.origin, sitePos).length() > LINK_RANGE_M) continue;
          site.injectIadsCue(cue.target, cue.pos, cue.vel);
          receivedCue = true;
          const range = Vec3.sub(cue.pos, sitePos).length();
          if (range <= site.system.maxRange_m * 0.92 && -cue.pos.z <= site.system.maxAlt_m * 1.05) {
            hostileInKillZone = true;
          }
        }
        if (receivedCue) this.handoffCount++;

        // Radar blinking: if a peer shooter or EW radar in this sector is blinking under ARM attack, wake up as backup!
        const sectorPeerSilent = teamSams.some(
          (peer) => peer !== site && !peer.system.passiveIr && peer.radarPos && Vec3.sub(peer.radarPos, sitePos).length() <= LINK_RANGE_M
            && (armThreatened.has(peer) || (peer.silent && !peer.iadsAmbushHold)),
        );

        // Only apply pop-up ambush EMCON when dedicated EW coverage (Nebo-M VHF or friendly AWACS) exists on this team
        // so standalone SA-11/SA-15/S-400 batteries behave normally without needing an EW radar.
        if (hasEwCoverage && !sectorPeerSilent) {
          const shouldHoldDark = !hostileInKillZone && site.channels.length === 0
            && !world.missiles.some((m) => m.owner === site && !m.dead);
          site.setAmbushHold(shouldHoldDark);
        } else {
          if (site.iadsAmbushHold && sectorPeerSilent) this.blinkHandovers++;
          site.setAmbushHold(false);
        }
      }
    }
  }
}
