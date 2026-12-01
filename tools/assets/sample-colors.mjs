#!/usr/bin/env node
// Prints the dominant surface colours of glTF models (material baseColorFactor, or the base-colour texture
// sampled at each vertex UV — works for palette/atlas-textured packs like Kenney colormap or KayKit atlases).
// Used to hand-curate the `palette` in tools/assets/map-<style>.json.
// CLI: node tools/assets/sample-colors.mjs <model...>
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { loadGltf } from "./gltf-pack.mjs";

// Minimal PNG decoder: 8-bit greyscale/RGB/RGBA/palette (+alpha), non-interlaced.
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a png");
  let off = 8, w, h, depth, ctype, interlace, plte = null, trns = null;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === "PLTE") plte = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    off += 12 + len;
  }
  if (depth !== 8 || interlace) throw new Error(`unsupported png (depth ${depth}, interlace ${interlace})`);
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch, out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride), p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++], line = Buffer.from(raw.subarray(p, p + stride)); p += stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? line[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0;
      let v = line[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[i] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, s = x * ch;
      if (ctype === 3) { const k = line[s]; out[o] = plte[k * 3]; out[o + 1] = plte[k * 3 + 1]; out[o + 2] = plte[k * 3 + 2]; out[o + 3] = trns && k < trns.length ? trns[k] : 255; }
      else if (ch <= 2) { out[o] = out[o + 1] = out[o + 2] = line[s]; out[o + 3] = ch === 2 ? line[s + 1] : 255; }
      else { out[o] = line[s]; out[o + 1] = line[s + 1]; out[o + 2] = line[s + 2]; out[o + 3] = ch === 4 ? line[s + 3] : 255; }
    }
    prev = line;
  }
  return { width: w, height: h, data: out };
}

export function readAccessor(doc, ai) {
  const { json, buffers } = doc;
  const acc = json.accessors[ai], bv = json.bufferViews[acc.bufferView];
  const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
  const size = { 5126: 4, 5123: 2, 5121: 1, 5125: 4 }[acc.componentType];
  const stride = bv.byteStride ?? n * size;
  const buf = buffers[bv.buffer], base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = [];
  for (let i = 0; i < acc.count; i++) {
    const v = [];
    for (let k = 0; k < n; k++) {
      const o = base + i * stride + k * size;
      let x = acc.componentType === 5126 ? buf.readFloatLE(o) : acc.componentType === 5123 ? buf.readUInt16LE(o) : acc.componentType === 5121 ? buf[o] : buf.readUInt32LE(o);
      if (acc.normalized) x /= acc.componentType === 5123 ? 65535 : 255;
      v.push(x);
    }
    out.push(v);
  }
  return out;
}

const hex = (r, g, b) => "#" + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
const toSrgb = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
const imgCache = new Map();

function loadImage(doc, imgIndex) {
  const img = doc.json.images[imgIndex];
  let bytes;
  if (img.bufferView != null) {
    const bv = doc.json.bufferViews[img.bufferView];
    bytes = doc.buffers[bv.buffer].subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
  } else if (img.uri?.startsWith("data:")) bytes = Buffer.from(img.uri.split(",")[1], "base64");
  else {
    const p = path.join(doc.dir, decodeURIComponent(img.uri));
    if (imgCache.has(p)) return imgCache.get(p);
    bytes = fs.readFileSync(p);
    try { imgCache.set(p, decodePng(bytes)); } catch { imgCache.set(p, null); }
    return imgCache.get(p);
  }
  try { return decodePng(bytes); } catch { return null; }
}

// Returns [{hex, weight}] sorted by weight (weights ~ vertex counts), quantised to merge near-identical colours.
export function dominantColors(file, top = 6) {
  const doc = loadGltf(file);
  const bins = new Map();
  const add = (r, g, b, wgt) => {
    const key = [r, g, b].map((v) => Math.round(v / 12) * 12).join(",");
    const e = bins.get(key) ?? { r: 0, g: 0, b: 0, w: 0 };
    e.r += r * wgt; e.g += g * wgt; e.b += b * wgt; e.w += wgt; bins.set(key, e);
  };
  for (const mesh of doc.json.meshes ?? []) for (const prim of mesh.primitives) {
    const mat = doc.json.materials?.[prim.material]?.pbrMetallicRoughness ?? {};
    const f = mat.baseColorFactor ?? [1, 1, 1, 1];
    const count = doc.json.accessors[prim.attributes.POSITION].count;
    const texInfo = mat.baseColorTexture;
    const img = texInfo ? loadImage(doc, doc.json.textures[texInfo.index].source) : null;
    const uvAttr = texInfo ? prim.attributes[`TEXCOORD_${texInfo.texCoord ?? 0}`] : null;
    if (img && uvAttr != null) {
      for (const [u, v] of readAccessor(doc, uvAttr)) {
        const x = Math.min(img.width - 1, Math.max(0, Math.floor((((u % 1) + 1) % 1) * img.width)));
        const y = Math.min(img.height - 1, Math.max(0, Math.floor((((v % 1) + 1) % 1) * img.height)));
        const o = (y * img.width + x) * 4;
        add(img.data[o] * f[0], img.data[o + 1] * f[1], img.data[o + 2] * f[2], 1);
      }
    } else add(toSrgb(f[0]), toSrgb(f[1]), toSrgb(f[2]), count);
  }
  const total = [...bins.values()].reduce((s, e) => s + e.w, 0) || 1;
  return [...bins.values()].sort((a, b) => b.w - a.w).slice(0, top)
    .map((e) => ({ hex: hex(e.r / e.w, e.g / e.w, e.b / e.w), weight: +(e.w / total).toFixed(2) }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const f of process.argv.slice(2)) {
    try { console.log(path.basename(f).padEnd(40), dominantColors(f).map((c) => `${c.hex}(${c.weight})`).join(" ")); }
    catch (e) { console.log(f, "ERROR", e.message); }
  }
}
