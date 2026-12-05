// The plan of a castle (both kinds share it): every measurement the builder (world/Palace.ts), the loot and the
// residents (game/Castles.ts) and the garrison (game/Wildlife.ts) agree on. Pure numbers, no three.js.
//
// Local frame: x across the front, z towards the main gate (+z), y up from the castle's level ground.
//
//   ┌──────────────── back wall (gate only if spec.backGate) ────────────────┐
//   │  side court │  inner city terrace (+3 m): pagoda · garden · bell tower   │ side court │
//   │  barracks   │      great hall on its platform (+4.6 m)                   │ barracks   │
//   │             │   side pavilion        courtyard        side pavilion     │            │
//   │             └──────────── ceremonial gate · grand stairs ───────────────┘            │
//   │ flag tower      plaza (market, notice board)                long houses             │
//   │ long houses     lotus ponds · processional avenue · nine cannons                    │
//   └────────────────────────── gatehouse (pavilion on top) ──────────────────────────────┘
//
// Ramparts are 9 m high and 6 m thick with a walkway on top, reached by stairs inside the walls; corner bastions
// carry towers with a room at rampart level; buttress towers stand out from the walls.
import { CASTLES, castleLevel, type CastleSpec } from "./mainland";
import { arenaGround } from "./arenaLayout";

export const RAMPART = 9.12; // top of the wall walk
export const TER = 3.12; // the inner city terrace
export const HALL = 4.62; // the great hall's platform
export const GATE_TOP = 12.12; // top of the gatehouse

export interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}
export interface Floor extends Rect {
  y: number;
  /** a ramp: y at z0 … y1 at z1 */
  y1?: number;
}

export interface Layout {
  hw: number;
  hd: number;
  T: number;
  /** inner faces of the walls */
  hwi: number;
  hdi: number;
  gateW: number;
  backGateW: number;
  /** the inner city terrace */
  ix: number;
  tz0: number;
  tz1: number;
  /** the hall platform and the hall itself */
  hallP: Rect;
  hall: Rect;
  pavX: number;
  pavZ: number;
  pagoda: { x: number; z: number };
  bell: { x: number; z: number };
  flag: { x: number; z: number };
  ponds: Rect[];
  longHouses: { x: number; z: number }[];
  barracks: { x: number; z: number }[];
  /** where the main village street runs out from the gate, and how long it is */
  avenue: number;
}

const even = (v: number) => Math.round(v / 2) * 2;

export function layoutOf(c: CastleSpec): Layout {
  const hw = c.w / 2, hd = c.d / 2, T = 6;
  const hwi = hw - T, hdi = hd - T;
  const ix = even(hw * 0.62);
  const tz1 = -12, tz0 = -even(hdi - 10);
  const hallP = { x0: -24, x1: 24, z0: -54, z1: -28 };
  const boss = c.kind === "boss";
  return {
    hw, hd, T, hwi, hdi,
    gateW: boss ? 36 : 40,
    backGateW: 20,
    ix, tz0, tz1,
    hallP,
    hall: { x0: boss ? -14 : -16, x1: boss ? 14 : 16, z0: -50, z1: -34 },
    pavX: ix - 12,
    pavZ: boss ? -30 : -40,
    pagoda: { x: -(ix - 10), z: tz0 + 9 },
    bell: { x: ix - 10, z: tz0 + 9 },
    flag: { x: -(hwi - 22), z: hdi - 30 },
    ponds: [-1, 1].map((s) => ({ x0: s < 0 ? -28 : 16, x1: s < 0 ? -16 : 28, z0: 26, z1: 42 })),
    longHouses: [-1, 1].map((s) => ({ x: s * (hwi - 9), z: 10 })),
    barracks: [-1, 1].map((s) => ({ x: s * even(ix + (hwi - ix) / 2), z: (tz0 + tz1) / 2 })),
    avenue: boss ? 90 : 165,
  };
}

/** Walkable raised floors (terrace, hall platform, the grand stairs as a ramp), local. */
export function floorsOf(c: CastleSpec): Floor[] {
  const L = layoutOf(c);
  return [
    { x0: -L.ix, x1: L.ix, z0: L.tz0, z1: L.tz1, y: TER },
    { ...L.hallP, y: HALL },
    { x0: -6, x1: 6, z0: L.tz1, z1: L.tz1 + 6, y: TER, y1: 0 },
    { x0: -5, x1: 5, z0: L.hallP.z1, z1: L.hallP.z1 + 4, y: HALL, y1: TER },
  ];
}

export function toWorld(c: CastleSpec, lx: number, lz: number) {
  const co = Math.cos(c.yaw), s = Math.sin(c.yaw);
  return { x: c.x + lx * co + lz * s, z: c.z - lx * s + lz * co };
}

/** Height above the ground of the raised castle floors at a world point (null: not on one). */
export function castleFloorAt(x: number, z: number): number | null {
  for (const c of CASTLES) {
    const dx = x - c.x, dz = z - c.z;
    if (dx * dx + dz * dz > 120 * 120) continue;
    const co = Math.cos(c.yaw), s = Math.sin(c.yaw);
    const lx = dx * co - dz * s, lz = dx * s + dz * co;
    let best: number | null = null;
    for (const f of floorsOf(c)) {
      if (lx < f.x0 || lx > f.x1 || lz < f.z0 || lz > f.z1) continue;
      const y = f.y1 === undefined ? f.y : f.y + ((lz - f.z0) / (f.z1 - f.z0)) * (f.y1 - f.y);
      if (best === null || y > best) best = y;
    }
    if (best !== null) return castleLevel(c) + best;
  }
  return null;
}

/** A loot chest: local position (y = floor height), facing, and whether it's the warlord's treasure. */
export interface LootSpot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  where: string;
  vault?: boolean;
}

export function lootSpotsOf(c: CastleSpec): LootSpot[] {
  const L = layoutOf(c);
  const out: LootSpot[] = [];
  // the tower rooms at the four corners, up on the ramparts
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) out.push({ x: sx * (L.hw + 1.4), y: RAMPART, z: sz * (L.hd + 1.4), yaw: sx < 0 ? Math.PI / 2 : -Math.PI / 2, where: "a corner tower" });
  // upstairs in the two pavilions of the inner city
  for (const s of [-1, 1]) out.push({ x: s * (L.pavX + 2.6), y: TER + 3, z: L.pavZ - 3.4, yaw: -s * Math.PI / 2, where: "a pavilion's upper floor" });
  // on top of the flag tower, and in the gatehouse pavilion
  out.push({ x: L.flag.x + 1.5, y: RAMPART, z: L.flag.z - 2, yaw: 0, where: "the flag tower" });
  out.push({ x: L.gateW / 2 - 10.5, y: GATE_TOP, z: L.hd - 6, yaw: Math.PI, where: "the gate pavilion" });
  // in the great hall, beside the throne; at the foot of the pagoda
  out.push({ x: -9, y: HALL, z: L.hall.z0 + 2.2, yaw: 0, where: "the great hall" });
  out.push({ x: L.pagoda.x + 6, y: TER, z: L.pagoda.z - 3, yaw: -Math.PI / 2, where: "the pagoda garden" });
  // inside the barracks doorway
  for (const s of [-1, 1]) out.push({ x: L.barracks[s < 0 ? 0 : 1].x - s * 3.2, y: 0, z: L.barracks[0].z + 8.5, yaw: s * Math.PI / 2, where: "the barracks" });
  if (c.kind === "boss") out.push({ x: 0, y: HALL, z: L.hall.z0 + 1.3, yaw: 0, where: "the warlord's treasure", vault: true });
  return out;
}

/** The warlord's post (local): on the hall platform before the doors. */
export function bossSpot(c: CastleSpec) {
  const L = layoutOf(c);
  return { x: 0, z: L.hallP.z1 - 3 };
}

/** The garrison's posts (local): at the gate, about the courts, on the terrace and before the hall. */
export function guardSpotsOf(c: CastleSpec): { x: number; z: number }[] {
  const L = layoutOf(c);
  const p: [number, number][] = [
    [-7, L.hdi - 10], [7, L.hdi - 10],
    [-22, 46], [24, 40], [-34, 10], [32, 14],
    [-14, -20], [14, -20], [-(L.pavX - 8), L.pavZ + 6], [L.pavX - 8, L.pavZ + 6],
    [-12, L.hallP.z1 - 2], [12, L.hallP.z1 - 2],
    [-4, L.hd + 12], [4, L.hd + 16],
  ];
  return p.map(([x, z]) => ({ x, z }));
}

/** Open ground the townsfolk stroll about (local rects; y = floor height). */
export function folkRegionsOf(c: CastleSpec): (Rect & { y: number })[] {
  const L = layoutOf(c);
  return [
    { x0: -26, x1: 26, z0: -3, z1: 20, y: 0 }, // the plaza
    { x0: -3, x1: 3, z0: 20, z1: L.hdi - 12, y: 0 }, // the processional way
    { x0: 34, x1: 66, z0: 2, z1: 60, y: 0 },
    { x0: -62, x1: -36, z0: 2, z1: 34, y: 0 },
    { x0: -26, x1: 26, z0: -27, z1: -15, y: TER }, // the inner courtyard
    { x0: -4, x1: 4, z0: L.hd + 30, z1: L.hd + 30 + L.avenue * 0.8, y: 0 }, // the village street outside the gate
    { x0: -L.hw - 40, x1: L.hw + 40, z0: L.hd + 32, z1: L.hd + 36, y: 0 }, // the lane round the moat (front)
  ];
}

/**
 * What the ground looks like on a castle's levelled land: 2 = packed earth / paving (inside the walls, the village
 * streets), 1 = grass (the village yards, the courts' lawns), 3 = scorched earth (round a boss castle), 0 = not castle
 * land.
 */
export function castleGround(x: number, z: number): 0 | 1 | 2 | 3 {
  const ag = arenaGround(x, z);
  if (ag) return ag;
  for (const c of CASTLES) {
    const dx = x - c.x, dz = z - c.z;
    if (dx * dx + dz * dz > (c.flat + 10) * (c.flat + 10)) continue;
    const co = Math.cos(c.yaw), s = Math.sin(c.yaw);
    const lx = dx * co - dz * s, lz = dx * s + dz * co;
    const hw = c.w / 2, hd = c.d / 2;
    const boss = c.kind === "boss";
    if (Math.abs(lx) < hw + 4 && Math.abs(lz) < hd + 4) return boss ? (Math.abs(lx) < 6 ? 2 : 3) : Math.abs(lx) < 8 || Math.abs(lx) > hw - 8 || Math.abs(lz) > hd - 8 ? 2 : 1; // lawns, a path along the walls and up the middle
    const L = layoutOf(c);
    if (Math.abs(lx) < 5 && (lz > 0 ? lz < hd + 30 + L.avenue + 30 : lz > -(hd + 30 + L.avenue * 0.7))) return 2; // the streets out of the gates
    const ring = Math.max(Math.abs(lx) - hw, Math.abs(lz) - hd);
    if (ring > 31 && ring < 37) return 2; // the lane round the moat
    if (boss) return Math.hypot(dx, dz) < c.flat * 0.85 ? 3 : 0;
    return 1;
  }
  return 0;
}
