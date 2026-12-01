# Asset styles (public/assets/<style>/manifest.json)

Three candidate styles live side by side until one is chosen: `kenney`, `quaternius`, `kaykit`.
Game code never references model files directly — it asks `src/assets/registry.ts` for a **logical id**.

## Logical ids (src/assets/ids.ts is the source of truth)
Nature: tree_palm, tree_palm_bent, tree_broadleaf, tree_pine, tree_dead, bush, bush_flower, grass_tuft, flower, fern, rock_s, rock_m, rock_l, cliff_rock, stump, log
Coast/props: dock_plank, dock_post, crate, barrel, sack, fence, rope_coil, fishing_net, campfire, bucket, chest, signpost
Buildings: hut, house_small, house_large, tower, market_stall, well, windmill
Boats: boat_rowboat, boat_sailboat, boat_ship
Character: character (rigged + animated)

Each id may map to 1..n variants (randomly chosen per instance).

## manifest.json
```jsonc
{
  "style": "kenney",
  "artist": "Kenney (kenney.nl)",
  "license": "CC0 1.0",
  "shading": "flat",                 // flat | smooth | gradient — hint for procedural pieces + terrain
  "palette": {                        // sampled from the pack so procedural Vietnamese pieces match
    "sand": "#e8d39b", "grass": "#7bb661", "forest": "#4f8a3c", "rock": "#8c8c8c", "karst": "#9aa39a",
    "farmland": "#b9c46a", "wood": "#a0703c", "wood_dark": "#6b4423", "thatch": "#d9b56b", "bamboo": "#b6c45a",
    "cloth_red": "#c8372d", "roof_tile": "#a4472f", "lantern": "#e94b35", "skin": "#e0ac7e", "water_shallow": "#3fc1c9", "water_deep": "#1b4f72"
  },
  "models": {
    "tree_palm": [ { "url": "models/palm_a.glb", "scale": 1.0, "yOffset": 0 } ],
    ...
  },
  "character": {
    "url": "models/character.glb", "scale": 1.0, "height": 1.8,
    "animations": { "idle": "Idle", "walk": "Walk", "run": "Run", "jump": "Jump", "fall": "Fall", "swim": "Swim", "sit": "Sit" }
  }
}
```
- `url` is relative to `public/assets/<style>/`.
- `scale` normalises the model to game metres (a palm ≈ 6–9 m tall, a crate ≈ 0.8 m, character ≈ 1.8 m).
- Animation values are clip names inside the GLB (or separate `{ "url": .., "clip": .. }` objects). Missing ones fall back to the closest available.
- Raw full downloads live in `asset-library/<style>/` (gitignored); `npm run assets:manifest` copies only referenced files into `public/assets/<style>/`.
