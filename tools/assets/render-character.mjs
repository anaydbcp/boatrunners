#!/usr/bin/env node
// GPU-less preview of an animated character GLB: loads it with three's GLTFLoader (DOM image loading stubbed),
// poses it with AnimationMixer, CPU-skins every SkinnedMesh and software-rasterises textured triangles.
// CLI: node tools/assets/render-character.mjs model.glb out.png [--cell 360] [--views front,side,q34]
//        [--poses bind,idle@0.5,walk@0.33,...]    (clip@seconds; "bind" = bind pose without animation)
import fs from "node:fs";
import { resolveObjectURL } from "node:buffer";
import sharp from "sharp";
import { AnimationMixer, Vector3 } from "three";

// ---- minimal DOM so ImageLoader resolves blob: URLs to fake images we can decode ourselves
class FakeImage {
  constructor() { this.listeners = {}; this.width = 1; this.height = 1; }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  removeEventListener() {}
  set src(v) { this._src = v; this.blob = v.startsWith("blob:") ? resolveObjectURL(v) : null; setTimeout(() => (this.listeners.load ?? []).forEach((f) => f.call(this, { target: this })), 0); }
  get src() { return this._src; }
}
globalThis.document = { createElementNS: () => new FakeImage() };
globalThis.self ??= globalThis;
const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args.splice(i, 2)[1] : d; };
const cell = +opt("cell", 360);
const zoom = +opt("zoom", 1), focusY = +opt("focus", 0); // --zoom 4 --focus 1.6 = close-up centred at y=1.6 m
const views = opt("views", "front,q34,side").split(",");
const poses = opt("poses", "bind,idle@0.5,walk@0.33,run@0.25").split(",");
const [file, out] = args;

const buf = fs.readFileSync(file);
const gltf = await new Promise((res, rej) => new GLTFLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "", res, rej));
const scene = gltf.scene;

const texCache = new Map();
async function decode(tex) {
  if (!tex?.image?.src) return null;
  if (!texCache.has(tex.image.src)) {
    const blob = tex.image.blob;
    const bytes = Buffer.from(await blob.arrayBuffer());
    const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    texCache.set(tex.image.src, { data, width: info.width, height: info.height });
  }
  return texCache.get(tex.image.src);
}
const meshes = [];
scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
for (const m of meshes) m.userData.tex = await decode(m.material.map);

const mixer = new AnimationMixer(scene);
const LIN = Array.from({ length: 256 }, (_, c) => ((c /= 255) <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
const toSrgb = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

function pose(spec) {
  mixer.stopAllAction();
  scene.traverse((o) => { if (o.isSkinnedMesh) o.skeleton.pose(); });
  if (spec !== "bind") {
    const [name, t] = spec.split("@");
    const clip = gltf.animations.find((a) => a.name === name);
    if (!clip) throw new Error(`no clip ${name}; have ${gltf.animations.map((a) => a.name).join(",")}`);
    const a = mixer.clipAction(clip); a.reset().play(); mixer.setTime(+(t ?? 0));
  }
  scene.updateMatrixWorld(true);
  const tris = [];
  const v = new Vector3();
  for (const m of meshes) {
    const g = m.geometry, pos = g.attributes.position, uv = g.attributes.uv, idx = g.index;
    const P = new Array(pos.count);
    for (let i = 0; i < pos.count; i++) { m.getVertexPosition(i, v); P[i] = v.clone().applyMatrix4(m.matrixWorld); }
    const n = idx ? idx.count : pos.count;
    for (let k = 0; k < n; k += 3) {
      const a = idx ? idx.getX(k) : k, b = idx ? idx.getX(k + 1) : k + 1, c = idx ? idx.getX(k + 2) : k + 2;
      tris.push({ p: [P[a], P[b], P[c]], uv: uv ? [[uv.getX(a), uv.getY(a)], [uv.getX(b), uv.getY(b)], [uv.getX(c), uv.getY(c)]] : null, tex: m.userData.tex, col: m.material.color });
    }
  }
  return tris;
}

const W = views.length * cell, H = poses.length * cell;
const img = Buffer.alloc(W * H * 3);
for (let i = 0; i < W * H; i++) { img[i * 3] = 70; img[i * 3 + 1] = 78; img[i * 3 + 2] = 90; }
const light = new Vector3(0.3, 0.7, 0.65).normalize();
const VIEW = { front: 0, q34: Math.PI / 4, side: Math.PI / 2, back: Math.PI, left: -Math.PI / 2 };

poses.forEach((spec, row) => {
  const tris = pose(spec);
  views.forEach((view, col) => {
    const yaw = VIEW[view] ?? +view;
    // camera looks toward -Z' after rotating the model by -yaw about Y (front = camera on +Z looking at the face)
    const cs = Math.cos(-yaw), sn = Math.sin(-yaw);
    const rot = (p) => new Vector3(p.x * cs + p.z * sn, p.y, -p.x * sn + p.z * cs);
    const scale = (cell / 2.3) * zoom, ox = col * cell + cell / 2, oy = focusY ? row * cell + cell / 2 + focusY * scale : row * cell + cell * 0.92;
    const zb = new Float32Array(cell * cell).fill(-Infinity);
    // ground line y=0
    if (oy < (row + 1) * cell) for (let x = 0; x < cell; x++) { const o = (Math.round(oy) * W + col * cell + x) * 3; img[o] = 120; img[o + 1] = 130; img[o + 2] = 100; }
    for (const t of tris) {
      const q = t.p.map(rot);
      const nrm = new Vector3().subVectors(q[1], q[0]).cross(new Vector3().subVectors(q[2], q[0]));
      if (nrm.lengthSq() === 0) continue;
      nrm.normalize();
      const shade = 0.45 + 0.55 * Math.abs(nrm.dot(light));
      const s = q.map((p) => [ox + p.x * scale, oy - p.y * scale, p.z]);
      const minX = Math.max(col * cell, Math.floor(Math.min(s[0][0], s[1][0], s[2][0]))), maxX = Math.min(col * cell + cell - 1, Math.ceil(Math.max(s[0][0], s[1][0], s[2][0])));
      const minY = Math.max(row * cell, Math.floor(Math.min(s[0][1], s[1][1], s[2][1]))), maxY = Math.min(row * cell + cell - 1, Math.ceil(Math.max(s[0][1], s[1][1], s[2][1])));
      const d = (s[1][0] - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (s[1][1] - s[0][1]);
      if (Math.abs(d) < 1e-9) continue;
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w1 = ((px - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (py - s[0][1])) / d;
        const w2 = ((s[1][0] - s[0][0]) * (py - s[0][1]) - (px - s[0][0]) * (s[1][1] - s[0][1])) / d;
        const w0 = 1 - w1 - w2;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * s[0][2] + w1 * s[1][2] + w2 * s[2][2];
        const zi = (y - row * cell) * cell + (x - col * cell);
        if (z <= zb[zi]) continue;
        zb[zi] = z;
        let r = toSrgb(t.col.r), g = toSrgb(t.col.g), b = toSrgb(t.col.b);
        if (t.tex && t.uv) {
          const u = w0 * t.uv[0][0] + w1 * t.uv[1][0] + w2 * t.uv[2][0], vv = w0 * t.uv[0][1] + w1 * t.uv[1][1] + w2 * t.uv[2][1];
          const tx = Math.min(t.tex.width - 1, Math.max(0, Math.floor((((u % 1) + 1) % 1) * t.tex.width)));
          const ty = Math.min(t.tex.height - 1, Math.max(0, Math.floor((((vv % 1) + 1) % 1) * t.tex.height)));
          const o = (ty * t.tex.width + tx) * 4;
          r = toSrgb(LIN[t.tex.data[o]] * t.col.r); g = toSrgb(LIN[t.tex.data[o + 1]] * t.col.g); b = toSrgb(LIN[t.tex.data[o + 2]] * t.col.b);
        }
        const o = (y * W + x) * 3;
        img[o] = Math.min(255, r * shade); img[o + 1] = Math.min(255, g * shade); img[o + 2] = Math.min(255, b * shade);
      }
    }
  });
});
await sharp(img, { raw: { width: W, height: H, channels: 3 } }).png().toFile(out);
console.log(`wrote ${out} (${views.join(",")} x ${poses.join(",")})`);
