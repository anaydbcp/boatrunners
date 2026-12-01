#!/usr/bin/env node
// Bake the pregenerated Vietnamese-coast world into public/world/ (see docs/world-format.md).
//
//   npm run world:fetch   (once — downloads Terrarium tiles + OSM data into tools/worldgen/cache/)
//   npm run world:bake
//
// Pipeline
//  1. OSM coastline ways are stitched; open chains + very large rings (Indochina, Hainan) form the
//     "mainland" signed-distance field on a 4 m game grid; small closed rings (+ OSM island polygons,
//     + synthetic islands for point-only islets) become the island list.
//  2. Each island gets an enlargement factor f (bigger for small islands), capped so the enlarged
//     outline keeps a channel to its neighbours and to the mainland. Enlargement is an inverse map:
//     an output sample p belongs to island i if  c_i + (p - c_i) / f_i  is inside the island's
//     source outline; the height is then sampled there (Terrarium z12 + per-class synthetic profile).
//  3. Mainland heights come from Terrarium z10 (real/10), seas are -(2.5 + depth/50); beyond 400 m
//     (≈40 km real) from the coast the continent ramps into a mountain wall (biome 10).
//  4. Chunks (256 m, 129² samples) are written for anything with land / reefs / within 32 m of land,
//     with a near-shore depth ramp, slope and biome classification. ocean.bin covers everything at 32 m.
import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Elevation, CACHE, HERE } from "./lib/tiles.mjs";
import { BBOX } from "./fetch-places.mjs";
import {
  edt, rasterize, ringArea, ringCentroid, pointInRings, fbm, valueNoise, hash1, smoothstep, clamp, lerp, toAscii,
} from "./lib/geo.mjs";

const ROOT = join(HERE, "..", "..");
const OUT = join(ROOT, "public", "world");
const OSM = join(CACHE, "osm");
const t0 = Date.now();
const log = (...a) => console.log(`[bake ${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

// ---------------------------------------------------------------- config
const SCALE = 100;
const V_LAND = 10, V_SEA = 50, SEA_OFFSET = 2.5, LAND_CLAMP = 250, SEA_CLAMP = -60;
const CHUNK = 256, RES = 129, STEP = CHUNK / (RES - 1), HS = 0.05;
const BOUNDS = { minX: -6500, maxX: 8500, minZ: -7500, maxZ: 9500 };
const CELL = 4; // coarse analysis grid (m game)
const PAD = 16; // chunk padding (samples) for distance fields
const BAND = 400, WALL_FULL = 520; // coastal band / wall fully up (m game from coast)
const SHORE_SLOPE = 0.35; // max sea-floor slope off a shoreline
const HOANG_SA = { s: 15.6, w: 111.0, n: 17.3, e: 113.0 };
const TRUONG_SA = { s: 7.3, w: 111.3, n: 12.0, e: 116.3 };
const KARST_BOX = { s: 20.62, w: 106.85, n: 21.42, e: 107.63 }; // Hạ Long / Bái Tử Long / Cát Bà limestone
const inBox = (b, lat, lon) => lat >= b.s && lat <= b.n && lon >= b.w && lon <= b.e;

// ---------------------------------------------------------------- load OSM
const loadJson = (n) => (existsSync(join(OSM, n + ".json")) ? JSON.parse(readFileSync(join(OSM, n + ".json"), "utf8")) : null);
const islandsGeom = loadJson("islands_geom");
const boundary = loadJson("boundary_vn");
const placesVn = loadJson("places_vn");
const placesArch = loadJson("places_archipelagos");
const coastWays = new Map();
const coastFiles = (existsSync(OSM) ? readdirSync(OSM) : []).filter((f) => f.startsWith("coastline_"));
const COAST_TILES = Math.ceil((BBOX.n - BBOX.s) / 3) * Math.ceil((BBOX.e - BBOX.w) / 3);
if (coastFiles.length && coastFiles.length < COAST_TILES) console.warn(`[bake] only ${coastFiles.length}/${COAST_TILES} coastline tiles cached — ignoring coastline (re-run world:fetch)`);
for (const f of coastFiles.length >= COAST_TILES || process.env.BAKE_PARTIAL_COAST ? coastFiles : []) {
  for (const el of JSON.parse(readFileSync(join(OSM, f), "utf8")).elements)
    if (el.type === "way" && el.geometry) coastWays.set(el.id, el);
}
if (!islandsGeom || !placesVn) throw new Error("run `npm run world:fetch` first (missing OSM cache)");
log(`OSM: ${coastWays.size} coastline ways, ${islandsGeom.elements.length} island/reef shapes, boundary ${boundary ? "yes" : "NO"}`);

// ---------------------------------------------------------------- origin = Lý Sơn centroid
function llRingCentroid(g) {
  // planar centroid in lon/lat (fine for a 5 km island)
  return ringCentroid(g.map((p) => [p.lon, p.lat]));
}
const lyEl = islandsGeom.elements.find((e) => e.type === "way" && e.tags.name === "Đảo Lý Sơn");
if (!lyEl) throw new Error("Đảo Lý Sơn outline not found in islands_geom");
const [LON0r, LAT0r] = llRingCentroid(lyEl.geometry);
const LAT0 = +LAT0r.toFixed(5), LON0 = +LON0r.toFixed(5);
const KX = (111320 * Math.cos((LAT0 * Math.PI) / 180)) / SCALE, KZ = 110574 / SCALE;
const toX = (lon) => (lon - LON0) * KX;
const toZ = (lat) => -(lat - LAT0) * KZ;
const toLon = (x) => LON0 + x / KX;
const toLat = (z) => LAT0 - z / KZ;
log(`origin (Lý Sơn centroid) ${LAT0} N, ${LON0} E`);

// ---------------------------------------------------------------- stitching
const key = (p) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;
/** lines: arrays of [lon,lat]. Returns { rings, chains } (ring = closed, last point dropped). */
function stitch(lines, allowReverse) {
  const used = new Uint8Array(lines.length);
  const byStart = new Map(), byEnd = new Map();
  lines.forEach((l, i) => {
    const s = key(l[0]), e = key(l[l.length - 1]);
    (byStart.get(s) || byStart.set(s, []).get(s)).push(i);
    (byEnd.get(e) || byEnd.set(e, []).get(e)).push(i);
  });
  const take = (map, k) => {
    const l = map.get(k);
    if (!l) return -1;
    for (const i of l) if (!used[i]) return i;
    return -1;
  };
  const rings = [], chains = [];
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let chain = lines[i].slice();
    for (;;) {
      if (key(chain[0]) === key(chain[chain.length - 1]) && chain.length > 3) break;
      const k = key(chain[chain.length - 1]);
      let j = take(byStart, k), rev = false;
      if (j < 0 && allowReverse) { j = take(byEnd, k); rev = true; }
      if (j < 0) break;
      used[j] = 1;
      const seg = rev ? lines[j].slice().reverse() : lines[j];
      for (let t = 1; t < seg.length; t++) chain.push(seg[t]);
    }
    if (key(chain[0]) !== key(chain[chain.length - 1])) {
      // extend backwards
      for (;;) {
        const k = key(chain[0]);
        let j = take(byEnd, k), rev = false;
        if (j < 0 && allowReverse) { j = take(byStart, k); rev = true; }
        if (j < 0) break;
        used[j] = 1;
        const seg = rev ? lines[j].slice().reverse() : lines[j];
        chain = seg.slice(0, -1).concat(chain);
        if (key(chain[0]) === key(chain[chain.length - 1])) break;
      }
    }
    if (key(chain[0]) === key(chain[chain.length - 1]) && chain.length > 3) rings.push(chain.slice(0, -1));
    else chains.push(chain);
  }
  return { rings, chains };
}
const projRing = (r) => r.map((p) => [toX(p[0]), toZ(p[1])]);

// ---------------------------------------------------------------- coastline → mainland segments + island rings
const BIG_RING = 3e5; // m² game (= 3000 km² real): larger closed rings are treated as mainland
const coast = stitch([...coastWays.values()].map((w) => w.geometry.map((p) => [p.lon, p.lat])), false);
const mainLines = [...coast.chains];
const islandRings = []; // { ring (game), source }
for (const r of coast.rings) {
  const pr = projRing(r);
  const a = Math.abs(ringArea(pr));
  if (a > BIG_RING) mainLines.push(r.concat([r[0]]));
  else islandRings.push(pr);
}
if (process.env.BAKE_STATS) for (const c of coast.chains) console.log("open chain", c.length, "pts", c[0], "→", c[c.length - 1]);
log(`coastline: ${coast.chains.length} open chains, ${coast.rings.length} rings (${islandRings.length} islands)`);

// ---------------------------------------------------------------- coarse grid + mainland SDF
const G = { ox: BOUNDS.minX - 64, oz: BOUNDS.minZ - 64, cell: CELL };
G.w = Math.ceil((BOUNDS.maxX - BOUNDS.minX + 128) / CELL) + 1;
G.h = Math.ceil((BOUNDS.maxZ - BOUNDS.minZ + 128) / CELL) + 1;
const GN = G.w * G.h;
const E = new Elevation([12, 10, 7], 1400);

const COAST_MODE = mainLines.length > 0;
let sdf; // Float32 per coarse cell, + = land (m game from mainland coastline)
if (mainLines.length > 0) {
  // segments
  const seg = []; // ax, az, bx, bz, prev, next
  for (const line of mainLines) {
    const pts = line.map((p) => [toX(p[0]), toZ(p[1])]);
    const closed = key(line[0]) === key(line[line.length - 1]);
    const first = seg.length / 6;
    const n = pts.length - 1;
    for (let i = 0; i < n; i++) {
      const prev = i > 0 ? first + i - 1 : closed ? first + n - 1 : -1;
      const next = i < n - 1 ? first + i + 1 : closed ? first : -1;
      seg.push(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], prev, next);
    }
  }
  const S = Float64Array.from(seg);
  const nSeg = S.length / 6;
  const feat = new Uint8Array(GN), segOf = new Int32Array(GN).fill(-1);
  for (let s = 0; s < nSeg; s++) {
    const ax = S[s * 6], az = S[s * 6 + 1], bx = S[s * 6 + 2], bz = S[s * 6 + 3];
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(len / (CELL * 0.4)));
    for (let t = 0; t <= n; t++) {
      const x = ax + ((bx - ax) * t) / n, z = az + ((bz - az) * t) / n;
      const c = Math.round((x - G.ox) / CELL), r = Math.round((z - G.oz) / CELL);
      if (c < 0 || r < 0 || c >= G.w || r >= G.h) continue;
      feat[r * G.w + c] = 1;
      segOf[r * G.w + c] = s;
    }
  }
  const { idx } = edt(feat, G.w, G.h, true);
  // Sign from a polygon fill: open chains (cut by the query box) are closed around the outside of the data along a
  // padded box, picking the closing direction that keeps land on the left (counter-clockwise in lon/lat).
  const polys = [];
  {
    let w = 180, e = -180, so = 90, n = -90;
    for (const l of mainLines) for (const p of l) { w = Math.min(w, p[0]); e = Math.max(e, p[0]); so = Math.min(so, p[1]); n = Math.max(n, p[1]); }
    w -= 1; e += 1; so -= 1; n += 1;
    const corners = [[w, so], [e, so], [e, n], [w, n]]; // counter-clockwise
    // perimeter coordinate (0..4) of the projection of p onto the box
    const proj = (p) => {
      const d = [p[1] - so, e - p[0], n - p[1], p[0] - w];
      const side = d.indexOf(Math.min(...d));
      const q = side === 0 ? [p[0], so] : side === 1 ? [e, p[1]] : side === 2 ? [p[0], n] : [w, p[1]];
      const t = side === 0 ? (q[0] - w) / (e - w) : side === 1 ? (q[1] - so) / (n - so) : side === 2 ? (e - q[0]) / (e - w) : (n - q[1]) / (n - so);
      return { q, u: side + t };
    };
    const area = (r) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
    for (const line of mainLines) {
      if (key(line[0]) === key(line[line.length - 1])) { polys.push(line); continue; }
      const A = proj(line[line.length - 1]), B = proj(line[0]);
      const walk = (dir) => {
        const out = [A.q];
        let u = A.u;
        // step through corners from A to B in direction dir (+1 = ccw)
        for (let guard = 0; guard < 5; guard++) {
          const nextCorner = dir > 0 ? Math.floor(u) + 1 : Math.ceil(u) - 1;
          const target = B.u;
          const reach = dir > 0 ? ((target - u + 4) % 4) : ((u - target + 4) % 4);
          const toCorner = dir > 0 ? nextCorner - u : u - nextCorner;
          if (reach <= toCorner + 1e-12) break;
          out.push(corners[((nextCorner % 4) + 4) % 4]);
          u = nextCorner;
          if (u >= 4) u -= 4;
          if (u < 0) u += 4;
        }
        out.push(B.q);
        return line.concat(out);
      };
      const ccw = walk(1), cw = walk(-1);
      const pick = area(ccw) > 0 ? ccw : cw;
      if (process.env.BAKE_STATS) console.log("chain closure areas", area(ccw).toFixed(2), area(cw).toFixed(2), "start", line[0], "end", line[line.length - 1]);
      // a tiny fragment whose land-left closure is "the whole box" is a sea inlet cut at the box edge: skip it
      if (Math.abs(area(pick)) > 0.5 * (e - w) * (n - so) && line.length < 5000) continue;
      polys.push(pick);
    }
  }
  const landMask = new Uint8Array(GN);
  {
    const tmp = new Uint8Array(GN);
    for (const r of polys) { // union, not even-odd, so overlapping closures don't cancel
      tmp.fill(0);
      rasterize([r.map((p) => [toX(p[0]), toZ(p[1])])], G, tmp, 1);
      for (let k = 0; k < GN; k++) landMask[k] |= tmp[k];
    }
  }
  sdf = new Float32Array(GN);
  for (let r = 0; r < G.h; r++) for (let c = 0; c < G.w; c++) {
    const k = r * G.w + c;
    const s = segOf[idx[k]];
    const px = G.ox + c * CELL, pz = G.oz + r * CELL;
    const ax = S[s * 6], az = S[s * 6 + 1], bx = S[s * 6 + 2], bz = S[s * 6 + 3];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz || 1e-9;
    const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1);
    sdf[k] = (landMask[k] ? 1 : -1) * Math.hypot(px - ax - t * dx, pz - az - t * dz);
  }
  log(`mainland SDF from ${nSeg} coastline segments`);
} else {
  // Fallback: Terrarium land mask (e > 0.5 m), small components dropped.
  log("no OSM coastline — mainland from Terrarium");
  const land = new Uint8Array(GN);
  for (let r = 0; r < G.h; r++) for (let c = 0; c < G.w; c++) {
    const e = E.sample(toLat(G.oz + r * CELL), toLon(G.ox + c * CELL), 10);
    land[r * G.w + c] = e > 0.5 ? 1 : 0;
  }
  // OSM islands are handled by the island pipeline: cut them out so e.g. Hạ Long Bay stays open water
  {
    const isl = new Uint8Array(GN);
    for (const el of islandsGeom.elements) {
      const t = el.tags || {};
      if (!/^(island|islet)$/.test(t.place || "") || t.natural === "reef") continue;
      const lines = el.type === "way" ? [el.geometry || []] : (el.members || []).filter((m) => m.role !== "inner" && m.geometry).map((m) => m.geometry);
      const st = stitch(lines.filter((l) => l.length > 1).map((l) => l.map((p) => [p.lon, p.lat])), true);
      const rings = st.rings.map(projRing);
      if (!rings.length || rings.reduce((a, r) => a + Math.abs(ringArea(r)), 0) > BIG_RING) continue;
      rasterize(rings, G, isl, 1);
    }
    for (let k = G.w; k < GN - G.w; k++) if (isl[k] || isl[k - 1] || isl[k + 1] || isl[k - G.w] || isl[k + G.w]) land[k] = 0;
  }
  dropSmallComponents(land, 3000);
  // inland water (lakes, rivers, SRTM voids) not connected to the open sea → land
  {
    const sea = new Uint8Array(GN), stack = [];
    for (let i = 0; i < GN; i++) if (!land[i] && (i < G.w || i >= GN - G.w || i % G.w === 0 || i % G.w === G.w - 1)) { sea[i] = 1; stack.push(i); }
    while (stack.length) {
      const k = stack.pop();
      for (const kk of [k - 1, k + 1, k - G.w, k + G.w]) if (kk >= 0 && kk < GN && !land[kk] && !sea[kk]) { sea[kk] = 1; stack.push(kk); }
    }
    for (let i = 0; i < GN; i++) if (!sea[i]) land[i] = 1;
  }
  const water = new Uint8Array(GN);
  for (let i = 0; i < GN; i++) water[i] = land[i] ? 0 : 1;
  const dW = edt(water, G.w, G.h).d2, dL = edt(land, G.w, G.h).d2;
  sdf = new Float32Array(GN);
  for (let i = 0; i < GN; i++) sdf[i] = land[i] ? Math.sqrt(dW[i]) * CELL - CELL / 2 : -(Math.sqrt(dL[i]) * CELL - CELL / 2);
}

function dropSmallComponents(mask, minCells) {
  const lab = new Int32Array(GN).fill(-1);
  const stack = new Int32Array(GN);
  for (let s = 0; s < GN; s++) {
    if (!mask[s] || lab[s] >= 0) continue;
    let sp = 0, n = 0; stack[sp++] = s; lab[s] = s;
    const cells = [];
    while (sp) {
      const k = stack[--sp]; n++; if (n < minCells) cells.push(k);
      const c = k % G.w, r = (k / G.w) | 0;
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const cc = c + dc, rr = r + dr;
        if (cc < 0 || rr < 0 || cc >= G.w || rr >= G.h) continue;
        const kk = rr * G.w + cc;
        if (mask[kk] && lab[kk] < 0) { lab[kk] = s; stack[sp++] = kk; }
      }
    }
    if (n < minCells) for (const k of cells) mask[k] = 0;
  }
}

function gridSample(arr, x, z) {
  const fx = clamp((x - G.ox) / CELL, 0, G.w - 1.001), fz = clamp((z - G.oz) / CELL, 0, G.h - 1.001);
  const c = Math.floor(fx), r = Math.floor(fz), tx = fx - c, tz = fz - r;
  const k = r * G.w + c;
  return (arr[k] * (1 - tx) + arr[k + 1] * tx) * (1 - tz) + (arr[k + G.w] * (1 - tx) + arr[k + G.w + 1] * tx) * tz;
}
const gridAt = (arr, x, z) => {
  const c = clamp(Math.round((x - G.ox) / CELL), 0, G.w - 1), r = clamp(Math.round((z - G.oz) / CELL), 0, G.h - 1);
  return arr[r * G.w + c];
};

// continental component (Indochina) — gets the mountain wall
const continent = new Uint8Array(GN);
{
  const seedX = toX(105.6), seedZ = toZ(17.6); // Laos
  const s0 = Math.round((seedZ - G.oz) / CELL) * G.w + Math.round((seedX - G.ox) / CELL);
  const stack = [s0];
  continent[s0] = 1;
  while (stack.length) {
    const k = stack.pop();
    const c = k % G.w, r = (k / G.w) | 0;
    if (c > 0 && !continent[k - 1] && sdf[k - 1] > 0) { continent[k - 1] = 1; stack.push(k - 1); }
    if (c < G.w - 1 && !continent[k + 1] && sdf[k + 1] > 0) { continent[k + 1] = 1; stack.push(k + 1); }
    if (r > 0 && !continent[k - G.w] && sdf[k - G.w] > 0) { continent[k - G.w] = 1; stack.push(k - G.w); }
    if (r < G.h - 1 && !continent[k + G.w] && sdf[k + G.w] > 0) { continent[k + G.w] = 1; stack.push(k + G.w); }
  }
  // dilate by one cell so bilinear lookups near the coast are covered
  const d = continent.slice();
  for (let k = G.w; k < GN - G.w; k++) if (d[k - 1] || d[k + 1] || d[k - G.w] || d[k + G.w]) continent[k] = 1;
  let n = 0; for (let i = 0; i < GN; i++) n += continent[i];
  log(`continent cells ${n}`);
}

// ---------------------------------------------------------------- Vietnam mask
const vnMask = new Uint8Array(GN);
if (boundary) {
  const rel = boundary.elements.find((e) => e.type === "relation");
  const outer = [], inner = [];
  for (const m of rel.members) {
    if (m.type !== "way" || !m.geometry) continue;
    (m.role === "inner" ? inner : outer).push(m.geometry.map((p) => [p.lon, p.lat]));
  }
  const so = stitch(outer, true), si = stitch(inner, true);
  rasterize([...so.rings, ...si.rings].map(projRing), G, vnMask, 1);
  log(`VN boundary: ${so.rings.length} outer rings (${so.chains.length} unclosed), ${si.rings.length} inner`);
} else {
  // crude fallback: everything except China north of the Móng Cái border / Hainan, and Cambodia west of Hà Tiên
  for (let r = 0; r < G.h; r++) for (let c = 0; c < G.w; c++) {
    const lat = toLat(G.oz + r * CELL), lon = toLon(G.ox + c * CELL);
    const china = (lat > 21.53 && lon > 106.7) || (lat > 22.4) || (lat > 17.9 && lat < 20.3 && lon > 108.55 && lon < 111.3);
    const cambodia = lon < 104.45 && lat > 10.42 && lat < 14.7 && !(lon > 103.8 && lat < 10.47);
    vnMask[r * G.w + c] = china || cambodia ? 0 : 1;
  }
}
for (const b of [HOANG_SA, TRUONG_SA]) {
  rasterize([[[toX(b.w), toZ(b.n)], [toX(b.e), toZ(b.n)], [toX(b.e), toZ(b.s)], [toX(b.w), toZ(b.s)]]], G, vnMask, 1);
}

// ---------------------------------------------------------------- islands
// sources: coastline rings, OSM island polygons not covered by a ring, point islets → synthetic.
const islands = [];
function addIsland(rings, name, source) {
  const outerArea = Math.abs(ringArea(rings[0]));
  let area = outerArea;
  for (let i = 1; i < rings.length; i++) area -= Math.abs(ringArea(rings[i]));
  const [cx, cz] = ringCentroid(rings[0]);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, rmax = 0;
  for (const p of rings[0]) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minZ = Math.min(minZ, p[1]); maxZ = Math.max(maxZ, p[1]);
    rmax = Math.max(rmax, Math.hypot(p[0] - cx, p[1] - cz));
  }
  islands.push({ id: islands.length, rings, name, source, area: Math.max(area, 0.01), cx, cz, ocx: cx, ocz: cz, minX, maxX, minZ, maxZ, rmax, f: 1 });
}
for (const r of islandRings) addIsland([r], null, "coast");

// spatial index over source outlines (cell 16 m)
function buildIndex(list, cell, bboxFn) {
  const m = new Map();
  for (const it of list) {
    const [x0, z0, x1, z1] = bboxFn(it);
    for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++)
      for (let gz = Math.floor(z0 / cell); gz <= Math.floor(z1 / cell); gz++) {
        const k = gx * 100000 + gz;
        (m.get(k) || m.set(k, []).get(k)).push(it);
      }
  }
  return { cell, m, query(x, z) { return m.get(Math.floor(x / cell) * 100000 + Math.floor(z / cell)) || []; } };
}
let srcIdx = buildIndex(islands, 16, (i) => [i.minX, i.minZ, i.maxX, i.maxZ]);
const containing = (x, z) => {
  let best = null;
  for (const i of srcIdx.query(x, z)) {
    if (x < i.minX || x > i.maxX || z < i.minZ || z > i.maxZ) continue;
    if (pointInRings(x, z, i.rings) && (!best || i.area < best.area)) best = i;
  }
  return best;
};
const nameOf = (t) => t["name:vi"] || t.name || null;

// OSM island polygons: names for coastline rings, extra outlines where the coastline lacks them
const reefs = [];
let named = 0, extra = 0;
for (const el of islandsGeom.elements) {
  const t = el.tags || {};
  let rings = [];
  if (el.type === "way" && el.geometry) {
    const g = el.geometry.map((p) => [p.lon, p.lat]);
    if (key(g[0]) === key(g[g.length - 1]) && g.length > 3) rings = [g.slice(0, -1)];
  } else if (el.type === "relation") {
    const outer = [], inner = [];
    for (const m of el.members) if (m.type === "way" && m.geometry) (m.role === "inner" ? inner : outer).push(m.geometry.map((p) => [p.lon, p.lat]));
    const so = stitch(outer, true), si = stitch(inner, true);
    rings = so.rings.length ? [...so.rings, ...si.rings] : [];
    // multi-outer relations: treat each outer separately (inner holes attached to the first)
    if (so.rings.length > 1) {
      for (let k = 1; k < so.rings.length; k++) handleShape(t, [so.rings[k]], el);
      rings = [so.rings[0], ...si.rings];
    }
  }
  if (rings.length) handleShape(t, rings, el);
}
function handleShape(t, ringsLL, el) {
  const rings = ringsLL.map(projRing);
  const isReef = t.natural === "reef" || t.natural === "atoll" || t.place === "locality";
  if (isReef) { reefs.push({ rings, name: nameOf(t) }); return; }
  const [cx, cz] = ringCentroid(rings[0]);
  const host = containing(cx, cz);
  const a = Math.abs(ringArea(rings[0]));
  if (host && host.area < a * 3 && host.area > a * 0.2) {
    if (!host.name && nameOf(t)) { host.name = nameOf(t); host.place = t.place; named++; }
    return;
  }
  if (host) return; // a named feature inside a bigger island (e.g. an islet tagged on a lagoon)
  if (a > BIG_RING) return;
  // maritime test: must lie in the sea per the mainland SDF
  if (gridSample(sdf, cx, cz) > -0.5) return;
  addIsland(rings, nameOf(t), "osm");
  islands[islands.length - 1].place = t.place;
  extra++;
}
srcIdx = buildIndex(islands, 16, (i) => [i.minX, i.minZ, i.maxX, i.maxZ]);
// point islands → synthetic round islets (≈60 m real)
let synth = 0;
for (const pf of [placesVn, placesArch]) {
  if (!pf) continue;
  for (const el of pf.elements) {
    const t = el.tags || {};
    if (!/^(island|islet)$/.test(t.place || "") || el.type !== "node") continue;
    const x = toX(el.lon), z = toZ(el.lat);
    if (x < BOUNDS.minX || x > BOUNDS.maxX || z < BOUNDS.minZ || z > BOUNDS.maxZ) continue;
    if (containing(x, z)) continue;
    let near = false;
    for (const i of srcIdx.query(x, z)) if (Math.hypot(i.cx - x, i.cz - z) < i.rmax + 1.5) near = true;
    if (near || gridSample(sdf, x, z) > -1) continue;
    const rr = 0.3, ring = [];
    for (let k = 0; k < 10; k++) ring.push([x + rr * Math.cos((k / 10) * 2 * Math.PI), z + rr * Math.sin((k / 10) * 2 * Math.PI)]);
    addIsland([ring], nameOf(t), "point");
    islands[islands.length - 1].place = t.place;
    synth++;
  }
}
srcIdx = buildIndex(islands, 16, (i) => [i.minX, i.minZ, i.maxX, i.maxZ]);
log(`islands: ${islands.length} (named from OSM ${named}, extra polygons ${extra}, synthetic ${synth}), reefs ${reefs.length}`);

// drop islands nested inside a bigger island (e.g. islets tagged on a lagoon/wood inside it)
{
  const drop = new Set();
  for (const i of islands) {
    for (const j of srcIdx.query(i.cx, i.cz)) {
      if (j === i || j.area <= i.area || drop.has(j.id)) continue;
      if (i.cx < j.minX || i.cx > j.maxX || i.cz < j.minZ || i.cz > j.maxZ) continue;
      if (pointInRings(i.cx, i.cz, j.rings)) { drop.add(i.id); if (!j.name && i.name) j.name = i.name; break; }
    }
  }
  const keep = islands.filter((i) => !drop.has(i.id));
  islands.length = 0;
  keep.forEach((i, k) => { i.id = k; islands.push(i); });
  srcIdx = buildIndex(islands, 16, (i) => [i.minX, i.minZ, i.maxX, i.maxZ]);
  log(`dropped ${drop.size} nested island shapes`);
}
// classify
for (const i of islands) {
  const lat = toLat(i.cz), lon = toLon(i.cx);
  i.lat = lat; i.lon = lon;
  i.karst = inBox(KARST_BOX, lat, lon);
  i.coral = inBox(HOANG_SA, lat, lon) || inBox(TRUONG_SA, lat, lon);
  i.foreign = !gridAt(vnMask, i.cx, i.cz);
  i.req = Math.sqrt(i.area / Math.PI);
}

// ---------------------------------------------------------------- enlargement factors
function desiredRadius(r) {
  // Lý Sơn (r_eq ≈ 16 m game) → ≈ ×6; tiny islets → ≥ ~13-20 m radius; big islands → ×1
  const R0 = 17.8, T0 = 105;
  return r < R0 ? T0 * Math.pow(r / R0, 0.5) : T0 * Math.pow(r / R0, 0.35);
}
for (const i of islands) i.fDes = clamp(desiredRadius(i.req) / i.req, 1, 45);
// simplified vertex sets for distance queries / ray marching
for (const i of islands) {
  const r = i.rings[0];
  const stepV = Math.max(1, Math.floor(r.length / 300));
  i.v = [];
  for (let k = 0; k < r.length; k += stepV) i.v.push(r[k]);
  const stepR = Math.max(1, Math.floor(r.length / 48));
  i.vr = [];
  for (let k = 0; k < r.length; k += stepR) i.vr.push(r[k]);
}
const LINK = 60; // islands closer than this (game m) may be enlarged together as one archipelago
function nearestPair(A, B) {
  let best = Infinity, pA = null, pB = null;
  for (const p of A) for (const q of B) {
    const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
    if (d < best) { best = d; pA = p; pB = q; }
  }
  return { g: Math.sqrt(best), pA, pB };
}
/** Max factor before any outline vertex, pushed radially from (cx,cz), comes within 5 m of the mainland. */
function mainlandCap(members, cx, cz, fDes) {
  let cap = fDes;
  for (const m of members) for (const v of m.vr) {
    const dx = v[0] - cx, dz = v[1] - cz, rho = Math.hypot(dx, dz);
    if (rho < 0.3) continue;
    const ux = dx / rho, uz = dz / rho;
    const thr = Math.max(-5, gridSample(sdf, v[0], v[1]));
    const maxG = (cap - 1) * rho;
    let t = 1;
    for (; t <= maxG; t += 1.5) if (gridSample(sdf, v[0] + ux * t, v[1] + uz * t) > thr) break;
    if (t <= maxG) {
      const c2 = 1 + Math.max(0, t - 1.5) / rho;
      if (c2 < cap) { cap = c2; mainlandCap.last = { v, hit: [v[0] + ux * t, v[1] + uz * t], m: m.name }; }
    }
  }
  return Math.max(1, cap);
}
const unionFind = (n) => {
  const parent = Array.from({ length: n }, (_, k) => k);
  const find = (a) => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
  return { find, union: (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; } };
};
const units = [];
{
  // 1. nearby island pairs
  const pairs = [];
  const growIdx = buildIndex(islands, 64, (i) => {
    const g = Math.max(LINK / 2, (i.fDes - 1) * i.rmax + 4);
    return [i.minX - g, i.minZ - g, i.maxX + g, i.maxZ + g];
  });
  const seen = new Set();
  for (const cellList of growIdx.m.values()) {
    for (let a = 0; a < cellList.length; a++) for (let b = a + 1; b < cellList.length; b++) {
      const I = cellList[a], J = cellList[b];
      const pk = I.id < J.id ? I.id * 1e6 + J.id : J.id * 1e6 + I.id;
      if (seen.has(pk)) continue;
      seen.add(pk);
      const bx = Math.max(0, I.minX - J.maxX, J.minX - I.maxX), bz = Math.max(0, I.minZ - J.maxZ, J.minZ - I.maxZ);
      if (Math.hypot(bx, bz) > LINK) continue;
      const { g } = nearestPair(I.v, J.v);
      if (g < LINK) pairs.push({ I, J, g });
    }
  }
  // 2. archipelago clusters: accepted as one unit when the mainland leaves room for a decent factor
  const uf = unionFind(islands.length);
  for (const p of pairs) uf.union(p.I.id, p.J.id);
  const clusters = new Map();
  for (const i of islands) { const r = uf.find(i.id); (clusters.get(r) || clusters.set(r, []).get(r)).push(i); }
  const free = new Set();
  let nArch = 0;
  for (const c of clusters.values()) {
    if (c.length === 1) { free.add(c[0].id); continue; }
    c.sort((a, b) => b.area - a.area);
    const A = c[0];
    mainlandCap.last = null;
    const cap = c.length <= 60 ? mainlandCap(c, A.cx, A.cz, A.fDes) : 1;
    if (process.env.BAKE_STATS && c.some((i) => pointInRings(toX(LON0), toZ(LAT0), i.rings))) {
      const l = mainlandCap.last;
      console.log("Lý Sơn cluster", c.map((i) => i.name), "cap", cap, l && { member: l.m, v: [toLat(l.v[1]), toLon(l.v[0])], hit: [toLat(l.hit[1]), toLon(l.hit[0])] });
    }
    if (cap >= Math.max(2, 0.6 * A.fDes)) {
      units.push({ members: c, cx: A.cx, cz: A.cz, fDes: A.fDes, cap, mcap: cap, arch: true });
      nArch++;
    } else for (const i of c) free.add(i.id);
  }
  // 3. remaining islands: touching ones / small satellites hugging a big island move together
  const uf2 = unionFind(islands.length);
  for (const { I, J, g } of pairs) {
    if (!free.has(I.id) || !free.has(J.id)) continue;
    const big = I.area > J.area ? I : J, small = big === I ? J : I;
    if (g < 0.6 || (!big.karst && g < 0.15 * big.rmax && small.area < 0.08 * big.area)) uf2.union(I.id, J.id);
  }
  const groups = new Map();
  for (const i of islands) if (free.has(i.id)) { const r = uf2.find(i.id); (groups.get(r) || groups.set(r, []).get(r)).push(i); }
  for (const g of groups.values()) {
    g.sort((a, b) => b.area - a.area);
    const A = g[0];
    const area = g.reduce((s, i) => s + i.area, 0);
    const req = Math.sqrt(area / Math.PI);
    const fDes = g.length === 1 ? A.fDes : clamp(desiredRadius(req) / req, 1, 45);
    const mc = mainlandCap(g, A.cx, A.cz, fDes);
    units.push({ members: g, cx: A.cx, cz: A.cz, fDes, cap: mc, mcap: mc });
  }
  // 4. unit vs unit: keep a channel between enlarged outlines
  for (const u of units) {
    u.v = [];
    for (const m of u.members) for (const p of m.v) u.v.push(p);
    if (u.v.length > 600) { const s = Math.ceil(u.v.length / 600); u.v = u.v.filter((_, k) => k % s === 0); }
    u.vs = u.v.length > 150 ? u.v.filter((_, k) => k % Math.ceil(u.v.length / 150) === 0) : u.v;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const m of u.members) { x0 = Math.min(x0, m.minX); x1 = Math.max(x1, m.maxX); z0 = Math.min(z0, m.minZ); z1 = Math.max(z1, m.maxZ); }
    const f = u.fDes;
    u.bb = [u.cx + (x0 - u.cx) * f - 4, u.cz + (z0 - u.cz) * f - 4, u.cx + (x1 - u.cx) * f + 4, u.cz + (z1 - u.cz) * f + 4];
  }
  const uIdx = buildIndex(units.map((u, k) => ((u.id = k), u)), 64, (u) => u.bb);
  const seenU = new Set();
  let nPairs = 0;
  for (const cellList of uIdx.m.values()) {
    for (let a = 0; a < cellList.length; a++) for (let b = a + 1; b < cellList.length; b++) {
      const U = cellList[a], V = cellList[b];
      const pk = U.id < V.id ? U.id * 1e6 + V.id : V.id * 1e6 + U.id;
      if (seenU.has(pk)) continue;
      seenU.add(pk);
      if (U.bb[0] > V.bb[2] || V.bb[0] > U.bb[2] || U.bb[1] > V.bb[3] || V.bb[1] > U.bb[3]) continue;
      // both units grow by the same fraction t of their desired growth; find the largest t that keeps a channel
      const { g } = nearestPair(U.v, V.v);
      nPairs++;
      const karst = U.members[0].karst && V.members[0].karst; // Hạ Long: narrow channels between towers
      const gap = karst ? Math.min(1.5, 0.3 * g) : Math.min(3.5, 0.5 * g);
      const minDist = (t) => {
        const fu = 1 + t * (U.fDes - 1), fv = 1 + t * (V.fDes - 1);
        let best = Infinity;
        for (const p of U.vs) {
          const px = U.cx + (p[0] - U.cx) * fu, pz = U.cz + (p[1] - U.cz) * fu;
          for (const q of V.vs) {
            const d = (px - V.cx - (q[0] - V.cx) * fv) ** 2 + (pz - V.cz - (q[1] - V.cz) * fv) ** 2;
            if (d < best) best = d;
          }
        }
        return Math.sqrt(best);
      };
      if (minDist(1) >= gap) continue;
      let lo = 0, hi = 1;
      for (let it = 0; it < 9; it++) { const m = (lo + hi) / 2; if (minDist(m) >= gap) lo = m; else hi = m; }
      const cu = 1 + lo * (U.fDes - 1), cv = 1 + lo * (V.fDes - 1);
      if (cu < U.cap) { U.cap = cu; U.limitBy = V; }
      if (cv < V.cap) { V.cap = cv; V.limitBy = U; }
    }
  }
  for (const u of units) {
    u.f = Math.max(1, Math.min(u.fDes, u.cap));
    for (const i of u.members) { i.f = u.f; i.cx = u.cx; i.cz = u.cz; i.unit = u; }
  }
  log(`enlargement: ${units.length} units (${nArch} archipelagos), ${pairs.length} island pairs, ${nPairs} unit pairs`);
}
const lySon = containing(toX(LON0), toZ(LAT0)) ?? islands.reduce((a, b) => (Math.hypot(a.ocx, a.ocz) < Math.hypot(b.ocx, b.ocz) ? a : b));
lySon.name = "Lý Sơn";
{
  const u = lySon.unit, l = u.limitBy;
  log(`Lý Sơn unit: mainland cap ${(u.mcap ?? u.cap).toFixed(2)}, limited by ${l ? `${l.members[0].name || "?"} @ ${toLat(l.cz).toFixed(3)},${toLon(l.cx).toFixed(3)} (${l.members.length} islands)` : "-"}; members ${u.members.map((m) => m.name).join(", ")}`);
}
log(`Lý Sơn: r_eq ${lySon.req.toFixed(1)} m, fDes ${lySon.fDes.toFixed(2)}, f ${lySon.f.toFixed(2)}, unit of ${lySon.unit.members.length} (arch ${!!lySon.unit.arch})`);

// ---------------------------------------------------------------- island rasters (signed distance in source game m)
for (const i of islands) {
  const span = Math.max(i.maxX - i.minX, i.maxZ - i.minZ);
  let s = 1 / i.f;
  s = Math.max(s, span / 1500, 0.02);
  const pad = 3;
  const w = Math.ceil((i.maxX - i.minX) / s) + 2 * pad + 1, h = Math.ceil((i.maxZ - i.minZ) / s) + 2 * pad + 1;
  const grid = { ox: i.minX - pad * s, oz: i.minZ - pad * s, cell: s, w, h };
  const inside = new Uint8Array(w * h);
  rasterize(i.rings, grid, inside, 1);
  let any = 0;
  for (let k = 0; k < inside.length; k++) any |= inside[k];
  if (!any) {
    // too thin to rasterise: mark centre
    inside[Math.round((i.cz - grid.oz) / s) * w + Math.round((i.cx - grid.ox) / s)] = 1;
  }
  const out = new Uint8Array(w * h);
  for (let k = 0; k < out.length; k++) out[k] = inside[k] ? 0 : 1;
  const dIn = edt(out, w, h).d2, dOut = edt(inside, w, h).d2;
  const sd = new Float32Array(w * h);
  for (let k = 0; k < sd.length; k++) sd[k] = inside[k] ? (Math.sqrt(dIn[k]) - 0.5) * s : -(Math.sqrt(dOut[k]) - 0.5) * s;
  i.grid = grid; i.sd = sd;
  // enlarged footprint bbox (output)
  const f = i.f;
  i.oMinX = i.cx + (i.minX - i.cx) * f - 2; i.oMaxX = i.cx + (i.maxX - i.cx) * f + 2;
  i.oMinZ = i.cz + (i.minZ - i.cz) * f - 2; i.oMaxZ = i.cz + (i.maxZ - i.cz) * f + 2;
  i.Rout = i.req * f;
  i.vex = 1 + Math.min(0.35, 0.07 * (f - 1));
  i.hk = clamp(8 + 3 * i.Rout, 10, 42) * (0.75 + 0.5 * hash1(i.id));
}
const outIdx = buildIndex(islands, 32, (i) => [i.oMinX, i.oMinZ, i.oMaxX, i.oMaxZ]);
function islandSd(i, qx, qz) {
  const g = i.grid;
  const fx = (qx - g.ox) / g.cell, fz = (qz - g.oz) / g.cell;
  if (fx < 0 || fz < 0 || fx >= g.w - 1 || fz >= g.h - 1) return -1e3;
  const c = Math.floor(fx), r = Math.floor(fz), tx = fx - c, tz = fz - r, k = r * g.w + c, a = i.sd;
  return (a[k] * (1 - tx) + a[k + 1] * tx) * (1 - tz) + (a[k + g.w] * (1 - tx) + a[k + g.w + 1] * tx) * tz;
}

// reefs (not enlarged)
for (const rf of reefs) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of rf.rings[0]) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minZ = Math.min(minZ, p[1]); maxZ = Math.max(maxZ, p[1]); }
  const s = Math.max(0.5, Math.max(maxX - minX, maxZ - minZ) / 800);
  const grid = { ox: minX - 2 * s, oz: minZ - 2 * s, cell: s, w: Math.ceil((maxX - minX) / s) + 5, h: Math.ceil((maxZ - minZ) / s) + 5 };
  const inside = new Uint8Array(grid.w * grid.h);
  rasterize(rf.rings, grid, inside, 1);
  const out = new Uint8Array(inside.length);
  for (let k = 0; k < out.length; k++) out[k] = inside[k] ? 0 : 1;
  const dIn = edt(out, grid.w, grid.h).d2;
  rf.sd = new Float32Array(inside.length);
  for (let k = 0; k < inside.length; k++) rf.sd[k] = inside[k] ? Math.sqrt(dIn[k]) * s : -1;
  Object.assign(rf, { grid, minX, maxX, minZ, maxZ });
}
const reefIdx = buildIndex(reefs, 32, (r) => [r.minX, r.minZ, r.maxX, r.maxZ]);

// ---------------------------------------------------------------- gazetteer (needed for village biomes)
const KIND_OK = new Set(["city", "town", "village", "hamlet", "island", "islet", "bay"]);
function enlargePoint(x, z) {
  const i = containing(x, z);
  if (!i || i.f === 1) return [x, z, i];
  return [i.cx + (x - i.cx) * i.f, i.cz + (z - i.cz) * i.f, i];
}
const islandPos = (i) => [+(i.cx + (i.ocx - i.cx) * i.f).toFixed(1), +(i.cz + (i.ocz - i.cz) * i.f).toFixed(1)];
const gazetteer = [];
{
  const seen = new Set();
  for (const pf of [placesVn, placesArch]) {
    if (!pf) continue;
    for (const el of pf.elements) {
      const t = el.tags || {};
      const kind = t.place || (t.natural === "bay" ? "bay" : null);
      if (!kind || !KIND_OK.has(kind)) continue;
      const name = nameOf(t);
      if (!name) continue;
      const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
      if (lat == null) continue;
      let x = toX(lon), z = toZ(lat);
      if (x < BOUNDS.minX || x > BOUNDS.maxX || z < BOUNDS.minZ || z > BOUNDS.maxZ) continue;
      const fromArch = pf === placesArch;
      if (fromArch && !(inBox(HOANG_SA, lat, lon) || inBox(TRUONG_SA, lat, lon))) continue;
      const d = gridSample(sdf, x, z);
      if ((kind === "village") && d > BAND) continue;
      if (kind === "hamlet" && d > 150) continue;
      const k = `${name}|${Math.round(x / 3)}|${Math.round(z / 3)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const [ex, ez, host] = enlargePoint(x, z);
      let pop = t.population ? parseInt(String(t.population).replace(/[^0-9]/g, ""), 10) : undefined;
      if (!Number.isFinite(pop)) pop = undefined;
      const e = { name, ascii: toAscii(name), kind, x: +ex.toFixed(1), z: +ez.toFixed(1) };
      if (pop) e.pop = pop;
      if (host && (kind === "island" || kind === "islet") && host.name === name) { const [px, pz] = islandPos(host); e.x = px; e.z = pz; }
      gazetteer.push(e);
    }
  }
  // named islands that only exist as outlines (no place node)
  const have = new Set(gazetteer.filter((g) => g.kind === "island" || g.kind === "islet").map((g) => g.name));
  for (const i of islands) {
    if (!i.name || have.has(i.name) || i.foreign) continue;
    have.add(i.name);
    const [px, pz] = islandPos(i);
    gazetteer.push({ name: i.name, ascii: toAscii(i.name), kind: i.place === "island" || i.area > 50 ? "island" : "islet", x: px, z: pz });
  }
  log(`gazetteer: ${gazetteer.length} places`);
}
const villages = gazetteer
  .filter((g) => g.kind === "city" || g.kind === "town" || g.kind === "village" || g.kind === "hamlet")
  .map((g) => {
    let r = g.kind === "city" ? 30 : g.kind === "town" ? 12 : g.kind === "village" ? 5 : 3;
    if (g.pop) r = Math.max(r, Math.min(110, Math.sqrt(g.pop) / 14));
    if (g.kind === "village" || g.kind === "hamlet") r = Math.min(r, 8);
    return { x: g.x, z: g.z, r };
  });
const villIdx = buildIndex(villages, 64, (v) => [v.x - v.r * 1.3, v.z - v.r * 1.3, v.x + v.r * 1.3, v.z + v.r * 1.3]);

// ---------------------------------------------------------------- sampling
const MANGROVE = (lat, lon) => (lat < 10.55 && lon > 104.6 && lon < 106.95) || (lat > 10.3 && lat < 10.75 && lon > 106.75 && lon < 107.05);
const DELTA = (lat, lon) => (lat < 11.0 && lon > 104.4 && lon < 107.0) || (lat > 19.8 && lat < 21.1 && lon > 105.5 && lon < 106.9);

function seaDepth(e) {
  const d = Math.max(1, -e);
  return Math.max(SEA_CLAMP, -(SEA_OFFSET + d / V_SEA));
}

/** Raw (pre near-shore ramp) sample. Returns height and class info packed into `o`. */
function sample(x, z, o) {
  // islands (enlarged, inverse-mapped)
  let bestH = -Infinity, bestI = null;
  for (const i of outIdx.query(x, z)) {
    if (x < i.oMinX || x > i.oMaxX || z < i.oMinZ || z > i.oMaxZ) continue;
    const qx = i.cx + (x - i.cx) / i.f, qz = i.cz + (z - i.cz) / i.f;
    const sd = islandSd(i, qx, qz);
    if (sd <= 0) continue;
    const dIn = sd * i.f; // output metres from the enlarged shore
    const h = islandHeight(i, x, z, qx, qz, dIn);
    if (h > bestH) { bestH = h; bestI = i; }
  }
  if (bestI) {
    o.h = bestH; o.island = bestI; o.wall = 0; o.foreign = bestI.foreign; o.mainland = false;
    return o;
  }
  o.island = null;
  const s = gridSample(sdf, x, z);
  const lat = toLat(z), lon = toLon(x);
  o.foreign = !gridAt(vnMask, x, z);
  const e = E.sample(lat, lon, 10);
  // OSM coastlines close river mouths; let Terrarium carve estuaries / river mouths near the coast
  if (s > 0 && !(COAST_MODE && s < 80 && e < -1.5)) {
    o.mainland = true;
    let h = Number.isNaN(e) ? 1 : Math.min(LAND_CLAMP, Math.max(0, e) / V_LAND);
    h = Math.max(0.15, Math.min(h, 0.15 + 1.2 * s));
    let w = 0;
    if (gridAt(continent, x, z) && s > BAND) {
      w = smoothstep(BAND, WALL_FULL, s);
      const wallH = 85 + 55 * fbm(x / 260, z / 260, 3, 5) + 12 * fbm(x / 23, z / 23, 3, 9);
      h = Math.max(h, wallH * w);
    }
    o.h = h; o.wall = w;
    return o;
  }
  o.mainland = false; o.wall = 0;
  let h = seaDepth(Number.isNaN(e) ? -200 : e);
  // reefs
  for (const rf of reefIdx.query(x, z)) {
    if (x < rf.minX || x > rf.maxX || z < rf.minZ || z > rf.maxZ) continue;
    const g = rf.grid;
    const c = Math.round((x - g.ox) / g.cell), r = Math.round((z - g.oz) / g.cell);
    if (c < 0 || r < 0 || c >= g.w || r >= g.h) continue;
    const d = rf.sd[r * g.w + c];
    if (d >= 0) h = Math.max(h, lerp(-3.2, -0.55, smoothstep(0, 5, d)) - 0.15 * fbm(x / 6, z / 6, 2, 3));
  }
  // gentle shelf near the mainland coast
  if (s > -40 && s <= 0) h = lerp(h, Math.max(h, -(0.3 + 0.12 * -s)), smoothstep(-40, -25, s));
  o.h = Math.min(-0.12, h);
  return o;
}

function islandHeight(i, x, z, qx, qz, dIn) {
  const e = E.sample(toLat(qz), toLon(qx), 12);
  const hT = (Number.isNaN(e) ? 0 : Math.max(0, e)) / V_LAND * i.vex;
  let h;
  if (i.karst) {
    const R = i.Rout;
    const n = fbm(x / 9, z / 9, 3, 11);
    if (R > 70) {
      // big limestone islands (Cát Bà …): real relief, exaggerated, with cliffs at the shore
      h = Math.max(hT * 1.8, (6 + 8 * n) * smoothstep(0, 4, dIn));
    } else {
      const cliff = smoothstep(0, clamp(0.3 * R, 0.8, 3), dIn);
      const dome = 0.62 + 0.38 * smoothstep(0, 0.55 * R, dIn);
      h = Math.max(hT * 2.2, i.hk * cliff * (dome + 0.35 * (n - 0.5)));
    }
    return Math.max(0.25, h);
  }
  if (i.coral) {
    h = Math.max(hT, Math.min(0.35 + 0.16 * dIn, 1.2 + 0.03 * i.Rout, 3) + 0.4 * fbm(x / 7, z / 7, 2, 4) * smoothstep(0, 6, dIn));
  } else {
    const hMin = Math.min(0.3 + 0.3 * dIn, 1 + 0.07 * i.Rout) * (0.8 + 0.4 * fbm(x / 11, z / 11, 3, 6));
    h = Math.max(hT, hMin);
  }
  return Math.max(0.2, Math.min(h, 0.2 + 1.1 * dIn));
}

// ---------------------------------------------------------------- chunks
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "chunks"), { recursive: true });
const N = RES + 2 * PAD;
const cx0 = Math.floor(BOUNDS.minX / CHUNK), cx1 = Math.floor((BOUNDS.maxX - 1) / CHUNK);
const cz0 = Math.floor(BOUNDS.minZ / CHUNK), cz1 = Math.floor((BOUNDS.maxZ - 1) / CHUNK);
const manifestChunks = {};
const baked = new Map(); // key -> {h: Float32Array, b: Uint8Array}
let bytes = 0;
const o = {};
const H = new Float32Array(N * N), info = new Array(N * N);
const land = new Uint8Array(N * N), water = new Uint8Array(N * N);

function chunkCandidate(cx, cz) {
  const x0 = cx * CHUNK - 34, x1 = cx * CHUNK + CHUNK + 34, z0 = cz * CHUNK - 34, z1 = cz * CHUNK + CHUNK + 34;
  for (let z = z0; z <= z1; z += CELL) for (let x = x0; x <= x1; x += CELL) {
    const s = gridAt(sdf, x, z);
    // the client renders only baked chunks as terrain: bake all land except the continental interior behind the wall
    if (s > -36 && (s < WALL_FULL + 10 || !gridAt(continent, x, z))) return true;
  }
  for (let gx = Math.floor(x0 / 32); gx <= Math.floor(x1 / 32); gx++)
    for (let gz = Math.floor(z0 / 32); gz <= Math.floor(z1 / 32); gz++) {
      if (outIdx.m.has(gx * 100000 + gz)) return true;
      if (reefIdx.m.has(gx * 100000 + gz)) return true;
    }
  return false;
}

let nCand = 0;
for (let cz = cz0; cz <= cz1; cz++) {
  for (let cx = cx0; cx <= cx1; cx++) {
    if (!chunkCandidate(cx, cz)) continue;
    nCand++;
    const bx = cx * CHUNK - PAD * STEP, bz = cz * CHUNK - PAD * STEP;
    let anyLand = false;
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const k = r * N + c;
      sample(bx + c * STEP, bz + r * STEP, o);
      H[k] = o.h;
      info[k] = { island: o.island, wall: o.wall, foreign: o.foreign, mainland: o.mainland };
      land[k] = o.h > 0 ? 1 : 0;
      water[k] = land[k] ? 0 : 1;
      if (land[k]) anyLand = true;
    }
    let dW = null, dL = null;
    if (anyLand) {
      dW = edt(land, N, N).d2; // for water samples: distance to land
      dL = edt(water, N, N).d2; // for land samples: distance to water
    }
    // near-shore ramp
    let keep = false, landInCore = false;
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const k = r * N + c;
      if (!land[k] && dW) {
        // sea floor may not drop faster than SHORE_SLOPE near a shore; beyond ~20-30 m the raw depth takes over
        // (distances ≥ PAD*STEP are unreliable at chunk edges, so the blend finishes before that)
        const d = Math.sqrt(dW[k]) * STEP;
        const ramped = Math.max(H[k], -SHORE_SLOPE * d);
        H[k] = Math.min(-0.12, lerp(ramped, H[k], smoothstep(18, PAD * STEP - 2, d)));
      }
      const core = r >= PAD && r < PAD + RES && c >= PAD && c < PAD + RES;
      if (core) {
        if (land[k]) landInCore = true;
        if (H[k] > -1.0 || (dW && Math.sqrt(dW[k]) * STEP < 30)) keep = true;
      }
    }
    if (!keep) continue;
    // biomes
    const hts = new Int16Array(RES * RES), bio = new Uint8Array(RES * RES), hf = new Float32Array(RES * RES);
    for (let r = 0; r < RES; r++) for (let c = 0; c < RES; c++) {
      const k = (r + PAD) * N + (c + PAD);
      const x = cx * CHUNK + c * STEP, z = cz * CHUNK + r * STEP;
      const h = H[k];
      hf[r * RES + c] = h;
      hts[r * RES + c] = Math.round(h / HS);
      bio[r * RES + c] = biomeAt(k, x, z, h, dL);
    }
    const buf = Buffer.alloc(12 + RES * RES * 3);
    buf.write("BRC1", 0, "ascii");
    buf.writeUInt16LE(RES, 4);
    buf.writeUInt16LE(landInCore ? 1 : 0, 6);
    buf.writeFloatLE(HS, 8);
    Buffer.from(hts.buffer).copy(buf, 12);
    Buffer.from(bio.buffer).copy(buf, 12 + RES * RES * 2);
    const name = `chunks/${cx}_${cz}.bin`;
    writeFileSync(join(OUT, name), buf);
    bytes += buf.length;
    manifestChunks[`${cx},${cz}`] = name;
    baked.set(`${cx},${cz}`, { h: hf, b: bio });
  }
  if ((cz - cz0) % 8 === 0) log(`row cz=${cz}/${cz1}: ${Object.keys(manifestChunks).length} chunks (${nCand} candidates)`);
}
log(`chunks: ${Object.keys(manifestChunks).length} written, ${(bytes / 1e6).toFixed(1)} MB`);

function slopeOf(k) { return Math.hypot((H[k + 1] - H[k - 1]) / (2 * STEP), (H[k + N] - H[k - N]) / (2 * STEP)); }
function biomeAt(k, x, z, h, dL) {
  const inf = info[k];
  if (h <= 0) return h > -3 ? 1 : 0;
  if (inf.foreign) return 11;
  if (inf.wall > 0.3) return 10;
  const isl = inf.island;
  if (isl && isl.karst && (isl.Rout < 70 || h < 0.5 || slopeOf(k) > 0.9)) return 6;
  // slope (central differences on the padded grid)
  const r = (k / N) | 0, c = k % N;
  const gx = (H[k + 1] - H[k - 1]) / (2 * STEP), gz = (H[k + N] - H[k - N]) / (2 * STEP);
  const slope = Math.hypot(gx, gz);
  const dShore = dL ? Math.sqrt(dL[k]) * STEP : 99;
  const lat = toLat(z), lon = toLon(x);
  const n = fbm(x / 40, z / 40, 3, 21);
  // vertical exaggeration is ~10× on the mainland (1:100 horizontal, 1:10 vertical), so "steep" is relative
  if (slope > (isl ? 1.1 : 2.4)) return 5;
  if (h > 70 && slope > 1.3) return 5;
  for (const v of villIdx.query(x, z)) {
    const d = Math.hypot(x - v.x, z - v.z);
    if (d < v.r * (0.75 + 0.5 * valueNoise(x / 6, z / 6, 33))) return 8;
  }
  if (!isl && MANGROVE(lat, lon) && dShore < 12 && h < 1.0 && n > 0.3) return 9;
  if (dShore < 4.5 && h < 1.6 && slope < 0.6) return 2;
  if (isl && isl.coral) return dShore < 6 ? 2 : n > 0.5 ? 4 : 3;
  if (h < 3 && slope < 0.15 && (DELTA(lat, lon) ? n > 0.25 : n > 0.58 || isl === lySon)) return 7;
  if (h > 9 || n > 0.56) return 4;
  return 3;
}

// ---------------------------------------------------------------- ocean.bin
{
  const cell = 32;
  const w = Math.floor((BOUNDS.maxX - BOUNDS.minX) / cell) + 1, h = Math.floor((BOUNDS.maxZ - BOUNDS.minZ) / cell) + 1;
  const arr = new Int16Array(w * h);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const x = BOUNDS.minX + c * cell, z = BOUNDS.minZ + r * cell;
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    const b = baked.get(`${cx},${cz}`);
    let v;
    if (b) {
      const j = Math.round((x - cx * CHUNK) / STEP), i = Math.round((z - cz * CHUNK) / STEP);
      v = b.h[i * RES + j];
    } else v = sample(x, z, o).h;
    arr[r * w + c] = Math.round(v / HS);
  }
  const buf = Buffer.alloc(24 + w * h * 2);
  buf.write("BRO1", 0, "ascii");
  buf.writeUInt16LE(w, 4); buf.writeUInt16LE(h, 6);
  buf.writeFloatLE(cell, 8); buf.writeFloatLE(BOUNDS.minX, 12); buf.writeFloatLE(BOUNDS.minZ, 16); buf.writeFloatLE(HS, 20);
  Buffer.from(arr.buffer).copy(buf, 24);
  writeFileSync(join(OUT, "ocean.bin"), buf);
  log(`ocean.bin ${w}x${h} (${(buf.length / 1e6).toFixed(2)} MB)`);
}

// ---------------------------------------------------------------- spawn + dock (An Vĩnh harbour, south shore of Lý Sơn)
function bakedH(x, z) {
  const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
  const b = baked.get(`${cx},${cz}`);
  if (!b) return -10;
  const fx = (x - cx * CHUNK) / STEP, fz = (z - cz * CHUNK) / STEP;
  const j = Math.min(RES - 2, Math.floor(fx)), i = Math.min(RES - 2, Math.floor(fz));
  const tx = fx - j, tz = fz - i, a = b.h;
  return (a[i * RES + j] * (1 - tx) + a[i * RES + j + 1] * tx) * (1 - tz) + (a[(i + 1) * RES + j] * (1 - tx) + a[(i + 1) * RES + j + 1] * tx) * tz;
}
const HARBOUR = { lat: 15.3768, lon: 109.1145 }; // Lý Sơn (An Vĩnh) port, south shore
let spawn, dock;
{
  const hx = lySon.cx + (toX(HARBOUR.lon) - lySon.cx) * lySon.f;
  // search a few x offsets for the best south-facing shoreline (open water to the south)
  let best = null;
  for (let dx = -30; dx <= 30; dx += 2) {
    const x = hx + dx;
    let zShore = null;
    for (let z = lySon.cz; z < lySon.cz + 400; z += 0.5) {
      if (bakedH(x, z) <= 0) { zShore = z; break; }
    }
    if (zShore == null) continue;
    // openness: water for 40 m seaward, gentle land behind
    let ok = true;
    for (let s = 2; s <= 40; s += 2) if (bakedH(x, zShore + s) > -0.3) ok = false;
    const landSlope = Math.abs(bakedH(x, zShore - 6) - bakedH(x, zShore - 2));
    const score = Math.abs(dx) * 0.2 + landSlope * 3 + (ok ? 0 : 100);
    if (!best || score < best.score) best = { x, z: zShore, score };
  }
  // seaward direction = away from the land (average of water directions)
  let sx = 0, sz = 0;
  for (let a = 0; a < 32; a++) {
    const ang = (a / 32) * Math.PI * 2, dx = Math.sin(ang), dz = Math.cos(ang);
    let wsum = 0;
    for (let s = 3; s <= 15; s += 3) wsum += bakedH(best.x + dx * s, best.z + dz * s) <= 0 ? 1 : 0;
    sx += dx * wsum; sz += dz * wsum;
  }
  const L = Math.hypot(sx, sz) || 1;
  sx /= L; sz /= L;
  dock = { x: +best.x.toFixed(2), z: +best.z.toFixed(2), yaw: +Math.atan2(sx, sz).toFixed(4) };
  // spawn: on land 3 m inland of the waterline
  let px = best.x - sx * 3, pz = best.z - sz * 3;
  for (let s = 3; s < 12 && bakedH(px, pz) < 0.3; s++) { px = best.x - sx * s; pz = best.z - sz * s; }
  spawn = [+px.toFixed(2), +(bakedH(px, pz) + 1).toFixed(2), +pz.toFixed(2)];
  dock.seaward = [+sx.toFixed(4), +sz.toFixed(4)];
  log(`dock ${JSON.stringify(dock)}, spawn ${JSON.stringify(spawn)}`);
}

// ---------------------------------------------------------------- manifest + gazetteer
const islandList = islands
  .filter((i) => i.name && !i.foreign)
  .sort((a, b) => b.area - a.area)
  .map((i) => { const [x, z] = islandPos(i); return { name: i.name, x, z, enlarge: +i.f.toFixed(2), radius: +(i.rmax * i.f).toFixed(1) }; });
// Lý Sơn first
islandList.sort((a, b) => (b.name === "Lý Sơn") - (a.name === "Lý Sơn"));
const lyExt = { w: (lySon.maxX - lySon.minX) * lySon.f, d: (lySon.maxZ - lySon.minZ) * lySon.f };
const manifest = {
  version: 1,
  origin: { lat: LAT0, lon: LON0 },
  scale: SCALE, vScaleLand: V_LAND, vScaleSea: V_SEA, seaOffset: SEA_OFFSET,
  chunkSize: CHUNK, res: RES,
  bounds: BOUNDS,
  chunks: manifestChunks,
  ocean: "ocean.bin",
  spawn,
  dock: { x: dock.x, z: dock.z, yaw: dock.yaw },
  islands: islandList,
};
writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest));
writeFileSync(join(OUT, "gazetteer.json"), JSON.stringify(gazetteer));
// handy for the preview / report
writeFileSync(join(CACHE, "bake-summary.json"), JSON.stringify({
  origin: manifest.origin, spawn, dock, seaward: dock.seaward,
  lySon: { f: lySon.f, width: lyExt.w, depth: lyExt.d, cx: lySon.cx, cz: lySon.cz },
  chunks: Object.keys(manifestChunks).length, bytes,
  islands: islands.length, enlarged: islands.filter((i) => i.f > 1.05).length,
}, null, 1));
let total = 0;
for (const f of ["manifest.json", "gazetteer.json", "ocean.bin"]) total += statSync(join(OUT, f)).size;
log(`Lý Sơn enlarged ${lyExt.w.toFixed(0)} m × ${lyExt.d.toFixed(0)} m (×${lySon.f.toFixed(2)})`);
log(`public/world total ${((total + bytes) / 1e6).toFixed(1)} MB`);
if (process.env.BAKE_STATS) {
  const k = islands.filter((i) => i.karst);
  const q = (a, p) => a.slice().sort((x, y) => x - y)[Math.floor(a.length * p)];
  console.log("karst islands", k.length, "f p10/50/90", q(k.map((i) => i.f), 0.1), q(k.map((i) => i.f), 0.5), q(k.map((i) => i.f), 0.9),
    "Rout p50/90", q(k.map((i) => i.Rout), 0.5), q(k.map((i) => i.Rout), 0.9), "req p50", q(k.map((i) => i.req), 0.5),
    "units", new Set(k.map((i) => i.unit)).size, "biggest unit", Math.max(...k.map((i) => i.unit.members.length)));
  const ku = [...new Set(k.map((i) => i.unit))];
  console.log("karst unit mainland cap p10/50/90", q(ku.map((u) => u.mcap ?? 0), 0.1), q(ku.map((u) => u.mcap ?? 0), 0.5), q(ku.map((u) => u.mcap ?? 0), 0.9), "fDes p50", q(ku.map((u) => u.fDes), 0.5));
  console.log("karst sdf at centroid p10/50/90", q(k.map((i) => gridSample(sdf, i.ocx, i.ocz)), 0.1), q(k.map((i) => gridSample(sdf, i.ocx, i.ocz)), 0.5), q(k.map((i) => gridSample(sdf, i.ocx, i.ocz)), 0.9));
  const big = [...new Set(k.map((i) => i.unit))].sort((a, b) => b.members.length - a.members.length).slice(0, 5);
  for (const u of big) console.log(" unit", u.members.length, u.members[0].name, u.f.toFixed(2), u.fDes.toFixed(2), u.cap.toFixed(2));
}

// ---------------------------------------------------------------- shared/constants.ts (spawn + starter boat slots)
{
  // replicate the client's dock placement (src/world/LySon.ts): seaward = direction with the lowest terrain over 4..20 m,
  // dock root = first point inland with h ≥ 0.6, dock length 20 m
  let best = { dx: 0, dz: 1, score: Infinity };
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2, dx = Math.sin(a), dz = Math.cos(a);
    let score = 0;
    for (let s = 4; s <= 20; s += 4) score += bakedH(dock.x + dx * s, dock.z + dz * s);
    if (score < best.score) best = { dx, dz, score };
  }
  let sx = dock.x, sz = dock.z;
  for (let s = 0; s < 30 && bakedH(sx, sz) < 0.6; s++) { sx -= best.dx; sz -= best.dz; }
  const ex = sx + best.dx * 20, ez = sz + best.dz * 20;
  const px = best.dz, pz = -best.dx; // perpendicular
  const slots = [-5.25, -1.75, 1.75, 5.25].map((o) => [+(ex + best.dx * 3.5 + px * o).toFixed(2), 0, +(ez + best.dz * 3.5 + pz * o).toFixed(2)]);
  for (const s of slots) if (bakedH(s[0], s[2]) > -0.8) console.warn(`[bake] boat slot ${s} is shallow (${bakedH(s[0], s[2]).toFixed(2)} m)`);
  const fmt = (v) => `[${v.join(", ")}]`;
  const cpath = join(ROOT, "shared", "constants.ts");
  let src = readFileSync(cpath, "utf8");
  src = src.replace(/export const WORLD_SPAWN: Vec3 = \[[^\]]*\];/, `export const WORLD_SPAWN: Vec3 = ${fmt(spawn)};`);
  src = src.replace(/export const STARTER_BOAT_SLOTS: Vec3\[\] = \[[\s\S]*?\n\];/, `export const STARTER_BOAT_SLOTS: Vec3[] = [\n${slots.map((s) => `  ${fmt(s)},`).join("\n")}\n];`);
  writeFileSync(cpath, src);
  log(`shared/constants.ts: spawn ${fmt(spawn)}, boat slots ${slots.map(fmt).join(" ")} (depths ${slots.map((s) => bakedH(s[0], s[2]).toFixed(1)).join(", ")})`);
}
if (process.env.BAKE_SDFMAP) {
  let out = "";
  for (let lat = 15.7; lat >= 15.2; lat -= 0.0125) {
    let row = "";
    for (let lon = 108.6; lon <= 109.3; lon += 0.0075) row += gridSample(sdf, toX(lon), toZ(lat)) > 0 ? "#" : ".";
    out += row + "\n";
  }
  console.log(out);
}
