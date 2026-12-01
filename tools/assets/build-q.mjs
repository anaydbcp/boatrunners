#!/usr/bin/env node
// Builds the web-ready Quaternius set in public/assets/q/ (run: `npm run assets:q`, add --force to rebuild textures).
//
//  medieval/ nature/ props/  every model of the three textured Quaternius MegaKits, as .gltf + .bin (bin copied
//                            verbatim). images[] point at ../tex/<kit>_<Texture>.webp through EXT_texture_webp
//                            (required), textures no material uses are dropped, materials are left as authored.
//  tex/                      shared, deduplicated WebP textures (colour <=1024 q85, normal <=1024 q90,
//                            ORM/roughness <=512 q85; alpha kept only where a MASK/BLEND material samples it).
//  boats/                    rowboat/sailboat/raft .glb: bow -> -Z, keel on y=0, origin at hull bottom-centre.
//  catalog.json              per-model bounds (through node transforms), materials, triangle count + notes.
//
// Sources live in asset-library/quaternius/ (gitignored, fetched by fetch-quaternius.mjs).
// Does not touch public/assets/q/character/ (owned by another pipeline).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { NodeIO, getBounds } from "@gltf-transform/core";
import { transformMesh, prune, dedup } from "@gltf-transform/functions";
import { Matrix4, Quaternion, Vector3 } from "three";
import { ROOT } from "./lib.mjs";
import { loadGltf } from "./gltf-pack.mjs";
import { readAccessor } from "./sample-colors.mjs";

const FORCE = process.argv.includes("--force");
const LIB = path.join(ROOT, "asset-library/quaternius");
const OUT = path.join(ROOT, "public/assets/q");
const TEX = path.join(OUT, "tex");
const CACHE = path.join(ROOT, "node_modules/.cache/build-q"); // texture build stamps (role/alpha) for incremental runs

const KITS = [
  { kit: "medieval", dir: "medieval-village-megakit/Medieval_Village_MegaKit_Standard_.zip/Medieval Village MegaKit[Standard]/glTF" },
  { kit: "nature", dir: "stylized-nature-megakit/Stylized_Nature_MegaKit_Standard_.zip/glTF" },
  { kit: "props", dir: "fantasy-props-megakit/Fantasy_Props_MegaKit_Standard_.zip/Exports/glTF" },
];

// Older flat-colour Quaternius boats (poly.pizza). length = target hull length (m) along Z after normalising.
// bowAxis: which source axis/sign the bow points along (verified from the width profile: the narrow raised end).
const BOATS = [
  { out: "rowboat", src: "boats-and-ships/Boat_OknDJkGeJ8.glb", length: 3.6, bow: "+z" },
  { out: "sailboat", src: "boats-and-ships/Sail_Boat_BgSZXwmm7k.glb", length: 6.0, bow: "+z" },
  { out: "raft", src: "boats-and-ships/Raft_Hgf0R8s4Uo.glb", length: 3.2, bow: "+z" }, // symmetric inflatable
];

const SIZE = { color: 1024, normal: 1024, data: 512 };
const QUALITY = { color: 85, normal: 90, data: 85 };
const ROLE_RANK = { data: 0, color: 1, normal: 2 };

const mb = (n) => (n / 1048576).toFixed(2) + " MB";
const dirSize = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).reduce((s, e) => s + (e.isDirectory() ? dirSize(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0) : 0;

// ---------- geometry helpers ----------
function localMatrix(n) {
  if (n.matrix) return new Matrix4().fromArray(n.matrix);
  return new Matrix4().compose(new Vector3(...(n.translation ?? [0, 0, 0])), new Quaternion(...(n.rotation ?? [0, 0, 0, 1])), new Vector3(...(n.scale ?? [1, 1, 1])));
}

// Exact world-space AABB (every vertex through its node's world matrix), materials used, triangle count.
export function measure(file) {
  const doc = loadGltf(file);
  const { json } = doc;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const mats = new Set();
  let tris = 0;
  const v = new Vector3();
  const visit = (i, parent) => {
    const n = json.nodes[i];
    const m = parent.clone().multiply(localMatrix(n));
    if (n.mesh != null) for (const p of json.meshes[n.mesh].primitives) {
      if (p.material != null) mats.add(json.materials[p.material].name ?? `material_${p.material}`);
      const count = p.indices != null ? json.accessors[p.indices].count : json.accessors[p.attributes.POSITION].count;
      if ((p.mode ?? 4) === 4) tris += count / 3;
      for (const pos of readAccessor(doc, p.attributes.POSITION)) {
        v.set(pos[0], pos[1], pos[2]).applyMatrix4(m);
        for (let k = 0; k < 3; k++) { const c = v.getComponent(k); if (c < min[k]) min[k] = c; if (c > max[k]) max[k] = c; }
      }
    }
    for (const c of n.children ?? []) visit(c, m);
  };
  for (const r of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(r, new Matrix4());
  const r3 = (a) => a.map((x) => Math.round(x * 1000) / 1000 + 0);
  return { min: r3(min), max: r3(max), materials: [...mats], tris };
}

// ---------- kits ----------
const texJobs = new Map(); // content hash of source image -> { src, out, role, alpha }
const hashCache = new Map();
const fileHash = (p) => { if (!hashCache.has(p)) hashCache.set(p, crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex")); return hashCache.get(p); };

function texName(kit, uri) {
  const base = path.basename(decodeURIComponent(uri)).replace(/\.(png|jpe?g)$/i, "").replace(/_png$/i, "");
  return `${kit}_${base}.webp`;
}

function processGltf(kit, srcDir, file, outDir) {
  const src = path.join(srcDir, file);
  const json = JSON.parse(fs.readFileSync(src, "utf8"));

  // which textures are referenced, and in what role
  const texRole = new Map(); // texture index -> {role, alpha}
  const note = (info, role, alpha = false) => {
    if (!info) return;
    const cur = texRole.get(info.index) ?? { role, alpha: false };
    if (ROLE_RANK[role] > ROLE_RANK[cur.role]) cur.role = role;
    cur.alpha ||= alpha;
    texRole.set(info.index, cur);
  };
  for (const m of json.materials ?? []) {
    const pbr = m.pbrMetallicRoughness ?? {};
    const blended = (m.alphaMode ?? "OPAQUE") !== "OPAQUE";
    note(pbr.baseColorTexture, "color", blended);
    note(m.emissiveTexture, "color");
    note(m.normalTexture, "normal");
    note(pbr.metallicRoughnessTexture, "data");
    note(m.occlusionTexture, "data");
    if (m.extensions && Object.keys(m.extensions).length) throw new Error(`${file}: unexpected material extensions`);
  }

  // rebuild textures/images keeping only referenced ones
  const newTex = [], newImg = [], texMap = new Map(), imgMap = new Map();
  for (const [ti, use] of [...texRole].sort((a, b) => a[0] - b[0])) {
    const t = json.textures[ti];
    const img = json.images[t.source];
    const srcImg = path.join(srcDir, decodeURIComponent(img.uri));
    if (!fs.existsSync(srcImg)) throw new Error(`${file}: missing image ${img.uri}`);
    // identical source images (e.g. Bark_DeadTree_Normal == Bark_TwistedTree_Normal) share one output file
    const key = fileHash(srcImg);
    const job = texJobs.get(key) ?? { src: srcImg, out: texName(kit, img.uri), role: use.role, alpha: false };
    if ([...texJobs.values()].some((j) => j !== job && j.out === job.out)) throw new Error(`texture name clash ${job.out}`);
    if (ROLE_RANK[use.role] > ROLE_RANK[job.role]) job.role = use.role;
    job.alpha ||= use.alpha;
    texJobs.set(key, job);
    const outName = job.out;
    if (!imgMap.has(t.source)) {
      imgMap.set(t.source, newImg.length);
      newImg.push({ name: img.name ?? outName.replace(/\.webp$/, ""), uri: `../tex/${outName}`, mimeType: "image/webp" });
    }
    texMap.set(ti, newTex.length);
    const nt = { extensions: { EXT_texture_webp: { source: imgMap.get(t.source) } } };
    if (t.sampler != null) nt.sampler = t.sampler;
    if (t.name) nt.name = t.name;
    newTex.push(nt);
  }
  const remap = (info) => { if (info) info.index = texMap.get(info.index); };
  for (const m of json.materials ?? []) {
    const pbr = m.pbrMetallicRoughness ?? {};
    remap(pbr.baseColorTexture); remap(m.emissiveTexture); remap(m.normalTexture); remap(pbr.metallicRoughnessTexture); remap(m.occlusionTexture);
  }
  if (newTex.length) {
    json.textures = newTex; json.images = newImg;
    json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), "EXT_texture_webp"])];
    json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), "EXT_texture_webp"])];
    const usedSamplers = new Set(newTex.map((t) => t.sampler).filter((s) => s != null));
    if (json.samplers && usedSamplers.size === 0) delete json.samplers;
  } else { delete json.textures; delete json.images; delete json.samplers; }
  json.asset = { ...json.asset, extras: { ...(json.asset?.extras ?? {}), source: `Quaternius ${kit} MegaKit (CC0), repacked by tools/assets/build-q.mjs` } };

  for (const b of json.buffers ?? []) {
    if (!b.uri || b.uri.startsWith("data:")) continue;
    fs.copyFileSync(path.join(srcDir, decodeURIComponent(b.uri)), path.join(outDir, path.basename(decodeURIComponent(b.uri))));
    b.uri = path.basename(decodeURIComponent(b.uri));
  }
  const outFile = path.join(outDir, file);
  fs.writeFileSync(outFile, JSON.stringify(json));
  return outFile;
}

async function buildTextures() {
  fs.mkdirSync(TEX, { recursive: true });
  fs.mkdirSync(CACHE, { recursive: true });
  const wanted = new Set();
  let built = 0;
  await Promise.all([...texJobs.values()].map(async (job) => {
    const srcImg = job.src;
    const out = path.join(TEX, job.out);
    wanted.add(job.out);
    const stamp = `${job.role}:${job.alpha}`;
    const stampFile = path.join(CACHE, job.out + ".stamp");
    if (!FORCE && fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(srcImg).mtimeMs && fs.existsSync(stampFile) && fs.readFileSync(stampFile, "utf8") === stamp) return;
    let img = sharp(srcImg).resize({ width: SIZE[job.role], height: SIZE[job.role], fit: "inside", withoutEnlargement: true });
    if (!job.alpha) img = img.removeAlpha();
    await img.webp({ quality: QUALITY[job.role], alphaQuality: 90, smartSubsample: true, effort: 5 }).toFile(out);
    fs.writeFileSync(stampFile, stamp);
    built++;
  }));
  for (const f of fs.readdirSync(TEX)) {
    if (f.endsWith(".webp") && !wanted.has(f)) fs.rmSync(path.join(TEX, f));
  }
  return built;
}

// ---------- boats ----------
async function buildBoats(catalog) {
  const io = new NodeIO();
  const outDir = path.join(OUT, "boats");
  fs.mkdirSync(outDir, { recursive: true });
  for (const b of BOATS) {
    const doc = await io.read(path.join(LIB, b.src));
    const root = doc.getRoot();
    const scene = root.getDefaultScene() ?? root.listScenes()[0];
    const { min, max } = getBounds(scene);
    const axis = b.bow[1] === "x" ? 0 : 2;
    const len = max[axis] - min[axis];
    const s = b.length / len;
    // rotation that maps the bow direction onto -Z
    const yaw = { "+z": Math.PI, "-z": 0, "+x": Math.PI / 2, "-x": -Math.PI / 2 }[b.bow];
    const c = new Vector3((min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2);
    const M = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeScale(s, s, s)).multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
    // bake every mesh node's world transform (premultiplied by M) into its geometry; flatten to one root node.
    // (clearNodeTransform is not used: it composes child*parent, which is wrong for rotated hierarchies.)
    const wrapper = doc.createNode(b.out);
    const baked = new Set();
    const visit = (n, parent) => {
      const W = parent.clone().multiply(new Matrix4().fromArray(n.getMatrix()));
      const mesh = n.getMesh();
      if (mesh) {
        if (baked.has(mesh)) throw new Error(`${b.src}: shared mesh, clone before baking`);
        baked.add(mesh);
        transformMesh(mesh, W.toArray());
        wrapper.addChild(doc.createNode(n.getName()).setMesh(mesh));
      }
      for (const ch of n.listChildren()) visit(ch, W);
    };
    for (const n of scene.listChildren()) visit(n, M);
    for (const n of root.listNodes()) if (n !== wrapper && n.getParentNode() !== wrapper) n.dispose();
    scene.addChild(wrapper);
    await doc.transform(dedup(), prune());
    const out = path.join(outDir, `${b.out}.glb`);
    await io.write(out, doc);
    const m = measure(out);
    catalog.models[`boats/${b.out}`] = { ...m, source: path.basename(b.src) };
  }
}

// ---------- main ----------
async function main() {
  const catalog = { grid: 2, storey: 3, generated: "tools/assets/build-q.mjs", license: "CC0 1.0 — Quaternius (quaternius.com)", models: {}, notes: {} };
  const counts = {};
  for (const { kit, dir } of KITS) {
    const srcDir = path.join(LIB, dir);
    const outDir = path.join(OUT, kit);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    const files = fs.readdirSync(srcDir).filter((f) => f.endsWith(".gltf")).sort();
    for (const f of files) {
      const out = processGltf(kit, srcDir, f, outDir);
      catalog.models[`${kit}/${f.replace(/\.gltf$/, "")}`] = measure(out);
    }
    counts[kit] = files.length;
  }
  const built = await buildTextures();
  await buildBoats(catalog);
  counts.boats = BOATS.length;

  const notesFile = path.join(path.dirname(new URL(import.meta.url).pathname), "q-notes.json");
  if (fs.existsSync(notesFile)) catalog.notes = JSON.parse(fs.readFileSync(notesFile, "utf8"));
  fs.writeFileSync(path.join(OUT, "catalog.json"), JSON.stringify(catalog, null, 1));

  console.log(`models: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}; textures ${texJobs.size} (${built} rebuilt)`);
  for (const d of ["medieval", "nature", "props", "tex", "boats", "character"]) console.log(`  ${d.padEnd(9)} ${mb(dirSize(path.join(OUT, d)))}`);
  console.log(`  total     ${mb(dirSize(OUT))}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
