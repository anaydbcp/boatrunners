// Quảng Ngãi, the market town on the Trà Khúc: laid out as ordinary building records (the same ones players
// build), so it gets houses with residents, lamp posts, market stalls, working stations and a river jetty for free.
import type { Structure } from "../../shared/buildings";
import type { TradeId } from "../../shared/items";
import { layoutOf } from "./castleLayout";
import { BRIDGE, mainlandHeight, PALACES, TOWN, VILLAGES } from "./mainland";

/** The end of the town jetty on the Trà Khúc (deck height 1.25): where the ferry from An Vĩnh lands. */
export function townJettyEnd() {
  const docks = townLayout().filter((s) => s.kind === "dock");
  const d = docks[docks.length - 1];
  return { x: d.x, z: d.z + 1 };
}

/** Market and guild board spots in the square (stations without a building). */
export const TOWN_SQUARE = { x: TOWN.x + 62, z: TOWN.z };

export function townLayout(): Structure[] {
  const out: Structure[] = [];
  let n = 0;
  const add = (kind: Structure["kind"], x: number, z: number, yaw: number) => out.push({ id: `town_${n++}`, kind, x, z, yaw, owner: "town" });
  const dry = (x: number, z: number, r: number) => [[0, 0], [r, r], [-r, r], [r, -r], [-r, -r]].every(([a, b]) => mainlandHeight(x + a, z + b) > 0.8);
  // the main street runs east–west, houses on both sides facing it
  for (let i = 0; i < 7; i++) {
    const x = TOWN.x - 48 + i * 15;
    const big = i % 3 === 1;
    if (dry(x, TOWN.z - 12, 5)) add(big ? "house" : "hut", x, TOWN.z - (big ? 13 : 11), 0);
    if (dry(x + 6, TOWN.z + 12, 5)) add(i % 3 === 2 ? "house" : "hut", x + 6, TOWN.z + (i % 3 === 2 ? 13 : 11), Math.PI);
    if (i % 2 === 0) add("lamp", x + 3, TOWN.z - 4.5, 0);
  }
  // the market square at the east end
  const sx = TOWN_SQUARE.x, sz = TOWN_SQUARE.z;
  add("stall", sx - 6, sz - 9, 0);
  add("stall", sx + 2, sz - 10, 0.15);
  add("stall", sx + 10, sz - 8, -0.2);
  add("stall", sx + 9, sz + 9, Math.PI + 0.2);
  add("workbench", sx - 8, sz + 9, Math.PI);
  add("anvil", sx - 1, sz + 10, Math.PI);
  add("maptable", sx + 16, sz + 1, -Math.PI / 2);
  add("noticeboard", sx - 12, sz + 3.4, Math.PI); // the guild board, facing the square
  add("hearth", sx - 15, sz + 9, 0);
  add("lamp", sx - 12, sz - 3, 0);
  add("lamp", sx + 18, sz - 6, 0);
  add("garden", sx + 26, sz + 14, 0);
  add("garden", sx + 26, sz - 14, 0);
  // lamps down the lane to the river, and a jetty out into the Trà Khúc
  let jz = sz + 20;
  while (jz < sz + 260 && mainlandHeight(sx, jz) > -0.6) jz += 2;
  for (let z = sz + 24; z < jz - 8; z += 24) add("lamp", sx + 3, z, 0);
  for (let k = 0; k < 3; k++) add("dock", sx, jz + 1 + k * 4, 0);
  return out;
}

/** A settlement the game builds when you come near: its buildings and its unbuilt stations (market, board). */
export interface Settlement {
  id: string;
  x: number;
  z: number;
  structures: () => Structure[];
  stations: { kind: "market" | "quests"; x: number; z: number; market?: "anvinh" | "quangngai"; trade?: TradeId }[];
}

function layoutVillage(v: (typeof VILLAGES)[number]): Structure[] {
  const out: Structure[] = [];
  let n = 0;
  const add = (kind: Structure["kind"], x: number, z: number, yaw: number) => out.push({ id: `town_${v.id}_${n++}`, kind, x, z, yaw, owner: "town" });
  const dry = (x: number, z: number, r: number) => [[0, 0], [r, r], [-r, r], [r, -r], [-r, -r]].every(([a, b]) => mainlandHeight(x + a, z + b) > 0.8);
  // houses in a ring around the little square, doors facing in
  const homes = v.kind === "fishing" ? 7 : 5;
  for (let i = 0; i < homes; i++) {
    const a = (i / homes) * Math.PI * 2 + 0.3;
    const r = 22 + (i % 2) * 4;
    const x = v.x + Math.cos(a) * r, z = v.z + Math.sin(a) * r;
    // front (+z local) should point at the centre: yaw so that (sin yaw, cos yaw) = direction to centre
    const yaw = Math.atan2(v.x - x, v.z - z);
    if (dry(x, z, 4)) add("hut", x, z, yaw);
  }
  add("hearth", v.x + 4, v.z - 3, 0);
  add("lamp", v.x - 6, v.z + 5, 0);
  add("lamp", v.x + 7, v.z + 6, 0);
  if (v.kind === "fishing") {
    add("stall", v.x - 5, v.z - 7, 0.4);
    add("workbench", v.x + 9, v.z - 8, -0.6);
    // a long jetty south into the Trà Khúc mouth
    let jz = v.z + 15;
    while (jz < v.z + 220 && mainlandHeight(v.x, jz) > -0.6) jz += 2;
    for (let k = 0; k < 4; k++) add("dock", v.x, jz + 1 + k * 4, 0);
  } else {
    for (let i = 0; i < 3; i++) add("garden", v.x - 14 + i * 5, v.z - 34, 0);
    add("workbench", v.x - 9, v.z - 6, 0.5);
    add("anvil", v.x + 10, v.z - 4, -0.4);
    // a little landing on the lake
    let jz = v.z + 15;
    while (jz < v.z + 260 && mainlandHeight(v.x, jz) > -0.6) jz += 2;
    if (jz < v.z + 260) for (let k = 0; k < 2; k++) add("dock", v.x, jz + 1 + k * 4, 0);
  }
  return out;
}

/** A rice-farming village: houses along a lane, gardens, a hearth, a workbench, a notice board and a market. */
function layoutFarming(v: (typeof VILLAGES)[number]): Structure[] {
  const out: Structure[] = [];
  let n = 0;
  const add = (kind: Structure["kind"], x: number, z: number, yaw: number) => out.push({ id: `town_${v.id}_${n++}`, kind, x, z, yaw, owner: "town" });
  const dry = (x: number, z: number, r: number) => [[0, 0], [r, r], [-r, r], [r, -r], [-r, -r]].every(([a, b]) => mainlandHeight(x + a, z + b) > 0.8);
  for (let i = 0; i < 6; i++) {
    const x = v.x - 40 + i * 16;
    if (dry(x, v.z - 14, 5)) add(i % 3 === 1 ? "house" : "hut", x, v.z - 14, 0);
    if (dry(x + 7, v.z + 14, 5)) add(i % 3 === 2 ? "house" : "hut", x + 7, v.z + 14, Math.PI);
    if (i % 2 === 0) add("lamp", x + 4, v.z - 5, 0);
  }
  for (let i = 0; i < 4; i++) add("garden", v.x - 36 + i * 6, v.z + 30, 0);
  add("hearth", v.x + 6, v.z + 2, 0);
  add("workbench", v.x - 6, v.z + 4, Math.PI);
  add("stall", v.x + 14, v.z - 2, -Math.PI / 2);
  add("stall", v.x + 14, v.z + 5, -Math.PI / 2);
  add("noticeboard", v.x - 14, v.z + 3.5, Math.PI);
  return out;
}

/** Outside a palace gate: the notice board and lamps (the compound itself is built by Palace). */
function palaceLocal(p: (typeof PALACES)[number], lx: number, lz: number) {
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  return { x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c };
}
function layoutPalace(p: (typeof PALACES)[number]): Structure[] {
  const out: Structure[] = [];
  let n = 0;
  const add = (kind: Structure["kind"], lx: number, lz: number, lyaw: number) => {
    const w = palaceLocal(p, lx, lz);
    out.push({ id: `town_${p.id}_${n++}`, kind, x: w.x, z: w.z, yaw: p.yaw + lyaw, owner: "town" });
  };
  add("noticeboard", 13, 13.2, Math.PI);
  for (const s of [-1, 1]) add("lamp", s * 12, p.d / 2 + 5, 0);
  return out;
}

/** Plank bridge where the west road crosses the Trà Khúc (dock sections over the water, bank to bank). */
function layoutBridge(): Structure[] {
  const out: Structure[] = [];
  let first: number | null = null, last = 0;
  for (let z = BRIDGE.z0; z <= BRIDGE.z1; z += 1) {
    if (mainlandHeight(BRIDGE.x, z) < 0.6) {
      first ??= z;
      last = z;
    }
  }
  if (first === null) return out;
  let n = 0;
  for (let z = first - 6; z <= last + 6; z += 4) out.push({ id: `town_br_${n++}`, kind: "dock", x: BRIDGE.x, z, yaw: 0, owner: "town" });
  return out;
}

/** A point in a stall's own frame (front = +z) in world space. */
export function stallLocal(s: { x: number; z: number; yaw: number }, lx: number, lz: number) {
  const c = Math.cos(s.yaw), n = Math.sin(s.yaw);
  return { x: s.x + lx * c + lz * n, z: s.z - lx * n + lz * c };
}

/**
 * Every market stall is a shop: its seller stands behind the counter and you trade (E) standing in front of it.
 * Each deals in its own line of goods (`trades`, in stall order, repeating).
 */
function stallMarkets(list: Structure[], trades: TradeId[]): Settlement["stations"] {
  return list
    .filter((s) => s.kind === "stall")
    .map((s, i) => ({ kind: "market" as const, ...stallLocal(s, 0, 1.5), market: "quangngai" as const, trade: trades[i % trades.length] }));
}

/** The market stands outside a village castle's main gate (Palace.townOutside): castle-local spots and trades. */
const GATE_TRADES: TradeId[] = ["fish", "produce", "iron", "chandler", "curios", "produce", "fish", "chandler"];
function gateStands(p: (typeof PALACES)[number]) {
  const hd = layoutOf(p).hd;
  const out: { lx: number; lz: number; side: number; trade: TradeId }[] = [];
  let k = 0;
  for (let i = 0; i < 4; i++) for (const side of [-1, 1]) out.push({ lx: side * 8.5, lz: hd + 32 + i * 6, side, trade: GATE_TRADES[k++] });
  return out;
}

/** A stall with somebody selling at it: where they stand and which way they face (character yaw, faces -z at 0). */
export interface SellerSpot {
  id: string;
  x: number;
  z: number;
  yaw: number;
}

/** Sellers for every market stall on the mainland: the towns' and villages' stalls and the palace courtyards'. */
export function sellerSpots(): SellerSpot[] {
  const out: SellerSpot[] = [];
  for (const st of SETTLEMENTS)
    for (const s of st.structures())
      if (s.kind === "stall") out.push({ id: s.id, ...stallLocal(s, -0.3, -1.05), yaw: s.yaw + Math.PI });
  for (const p of PALACES) {
    // Palace.ts puts a stall at courtyard (-14, 8) and a cart at (-14, 2), both facing +x
    const stall = { ...palaceLocal(p, -14, 8), yaw: p.yaw + Math.PI / 2 };
    const cart = { ...palaceLocal(p, -14, 2), yaw: p.yaw + Math.PI / 2 };
    out.push({ id: `${p.id}_stall`, ...stallLocal(stall, 0, -1.05), yaw: stall.yaw + Math.PI });
    out.push({ id: `${p.id}_cart`, ...stallLocal(cart, -0.6, -1.05), yaw: cart.yaw + Math.PI });
    // a seller behind each market stand outside the gate, facing the street
    for (const [i, g] of gateStands(p).entries()) out.push({ id: `${p.id}_gate${i}`, ...palaceLocal(p, g.side * 9.9, g.lz), yaw: p.yaw + g.side * (Math.PI / 2) });
  }
  return out;
}

export const SETTLEMENTS: Settlement[] = [
  {
    id: "qn",
    x: TOWN.x,
    z: TOWN.z,
    structures: townLayout,
    stations: [...stallMarkets(townLayout(), ["fish", "produce", "iron", "chandler"]), { kind: "quests", x: TOWN_SQUARE.x - 12, z: TOWN_SQUARE.z + 2 }],
  },
  { id: "cd", x: VILLAGES[0].x, z: VILLAGES[0].z, structures: () => layoutVillage(VILLAGES[0]), stations: stallMarkets(layoutVillage(VILLAGES[0]), ["fish"]) },
  { id: "nn", x: VILLAGES[1].x, z: VILLAGES[1].z, structures: () => layoutVillage(VILLAGES[1]), stations: [] },
  { id: "br", x: BRIDGE.x, z: (BRIDGE.z0 + BRIDGE.z1) / 2, structures: layoutBridge, stations: [] },
  ...VILLAGES.filter((v) => v.kind === "farming").map((v) => ({
    id: v.id,
    x: v.x,
    z: v.z,
    structures: () => layoutFarming(v),
    stations: [...stallMarkets(layoutFarming(v), ["produce", "iron"]), { kind: "quests" as const, x: v.x - 14, z: v.z + 2 }],
  })),
  ...PALACES.map((p) => {
    const m = palaceLocal(p, -12, 8), b = palaceLocal(p, 13, 11.8);
    return {
      id: p.id,
      x: p.x,
      z: p.z,
      structures: () => layoutPalace(p),
      stations: [
        { kind: "market" as const, x: m.x, z: m.z, market: "quangngai" as const },
        { kind: "market" as const, ...palaceLocal(p, -12.4, 2.4), market: "quangngai" as const, trade: "produce" as const },
        { kind: "quests" as const, x: b.x, z: b.z },
        // the stands outside the gate: step up to one from the street
        ...gateStands(p).map((g) => ({ kind: "market" as const, ...palaceLocal(p, g.side * 6.4, g.lz), market: "quangngai" as const, trade: g.trade })),
      ],
    };
  }),
];
