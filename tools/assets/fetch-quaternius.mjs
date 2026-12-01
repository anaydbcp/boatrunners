#!/usr/bin/env node
// Downloads Quaternius (quaternius.com, CC0) packs into asset-library/quaternius/<pack>/.
// Usage: node tools/assets/fetch-quaternius.mjs [pack ...] [--force] [--keep-all]
// Routes, in order of preference:
//   itch:  $0 tier on quaternius.itch.io (scripted itch flow, see lib.mjs)
//   drive: public Google Drive folder from quaternius.com (anonymous download; often blocked by "quota exceeded")
//   polypizza: poly.pizza bundle page -> per-model GLB on static.poly.pizza
// Downloads are untrusted data; nothing is executed.

import fs from "node:fs";
import path from "node:path";
import { ROOT, fetchItch, runPacks, walk } from "./lib.mjs";
import { objToGlb } from "./obj2glb.mjs";
import { fetchDrive, fetchPolyPizza, fetchPolyPizzaSearch } from "./lib-quaternius.mjs";

export const PACKS = [
  { name: "stylized-nature-megakit", itch: "quaternius/stylized-nature-megakit" },
  { name: "medieval-village-megakit", itch: "quaternius/medieval-village-megakit" },
  { name: "fantasy-props-megakit", itch: "quaternius/fantasy-props-megakit" },
  { name: "universal-animation-library", itch: "quaternius/universal-animation-library" },
  { name: "universal-base-characters", itch: "quaternius/universal-base-characters" },
  { name: "modular-character-outfits-fantasy", itch: "quaternius/modular-character-outfits-fantasy" },
  { name: "lowpoly-farm-buildings", itch: "quaternius/lowpoly-farm-buildings", convertObj: true },
  { name: "150-lowpoly-nature-models", itch: "quaternius/150-lowpoly-nature-models", convertObj: true },
  { name: "textured-lowpoly-trees", itch: "quaternius/textured-lowpoly-trees", convertObj: true },
  { name: "lowpoly-animated-animals", itch: "quaternius/lowpoly-animated-animals" },
  { name: "lowpoly-animated-fish", itch: "quaternius/lowpoly-animated-fish" },
  // packs only on quaternius.com (Google Drive) -> poly.pizza bundle mirror (official Quaternius account)
  { name: "pirate-kit", polypizza: "Pirate-kit-0q5ulmIYqQ" },
  { name: "survival-pack", polypizza: "Survival-Pack-XzvQPP0yWB" },
  { name: "ultimate-stylized-nature", polypizza: "Ultimate-Stylized-Nature-Pack-zyIyYd9yGr" },
  { name: "ultimate-rpg-items", polypizza: "Ultimate-RPG-Items-Bundle-h8mhlZ0dG8" },
  { name: "ultimate-fantasy-rts", polypizza: "Ultimate-Fantasy-RTS-nSDjmACoSU" },
  { name: "medieval-village-pack", polypizza: "Medieval-Village-Pack-NsHhjhlrfY" },
  { name: "animated-men-pack", polypizza: "Animated-Men-Pack-DAC9SDgMQT" },
  { name: "animated-women-pack", polypizza: "Animated-Women-Pack-HHSKxnk1mY" },
  { name: "ultimate-food-pack", polypizza: "Ultimate-Food-Pack-h3WC1gyRb4" },
  { name: "ultimate-house-interior", polypizza: "Ultimate-House-Interior-Pack-2SXnFbwFzm" },
  // Drive-only packs: anonymous Google Drive downloads hit "quota exceeded", so boats/ships are gathered from
  // Quaternius' own poly.pizza uploads by search instead ("Ships" pack on quaternius.com is the Drive original).
  // { name: "ships", drive: "1Qf31QTnGfxRzYxx8dHmlVGDT4KmIa0Vy" },
  { name: "boats-and-ships", creator: "Quaternius", polypizzaSearch: ["boat", "ship", "sail boat", "raft", "canoe", "dock", "pier"] },
  { name: "props-search", creator: "Quaternius", polypizzaSearch: ["sign", "fishing rod", "fern", "hut", "market stall"] },
  { name: "palms-and-tropical", creator: "Quaternius", polypizzaSearch: ["palm", "palm tree", "bamboo", "tropical"] },
];

// run only when executed directly (build-manifest imports PACKS for INDEX.md)
if (import.meta.url === `file://${process.argv[1]}`) {
  await runPacks("quaternius", PACKS, { itch: fetchItch, drive: fetchDrive, polypizza: fetchPolyPizza, polypizzaSearch: fetchPolyPizzaSearch });
  // OBJ-only packs -> <pack>/GLB-converted/*.glb (flat MTL colours; see obj2glb.mjs)
  for (const p of PACKS.filter((x) => x.convertObj)) {
    const dir = path.join(ROOT, "asset-library", "quaternius", p.name);
    const out = path.join(dir, "GLB-converted");
    if (!fs.existsSync(dir) || fs.existsSync(out)) continue;
    const objs = walk(dir).filter((f) => /\.obj$/i.test(f));
    for (const f of objs) objToGlb(f, path.join(out, path.basename(f).replace(/\.obj$/i, ".glb")));
    console.log(`~ ${p.name}: converted ${objs.length} OBJ -> GLB-converted/`);
  }
}
