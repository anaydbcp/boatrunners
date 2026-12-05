// The fighting arenas (võ đài): a colosseum on the levelled land beside each of the two great village castles.
// Pure numbers, no three.js: the builder (world/Arena.ts), the ground painter (castleLayout.castleGround), the
// village planner (world/Palace.ts keeps its houses clear) and the bouts (game/Arenas.ts) all agree on these.
//
// Arena-local frame: origin at the centre of the ring on the ground, +z towards the main gate (which faces the
// castle), x across. Seen from above:
//
//                   main gate (+z): the arena master's table, stalls, flags
//          ┌─────────────────────────────────────────────────────────┐
//          │  outer wall (crenellated, banners, torches, lantern poles)│
//   royal  │   three tiers of benches (the crowd sits here)           │ training
//   box -x │      barrier ── the ring (packed earth, 13.5 m) ──       │ yard +x
//          │                                                         │
//          └─────────────────────────────────────────────────────────┘
//                 champions' gate (−z): their camp, weapon racks
import { CASTLES, castleLevel, type CastleSpec } from "./mainland";

/** The fighting floor: bouts are fought (and the ring rules hold) inside this radius. */
export const RING = 13.5;
/** the low barrier round the ring (its inner face) */
export const BARRIER = 14.2;
export const BARRIER_H = 1.4;
/** the stands: three tiers, each this deep and this much higher than the last */
export const TIER0 = 14.7;
export const TIER_D = 2.4;
export const TIER_H = 0.9;
export const TIERS = 3;
/** the outer wall (inner face), and how high it stands */
export const OUTER = TIER0 + TIERS * TIER_D;
export const OUTER_H = TIERS * TIER_H + 1.9;
/** the two gates through the stands: half their width */
export const GATE_HW = 2.2;
/** everything the arena covers, its yards and stalls included (houses keep clear of this) */
export const FOOTPRINT = 36;

export interface ArenaSpec {
  id: string;
  name: string;
  /** the castle it belongs to, and where it stands in that castle's frame */
  castle: string;
  lx: number;
  lz: number;
}

export const ARENAS: ArenaSpec[] = [
  { id: "cs", name: "Võ Đài Châu Sa", castle: "cs", lx: 212, lz: 0 },
  { id: "bt", name: "Đấu Trường Ba Tơ", castle: "bt", lx: 212, lz: 0 },
];

export interface ArenaPlace {
  spec: ArenaSpec;
  castle: CastleSpec;
  /** centre (world) and ground level */
  x: number;
  z: number;
  y: number;
  /** yaw of the arena frame: its +z (the main gate) looks back at the castle */
  yaw: number;
}

const places = new Map<string, ArenaPlace>();
/** Where an arena is in the world. */
export function arenaPlace(a: ArenaSpec): ArenaPlace {
  let p = places.get(a.id);
  if (p) return p;
  const c = CASTLES.find((q) => q.id === a.castle)!;
  const co = Math.cos(c.yaw), s = Math.sin(c.yaw);
  const x = c.x + a.lx * co + a.lz * s, z = c.z - a.lx * s + a.lz * co;
  // +z of the arena points from its centre to the castle's
  const yaw = Math.atan2(c.x - x, c.z - z);
  p = { spec: a, castle: c, x, z, y: castleLevel(c), yaw };
  places.set(a.id, p);
  return p;
}
export function allArenas(): ArenaPlace[] {
  return ARENAS.map(arenaPlace);
}

/** World → arena frame. */
export function arenaLocal(p: ArenaPlace, x: number, z: number) {
  const dx = x - p.x, dz = z - p.z, co = Math.cos(p.yaw), s = Math.sin(p.yaw);
  return { lx: dx * co - dz * s, lz: dx * s + dz * co };
}
/** Arena frame → world. */
export function arenaWorld(p: ArenaPlace, lx: number, lz: number) {
  const co = Math.cos(p.yaw), s = Math.sin(p.yaw);
  return { x: p.x + lx * co + lz * s, z: p.z - lx * s + lz * co };
}

/** The arena whose ring (r < RING + `margin`) contains (x, z), or null. */
export function ringAt(x: number, z: number, margin = 0): ArenaPlace | null {
  for (const p of allArenas()) if (Math.hypot(x - p.x, z - p.z) < RING + margin) return p;
  return null;
}

/** how far the road runs from the arena's centre towards the castle (through the ring of houses to the moat lane) */
export const ROAD = 80;

/** Is (x, z) on an arena's grounds or its road (houses keep off)? */
export function onArenaGrounds(x: number, z: number, margin = 0) {
  for (const a of ARENAS) {
    const p = arenaPlace(a);
    if (Math.hypot(x - p.x, z - p.z) < FOOTPRINT + margin) return true;
    const { lx, lz } = arenaLocal(p, x, z);
    if (Math.abs(lx) < 5 + margin && lz > 0 && lz < ROAD) return true;
  }
  return false;
}

/**
 * The arena's ground for the terrain painter: 2 = packed earth (the ring, the forecourt, the road to the castle
 * lane, the training yard), 1 = grass under the stands and round about, 0 = not arena land.
 */
export function arenaGround(x: number, z: number): 0 | 1 | 2 {
  for (const a of ARENAS) {
    const p = arenaPlace(a);
    const dx = x - p.x, dz = z - p.z;
    if (dx * dx + dz * dz > 80 * 80) continue;
    const { lx, lz } = arenaLocal(p, x, z);
    const r = Math.hypot(lx, lz);
    if (r < BARRIER + 0.3) return 2; // the ring
    if (Math.abs(lx) < 4.5 && lz > -FOOTPRINT && lz < ROAD) return 2; // the gates, and the road out to the castle lane
    if (r > OUTER && r < OUTER + 9 && lz > 4) return 2; // the forecourt
    if (lx > OUTER - 2 && lx < OUTER + 14 && Math.abs(lz) < 10) return 2; // the training yard
    if (r < OUTER + 0.5) return 1;
  }
  return 0;
}
