/**
 * What a warhead does to what it lands beside, from its charge (kg of TNT equivalent) and the target's protection:
 *  - blast: the peak incident overpressure of a surface burst (the charge counted ×1.8 for the ground's reflection) at
 *    the scaled distance Z = R / W^⅓ — Mills' (1987) fit to the Kingery–Bulmash curves, P = 1772/Z³ − 114/Z² + 108/Z
 *    kPa — against the pressure that wrecks the class (a truck ~35 kPa, a lightly armoured carrier ~150 kPa, a tank's
 *    hull and running gear ~3 MPa, i.e. a near-direct hit; a concrete bunker ~5 MPa);
 *  - fragments: the casing's splinters riddle soft vehicles out to several times the blast radius (≈ 9 W^⅓ m) and
 *    light armour closer in (≈ 3.5 W^⅓ m); they do nothing to a tank or a bunker;
 *  - a shaped charge (the Maverick's) that strikes an armoured vehicle penetrates it whatever its armour.
 * The damage is a fraction of the target's strength: (P / P_kill)^1.8 or the fragment share, whichever is larger,
 * capped at one; a building takes at most a share in proportion to the charge (one 500 lb bomb wrecks part of a
 * warehouse, a 2000 lb one the whole). Cannon fire hurts by calibre: anything on soft skin, 25–30 mm API light
 * armour, hardly a tank. Engineering estimates for a game, not a weapons-effects model.
 */
export type Armour = 'soft' | 'light' | 'heavy' | 'structure' | 'hardened';
export type Warhead = 'blast-frag' | 'shaped';

/** the overpressure (kPa) that wrecks each class */
export const KILL_PRESSURE_KPA: Record<Armour, number> = { soft: 35, light: 150, heavy: 3000, structure: 60, hardened: 5000 };
/** how far fragments reach (× W^⅓, m) and the share of the target's strength they take at point blank */
const FRAGMENTS: Record<Armour, [number, number]> = { soft: [9, 0.75], light: [3.5, 0.45], heavy: [0, 0], structure: [0, 0], hardened: [0, 0] };

/** peak incident overpressure (kPa) at `range_m` from a `charge_kg` TNT-equivalent surface burst */
export function overpressure(range_m: number, charge_kg: number): number {
  const Z = Math.max(range_m, 0.3) / Math.cbrt(Math.max(charge_kg, 0.01) * 1.8);
  return Math.max(0, 1772 / Z ** 3 - 114 / Z ** 2 + 108 / Z);
}

/** the share (0..1) of a target's strength a burst `range_m` from its surface takes */
export function blastDamage(range_m: number, charge_kg: number, armour: Armour, warhead: Warhead = 'blast-frag', direct = false): number {
  if (direct && warhead === 'shaped' && armour !== 'hardened' && armour !== 'structure') return 1;
  const blast = Math.min(1, (overpressure(direct ? 0.3 : range_m, charge_kg) / KILL_PRESSURE_KPA[armour]) ** 1.8);
  const [reach, share] = FRAGMENTS[armour], rf = reach * Math.cbrt(charge_kg);
  const frag = rf > 0 && range_m < rf ? share * (1 - range_m / rf) ** 1.5 : 0;
  const d = Math.max(blast, frag);
  return armour === 'structure' ? Math.min(d, Math.min(1, charge_kg / 150)) : d;
}

/** the share of a cannon round's nominal damage an armour class takes from a `calibre_mm` round */
export function gunEffect(armour: Armour, calibre_mm: number): number {
  switch (armour) {
    case 'soft': return 1;
    case 'light': return calibre_mm >= 30 ? 0.6 : calibre_mm >= 25 ? 0.45 : calibre_mm >= 20 ? 0.2 : 0.05;
    case 'heavy': return calibre_mm >= 30 ? 0.04 : 0;
    case 'structure': return 0.3;
    case 'hardened': return 0;
  }
}
