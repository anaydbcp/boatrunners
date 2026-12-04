// Ship stats shared by the client and the server: how much punishment each hull takes, how many guns it carries,
// and how the pirates' ship classes fight. Keep this file dependency-free (types only from protocol).
import type { BoatKind } from "./protocol";

export interface ShipStats {
  /** ladder tier (1 small boats … 4 war junk) */
  tier: number;
  name: string;
  /** hull points */
  hp: number;
  /** cannons per side (0 = unarmed) */
  guns: number;
  /** seaworthiness: the roughest water she takes (0 sheltered … 1 open ocean; storms add to it) before she ships water */
  sea: number;
}

export const SHIP_STATS: Record<BoatKind, ShipStats> = {
  thung_chai: { tier: 1, name: "thúng chai", hp: 40, guns: 0, sea: 0.1 },
  rowboat: { tier: 1, name: "rowboat", hp: 60, guns: 0, sea: 0.18 },
  sailboat: { tier: 2, name: "sailboat", hp: 110, guns: 0, sea: 0.45 },
  junk: { tier: 3, name: "ghe bầu", hp: 200, guns: 1, sea: 0.75 },
  sloop: { tier: 3, name: "pirate ship", hp: 240, guns: 2, sea: 0.85 },
  war_junk: { tier: 4, name: "thuyền chiến", hp: 420, guns: 3, sea: 1.2 },
};

/** What the shipwright asks for a new hull (coins + materials); absent = not for sale (the free rowboat, prizes). */
export const SHIP_PRICE: Partial<Record<BoatKind, { coin: number; wood: number; rope: number; iron_ingot: number }>> = {
  junk: { coin: 450, wood: 40, rope: 12, iron_ingot: 4 },
  war_junk: { coin: 1400, wood: 90, rope: 24, iron_ingot: 14 },
};
/** What a hull is worth (for insurance): its price, or a fair value for boats bought elsewhere or taken as prizes. */
export const SHIP_VALUE: Record<BoatKind, number> = { rowboat: 0, thung_chai: 60, sailboat: 160, junk: 600, sloop: 900, war_junk: 1800 };
/** Insurance: this share of the hull's value covers one sinking (she's raised and waits at the shipwright). */
export const INSURANCE_RATE = 0.15;
export function insurancePremium(kind: BoatKind): number {
  return Math.max(10, Math.round(SHIP_VALUE[kind] * INSURANCE_RATE));
}
/** Coins to repair `missing` hull points at a shipwright. */
export function repairCost(missing: number): number {
  return Math.ceil(missing / 2);
}

export function maxHull(kind: BoatKind): number {
  return SHIP_STATS[kind]?.hp ?? 60;
}

/**
 * The pirates' ship classes (same order as the fleet's PIRATE_SHIPS on the client): hull points, cannons per side,
 * damage per cannonball, sailing speed when hunting (m/s), and the seconds between broadsides.
 */
export const PIRATE_CLASS = [
  { name: "raft", hp: 50, guns: 1, dmg: 6, speed: 5.5, reload: 6 },
  { name: "cutter", hp: 90, guns: 1, dmg: 8, speed: 8, reload: 5 },
  { name: "sloop", hp: 140, guns: 2, dmg: 9, speed: 7, reload: 5.5 },
  { name: "longship", hp: 180, guns: 2, dmg: 10, speed: 7.5, reload: 5 },
  { name: "galleon", hp: 300, guns: 3, dmg: 12, speed: 6.5, reload: 6 },
  { name: "flagship", hp: 450, guns: 4, dmg: 14, speed: 6, reload: 6.5 },
] as const;

/** A player cannonball's damage to a pirate hull. */
export const CANNONBALL_DMG = 22;
/** Muzzle speed (m/s) of every cannon. */
export const CANNON_SPEED = 48;
