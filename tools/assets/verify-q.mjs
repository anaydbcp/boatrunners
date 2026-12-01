#!/usr/bin/env node
// Verifies public/assets/q: every .gltf parses, every referenced uri exists, catalog covers every model, and a
// sample of models loads through three's real GLTFLoader (served over a local HTTP server, WebP decoded by sharp
// in a createImageBitmap polyfill) with every texture resolved.
// CLI: node tools/assets/verify-q.mjs [--all]   (default: ~12 sample models through GLTFLoader)
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import sharp from "sharp";
import { ROOT } from "./lib.mjs";

const PUB = path.join(ROOT, "public");
const Q = path.join(PUB, "assets/q");
const KITS = ["medieval", "nature", "props"];
let errors = 0;
const fail = (m) => { errors++; console.error("FAIL", m); };

// 1) static checks
const catalog = JSON.parse(fs.readFileSync(path.join(Q, "catalog.json"), "utf8"));
const files = [];
for (const kit of KITS) for (const f of fs.readdirSync(path.join(Q, kit)).filter((f) => f.endsWith(".gltf"))) files.push(`${kit}/${f}`);
for (const f of fs.readdirSync(path.join(Q, "boats")).filter((f) => f.endsWith(".glb"))) files.push(`boats/${f}`);
const usedTex = new Set();
for (const rel of files) {
  const key = rel.replace(/\.(gltf|glb)$/, "");
  if (!catalog.models[key]) fail(`${key} missing from catalog`);
  if (rel.endsWith(".glb")) continue;
  let json;
  try { json = JSON.parse(fs.readFileSync(path.join(Q, rel), "utf8")); } catch (e) { fail(`${rel}: ${e.message}`); continue; }
  for (const u of [...(json.buffers ?? []), ...(json.images ?? [])].map((x) => x.uri)) {
    const p = path.join(Q, path.dirname(rel), decodeURIComponent(u));
    if (!fs.existsSync(p)) fail(`${rel}: missing ${u}`);
    if (u.endsWith(".webp")) usedTex.add(path.basename(p));
  }
  for (const t of json.textures ?? []) if (t.extensions?.EXT_texture_webp?.source == null) fail(`${rel}: texture without EXT_texture_webp`);
  if (json.textures && !json.extensionsRequired?.includes("EXT_texture_webp")) fail(`${rel}: EXT_texture_webp not required`);
}
for (const k of Object.keys(catalog.models)) if (!files.some((f) => f.replace(/\.(gltf|glb)$/, "") === k)) fail(`catalog entry ${k} has no file`);
const texFiles = fs.readdirSync(path.join(Q, "tex"));
for (const t of texFiles) if (!usedTex.has(t)) fail(`tex/${t} unreferenced`);
console.log(`static: ${files.length} model files, ${texFiles.length} textures, ${Object.keys(catalog.models).length} catalog entries`);

// 2) GLTFLoader load test (minimal browser shims)
globalThis.self ??= globalThis;
globalThis.ProgressEvent ??= class ProgressEvent extends Event { constructor(type, o = {}) { super(type); Object.assign(this, o); } };
globalThis.createImageBitmap = async (blob) => {
  const buf = Buffer.from(await blob.arrayBuffer());
  const meta = await sharp(buf).metadata();
  return { width: meta.width, height: meta.height, format: meta.format, close() {} };
};
const server = http.createServer((req, res) => {
  const p = path.join(PUB, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!p.startsWith(PUB) || !fs.existsSync(p)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200); res.end(fs.readFileSync(p));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/assets/q/`;
const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
const loader = new GLTFLoader();
const sample = process.argv.includes("--all") ? files : [
  "medieval/Wall_Plaster_Straight.gltf", "medieval/Wall_UnevenBrick_Window_Wide_Round.gltf", "medieval/Roof_RoundTiles_6x8.gltf",
  "medieval/Prop_Vine1.gltf", "medieval/Door_2_Round.gltf", "medieval/Floor_RedBrick.gltf",
  "nature/CommonTree_1.gltf", "nature/Grass_Common_Tall.gltf", "nature/Flower_3_Group.gltf", "nature/RockPath_Round_Wide.gltf",
  "props/Barrel.gltf", "props/Chest_Wood.gltf", "props/Stall_Empty.gltf", "props/Scroll_1.gltf",
  "boats/rowboat.glb", "boats/sailboat.glb", "boats/raft.glb",
];
for (const rel of sample) {
  try {
    const gltf = await loader.loadAsync(base + rel);
    let meshes = 0, maps = 0, missing = 0;
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      for (const m of [o.material].flat()) for (const slot of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap"]) {
        if (m[slot]) { maps++; if (!m[slot].image?.width) missing++; }
      }
    });
    if (missing) fail(`${rel}: ${missing} textures without image`);
    console.log(`  ok ${rel.padEnd(48)} meshes ${meshes}, texture slots ${maps}${gltf.animations.length ? `, clips ${gltf.animations.map((a) => a.name).join(",")}` : ""}`);
  } catch (e) { fail(`${rel}: ${e.message}`); }
}
server.close();
console.log(errors ? `${errors} problem(s)` : "all good");
process.exit(errors ? 1 : 0);
