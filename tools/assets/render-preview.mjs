#!/usr/bin/env node
// Software-rasterised preview of glTF models (no GPU): renders a 3/4 view of each model into one PNG grid.
// A red dot marks the game's forward direction (-Z) so boat rotY can be checked. Useful for eyeballing
// composed buildings and curation choices.
// CLI: node tools/assets/render-preview.mjs out.png [--cell 200] [--cols 6] <model[@rotYdeg]>...
//      node tools/assets/render-preview.mjs out.png --manifest <style>   (every model in that manifest, rotY applied)
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Matrix4, Quaternion, Vector3 } from "three";
import { loadGltf } from "./gltf-pack.mjs";
import { decodePng, readAccessor } from "./sample-colors.mjs";

const toSrgb = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

function localMatrix(n) {
  if (n.matrix) return new Matrix4().fromArray(n.matrix);
  return new Matrix4().compose(new Vector3(...(n.translation ?? [0, 0, 0])), new Quaternion(...(n.rotation ?? [0, 0, 0, 1])), new Vector3(...(n.scale ?? [1, 1, 1])));
}

function triangles(file, rotY = 0) {
  const doc = loadGltf(file);
  const { json } = doc;
  const imgs = new Map();
  const image = (ti) => {
    const src = json.textures[ti].source;
    if (!imgs.has(src)) {
      const img = json.images[src];
      let bytes;
      try {
        if (img.bufferView != null) { const bv = json.bufferViews[img.bufferView]; bytes = doc.buffers[bv.buffer].subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength); }
        else bytes = fs.readFileSync(path.join(doc.dir, decodeURIComponent(img.uri)));
        imgs.set(src, decodePng(bytes));
      } catch { imgs.set(src, null); }
    }
    return imgs.get(src);
  };
  const tris = [];
  const root = new Matrix4().makeRotationY(rotY);
  const visit = (i, parent) => {
    const n = json.nodes[i];
    const m = parent.clone().multiply(localMatrix(n));
    if (n.mesh != null) for (const p of json.meshes[n.mesh].primitives) {
      if ((p.mode ?? 4) !== 4) continue;
      const pos = readAccessor(doc, p.attributes.POSITION).map((v) => new Vector3(...v).applyMatrix4(m));
      const mat = json.materials?.[p.material]?.pbrMetallicRoughness ?? {};
      const f = mat.baseColorFactor ?? [1, 1, 1, 1];
      const tex = mat.baseColorTexture ? image(mat.baseColorTexture.index) : null;
      const uv = tex && p.attributes[`TEXCOORD_${mat.baseColorTexture.texCoord ?? 0}`] != null ? readAccessor(doc, p.attributes[`TEXCOORD_${mat.baseColorTexture.texCoord ?? 0}`]) : null;
      const idx = p.indices != null ? readAccessor(doc, p.indices).map((v) => v[0]) : pos.map((_, k) => k);
      for (let k = 0; k + 2 < idx.length; k += 3) {
        const [a, b, c] = [idx[k], idx[k + 1], idx[k + 2]];
        let col = [toSrgb(f[0]), toSrgb(f[1]), toSrgb(f[2])];
        if (tex && uv) {
          const u = (uv[a][0] + uv[b][0] + uv[c][0]) / 3, v = (uv[a][1] + uv[b][1] + uv[c][1]) / 3;
          const x = Math.min(tex.width - 1, Math.max(0, Math.floor((((u % 1) + 1) % 1) * tex.width)));
          const y = Math.min(tex.height - 1, Math.max(0, Math.floor((((v % 1) + 1) % 1) * tex.height)));
          const o = (y * tex.width + x) * 4;
          col = [tex.data[o] * f[0], tex.data[o + 1] * f[1], tex.data[o + 2] * f[2]];
        }
        tris.push({ p: [pos[a], pos[b], pos[c]], col });
      }
    }
    for (const c of n.children ?? []) visit(c, m);
  };
  for (const r of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(r, root);
  return tris;
}

export function renderGrid(items, out, cell = 200, cols = 6) {
  const rows = Math.ceil(items.length / cols), W = cols * cell, H = rows * cell;
  const img = Buffer.alloc(W * H * 3, 48);
  const light = new Vector3(0.4, 0.8, 0.45).normalize();
  // camera: yaw 45deg, pitch 30deg (iso-ish). view dir from camera toward origin
  const yaw = Math.PI / 4, pitch = Math.PI / 6;
  const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  const fwd = new Vector3(-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
  const up = new Vector3().crossVectors(right, fwd);
  items.forEach(({ file, rotY }, n) => {
    let tris;
    try { tris = triangles(file, rotY); } catch (e) { console.warn(file, e.message); return; }
    const proj = (v) => [v.dot(right), v.dot(up), v.dot(fwd)];
    let mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity;
    for (const t of tris) for (const v of t.p) { const [x, y] = proj(v); mnx = Math.min(mnx, x); mxx = Math.max(mxx, x); mny = Math.min(mny, y); mxy = Math.max(mxy, y); }
    const s = (cell * 0.86) / Math.max(mxx - mnx, mxy - mny, 1e-6);
    const ox = (n % cols) * cell + cell / 2 - ((mnx + mxx) / 2) * s, oy = Math.floor(n / cols) * cell + cell / 2 + ((mny + mxy) / 2) * s;
    const zb = new Float32Array(cell * cell).fill(Infinity);
    const bx = (n % cols) * cell, by = Math.floor(n / cols) * cell;
    const plot = (x, y, z, c) => {
      const lx = x - bx, ly = y - by;
      if (lx < 0 || ly < 0 || lx >= cell || ly >= cell) return;
      const k = ly * cell + lx;
      if (z >= zb[k]) return;
      zb[k] = z;
      const o = (y * W + x) * 3; img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2];
    };
    for (const t of tris) {
      const nrm = new Vector3().crossVectors(t.p[1].clone().sub(t.p[0]), t.p[2].clone().sub(t.p[0])).normalize();
      const lum = 0.45 + 0.55 * Math.abs(nrm.dot(light));
      const c = t.col.map((v) => Math.min(255, Math.round(v * lum)));
      const P = t.p.map((v) => { const [x, y, z] = proj(v); return [ox + x * s, oy - y * s, z]; });
      const minX = Math.floor(Math.min(...P.map((p) => p[0]))), maxX = Math.ceil(Math.max(...P.map((p) => p[0])));
      const minY = Math.floor(Math.min(...P.map((p) => p[1]))), maxY = Math.ceil(Math.max(...P.map((p) => p[1])));
      const area = (P[1][0] - P[0][0]) * (P[2][1] - P[0][1]) - (P[2][0] - P[0][0]) * (P[1][1] - P[0][1]);
      if (Math.abs(area) < 1e-9) continue;
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const w0 = ((P[1][0] - x) * (P[2][1] - y) - (P[2][0] - x) * (P[1][1] - y)) / area;
        const w1 = ((P[2][0] - x) * (P[0][1] - y) - (P[0][0] - x) * (P[2][1] - y)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        plot(x, y, w0 * P[0][2] + w1 * P[1][2] + w2 * P[2][2], c);
      }
    }
    // forward (-Z) marker: red dot at the projected point (0, 0, -extent)
    const ext = Math.max(...tris.flatMap((t) => t.p.map((v) => Math.hypot(v.x, v.z))));
    const [fx, fy] = proj(new Vector3(0, 0, -ext * 1.05));
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) plot(Math.round(ox + fx * s) + dx, Math.round(oy - fy * s) + dy, -Infinity, [230, 40, 40]);
  });
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) img.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
  const table = []; for (let k = 0; k < 256; k++) { let c = k; for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[k] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2);
  const out = a.shift();
  let cell = 200, cols = 6;
  const items = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--cell") cell = +a[++i];
    else if (a[i] === "--cols") cols = +a[++i];
    else if (a[i] === "--manifest") {
      const dir = path.join(path.dirname(new URL(import.meta.url).pathname), "../../public/assets", a[++i]);
      const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
      for (const [id, refs] of Object.entries(m.models)) for (const r of refs) items.push({ file: path.join(dir, r.url), rotY: r.rotY ?? 0, id });
      if (m.character) items.push({ file: path.join(dir, m.character.url), rotY: 0, id: "character" });
    }
    else { const [file, deg] = a[i].split("@"); items.push({ file, rotY: deg ? (+deg * Math.PI) / 180 : 0 }); }
  }
  renderGrid(items, out, cell, cols);
  console.log(items.map((it, i) => `${i}:${it.id ? it.id + "/" : ""}${path.basename(it.file)}`).join("  "));
}
