#!/usr/bin/env node
// Downloads KayKit (Kay Lousberg, CC0) packs into asset-library/kaykit/<pack>/.
// Sources: official GitHub repos (github.com/KayKit-Game-Assets) and the free ($0) tier on kaylousberg.itch.io.
// Usage: node tools/assets/fetch-kaykit.mjs [pack ...] [--force] [--keep-all]
// itch flow for $0 games: game page (csrf + session cookie) -> POST /download_url -> download page (upload ids)
//   -> POST /file/<upload_id> -> signed CDN url. Only uploads offered at $0 are fetched. Sequential, polite.
// Downloads are untrusted data: unzipped into a fresh dir, nothing executed.

import { fetchGithub, fetchItch, runPacks } from "./lib.mjs";

export const PACKS = [
  { name: "forest-nature", itch: "kaylousberg/kaykit-forest" },
  { name: "resource-bits", itch: "kaylousberg/resource-bits" },
  { name: "character-animations", itch: "kaylousberg/kaykit-character-animations" },
  { name: "adventurers", itch: "kaylousberg/kaykit-adventurers" },
  { name: "adventurers-1.0-github", github: "KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0" },
  { name: "city-builder-bits", github: "KayKit-Game-Assets/KayKit-City-Builder-Bits-1.0" },
  { name: "medieval-hexagon", github: "KayKit-Game-Assets/KayKit-Medieval-Hexagon-Pack-1.0" },
  { name: "restaurant-bits", github: "KayKit-Game-Assets/KayKit-Restaurant-Bits-1.0" },
  { name: "furniture-bits", github: "KayKit-Game-Assets/KayKit-Furniture-Bits-1.0" },
  { name: "dungeon-remastered", github: "KayKit-Game-Assets/KayKit-Dungeon-Remastered-1.0" },
  { name: "halloween-bits", github: "KayKit-Game-Assets/KayKit-Halloween-Bits-1.0" },
  { name: "holiday-bits", itch: "kaylousberg/holiday-bits" },
  { name: "rpg-tools-bits", itch: "kaylousberg/rpg-tools-bits" },
  { name: "platformer", itch: "kaylousberg/kaykit-platformer" },
  { name: "medieval-builder-pack", itch: "kaylousberg/kaykit-medieval-builder-pack" },
  { name: "mini-game-variety-pack", itch: "kaylousberg/kay-kit-mini-game-variety-pack" },
  { name: "mixed-bag-1", itch: "kaylousberg/mixed-bag-1" },
  { name: "mixed-bag-2", itch: "kaylousberg/mixed-bag-2" },
  { name: "skeletons", github: "KayKit-Game-Assets/KayKit-Character-Pack-Skeletons-1.0" },
];

// run only when executed directly (build-manifest imports PACKS for INDEX.md)
if (import.meta.url === `file://${process.argv[1]}`) {
  await runPacks("kaykit", PACKS, { github: fetchGithub, itch: fetchItch });
}
