// The Vietnamese mainland (Quảng Ngãi coast) west of Lý Sơn, as a pure height/biome function of world position.
// Geography, scaled down: a long sandy coast running north–south, rice-paddy plains, three rivers flowing east
// from the Trường Sơn foothills (Trà Bồng in the north, Trà Khúc past Quảng Ngãi town, Sông Vệ in the south),
// the An Khê coastal lagoon, a lake up the Trà Khúc's tributary, and Núi Ấn standing over the town.
// Rivers and lagoons are carved below sea level, so the ocean fills them: you can row up them.
// Units: metres; x east, z south; sea level 0.
import { makeNoise, smoothstep } from "./noise";

type P = [number, number];

export interface River {
  name: string;
  pts: P[];
  /** channel width at the mouth / at the source */
  wMouth: number;
  wSource: number;
}

/** Rivers run from the mountains (first point) to the sea (last point). */
export const RIVERS: River[] = [
  { name: "Sông Trà Khúc", wMouth: 95, wSource: 38, pts: [[-3900, -620], [-3400, -430], [-3000, -520], [-2600, -300], [-2180, -380], [-1850, -190], [-1560, -230], [-1300, -120], [-1020, -100]] },
  { name: "Sông Vệ", wMouth: 64, wSource: 28, pts: [[-3550, 1520], [-3050, 1360], [-2650, 1460], [-2250, 1260], [-1850, 1310], [-1450, 1160], [-1030, 1190]] },
  { name: "Sông Trà Bồng", wMouth: 58, wSource: 26, pts: [[-3350, -2230], [-2850, -2010], [-2350, -2110], [-1950, -1860], [-1550, -1910], [-1080, -1760]] },
  // tributary of the Trà Khúc through Hồ Núi Ngang
  { name: "Suối Núi Ngang", wMouth: 34, wSource: 22, pts: [[-2860, 980], [-2700, 650], [-2480, 300], [-2180, -380]] },
  // inlets connecting the lagoons to the sea
  { name: "Cửa An Khê", wMouth: 44, wSource: 44, pts: [[-1380, -1150], [-1080, -1260]] },
  { name: "Cửa Nước Mặn", wMouth: 40, wSource: 40, pts: [[-1460, 2050], [-1060, 2120]] },
];

export interface Lake {
  name: string;
  sub: string;
  x: number;
  z: number;
  rx: number;
  rz: number;
  rot: number;
}

export const LAKES: Lake[] = [
  { name: "Đầm An Khê", sub: "Đầm phá · coastal lagoon", x: -1400, z: -1150, rx: 380, rz: 170, rot: 0.3 },
  { name: "Đầm Nước Mặn", sub: "Đầm · salt lagoon", x: -1470, z: 2050, rx: 300, rz: 140, rot: -0.2 },
  { name: "Hồ Núi Ngang", sub: "Hồ · mountain lake", x: -2700, z: 650, rx: 260, rz: 180, rot: 0.6 },
];

/** Quảng Ngãi town: on the north bank of the Trà Khúc, below Núi Ấn. */
export const TOWN = { name: "Quảng Ngãi", x: -1640, z: -330, r: 120 };

/** Đảo Hải Tặc: the pirates' island off the north coast, with their fortress on the hill. */
export const PIRATE_ISLE = { name: "Đảo Hải Tặc", x: -800, z: -2300, r: 150, fort: { x: -800, z: -2330 }, dock: { x: -800, z: -2140 } };
/** Signed distance to the pirate isle's shore (+ inside), with a wobbly coastline. */
export function pirateIsleDist(x: number, z: number) {
  const dx = x - PIRATE_ISLE.x, dz = z - PIRATE_ISLE.z;
  const a = Math.atan2(dz, dx);
  const r = PIRATE_ISLE.r * (1 + 0.14 * Math.sin(a * 3 + 1) + 0.08 * Math.sin(a * 7));
  return r - Math.hypot(dx, dz);
}

/** Smaller settlements (each on its own levelled terrace). */
export const VILLAGES = [
  { id: "cd", name: "Cửa Đại", sub: "Làng chài · fishing village", x: -1130, z: -232, r: 48, kind: "fishing" as const },
  { id: "nn", name: "Núi Ngang", sub: "Xóm · hill hamlet by the lake", x: -2715, z: 400, r: 42, kind: "hamlet" as const },
  { id: "nh", name: "Nghĩa Hành", sub: "Làng · rice-farming village & terraces", x: -2250, z: 120, r: 58, kind: "farming" as const },
  { id: "st", name: "Sơn Tịnh", sub: "Làng · rice-farming village", x: -2050, z: -1420, r: 58, kind: "farming" as const },
  { id: "cs", name: "Thành Châu Sa", sub: "Thành · the old citadel, a trading hub", x: -2150, z: -700, r: 78, kind: "palace" as const },
  { id: "bt", name: "Phủ Ba Tơ", sub: "Phủ · palace of the highlands, a trading hub", x: -3200, z: 100, r: 78, kind: "palace" as const },
  // boss castles (see BOSS_CASTLES): listed here for their names on the map and their level terrace
  { id: "hl", name: "Thành Hắc Long", sub: "Thành giặc · the pirate warlord's citadel — beware", x: -1480, z: -2760, r: 95, kind: "fortress" as const },
  { id: "sh", name: "Thành Sa Huỳnh", sub: "Thành ma · the drowned citadel — beware", x: -1480, z: 2780, r: 95, kind: "fortress" as const },
];

/**
 * Castles. Village castles (PALACES: Thành Châu Sa, Phủ Ba Tơ) are friendly Huế-style citadels in gold and red
 * lacquer, full of townsfolk, with a huge village spreading out round their moat. Boss castles (BOSS_CASTLES) are
 * seized citadels in black stone and crimson, held by a warlord and his guards, with the burnt ruins of their
 * village outside. Compound centre, facing (yaw: the main gate looks along +z rotated by yaw), wall-to-wall size
 * (w across the front, d deep), how far out the ground is levelled (`flat`) and which other walls have a gate.
 * Built by world/Palace.ts (layout in world/castleLayout.ts).
 */
export type CastleKind = "village" | "boss";
export interface CastleSpec {
  id: string;
  name: string;
  kind: CastleKind;
  x: number;
  z: number;
  yaw: number;
  w: number;
  d: number;
  flat: number;
  backGate: boolean;
}
export const PALACES: CastleSpec[] = [
  { id: "cs", name: "Thành Châu Sa", kind: "village", x: -2150, z: -700, yaw: 0, w: 200, d: 170, flat: 290, backGate: true },
  { id: "bt", name: "Phủ Ba Tơ", kind: "village", x: -3200, z: 100, yaw: Math.PI / 2, w: 200, d: 170, flat: 290, backGate: false },
];
export const BOSS_CASTLES: CastleSpec[] = [
  { id: "hl", name: "Thành Hắc Long", kind: "boss", x: -1480, z: -2760, yaw: Math.PI / 2, w: 170, d: 150, flat: 200, backGate: false },
  { id: "sh", name: "Thành Sa Huỳnh", kind: "boss", x: -1480, z: 2780, yaw: Math.PI / 2, w: 170, d: 150, flat: 200, backGate: false },
];
export const CASTLES: CastleSpec[] = [...PALACES, ...BOSS_CASTLES];

/** World → a castle's local frame (x across, z towards the main gate). */
export function castleLocal(c: CastleSpec, x: number, z: number) {
  const dx = x - c.x, dz = z - c.z, co = Math.cos(c.yaw), s = Math.sin(c.yaw);
  return { lx: dx * co - dz * s, lz: dx * s + dz * co };
}
/** Distance outside a castle's wall rectangle (negative inside). */
function castleRectDist(c: CastleSpec, x: number, z: number) {
  const { lx, lz } = castleLocal(c, x, z);
  const qx = Math.abs(lx) - c.w / 2, qz = Math.abs(lz) - c.d / 2;
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0);
}
/** How far a moat's bed lies below the castle's level (its water stands 0.9 m below the level): deep enough to swim. */
export const MOAT_DEPTH = 3.4;
/** The moat's water surface at (x, z), or null away from any moat. */
export function moatWater(x: number, z: number): number | null {
  for (const c of CASTLES) if (Math.abs(x - c.x) < c.w / 2 + 30 && Math.abs(z - c.z) < c.w / 2 + 30 && castleMoat(c, x, z) > 0.05) return castleLevel(c) - 0.9;
  return null;
}
/** The moat round a castle (0..1 how deep, 0 on the causeways at the gates). */
export function castleMoat(c: CastleSpec, x: number, z: number): number {
  const r = castleRectDist(c, x, z);
  if (r < 7 || r > 25) return 0;
  const { lx, lz } = castleLocal(c, x, z);
  if (Math.abs(lx) < 7 && (lz > 0 || c.backGate)) return 0; // causeways to the gates
  return smoothstep(7, 10, r) * (1 - smoothstep(21, 24, r));
}
/** Inside a castle's levelled ground (its compound, moat and village). */
export function inCastleGround(x: number, z: number, margin = 0): CastleSpec | null {
  for (const c of CASTLES) if (Math.hypot(x - c.x, z - c.z) < c.flat + margin) return c;
  return null;
}

/** Inside a palace compound, a town or a village square: nothing wild grows there. */
export function builtUp(x: number, z: number, margin = 0): boolean {
  for (const p of CASTLES) if (Math.hypot(x - p.x, z - p.z) < p.flat * (p.kind === "village" ? 0.92 : 0.8) + margin || castleRectDist(p, x, z) < 30 + margin) return true;
  if (Math.hypot(x - TOWN.x, z - TOWN.z) < TOWN.r * 0.85 + margin) return true;
  for (const v of VILLAGES) if (v.kind !== "palace" && v.kind !== "fortress" && Math.hypot(x - v.x, z - v.z) < v.r * 0.75 + margin) return true;
  return false;
}

/** Rice terraces stepping down the hills around a farming village (0..1). */
export function terraceAt(x: number, z: number): number {
  const v = VILLAGES.find((q) => q.id === "nh")!;
  const r = Math.hypot(x - v.x, z - v.z);
  return smoothstep(v.r * 1.1, v.r * 1.5, r) * (1 - smoothstep(v.r * 3.6, v.r * 4.4, r));
}

/** Dirt roads (polylines): Quảng Ngãi east to Cửa Đại, and west over the Trà Khúc (bridge at x −2330) up to Núi Ngang. */
export const ROADS: P[][] = [
  [[TOWN.x + 85, TOWN.z], [-1450, -300], [-1300, -272], [-1190, -240], [-1150, -236]],
  [[TOWN.x - 70, TOWN.z], [-1900, -365], [-2100, -455], [-2330, -445], [-2330, -280], [-2430, 0], [-2585, 300], [-2680, 395]],
  // north from the west road up to Thành Châu Sa, and on to Sơn Tịnh
  [[-2100, -455], [-2130, -560], [-2150, -606]],
  [[-2150, -794], [-2120, -1000], [-2080, -1250], [-2055, -1380]],
  // east off the west road into Nghĩa Hành
  [[-2430, 0], [-2340, 60], [-2280, 110]],
  // from Núi Ngang west into the highlands to Phủ Ba Tơ
  [[-2700, 380], [-2900, 300], [-3050, 180], [-3062, 100], [-3106, 100]],
];
/** Where road 2 crosses the Trà Khúc (a plank bridge is built there). */
export const BRIDGE = { x: -2330, z0: -445, z1: -280, wet0: -398, wet1: -314 };

export function roadDist(x: number, z: number): number {
  let best = Infinity;
  for (const r of ROADS) for (let i = 1; i < r.length; i++) best = Math.min(best, segDist(x, z, r[i - 1], r[i]).d);
  return best;
}
const NUI_AN = { x: -1780, z: -700, h: 62, r: 170 };

export const MAINLAND_X = -900; // everything west of this is the mainland system's business

/** The coastline: x of the shore for a given z (it wanders but runs north–south). */
export function coastX(z: number) {
  return -1150 + 140 * Math.sin(z * 0.0011 + 0.6) + 70 * Math.sin(z * 0.0031 + 2.1) + 25 * Math.sin(z * 0.0093);
}

const { fbm, simplex } = makeNoise(20261201);
const ridged = (x: number, z: number) => 1 - Math.abs(simplex(x, z));

function segDist(x: number, z: number, a: P, b: P): { d: number; t: number } {
  const ex = b[0] - a[0], ez = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez)));
  return { d: Math.hypot(x - a[0] - ex * t, z - a[1] - ez * t), t };
}

/** Nearest river: distance to its centreline (with a gentle meander) and its half-width there. */
export function riverAt(x: number, z: number): { d: number; half: number; river: River | null } {
  let best = Infinity, half = 0, river: River | null = null;
  for (const r of RIVERS) {
    const n = r.pts.length;
    for (let i = 1; i < n; i++) {
      const s = segDist(x, z, r.pts[i - 1], r.pts[i]);
      // meander: wobble the centreline sideways with distance along the river
      const wob = 18 * Math.sin((x + z) * 0.012) + 10 * simplex(x * 0.006, z * 0.006);
      const d = Math.max(0, s.d - Math.abs(wob) * 0.4);
      if (d < best) {
        best = d;
        const along = (i - 1 + s.t) / (n - 1); // 0 at source, 1 at mouth
        half = (r.wSource + (r.wMouth - r.wSource) * along) / 2;
        river = r;
      }
    }
  }
  return { d: best, half, river };
}

/** Lake membership: elliptical radius (1 = shore). */
export function lakeAt(x: number, z: number): { n: number; lake: Lake | null } {
  let bn = Infinity, lake: Lake | null = null;
  for (const l of LAKES) {
    const dx = x - l.x, dz = z - l.z;
    const c = Math.cos(l.rot), s = Math.sin(l.rot);
    const u = dx * c + dz * s, v = -dx * s + dz * c;
    const a = Math.atan2(v, u);
    const n = Math.hypot(u / l.rx, v / l.rz) / (1 + 0.1 * Math.sin(a * 3 + l.x));
    if (n < bn) {
      bn = n;
      lake = l;
    }
  }
  return { n: bn, lake };
}

/** Mainland height (m). Offshore it's the continental shelf. */
export function mainlandHeight(x: number, z: number): number {
  const d = coastX(z) - x + fbm(x * 0.01, z * 0.01, 2) * 18; // + inland
  if (d < 0) {
    const sea = -0.5 - Math.min(-d * 0.05, 18) + fbm(x * 0.02, z * 0.02, 2) * 0.6;
    const pd = pirateIsleDist(x, z);
    if (pd < -80) return sea;
    // the pirate isle: beaches, a grassy hill, the fortress terrace on top
    let ih = -3 + smoothstep(-80, 0, pd) * 3.4 + smoothstep(0, 60, pd) * 10 + fbm(x * 0.03, z * 0.03, 2) * 1.2 * smoothstep(10, 40, pd);
    const rf = Math.hypot(x - PIRATE_ISLE.fort.x, z - PIRATE_ISLE.fort.z);
    ih += (11 - ih) * (1 - smoothstep(42, 70, rf)) * smoothstep(0, 30, pd);
    return Math.max(sea, ih);
  }
  let h = -0.5 + smoothstep(0, 38, d) * 2.4;
  h += smoothstep(30, 400, d) * (1.5 + 3 * (fbm(x * 0.004, z * 0.004, 3) * 0.5 + 0.5));
  h += smoothstep(500, 2300, d) * (14 + 34 * ridged(x * 0.0016, z * 0.0016) * (fbm(x * 0.002, z * 0.002, 2) * 0.5 + 0.7));
  h += smoothstep(2200, 3300, d) * (50 + 90 * ridged(x * 0.0011 + 5, z * 0.0011));
  h += fbm(x * 0.03, z * 0.03, 2) * 0.9 * smoothstep(40, 300, d);
  // the edge of the world: the high Trường Sơn to the west, steep ranges far north and south
  h += (smoothstep(-5300, -6200, x) + smoothstep(5300, 6000, Math.abs(z))) * (260 + 60 * ridged(x * 0.003, z * 0.003));
  h = baseHeight(x, z, d, h);
  // town and villages: level terraces
  const rt = Math.hypot(x - TOWN.x, z - TOWN.z);
  h += (3.2 - h) * (1 - smoothstep(TOWN.r * 0.7, TOWN.r * 1.4, rt));
  for (const v of VILLAGES) {
    const rv = Math.hypot(x - v.x, z - v.z);
    if (rv < v.r * 1.5) h += (villageLevel(v) - h) * (1 - smoothstep(v.r * 0.7, v.r * 1.5, rv));
  }
  // castles: their compound, moat and village on one wide level (the beach in front of a coastal one is kept)
  for (const c of CASTLES) {
    const rc = Math.hypot(x - c.x, z - c.z);
    if (rc > c.flat + 130) continue;
    h += (castleLevel(c) - h) * (1 - smoothstep(c.flat, c.flat + 120, rc)) * smoothstep(8, 60, d);
    h -= MOAT_DEPTH * castleMoat(c, x, z);
  }
  // rice terraces: the hillside steps down in flat paddies with short earth risers
  const tw = terraceAt(x, z);
  if (tw > 0 && h > 1.5) {
    const step = 1.3, q = h / step, f = q - Math.floor(q);
    const stepped = (Math.floor(q) + smoothstep(0.8, 1, f)) * step;
    h += (stepped - h) * tw;
  }
  // roads: soften the ground along them (a gentle cut through hills)
  const rd = roadDist(x, z);
  if (rd < 9 && !inCastleGround(x, z, 40)) h += (Math.min(h, 2 + (h - 2) * 0.85) - h) * (1 - smoothstep(3, 9, rd));
  // bridge approaches: ramp the banks down to the plank deck (1.25 m) so you can walk straight on
  const bd = Math.abs(x - BRIDGE.x);
  if (bd < 9 && z > BRIDGE.z0 && z < BRIDGE.z1) {
    const off = z < BRIDGE.wet0 ? BRIDGE.wet0 - z : z > BRIDGE.wet1 ? z - BRIDGE.wet1 : 0;
    const target = 1.2 + off * 0.08;
    if (h > target) h += (target - h) * (1 - smoothstep(4, 9, bd));
  }
  // river valleys: a flat floodplain either side, then the channel below sea level
  const rv = riverAt(x, z);
  if (rv.river) {
    const valley = 70 + Math.min(d, 2500) * 0.09;
    const f = 1 - smoothstep(rv.half, rv.half + valley, rv.d);
    h += (1.3 + rv.d * 0.004 - h) * f * 0.92;
    if (rv.d < rv.half) h = Math.min(h, -0.5 - 3.2 * (1 - smoothstep(rv.half * 0.4, rv.half, rv.d)));
  }
  // lagoons and lakes, ringed by a low shore
  const lk = lakeAt(x, z);
  if (lk.lake) {
    if (lk.n < 1) h = Math.min(h, -0.6 - 2.4 * (1 - lk.n * lk.n));
    else h += (1.2 - h) * (1 - smoothstep(1, 1.45, lk.n)) * 0.9;
  }
  return h;
}

/** Núi Ấn on top of the raw land. */
function baseHeight(x: number, z: number, _d: number, h: number) {
  const ra = Math.hypot(x - NUI_AN.x, z - NUI_AN.z);
  return h + NUI_AN.h * Math.exp(-(ra * ra) / (2 * NUI_AN.r * NUI_AN.r)) * (0.85 + 0.15 * ridged(x * 0.01, z * 0.01));
}

/** Raw height before terraces/rivers (used to pick each village's level). */
function rawHeight(x: number, z: number) {
  const d = coastX(z) - x + fbm(x * 0.01, z * 0.01, 2) * 18;
  if (d < 0) return 0;
  let h = -0.5 + smoothstep(0, 38, d) * 2.4;
  h += smoothstep(30, 400, d) * (1.5 + 3 * (fbm(x * 0.004, z * 0.004, 3) * 0.5 + 0.5));
  h += smoothstep(500, 2300, d) * (14 + 34 * ridged(x * 0.0016, z * 0.0016) * (fbm(x * 0.002, z * 0.002, 2) * 0.5 + 0.7));
  h += smoothstep(2200, 3300, d) * (50 + 90 * ridged(x * 0.0011 + 5, z * 0.0011));
  return baseHeight(x, z, d, h);
}
const levels = new Map<string, number>();
/** The level a castle (and its village) is built on. */
export function castleLevel(c: CastleSpec) {
  const v = VILLAGES.find((q) => q.id === c.id);
  return v ? villageLevel(v) : 3;
}
function villageLevel(v: (typeof VILLAGES)[number]) {
  let l = levels.get(v.id);
  if (l === undefined) levels.set(v.id, (l = Math.max(2, Math.min(rawHeight(v.x, v.z), v.kind === "palace" || v.kind === "farming" ? 60 : 6))));
  return l;
}

/** Distance (m) to the nearest water's edge, + on land (sea, rivers and lakes count). */
export function mainlandCoast(x: number, z: number): number {
  const d = coastX(z) - x;
  if (d < 0) return pirateIsleDist(x, z);
  const rv = riverAt(x, z);
  const lk = lakeAt(x, z);
  const lakeD = lk.lake ? (lk.n - 1) * Math.min(lk.lake.rx, lk.lake.rz) : Infinity;
  return Math.min(d, rv.river ? rv.d - rv.half : Infinity, lakeD);
}

/** Rice paddies: on the plains near rivers, in a patchwork of plots (returns 0..1 how "paddy" it is). */
export function paddyAt(x: number, z: number, d: number, h: number): number {
  if (d < 70 || h > 6 || h < 0.3) return 0;
  const rv = riverAt(x, z);
  const nearRiver = rv.river ? 1 - smoothstep(rv.half + 40, rv.half + 520, rv.d) : 0;
  const patch = smoothstep(-0.1, 0.25, fbm(x * 0.0035 + 30, z * 0.0035 - 11, 2));
  return nearRiver * patch * smoothstep(40, 160, d) * (1 - smoothstep(1300, 2000, d));
}

export function mainlandForest(x: number, z: number, d: number): number {
  return smoothstep(0.0, 0.45, fbm(x * 0.006 - 9, z * 0.006 + 4, 3)) * smoothstep(250, 700, d);
}
