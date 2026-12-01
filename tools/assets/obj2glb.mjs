#!/usr/bin/env node
// Tiny OBJ(+MTL) -> GLB converter for flat-colour low-poly packs (Quaternius' older packs ship only
// FBX/OBJ/Blend). Handles v/vn/f (n-gons fan-triangulated), usemtl groups -> one primitive per material,
// MTL Kd -> baseColorFactor (map_Kd textures are embedded if present). No external deps.
// CLI: node tools/assets/obj2glb.mjs <in.obj> <out.glb>
//      node tools/assets/obj2glb.mjs --dir <objDir> <outDir>   (converts every .obj)
import fs from "node:fs";
import path from "node:path";
import { writeGlb } from "./gltf-pack.mjs";

function parseMtl(file) {
  const mats = {};
  if (!fs.existsSync(file)) return mats;
  let cur = null;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const [k, ...r] = line.trim().split(/\s+/);
    if (k === "newmtl") { cur = mats[r.join(" ")] = { kd: [0.8, 0.8, 0.8], d: 1 }; }
    else if (!cur) continue;
    else if (k === "Kd") cur.kd = r.slice(0, 3).map(Number);
    else if (k === "d") cur.d = Number(r[0]);
    else if (k === "map_Kd") cur.map = r[r.length - 1];
  }
  return mats;
}

export function objToGlb(objFile, outFile) {
  const dir = path.dirname(objFile);
  const src = fs.readFileSync(objFile, "utf8");
  const V = [], N = [], T = [];
  let mtl = {};
  const groups = new Map(); // material -> {pos:[], nrm:[], uv:[]}
  let curMat = "default";
  const group = () => {
    if (!groups.has(curMat)) groups.set(curMat, { pos: [], nrm: [], uv: [] });
    return groups.get(curMat);
  };
  for (const line of src.split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    switch (p[0]) {
      case "v": V.push([+p[1], +p[2], +p[3]]); break;
      case "vn": N.push([+p[1], +p[2], +p[3]]); break;
      case "vt": T.push([+p[1], +p[2]]); break;
      case "mtllib": mtl = { ...mtl, ...parseMtl(path.join(dir, p.slice(1).join(" "))) }; break;
      case "usemtl": curMat = p.slice(1).join(" "); break;
      case "f": {
        const idx = p.slice(1).map((s) => {
          const [vi, ti, ni] = s.split("/").map((x) => (x ? parseInt(x, 10) : NaN));
          const fix = (i, arr) => (Number.isNaN(i) ? -1 : i < 0 ? arr.length + i : i - 1);
          return [fix(vi, V), fix(ti, T), fix(ni, N)];
        });
        const g = group();
        // face normal fallback
        const a = V[idx[0][0]], b = V[idx[1][0]], c = V[idx[2][0]];
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let fn = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        const l = Math.hypot(...fn) || 1; fn = fn.map((x) => x / l);
        for (let k = 1; k + 1 < idx.length; k++) {
          for (const q of [idx[0], idx[k], idx[k + 1]]) {
            g.pos.push(...V[q[0]]);
            g.nrm.push(...(q[2] >= 0 ? N[q[2]] : fn));
            g.uv.push(...(q[1] >= 0 ? [T[q[1]][0], 1 - T[q[1]][1]] : [0, 0]));
          }
        }
        break;
      }
    }
  }
  const json = { asset: { version: "2.0", generator: "boatrunners obj2glb" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: path.basename(objFile, ".obj"), mesh: 0 }], meshes: [{ primitives: [] }], materials: [],
    accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }] };
  const chunks = []; let len = 0;
  const addView = (f32) => {
    const b = Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
    json.bufferViews.push({ buffer: 0, byteOffset: len, byteLength: b.length, target: 34962 });
    chunks.push(b); len += b.length;
    return json.bufferViews.length - 1;
  };
  const textures = [];
  for (const [name, g] of groups) {
    if (!g.pos.length) continue;
    const pos = new Float32Array(g.pos), n = pos.length / 3;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i++) { min[i % 3] = Math.min(min[i % 3], pos[i]); max[i % 3] = Math.max(max[i % 3], pos[i]); }
    json.accessors.push({ bufferView: addView(pos), componentType: 5126, count: n, type: "VEC3", min, max });
    const pa = json.accessors.length - 1;
    json.accessors.push({ bufferView: addView(new Float32Array(g.nrm)), componentType: 5126, count: n, type: "VEC3" });
    const na = json.accessors.length - 1;
    const m = mtl[name] ?? { kd: [0.8, 0.8, 0.8], d: 1 };
    const mat = { name, pbrMetallicRoughness: { baseColorFactor: [...m.kd, m.d], metallicFactor: 0, roughnessFactor: 0.9 } };
    const attributes = { POSITION: pa, NORMAL: na };
    if (m.map && fs.existsSync(path.join(dir, m.map))) {
      json.accessors.push({ bufferView: addView(new Float32Array(g.uv)), componentType: 5126, count: n, type: "VEC2" });
      attributes.TEXCOORD_0 = json.accessors.length - 1;
      json.images ??= []; json.textures ??= [];
      json.images.push({ uri: encodeURIComponent(m.map) }); json.textures.push({ source: json.images.length - 1 });
      mat.pbrMetallicRoughness.baseColorTexture = { index: json.textures.length - 1 };
      mat.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, m.d];
      textures.push(m.map);
    }
    if (m.d < 1) mat.alphaMode = "BLEND";
    json.materials.push(mat);
    json.meshes[0].primitives.push({ attributes, material: json.materials.length - 1 });
  }
  json.buffers[0].byteLength = len;
  writeGlb({ json, buffers: [Buffer.concat(chunks)], dir }, outFile); // embeds textures
  return { primitives: json.meshes[0].primitives.length, textures };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  if (a[0] === "--dir") {
    const [, inDir, outDir] = a;
    let n = 0;
    for (const f of fs.readdirSync(inDir)) {
      if (!f.toLowerCase().endsWith(".obj")) continue;
      objToGlb(path.join(inDir, f), path.join(outDir, f.replace(/\.obj$/i, ".glb"))); n++;
    }
    console.log(`converted ${n} OBJ -> ${outDir}`);
  } else {
    console.log(objToGlb(a[0], a[1]));
  }
}
