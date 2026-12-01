#!/usr/bin/env node
// Downloads Kenney (kenney.nl, CC0) packs into asset-library/kenney/<slug>/.
// Usage: node tools/assets/fetch-kenney.mjs [slug ...]   (no args = all SLUGS below)
//        --force   re-download packs that already exist
//        --keep-all  don't prune duplicate formats (FBX/OBJ/DAE when GLB exists, WAV/MP3 when OGG exists)
// Each asset page (https://kenney.nl/assets/<slug>) carries a data-download-id; the site turns it into a
// signed zip URL via https://kenney.nl/download-link/<id>. Downloads run sequentially (be polite).
// Downloads are treated as untrusted data: unzipped into a fresh directory, nothing is executed.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SLUGS = [
  // ---- 3D kits ----
  "pirate-kit", "watercraft-kit", "nature-kit", "survival-kit", "fantasy-town-kit", "castle-kit",
  "food-kit", "furniture-kit", "modular-buildings", "building-kit", "city-kit-commercial",
  "city-kit-suburban", "city-kit-roads", "city-kit-industrial", "holiday-kit", "mini-shop", "mini-forest",
  "mini-dungeon", "hexagon-kit", "graveyard-kit", "platformer-kit", "train-kit", "tower-defense-kit",
  "fish-pack", "animal-pack-remastered", "cube-pets",
  // ---- 3D characters ----
  "mini-characters", "blocky-characters", "animated-characters-protagonists",
  "animated-characters-survivors", "animated-characters-retro", "modular-characters",
  // ---- 2D UI / icons / fx ----
  "ui-pack", "ui-pack-rpg-expansion", "ui-pack-adventure", "fantasy-ui-borders", "game-icons",
  "game-icons-expansion", "emotes-pack", "input-prompts", "cursor-pack", "particle-pack",
  "smoke-particles", "cartography-pack", "generic-items",
  // ---- audio ----
  "rpg-audio", "interface-sounds", "impact-sounds", "ui-audio", "music-jingles",
  // ---- fonts ----
  "kenney-fonts",
];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "asset-library", "kenney");
const UA = "Mozilla/5.0 (asset-fetch script)";

const args = process.argv.slice(2);
const force = args.includes("--force");
const keepAll = args.includes("--keep-all");
const slugs = args.filter((a) => !a.startsWith("--"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getText(url, referer) {
  const headers = { "User-Agent": UA };
  if (referer) headers.Referer = referer;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function prune(dir) {
  const files = walk(dir);
  const has = (ext) => files.some((f) => f.toLowerCase().endsWith(ext));
  const drop = [];
  if (has(".glb") || has(".gltf")) drop.push(".fbx", ".obj", ".mtl", ".dae", ".stl", ".blend", ".blend1");
  if (has(".ogg")) drop.push(".wav", ".mp3");
  drop.push(".url", ".exe", ".bat", ".sh", ".command", ".app");
  let removed = 0;
  if (has(".glb") || has(".gltf")) {
    // whole "FBX format" / "OBJ format" folders (incl. their duplicate Textures) go too
    const dupDirs = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const p = path.join(d, e.name);
        if (/^(fbx|obj|dae|stl|collada)( format)?$/i.test(e.name)) { removed += walk(p).length; fs.rmSync(p, { recursive: true }); }
        else dupDirs(p);
      }
    };
    dupDirs(dir);
  }
  for (const f of files) {
    if (fs.existsSync(f) && drop.some((ext) => f.toLowerCase().endsWith(ext))) { fs.rmSync(f); removed++; }
  }
  // remove now-empty dirs
  const rmEmpty = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) rmEmpty(path.join(d, e.name));
    if (d !== dir && fs.readdirSync(d).length === 0) fs.rmdirSync(d);
  };
  rmEmpty(dir);
  return removed;
}

async function fetchPack(slug) {
  const dest = path.join(OUT, slug);
  if (fs.existsSync(dest) && !force) { console.log(`= ${slug} (exists, skip)`); return true; }
  const page = await getText(`https://kenney.nl/assets/${slug}`);
  const m = page.match(/data-download-id=['"]([0-9a-f]+)['"]/);
  if (!m) throw new Error(`no download id on page for ${slug}`);
  const link = JSON.parse(await getText(`https://kenney.nl/download-link/${m[1]}`, `https://kenney.nl/assets/${slug}`));
  if (!link.url) throw new Error(`no signed url for ${slug}`);
  const res = await fetch(link.url, { headers: { "User-Agent": UA, Referer: `https://kenney.nl/assets/${slug}` } });
  if (!res.ok) throw new Error(`zip ${slug} -> HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.subarray(0, 2).toString() !== "PK") throw new Error(`${slug}: response is not a zip`);
  const tmp = path.join(OUT, `.${slug}.tmp`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const zip = path.join(OUT, `.${slug}.zip`);
  fs.writeFileSync(zip, buf);
  execFileSync("unzip", ["-q", "-o", zip, "-d", tmp], { stdio: "inherit" });
  execFileSync("chmod", ["-R", "u+rwX", tmp]); // some zips carry read-only dirs
  fs.rmSync(zip);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  const removed = keepAll ? 0 : prune(dest);
  console.log(`+ ${slug}: ${(buf.length / 1e6).toFixed(1)} MB zip, ${walk(dest).length} files kept (${removed} pruned)`);
  return true;
}

// run only when executed directly (build-manifest imports SLUGS for INDEX.md)
if (import.meta.url === `file://${process.argv[1]}`) {
  fs.mkdirSync(OUT, { recursive: true });
  const failed = [];
  for (const slug of slugs.length ? slugs : SLUGS) {
    try { await fetchPack(slug); } catch (e) { console.error(`! ${slug}: ${e.message}`); failed.push(slug); }
    await sleep(750);
  }
  if (failed.length) { console.error(`Failed: ${failed.join(", ")}`); process.exitCode = 1; }
}
