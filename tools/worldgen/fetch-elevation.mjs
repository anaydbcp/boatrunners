#!/usr/bin/env node
// Download AWS Terrain Tiles (Terrarium PNG, elevation incl. bathymetry) covering the Vietnamese coast.
//
//  pass 1  z=7  (~1.2 km/px)  whole world bounds — ocean.bin + finding the coast
//  pass 2  z=10 (~150 m/px)   every tile within ~60 km (real) of a coastline found in pass 1
//  pass 3  z=12 (~38 m/px)    tiles holding small islands (OSM island/islet points + closed coastline rings),
//                             since enlarged islands are sampled at 2 m game / enlarge ≈ 30-60 m real.
//
// Tiles are cached in tools/worldgen/cache/terrarium/{z}/{x}/{y}.png. Run fetch-places first so pass 3
// knows where the islands are (it still works without, just with fewer z=12 tiles).
import { mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { TILE_URL, tilePath, lon2tx, lat2ty, tx2lon, ty2lat, decodeTerrarium, CACHE } from "./lib/tiles.mjs";
import { BBOX } from "./fetch-places.mjs";

const CONCURRENCY = 6;

async function exists(p) { try { await stat(p); return true; } catch { return false; } }

async function download(z, x, y) {
  const p = tilePath(z, x, y);
  if (await exists(p)) return "cached";
  await mkdir(dirname(p), { recursive: true });
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(TILE_URL(z, x, y), { headers: { "user-agent": "boatrunners-worldgen/0.1" } });
      if (res.status === 404) { await writeFile(p + ".404", ""); return "404"; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await writeFile(p, buf);
      return "ok";
    } catch (e) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      if (attempt === 4) { console.warn(`  failed ${z}/${x}/${y}: ${e.message}`); return "fail"; }
    }
  }
}

async function fetchAll(label, tiles) {
  const list = [...tiles].map((k) => k.split("/").map(Number));
  let i = 0, done = 0;
  const stats = { ok: 0, cached: 0, 404: 0, fail: 0 };
  const t0 = Date.now();
  async function worker() {
    while (i < list.length) {
      const [z, x, y] = list[i++];
      const r = await download(z, x, y);
      stats[r]++;
      if (++done % 100 === 0) console.log(`  ${label}: ${done}/${list.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`[elev] ${label}: ${list.length} tiles`, stats, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
}

function tilesInBox(z, s, w, n, e, set) {
  const x0 = Math.floor(lon2tx(w, z)), x1 = Math.floor(lon2tx(e, z));
  const y0 = Math.floor(lat2ty(n, z)), y1 = Math.floor(lat2ty(s, z));
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) set.add(`${z}/${x}/${y}`);
  return set;
}

function loadJson(p) { return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null; }

async function main() {
  // ---- pass 1: z7 over everything
  const Z0 = 7;
  const t7 = tilesInBox(Z0, BBOX.s, BBOX.w, BBOX.n, BBOX.e, new Set());
  await fetchAll("z7", t7);

  // mosaic of z7
  const X0 = Math.floor(lon2tx(BBOX.w, Z0)), X1 = Math.floor(lon2tx(BBOX.e, Z0));
  const Y0 = Math.floor(lat2ty(BBOX.n, Z0)), Y1 = Math.floor(lat2ty(BBOX.s, Z0));
  const W = (X1 - X0 + 1) * 256, H = (Y1 - Y0 + 1) * 256;
  const mos = new Float32Array(W * H);
  for (let tx = X0; tx <= X1; tx++) for (let ty = Y0; ty <= Y1; ty++) {
    const p = tilePath(Z0, tx, ty);
    if (!existsSync(p)) continue;
    const t = decodeTerrarium(readFileSync(p));
    for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++)
      mos[((ty - Y0) * 256 + r) * W + (tx - X0) * 256 + c] = t[r * 256 + c];
  }
  // coast pixels → z10 tiles within ~60 km
  const Z1 = 10;
  const t10 = new Set();
  const RAD_DEG = 0.55;
  let coast = 0;
  const mark = new Set();
  for (let r = 1; r < H - 1; r++) for (let c = 1; c < W - 1; c++) {
    const i = r * W + c;
    const land = mos[i] > 0;
    if (!land) continue;
    if (mos[i - 1] > 0 && mos[i + 1] > 0 && mos[i - W] > 0 && mos[i + W] > 0) continue;
    coast++;
    const lon = tx2lon(X0 + (c + 0.5) / 256, Z0), lat = ty2lat(Y0 + (r + 0.5) / 256, Z0);
    if (lat < BBOX.s || lat > BBOX.n || lon < BBOX.w || lon > BBOX.e) continue;
    const key = `${Math.round(lat * 10)}/${Math.round(lon * 10)}`;
    if (mark.has(key)) continue;
    mark.add(key);
    tilesInBox(Z1, Math.max(BBOX.s, lat - RAD_DEG), Math.max(BBOX.w, lon - RAD_DEG), Math.min(BBOX.n, lat + RAD_DEG), Math.min(BBOX.e, lon + RAD_DEG), t10);
  }
  console.log(`[elev] z7 coast pixels: ${coast}`);

  // ---- islands from OSM (pass 3 + extra z10 around them)
  const t12 = new Set();
  const placeFiles = ["places_vn", "places_archipelagos"].map((n) => loadJson(join(CACHE, "osm", `${n}.json`)));
  let nIsl = 0;
  for (const pf of placeFiles) {
    if (!pf) continue;
    for (const el of pf.elements) {
      const t = el.tags || {};
      if (!/^(island|islet)$/.test(t.place || "") && t.natural !== "reef") continue;
      const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
      if (lat == null || lat < BBOX.s || lat > BBOX.n || lon < BBOX.w || lon > BBOX.e) continue;
      nIsl++;
      tilesInBox(12, lat - 0.02, lon - 0.02, lat + 0.02, lon + 0.02, t12);
      tilesInBox(Z1, lat - 0.15, lon - 0.15, lat + 0.15, lon + 0.15, t10);
    }
  }
  const coastEls = readdirSync(join(CACHE, "osm")).filter((f) => f.startsWith("coastline_")).flatMap((f) => loadJson(join(CACHE, "osm", f)).elements);
  let nRing = 0;
  {
    for (const el of coastEls) {
      if (el.type !== "way" || !el.geometry) continue;
      const g = el.geometry;
      if (el.nodes[0] !== el.nodes[el.nodes.length - 1]) continue;
      let s = 90, n = -90, w = 180, e = -180;
      for (const p of g) { s = Math.min(s, p.lat); n = Math.max(n, p.lat); w = Math.min(w, p.lon); e = Math.max(e, p.lon); }
      if (n - s > 0.25 || e - w > 0.25) continue; // big islands: z10 is enough
      nRing++;
      tilesInBox(12, s, w, n, e, t12);
      tilesInBox(Z1, s - 0.1, w - 0.1, n + 0.1, e + 0.1, t10);
    }
  }
  console.log(`[elev] island points ${nIsl}, closed small rings ${nRing}`);
  await fetchAll("z10", t10);
  await fetchAll("z12", t12);
}

main().catch((e) => { console.error(e); process.exit(1); });
