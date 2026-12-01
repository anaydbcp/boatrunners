#!/usr/bin/env node
// Fetch place names, island outlines and the Vietnam boundary from the OSM Overpass API.
// Raw responses are cached in tools/worldgen/cache/osm/*.json (delete a file to refetch it).
//
//   node tools/worldgen/fetch-places.mjs
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, "cache", "osm");
const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
];

// World bounds (lat/lon) — keep in sync with bake.mjs BOUNDS_LL.
export const BBOX = { s: 6.3, w: 102.9, n: 22.4, e: 117.1 };
export const HOANG_SA = { s: 15.6, w: 111.0, n: 17.3, e: 113.0 };
export const TRUONG_SA = { s: 6.3, w: 111.3, n: 12.0, e: 117.1 }; // query box; bake.mjs uses a tighter VN box

const bb = (b) => `${b.s},${b.w},${b.n},${b.e}`;

const QUERIES = {
  // All populated places + islands + bays inside Vietnam (admin area incl. territorial sea).
  places_vn: `[out:json][timeout:600];
area["ISO3166-1"="VN"][admin_level=2]->.vn;
(
  nwr["place"~"^(city|town|village|hamlet|island|islet|archipelago)$"](area.vn);
  nwr["natural"="bay"](area.vn);
);
out center tags;`,
  // Islands / reefs of the Hoàng Sa and Trường Sa archipelagos (outside OSM's VN polygon).
  places_archipelagos: `[out:json][timeout:300];
(
  nwr["place"~"^(island|islet|archipelago)$"](${bb(HOANG_SA)});
  nwr["place"~"^(island|islet|archipelago)$"](${bb(TRUONG_SA)});
  nwr["natural"="reef"](${bb(HOANG_SA)});
  nwr["natural"="reef"](${bb(TRUONG_SA)});
);
out center tags;`,
  // Vietnam national boundary (used to tag foreign land).
  boundary_vn: `[out:json][timeout:300];
relation["ISO3166-1"="VN"][admin_level=2];
out geom;`,
  // Island / islet / reef outlines (ways + multipolygons) with full geometry.
  islands_geom: `[out:json][timeout:600];
area["ISO3166-1"="VN"][admin_level=2]->.vn;
(
  wr["place"~"^(island|islet)$"](area.vn);
  wr["place"~"^(island|islet)$"](${bb(HOANG_SA)});
  wr["place"~"^(island|islet)$"](${bb(TRUONG_SA)});
  wr["natural"="reef"](${bb(HOANG_SA)});
  wr["natural"="reef"](${bb(TRUONG_SA)});
);
out geom;`,
};

// Coastline ways (crisp mainland coast + island rings), fetched in 3°×3° tiles to keep each query light.
for (let s = BBOX.s; s < BBOX.n; s += 3) {
  for (let w = BBOX.w; w < BBOX.e; w += 3) {
    const t = { s, w, n: Math.min(BBOX.n, s + 3), e: Math.min(BBOX.e, w + 3) };
    QUERIES[`coastline_${s.toFixed(1)}_${w.toFixed(1)}`] = `[out:json][timeout:600];
way["natural"="coastline"](${bb(t)});
out geom;`;
  }
}

async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

async function overpass(name, q) {
  const out = join(CACHE, `${name}.json`);
  if (await exists(out)) { console.log(`[places] ${name}: cached`); return; }
  for (let attempt = 0; attempt < 14; attempt++) {
    const url = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      console.log(`[places] ${name}: querying ${url} (attempt ${attempt + 1})`);
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "boatrunners-worldgen/0.1" },
        body: "data=" + encodeURIComponent(q),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const txt = await res.text();
      const j = JSON.parse(txt);
      if (j.remark && /error|timed out/i.test(j.remark)) throw new Error(j.remark);
      await writeFile(out, txt);
      console.log(`[places] ${name}: ${j.elements.length} elements, ${(txt.length / 1e6).toFixed(1)} MB`);
      return;
    } catch (e) {
      console.warn(`[places] ${name}: ${e.message}`);
      await new Promise((r) => setTimeout(r, Math.min(120000, 10000 * 2 ** Math.min(attempt, 4))));
    }
  }
  throw new Error(`overpass ${name} failed`);
}

async function main() {
  await mkdir(CACHE, { recursive: true });
  const only = process.argv.slice(2);
  const entries = Object.entries(QUERIES);
  if (process.env.REVERSE) entries.reverse(); // lets a second process work from the other end
  for (const [name, q] of entries) {
    if (only.length && !only.some((o) => name.startsWith(o))) continue;
    await overpass(name, q);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
