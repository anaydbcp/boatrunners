// Minimal glTF 2.0 repacker (no deps): loads .gltf/.glb with all buffers, merges animation clips from other
// files onto a skeleton with matching bone names, and writes a single-buffer .glb whose images are either
// embedded or rewritten to external URIs (so shared textures are stored once).
import fs from "node:fs";
import path from "node:path";

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".ktx2": "image/ktx2" };

export function loadGltf(file) {
  const raw = fs.readFileSync(file);
  let json, bin = null;
  if (raw.subarray(0, 4).toString() === "glTF") {
    let off = 12;
    while (off < raw.length) {
      const len = raw.readUInt32LE(off), type = raw.readUInt32LE(off + 4);
      const chunk = raw.subarray(off + 8, off + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(chunk.toString("utf8"));
      else if (type === 0x004e4942) bin = chunk;
      off += 8 + len;
    }
  } else json = JSON.parse(raw.toString("utf8"));
  const dir = path.dirname(file);
  const buffers = (json.buffers ?? []).map((b) => {
    if (!b.uri) return bin;
    if (b.uri.startsWith("data:")) return Buffer.from(b.uri.split(",")[1], "base64");
    return fs.readFileSync(path.join(dir, decodeURIComponent(b.uri)));
  });
  return { json, buffers, dir, file };
}

function viewBytes(doc, viewIndex) {
  const bv = doc.json.bufferViews[viewIndex];
  return doc.buffers[bv.buffer].subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
}

// Copies animations from `sources` (loaded docs) into `doc`, binding channels by target node name.
// opts.filter(name) -> bool, opts.rename(name, srcFile) -> new clip name. Mutates doc; returns clip names added.
export function mergeAnimations(doc, sources, opts = {}) {
  const { json } = doc;
  json.animations ??= [];
  json.accessors ??= [];
  json.bufferViews ??= [];
  const extra = []; // new byte chunks appended as an extra buffer
  let extraLen = 0;
  const extraIndex = doc.buffers.length;
  const byName = new Map();
  (json.nodes ?? []).forEach((n, i) => { if (n.name != null && !byName.has(n.name)) byName.set(n.name, i); });
  const added = [];
  const existing = new Set(json.animations.map((a) => a.name));
  for (const src of sources) {
    const viewMap = new Map(), accMap = new Map();
    const copyAccessor = (ai) => {
      if (accMap.has(ai)) return accMap.get(ai);
      const acc = { ...src.json.accessors[ai] };
      if (acc.sparse) throw new Error("sparse animation accessors not supported");
      if (!viewMap.has(acc.bufferView)) {
        const bytes = viewBytes(src, acc.bufferView);
        const pad = (4 - (extraLen % 4)) % 4;
        if (pad) { extra.push(Buffer.alloc(pad)); extraLen += pad; }
        const bv = { ...src.json.bufferViews[acc.bufferView], buffer: extraIndex, byteOffset: extraLen };
        delete bv.target;
        extra.push(bytes); extraLen += bytes.length;
        json.bufferViews.push(bv);
        viewMap.set(acc.bufferView, json.bufferViews.length - 1);
      }
      acc.bufferView = viewMap.get(acc.bufferView);
      json.accessors.push(acc);
      accMap.set(ai, json.accessors.length - 1);
      return json.accessors.length - 1;
    };
    for (const anim of src.json.animations ?? []) {
      if (opts.filter && !opts.filter(anim.name, src.file)) continue;
      let name = opts.rename ? opts.rename(anim.name, src.file) : anim.name;
      if (existing.has(name)) continue;
      const samplers = [], channels = [];
      const samplerMap = new Map();
      for (const ch of anim.channels) {
        const srcNode = src.json.nodes[ch.target.node];
        const ti = byName.get(srcNode?.name);
        if (ti == null) continue;
        if (!samplerMap.has(ch.sampler)) {
          const s = anim.samplers[ch.sampler];
          samplers.push({ input: copyAccessor(s.input), output: copyAccessor(s.output), interpolation: s.interpolation ?? "LINEAR" });
          samplerMap.set(ch.sampler, samplers.length - 1);
        }
        channels.push({ sampler: samplerMap.get(ch.sampler), target: { node: ti, path: ch.target.path } });
      }
      if (!channels.length) continue;
      json.animations.push({ name, samplers, channels });
      existing.add(name);
      added.push(name);
    }
  }
  if (extraLen) {
    json.buffers.push({ byteLength: extraLen });
    doc.buffers.push(Buffer.concat(extra));
  }
  return added;
}

// Drops textures/images no material references any more (e.g. after stripping normal maps). Mutates json.
export function pruneTextures(json) {
  const usedTex = new Set();
  const scan = (o) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      if (k === "index" && typeof v === "number") usedTex.add(v); else scan(v);
    }
  };
  scan(json.materials ?? []);
  if (!json.textures) return;
  const texMap = new Map(), keptTex = [];
  json.textures.forEach((t, i) => { if (usedTex.has(i)) { texMap.set(i, keptTex.length); keptTex.push(t); } });
  const usedImg = new Set(keptTex.map((t) => t.source));
  const imgMap = new Map(), keptImg = [];
  (json.images ?? []).forEach((im, i) => { if (usedImg.has(i)) { imgMap.set(i, keptImg.length); keptImg.push(im); } });
  keptTex.forEach((t) => { t.source = imgMap.get(t.source); });
  const remap = (o) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) { if (k === "index" && typeof v === "number") o[k] = texMap.get(v); else remap(v); }
  };
  remap(json.materials ?? []);
  json.textures = keptTex; json.images = keptImg;
  if (!keptTex.length) { delete json.textures; delete json.samplers; }
  if (!keptImg.length) delete json.images;
}

// Removes every map except base colour from all materials (keeps characters/props lean).
export function stripSecondaryMaps(json) {
  for (const m of json.materials ?? []) {
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
    if (m.pbrMetallicRoughness) delete m.pbrMetallicRoughness.metallicRoughnessTexture;
  }
  pruneTextures(json);
}

// Writes `doc` as a single-buffer GLB. opts.image(absPath) -> uri string to keep it external, or null to embed.
// Returns the list of external image files referenced { abs, uri }.
export function writeGlb(doc, outFile, opts = {}) {
  const json = JSON.parse(JSON.stringify(doc.json));
  pruneTextures(json);
  const chunks = [];
  let len = 0;
  const push = (buf) => {
    const pad = (4 - (len % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); len += pad; }
    const off = len;
    chunks.push(buf); len += buf.length;
    return off;
  };
  // re-home every bufferView into one buffer
  json.bufferViews = (json.bufferViews ?? []).map((bv, i) => {
    const off = push(viewBytes(doc, i));
    const nb = { ...bv, buffer: 0, byteOffset: off };
    return nb;
  });
  const externals = [];
  for (const img of json.images ?? []) {
    if (!img.uri) continue;
    let bytes, abs = null;
    if (img.uri.startsWith("data:")) bytes = Buffer.from(img.uri.split(",")[1], "base64");
    else { abs = path.join(doc.dir, decodeURIComponent(img.uri)); }
    const keep = abs && opts.image ? opts.image(abs) : null;
    if (keep) { img.uri = keep; externals.push({ abs, uri: keep }); continue; }
    if (!bytes) bytes = fs.readFileSync(abs);
    json.bufferViews.push({ buffer: 0, byteOffset: push(bytes), byteLength: bytes.length });
    img.bufferView = json.bufferViews.length - 1;
    img.mimeType ??= MIME[path.extname(abs ?? "").toLowerCase()] ?? "image/png";
    delete img.uri;
  }
  const pad = (4 - (len % 4)) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); len += pad; }
  json.buffers = [{ byteLength: len }];
  const bin = Buffer.concat(chunks);
  let jsonBuf = Buffer.from(JSON.stringify(json), "utf8");
  const jpad = (4 - (jsonBuf.length % 4)) % 4;
  jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jpad, 0x20)]);
  const header = Buffer.alloc(12);
  header.write("glTF", 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + bin.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonBuf.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, Buffer.concat([header, jh, jsonBuf, bh, bin]));
  return externals;
}
