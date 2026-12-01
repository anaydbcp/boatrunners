# Baked world format (public/world/)

Produced by `tools/worldgen/bake.mjs`, consumed by `src/world/ChunkManager.ts`.

## Coordinate system
- Game units are metres. **x = east, y = up, z = south** (three.js: north is -z).
- Origin = area centroid of the big Lý Sơn island outline from OSM (15.38181 N, 109.1179 E — the
  exact value is in `manifest.origin`). Sea level y = 0.
- Horizontal scale 1:100 (1 real km = 10 game m) with local equirectangular projection:
  `x = (lon - lon0) * 111320 * cos(lat0) / 100`, `z = -(lat - lat0) * 110574 / 100`.
- Small islands are enlarged about their centroid (see bake.mjs; Lý Sơn ≈ ×6). Close archipelagos
  (Lý Sơn + Bé, Côn Đảo, Cù Lao Chàm …) are enlarged as one unit about the main island's centroid, so their
  layout is kept; enlargement is capped so outlines keep a channel to neighbours and the mainland.
- Vertical: land heights real/10 (clamped 250; enlarged islands get up to ×1.35 extra, Hạ Long karst
  islets become tall towers), sea floor `-(seaOffset + depth/vScaleSea)` = `-(2.5 + real/50)` clamped to -60,
  so open water is always ≥ 2.5 m deep; within ~20 m of a shore the floor rises at most 0.35 m/m to the
  waterline. Reef flats (OSM natural=reef, Hoàng Sa / Trường Sa) sit at ≈ -0.6 m.
- Mainland: natural terrain within 400 m (≈ 40 km real) of the coast; from 400 → 520 m inland it ramps up
  into a mountain wall (biome 10, 85-150 m). Chunks are not baked deeper inland than that — `ocean.bin`
  (which holds land heights too) covers it.

## manifest.json
```jsonc
{
  "version": 1,
  "origin": { "lat": 15.383, "lon": 109.12 },
  "scale": 100, "vScaleLand": 10, "vScaleSea": 50, "seaOffset": 2.5,
  "chunkSize": 256,           // metres per chunk edge
  "res": 129,                 // samples per edge (2 m spacing, edges shared with neighbours)
  "bounds": { "minX": -6500, "maxX": 8500, "minZ": -7500, "maxZ": 9500 },
  "chunks": { "cx,cz": "chunks/cx_cz.bin", ... },   // only chunks with land, reef flats (> -1 m) or within 30 m of land
  "ocean": "ocean.bin",
  "spawn": [x, y, z],          // An Vĩnh harbour (south shore of Lý Sơn), on land next to the water, y = ground + 1
  "dock": { "x": .., "z": .., "yaw": .. },   // waterline point where the starter dock starts; seaward direction is
                                             // (sin yaw, cos yaw) in (x, z), i.e. yaw = atan2(dx, dz) = three.js rotation.y
                                             // that turns +z towards the sea
  "islands": [ { "name": "Lý Sơn", "x":.., "z":.., "enlarge": 6, "radius": .. }, ... ]  // named VN islands, Lý Sơn first,
                                             // x/z = enlarged position of the island's own centroid, radius = enlarged max extent
}
```
Chunk (cx, cz) covers x ∈ [cx*256, cx*256+256], z ∈ [cz*256, cz*256+256].

## chunks/cx_cz.bin (little-endian)
| offset | type | meaning |
|---|---|---|
| 0 | char[4] | magic `BRC1` |
| 4 | u16 | res (129) |
| 6 | u16 | flags (bit0 = contains land) |
| 8 | f32 | heightScale (metres per unit, 0.05) |
| 12 | i16[res*res] | heights, row-major: row = z index (north→south), col = x index (west→east). h_m = value*heightScale |
| … | u8[res*res] | biome id per sample (same order) |

Biome ids: 0 deep water, 1 shallow water, 2 sand/beach, 3 grass, 4 forest, 5 rock/cliff, 6 karst, 7 farmland, 8 village/urban, 9 mangrove, 10 mountain border, 11 foreign land (not Vietnam).

## ocean.bin — whole-world low-res heights (sea floor + land), used for water tint + unbaked chunks
| offset | type | meaning |
|---|---|---|
| 0 | char[4] | `BRO1` |
| 4 | u16, u16 | w, h |
| 8 | f32 | cellSize (m) |
| 12 | f32, f32 | originX, originZ (world coords of sample [0,0]) |
| 20 | f32 | heightScale |
| 24 | i16[w*h] | heights (row-major, z rows) |

## gazetteer.json
`[{ "name": "Hội An", "ascii": "Hoi An", "kind": "city|town|village|hamlet|island|islet|bay", "x": .., "z": .., "pop": 120000 }]`
Vietnamese names keep diacritics (`name:vi`, falling back to `name`). Only places inside Vietnam (incl. Hoàng Sa /
Trường Sa archipelagos). Kept: all cities/towns, villages within 400 m (≈ 40 km real) of the coast,
hamlets within 150 m inland, all named islands/islets/bays. Positions on enlarged islands are enlarged too.

## Regenerating
`npm run world:fetch` (Terrarium tiles z7/z10/z12 + OSM Overpass data → `tools/worldgen/cache/`, gitignored), then
`npm run world:bake`; `node tools/worldgen/preview.mjs` writes overview PNGs to `tools/worldgen/cache/`.
