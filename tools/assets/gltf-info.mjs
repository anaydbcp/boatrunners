#!/usr/bin/env node
// Reads a .glb/.gltf without a renderer: bounding box (from accessor min/max through the node hierarchy,
// rest pose for skinned meshes), animation clip names, material base colours, and external file deps.
// CLI: node tools/assets/gltf-info.mjs <file...> [--json]
import fs from "node:fs";
import path from "node:path";
import { Box3, Matrix4, Quaternion, Vector3 } from "three";

export function readGltfJson(file) {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 4).toString() === "glTF") {
    const len = buf.readUInt32LE(12);
    const json = JSON.parse(buf.subarray(20, 20 + len).toString("utf8"));
    let bin = null;
    const off = 20 + len;
    if (off + 8 <= buf.length) bin = buf.subarray(off + 8, off + 8 + buf.readUInt32LE(off));
    return { json, bin, glb: true };
  }
  return { json: JSON.parse(buf.toString("utf8")), bin: null, glb: false };
}

// External files (relative uris) the asset needs next to it.
export function externalDeps(json) {
  const uris = [...(json.buffers ?? []), ...(json.images ?? [])].map((x) => x.uri).filter((u) => u && !u.startsWith("data:"));
  return [...new Set(uris.map((u) => decodeURIComponent(u)))];
}

function localMatrix(n) {
  const m = new Matrix4();
  if (n.matrix) return m.fromArray(n.matrix);
  const t = new Vector3(...(n.translation ?? [0, 0, 0]));
  const r = new Quaternion(...(n.rotation ?? [0, 0, 0, 1]));
  const s = new Vector3(...(n.scale ?? [1, 1, 1]));
  return m.compose(t, r, s);
}

function readMat4(json, bin, file, accIndex, i) {
  const acc = json.accessors[accIndex];
  const bv = json.bufferViews[acc.bufferView];
  let data = bin;
  const buffer = json.buffers[bv.buffer];
  if (buffer.uri) {
    if (buffer.uri.startsWith("data:")) data = Buffer.from(buffer.uri.split(",")[1], "base64");
    else data = fs.readFileSync(path.join(path.dirname(file), decodeURIComponent(buffer.uri)));
  }
  const off = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0) + i * 64;
  const arr = [];
  for (let k = 0; k < 16; k++) arr.push(data.readFloatLE(off + k * 4));
  return new Matrix4().fromArray(arr);
}

export function gltfInfo(file) {
  const { json, bin } = readGltfJson(file);
  const nodes = json.nodes ?? [];
  const world = new Array(nodes.length);
  const sceneIdx = json.scene ?? 0;
  const roots = json.scenes?.[sceneIdx]?.nodes ?? nodes.map((_, i) => i);
  const visit = (i, parent) => {
    world[i] = parent.clone().multiply(localMatrix(nodes[i]));
    for (const c of nodes[i].children ?? []) visit(c, world[i]);
  };
  for (const r of roots) visit(r, new Matrix4());

  const box = new Box3();
  const corner = new Vector3();
  nodes.forEach((n, i) => {
    if (n.mesh == null || !world[i]) return;
    let M = world[i];
    if (n.skin != null) {
      const skin = json.skins[n.skin];
      const j0 = skin.joints[0];
      if (world[j0] && skin.inverseBindMatrices != null) {
        try { M = world[j0].clone().multiply(readMat4(json, bin, file, skin.inverseBindMatrices, 0)); } catch { /* keep node matrix */ }
      }
    }
    for (const p of json.meshes[n.mesh].primitives) {
      const acc = json.accessors[p.attributes.POSITION];
      if (!acc?.min || !acc?.max) continue;
      for (let k = 0; k < 8; k++) {
        corner.set(k & 1 ? acc.max[0] : acc.min[0], k & 2 ? acc.max[1] : acc.min[1], k & 4 ? acc.max[2] : acc.min[2]);
        box.expandByPoint(corner.applyMatrix4(M));
      }
    }
  });
  const size = box.isEmpty() ? [0, 0, 0] : box.getSize(new Vector3()).toArray();
  const colors = (json.materials ?? []).map((m) => {
    const c = m.pbrMetallicRoughness?.baseColorFactor;
    const hex = c ? "#" + c.slice(0, 3).map((v) => Math.round(Math.min(1, Math.pow(v, 1 / 2.2)) * 255).toString(16).padStart(2, "0")).join("") : null;
    return { name: m.name, color: hex, textured: m.pbrMetallicRoughness?.baseColorTexture != null };
  });
  return {
    file,
    min: box.isEmpty() ? [0, 0, 0] : box.min.toArray(),
    max: box.isEmpty() ? [0, 0, 0] : box.max.toArray(),
    size,
    animations: (json.animations ?? []).map((a) => a.name),
    skinned: (json.skins ?? []).length > 0,
    materials: colors,
    deps: externalDeps(json),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  for (const f of args.filter((a) => !a.startsWith("--"))) {
    try {
      const i = gltfInfo(f);
      if (asJson) { console.log(JSON.stringify(i)); continue; }
      const r = (v) => v.toFixed(2);
      console.log(`${path.basename(f)}  size ${i.size.map(r).join(" x ")}  minY ${r(i.min[1])}` +
        (i.animations.length ? `  anims[${i.animations.length}]: ${i.animations.join(", ")}` : "") +
        (i.deps.length ? `  deps: ${i.deps.join(", ")}` : ""));
    } catch (e) { console.log(`${f}: ERROR ${e.message}`); }
  }
}

// Heuristic bow detection for boats: along the long horizontal axis, the bow end is the narrower one
// (pointed hull / bowsprit). Returns the rotY (radians) that turns the bow to -Z (the game's forward).
export async function bowRotY(file) {
  const { loadGltf } = await import("./gltf-pack.mjs");
  const { readAccessor } = await import("./sample-colors.mjs");
  const doc = loadGltf(file);
  const { json } = doc;
  const nodes = json.nodes ?? [];
  const pts = [];
  const visit = (i, parent) => {
    const m = parent.clone().multiply(localMatrix(nodes[i]));
    if (nodes[i].mesh != null) {
      for (const p of json.meshes[nodes[i].mesh].primitives) {
        for (const v of readAccessor(doc, p.attributes.POSITION)) pts.push(new Vector3(...v).applyMatrix4(m));
      }
    }
    for (const c of nodes[i].children ?? []) visit(c, m);
  };
  for (const r of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(r, new Matrix4());
  const box = new Box3().setFromPoints(pts);
  const size = box.getSize(new Vector3());
  const long = size.x > size.z ? "x" : "z", lat = long === "x" ? "z" : "x";
  const lo = box.min[long], len = size[long];
  const width = (a, b) => {
    let mn = Infinity, mx = -Infinity;
    for (const p of pts) if (p[long] >= a && p[long] <= b) { mn = Math.min(mn, p[lat]); mx = Math.max(mx, p[lat]); }
    return mx - mn;
  };
  const wMin = width(lo, lo + len * 0.12), wMax = width(lo + len * 0.88, lo + len);
  const bowPositive = wMax < wMin; // narrower end is the bow
  if (long === "z") return { rotY: bowPositive ? Math.PI : 0, axis: bowPositive ? "+z" : "-z", wMin, wMax };
  return { rotY: bowPositive ? Math.PI / 2 : -Math.PI / 2, axis: bowPositive ? "+x" : "-x", wMin, wMax };
}
