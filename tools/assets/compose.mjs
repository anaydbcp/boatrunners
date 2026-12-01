// Composes several glTF/GLB pieces (e.g. Kenney modular walls + roofs) into one GLB. Used for ids a pack
// only offers as modular parts (houses, windmill, well). Parts: [{ file, t:[x,y,z], rotY: degrees, s }].
// Images referenced by several parts are stored once; identical materials are merged.
import path from "node:path";
import { loadGltf, writeGlb } from "./gltf-pack.mjs";

export function composeGlb(parts, outFile) {
  const out = { asset: { version: "2.0", generator: "boatrunners compose" }, scene: 0, scenes: [{ nodes: [] }],
    nodes: [], meshes: [], materials: [], textures: [], images: [], samplers: [], accessors: [], bufferViews: [], buffers: [] };
  const buffers = [];
  const imageByPath = new Map(), materialByKey = new Map(), textureByKey = new Map(), samplerByKey = new Map();
  const docs = new Map();
  for (const part of parts) {
    if (!docs.has(part.file)) docs.set(part.file, loadGltf(part.file));
    const doc = docs.get(part.file), j = doc.json;
    for (const k of ["extensionsUsed", "extensionsRequired"]) for (const e of j[k] ?? []) { out[k] ??= []; if (!out[k].includes(e)) out[k].push(e); }
    const bufBase = out.buffers.length;
    j.buffers.forEach((b, i) => { out.buffers.push({ byteLength: b.byteLength }); buffers.push(doc.buffers[i]); });
    const bvBase = out.bufferViews.length;
    for (const bv of j.bufferViews ?? []) out.bufferViews.push({ ...bv, buffer: bv.buffer + bufBase });
    const accBase = out.accessors.length;
    for (const a of j.accessors ?? []) out.accessors.push({ ...a, bufferView: a.bufferView != null ? a.bufferView + bvBase : undefined });
    const imgMap = (j.images ?? []).map((img) => {
      if (img.uri && !img.uri.startsWith("data:")) {
        const abs = path.resolve(doc.dir, decodeURIComponent(img.uri));
        if (!imageByPath.has(abs)) { out.images.push({ uri: encodeURI(abs), mimeType: img.mimeType }); imageByPath.set(abs, out.images.length - 1); }
        return imageByPath.get(abs);
      }
      out.images.push(img.bufferView != null ? { ...img, bufferView: img.bufferView + bvBase } : { ...img });
      return out.images.length - 1;
    });
    const smpMap = (j.samplers ?? []).map((s) => {
      const k = JSON.stringify(s);
      if (!samplerByKey.has(k)) { out.samplers.push(s); samplerByKey.set(k, out.samplers.length - 1); }
      return samplerByKey.get(k);
    });
    const texMap = (j.textures ?? []).map((t) => {
      const nt = { ...t, source: imgMap[t.source], sampler: t.sampler != null ? smpMap[t.sampler] : undefined };
      const k = JSON.stringify(nt);
      if (!textureByKey.has(k)) { out.textures.push(nt); textureByKey.set(k, out.textures.length - 1); }
      return textureByKey.get(k);
    });
    const remapTex = (o) => {
      if (!o || typeof o !== "object") return o;
      if (Array.isArray(o)) return o.map(remapTex);
      const r = {};
      for (const [k, v] of Object.entries(o)) r[k] = k === "index" && typeof v === "number" ? texMap[v] : remapTex(v);
      return r;
    };
    const matMap = (j.materials ?? []).map((m) => {
      const nm = remapTex(m);
      const k = JSON.stringify(nm);
      if (!materialByKey.has(k)) { out.materials.push(nm); materialByKey.set(k, out.materials.length - 1); }
      return materialByKey.get(k);
    });
    const meshBase = out.meshes.length;
    for (const m of j.meshes ?? []) {
      out.meshes.push({ ...m, primitives: m.primitives.map((p) => ({
        ...p,
        attributes: Object.fromEntries(Object.entries(p.attributes).map(([k, v]) => [k, v + accBase])),
        indices: p.indices != null ? p.indices + accBase : undefined,
        material: p.material != null ? matMap[p.material] : undefined,
        targets: p.targets?.map((t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v + accBase]))),
      })) });
    }
    const nodeBase = out.nodes.length;
    for (const n of j.nodes ?? []) {
      const nn = { ...n };
      if (n.mesh != null) nn.mesh = n.mesh + meshBase;
      if (n.children) nn.children = n.children.map((c) => c + nodeBase);
      delete nn.skin; delete nn.camera;
      out.nodes.push(nn);
    }
    const a = ((part.rotY ?? 0) * Math.PI) / 180;
    const wrap = { name: part.name ?? path.basename(part.file).replace(/\.(glb|gltf)$/i, ""),
      translation: part.t ?? [0, 0, 0], rotation: [0, Math.sin(a / 2), 0, Math.cos(a / 2)],
      scale: part.s != null ? (Array.isArray(part.s) ? part.s : [part.s, part.s, part.s]) : [1, 1, 1],
      children: (j.scenes?.[j.scene ?? 0]?.nodes ?? []).map((r) => r + nodeBase) };
    out.nodes.push(wrap);
    out.scenes[0].nodes.push(out.nodes.length - 1);
  }
  for (const k of ["textures", "images", "samplers", "materials"]) if (!out[k].length) delete out[k];
  writeGlb({ json: out, buffers, dir: "/" }, outFile); // images embedded -> self-contained
}
