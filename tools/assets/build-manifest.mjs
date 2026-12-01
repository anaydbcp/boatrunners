#!/usr/bin/env node
// Builds public/assets/<style>/manifest.json (+ only the referenced models) from the hand-curated
// tools/assets/map-<style>.json and the raw packs in asset-library/<style>/. Also writes asset-library/INDEX.md.
// Usage: node tools/assets/build-manifest.mjs [style ...]      (npm run assets:manifest)
//
// map-<style>.json:
//   { style, artist, license, shading, palette: {key: "#hex"},
//     compose: { name: [ { src, t:[x,y,z], rotY: deg, s } ] }        -> asset-library/<style>/_composed/<name>.glb
//     models: { <logicalId>: [ { src, target?, fit?, anchor?, scale?, yOffset?, rotY? } ] },
//     character: { src, height, baseColorOnly?, animSources?: [ { src, include?: [clip...] } ], animations: { idle: "Clip", ... } } }
//   src is relative to asset-library/<style>/; "<dir>/**/<file>" finds <file> anywhere under <dir>.
//   scale/yOffset are derived from the model's bounding box unless given explicitly:
//     scale  = target / measured(fit)    fit: height | length (max horizontal) | bow (along hull axis) | width
//     yOffset puts the bbox bottom at y=0 (anchor "bottom") or its top at y=0 (anchor "top", dock decks)
//   rotY for boats is auto-detected (bow -> -Z, the game's forward) unless given.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { gltfInfo, bowRotY } from "./gltf-info.mjs";
import { loadGltf, mergeAnimations, stripSecondaryMaps, writeGlb } from "./gltf-pack.mjs";
import { composeGlb } from "./compose.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LIB = path.join(ROOT, "asset-library");
const PUB = path.join(ROOT, "public", "assets");
const ALL_STYLES = ["kenney", "quaternius", "kaykit"];

// default normalisation per logical id: [fit, metres, anchor]
const TARGETS = {
  tree_palm: ["height", 7.5], tree_palm_bent: ["height", 7], tree_broadleaf: ["height", 6.5], tree_pine: ["height", 8],
  tree_dead: ["height", 5], bush: ["height", 1.0], bush_flower: ["height", 1.0], grass_tuft: ["height", 0.5],
  flower: ["height", 0.4], fern: ["height", 0.8], rock_s: ["height", 0.5], rock_m: ["height", 1.2], rock_l: ["height", 3],
  cliff_rock: ["height", 8], stump: ["height", 0.6], log: ["length", 2.5],
  dock_plank: ["length", 2, "top"], dock_post: ["height", 2.5], crate: ["height", 0.8], barrel: ["height", 1.0],
  sack: ["height", 0.7], fence: ["length", 2], rope_coil: ["length", 0.6], fishing_net: ["length", 2],
  campfire: ["length", 1.2], bucket: ["height", 0.4], chest: ["height", 0.7], signpost: ["height", 1.8],
  hut: ["height", 4], house_small: ["height", 5], house_large: ["height", 7], tower: ["height", 10],
  market_stall: ["height", 3], well: ["height", 2.2], windmill: ["height", 10],
  boat_rowboat: ["bow", 3.5], boat_sailboat: ["bow", 7], boat_ship: ["bow", 15],
};
const BOATS = new Set(["boat_rowboat", "boat_sailboat", "boat_ship"]);
const r3 = (v) => Math.round(v * 1000) / 1000;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

const findCache = new Map();
function resolveSrc(style, src) {
  const base = path.join(LIB, style);
  if (!src.includes("**")) {
    const p = path.join(base, src);
    if (!fs.existsSync(p)) throw new Error(`missing ${style}/${src}`);
    return p;
  }
  const [dir, file] = src.split("/**/");
  const key = `${style}/${dir}`;
  if (!findCache.has(key)) findCache.set(key, walk(path.join(base, dir)));
  const hits = findCache.get(key).filter((f) => f.endsWith("/" + file));
  if (hits.length === 0) throw new Error(`no match for ${style}/${src}`);
  hits.sort((a, b) => a.length - b.length);
  return hits[0];
}

const slug = (s) => s.replace(/\.(glb|gltf)$/i, "").replace(/\.gltf$/i, "").replace(/[^\w-]+/g, "_").toLowerCase();

async function buildStyle(style) {
  const mapFile = path.join(ROOT, "tools", "assets", `map-${style}.json`);
  if (!fs.existsSync(mapFile)) { console.warn(`- ${style}: no ${path.relative(ROOT, mapFile)}`); return null; }
  const map = JSON.parse(fs.readFileSync(mapFile, "utf8"));
  const outDir = path.join(PUB, style);
  const modelsDir = path.join(outDir, "models");
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(modelsDir, "tex"), { recursive: true });

  // 1) composed models (modular kits -> single GLB)
  for (const [name, parts] of Object.entries(map.compose ?? {})) {
    const out = path.join(LIB, style, "_composed", `${name}.glb`);
    composeGlb(parts.map((p) => ({ ...p, file: resolveSrc(style, p.src) })), out);
  }

  // shared texture store: content-hash dedupe, readable names
  const texByHash = new Map(), texNames = new Set();
  const imageUri = (abs) => {
    const buf = fs.readFileSync(abs);
    const h = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 8);
    if (!texByHash.has(h)) {
      let name = path.basename(abs).replace(/[^\w.-]+/g, "_");
      if (texNames.has(name)) name = name.replace(/(\.\w+)$/, `-${h}$1`);
      texNames.add(name);
      fs.writeFileSync(path.join(modelsDir, "tex", name), buf);
      texByHash.set(h, name);
    }
    return `tex/${texByHash.get(h)}`;
  };

  const written = new Map(); // abs src -> url
  const usedNames = new Set();
  const emit = (abs, doc = null, nameHint = null) => {
    if (!doc && written.has(abs)) return written.get(abs);
    let name = nameHint ?? slug(path.basename(abs));
    for (let i = 2; usedNames.has(name); i++) name = `${nameHint ?? slug(path.basename(abs))}-${i}`;
    usedNames.add(name);
    writeGlb(doc ?? loadGltf(abs), path.join(modelsDir, `${name}.glb`), { image: imageUri });
    const url = `models/${name}.glb`;
    if (!doc) written.set(abs, url);
    return url;
  };

  // 2) models
  const models = {};
  const report = [];
  for (const [id, entries] of Object.entries(map.models ?? {})) {
    if (!TARGETS[id]) throw new Error(`${style}: unknown logical id "${id}"`);
    const list = [];
    for (const e of entries) {
      const abs = resolveSrc(style, e.src);
      const info = gltfInfo(abs);
      const [defFit, defTarget, defAnchor] = TARGETS[id];
      const fit = e.fit ?? defFit, target = e.target ?? defTarget, anchor = e.anchor ?? defAnchor ?? "bottom";
      let rotY = e.rotY;
      let bow = null;
      if (BOATS.has(id) && rotY == null) { bow = await bowRotY(abs); rotY = bow.rotY; }
      const [sx, sy, sz] = info.size;
      let measured;
      if (fit === "height") measured = sy;
      else if (fit === "width") measured = Math.min(sx, sz);
      else if (fit === "bow") {
        const axis = e.bowAxis ?? bow?.axis ?? (rotY != null && Math.abs(Math.abs(rotY) - Math.PI / 2) < 0.01 ? "x" : "z");
        measured = axis.includes("x") ? sx : sz;
      } else measured = Math.max(sx, sz);
      const scale = e.scale ?? (measured > 0 ? target / measured : 1);
      const yOffset = e.yOffset ?? (anchor === "top" ? -info.max[1] * scale : -info.min[1] * scale);
      const ref = { url: emit(abs), scale: r3(scale), yOffset: r3(yOffset) };
      if (rotY) ref.rotY = r3(rotY);
      list.push(ref);
      report.push(`${id.padEnd(15)} ${path.basename(abs).padEnd(36)} raw ${info.size.map((v) => v.toFixed(2)).join("x").padEnd(18)} -> scale ${ref.scale}${ref.rotY ? ` rotY ${ref.rotY}` : ""}`);
    }
    if (list.length) models[id] = list;
  }

  // 3) character (optionally merging animation clips from other files onto the same skeleton)
  let character;
  if (map.character) {
    const c = map.character;
    const abs = resolveSrc(style, c.src);
    const doc = loadGltf(abs);
    if (c.animSources?.length) {
      for (const s of c.animSources) {
        const src = loadGltf(resolveSrc(style, s.src));
        const keep = s.include ? new Set(s.include) : null;
        mergeAnimations(doc, [src], { filter: (n) => (keep ? keep.has(n) : !/t-?pose/i.test(n)) });
      }
    }
    if (c.baseColorOnly) stripSecondaryMaps(doc.json);
    const clips = (doc.json.animations ?? []).map((a) => a.name);
    const url = emit(abs, doc, "character");
    const info = gltfInfo(path.join(outDir, url));
    const height = c.height ?? 1.8;
    character = { url, scale: r3(height / info.size[1]), height, animations: c.animations };
    if (c.rotY) character.rotY = c.rotY;
    for (const [k, v] of Object.entries(c.animations)) {
      if (typeof v === "string" && !clips.includes(v)) console.warn(`  ! ${style} character: clip "${v}" (${k}) not found`);
    }
    report.push(`character       ${path.basename(abs)}  ${clips.length} clips, raw height ${info.size[1].toFixed(2)} -> scale ${character.scale}`);
  }

  const manifest = {
    style, artist: map.artist, license: map.license, shading: map.shading, palette: map.palette, models,
    ...(character ? { character } : {}),
  };
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  // 4) verify every url (and each GLB's external images) resolves
  const missing = [];
  const urls = [...Object.values(models).flat().map((m) => m.url), ...(character ? [character.url] : [])];
  for (const u of new Set(urls)) {
    const f = path.join(outDir, u);
    if (!fs.existsSync(f)) { missing.push(u); continue; }
    for (const d of gltfInfo(f).deps) if (!fs.existsSync(path.join(path.dirname(f), d))) missing.push(`${u} -> ${d}`);
  }
  const bytes = walk(outDir).reduce((s, f) => s + fs.statSync(f).size, 0);
  const ids = Object.keys(TARGETS).filter((id) => !models[id]);
  console.log(`\n== ${style}: ${Object.keys(models).length}/${Object.keys(TARGETS).length} ids, ${new Set(urls).size} files, ${(bytes / 1e6).toFixed(2)} MB` +
    (ids.length ? `\n   unmapped: ${ids.join(", ")}` : "") + (missing.length ? `\n   MISSING: ${missing.join(", ")}` : "\n   all urls resolve"));
  if (process.env.VERBOSE) console.log(report.map((l) => "   " + l).join("\n"));
  if (missing.length) process.exitCode = 1;
  return { style, bytes, unmapped: ids, files: new Set(urls).size };
}

async function writeIndex(results) {
  const [{ SLUGS }, { PACKS: KAYKIT }, { PACKS: QUAT }] = await Promise.all([
    import("./fetch-kenney.mjs"), import("./fetch-kaykit.mjs"), import("./fetch-quaternius.mjs")]);
  const source = {
    kenney: Object.fromEntries(SLUGS.map((s) => [s, `https://kenney.nl/assets/${s}`])),
    kaykit: Object.fromEntries(KAYKIT.map((p) => [p.name, p.github ? `https://github.com/${p.github}` : `https://${p.itch.split("/")[0]}.itch.io/${p.itch.split("/")[1]}`])),
    quaternius: Object.fromEntries(QUAT.map((p) => [p.name, p.itch ? `https://${p.itch.split("/")[0]}.itch.io/${p.itch.split("/")[1]}`
      : p.polypizza ? `https://poly.pizza/bundle/${p.polypizza}` : p.polypizzaSearch ? `poly.pizza search (${p.polypizzaSearch.join(", ")}) by ${p.creator}` : p.drive ? `Google Drive ${p.drive}` : ""])),
  };
  const groups = { "3D glTF": /\.(glb|gltf)$/i, "3D other": /\.(fbx|obj|blend)$/i, images: /\.(png|jpe?g|svg|webp)$/i, audio: /\.(ogg|wav|mp3)$/i, fonts: /\.(ttf|otf)$/i };
  let md = "# Asset library index\n\nRaw downloads (gitignored). Regenerated by `npm run assets:manifest`. All packs CC0 1.0.\n" +
    "Re-download with `node tools/assets/fetch-<style>.mjs`. `_composed/` holds GLBs assembled from modular pieces by build-manifest; " +
    "`GLB-converted/` holds OBJ->GLB conversions (tools/assets/obj2glb.mjs).\n";
  for (const style of ALL_STYLES) {
    const dir = path.join(LIB, style);
    if (!fs.existsSync(dir)) continue;
    const packs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
    const res = results.find((r) => r?.style === style);
    md += `\n## ${style}\n\n` + (res ? `Manifest: ${res.files} model files, ${(res.bytes / 1e6).toFixed(2)} MB in public/assets/${style}.` +
      (res.unmapped.length ? ` Unmapped ids: ${res.unmapped.join(", ")}.` : "") + "\n\n" : "\n");
    md += `| pack | source | ${Object.keys(groups).join(" | ")} | MB |\n|---|---|${Object.keys(groups).map(() => "---:").join("|")}|---:|\n`;
    let tot = 0;
    for (const p of packs) {
      const files = walk(path.join(dir, p));
      const mb = files.reduce((s, f) => s + fs.statSync(f).size, 0) / 1e6;
      tot += mb;
      const counts = Object.values(groups).map((re) => files.filter((f) => re.test(f)).length || "");
      md += `| ${p} | ${source[style]?.[p] ?? (p === "_composed" ? "generated" : "")} | ${counts.join(" | ")} | ${mb.toFixed(1)} |\n`;
    }
    md += `\nTotal on disk: ${tot.toFixed(0)} MB\n`;
  }
  fs.writeFileSync(path.join(LIB, "INDEX.md"), md);
}

const want = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const results = [];
for (const style of want.length ? want : ALL_STYLES) results.push(await buildStyle(style));
await writeIndex(results);
console.log(`\nwrote asset-library/INDEX.md`);
