#!/usr/bin/env node
// Render PNG previews of the baked world (public/world) into tools/worldgen/cache/:
//   preview.png         whole world, 16 m/px, biomes + hillshade, cities as red dots
//   preview-lyson.png   Lý Sơn, 0.5 m/px (spawn = magenta, dock = yellow)
//   preview-halong.png  Hạ Long / Bái Tử Long, 1.5 m/px
//   (more regions: node preview.mjs <name> <x0> <z0> <x1> <z1> <m/px>)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { HERE, CACHE } from "./lib/tiles.mjs";

const W = join(HERE, "..", "..", "public", "world");
const man = JSON.parse(readFileSync(join(W, "manifest.json"), "utf8"));
const gaz = JSON.parse(readFileSync(join(W, "gazetteer.json"), "utf8"));
const S = man.chunkSize, R = man.res, STEP = S / (R - 1);

const ob = readFileSync(join(W, "ocean.bin"));
const ocean = {
  w: ob.readUInt16LE(4), h: ob.readUInt16LE(6), cell: ob.readFloatLE(8), ox: ob.readFloatLE(12), oz: ob.readFloatLE(16), hs: ob.readFloatLE(20),
};
ocean.v = new Int16Array(ob.buffer.slice(ob.byteOffset + 24, ob.byteOffset + 24 + ocean.w * ocean.h * 2));

const chunkCache = new Map();
function chunk(cx, cz) {
  const k = `${cx},${cz}`;
  if (chunkCache.has(k)) return chunkCache.get(k);
  let c = null;
  const f = man.chunks[k];
  if (f && existsSync(join(W, f))) {
    const b = readFileSync(join(W, f));
    const hs = b.readFloatLE(8);
    const n = R * R;
    const h = new Int16Array(b.buffer.slice(b.byteOffset + 12, b.byteOffset + 12 + n * 2));
    const bio = new Uint8Array(b.buffer.slice(b.byteOffset + 12 + n * 2, b.byteOffset + 12 + n * 3));
    c = { h, bio, hs };
  }
  chunkCache.set(k, c);
  return c;
}
function at(x, z) {
  const cx = Math.floor(x / S), cz = Math.floor(z / S);
  const c = chunk(cx, cz);
  if (c) {
    const j = Math.round((x - cx * S) / STEP), i = Math.round((z - cz * S) / STEP);
    const k = i * R + j;
    return { h: c.h[k] * c.hs, b: c.bio[k], baked: true };
  }
  const j = Math.round((x - ocean.ox) / ocean.cell), i = Math.round((z - ocean.oz) / ocean.cell);
  if (j < 0 || i < 0 || j >= ocean.w || i >= ocean.h) return { h: -60, b: 0, baked: false };
  const h = ocean.v[i * ocean.w + j] * ocean.hs;
  // the client renders only baked chunks as terrain; land that exists only in ocean.bin is drawn hatched
  return { h, b: h > 0 ? 99 : h > -3 ? 1 : 0, baked: false };
}

const BCOL = {
  2: [226, 208, 150], 3: [120, 170, 80], 4: [50, 110, 50], 5: [130, 120, 110], 6: [175, 180, 165], 7: [170, 200, 90],
  8: [200, 90, 70], 9: [60, 95, 60], 10: [120, 105, 95], 11: [165, 150, 135],
};
function color(s, shade) {
  if (s.h <= 0) {
    const t = Math.min(1, -s.h / 25);
    let c = [80 - 60 * t, 180 - 120 * t, 200 - 80 * t];
    if (s.h > -1.0) c = [120, 210, 205];
    if (!s.baked) c = c.map((v) => v * 0.92);
    return c;
  }
  if (s.b === 99) return [70, 60, 75]; // unbaked land (invisible in game, behind the mountain wall)
  const c = BCOL[s.b] || [255, 0, 255];
  return c.map((v) => Math.max(0, Math.min(255, v * shade)));
}

function render(file, x0, z0, x1, z1, mpp, marks = []) {
  const w = Math.round((x1 - x0) / mpp), h = Math.round((z1 - z0) / mpp);
  const png = new PNG({ width: w, height: h });
  const hs = new Float32Array((w + 1) * (h + 1));
  const ss = [];
  for (let r = 0; r <= h; r++) for (let c = 0; c <= w; c++) {
    const s = at(x0 + c * mpp, z0 + r * mpp);
    hs[r * (w + 1) + c] = s.h;
    if (r < h && c < w) ss.push(s);
  }
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const k = r * (w + 1) + c;
    const dx = hs[k + 1] - hs[k], dz = hs[k + w + 1] - hs[k];
    const shade = Math.max(0.45, Math.min(1.35, 1 + (-dx - dz) / (mpp * 1.5)));
    const col = color(ss[r * w + c], shade);
    const o = (r * w + c) * 4;
    png.data[o] = col[0]; png.data[o + 1] = col[1]; png.data[o + 2] = col[2]; png.data[o + 3] = 255;
  }
  for (const m of marks) {
    const c = Math.round((m.x - x0) / mpp), r = Math.round((m.z - z0) / mpp);
    const rad = m.r ?? 1;
    for (let dr = -rad; dr <= rad; dr++) for (let dc = -rad; dc <= rad; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr < 0 || cc < 0 || rr >= h || cc >= w) continue;
      const o = (rr * w + cc) * 4;
      png.data[o] = m.col[0]; png.data[o + 1] = m.col[1]; png.data[o + 2] = m.col[2];
    }
  }
  writeFileSync(join(CACHE, file), PNG.sync.write(png));
  console.log(`wrote ${join(CACHE, file)} (${w}x${h})`);
}

const B = man.bounds;
const cities = gaz.filter((g) => g.kind === "city").map((g) => ({ x: g.x, z: g.z, r: 2, col: [230, 20, 20] }));
const sp = { x: man.spawn[0], z: man.spawn[2], r: 3, col: [255, 0, 255] };
const dk = { x: man.dock.x, z: man.dock.z, r: 3, col: [255, 255, 0] };
// dock line (20 m seaward, as built by the client) in orange
const dockLine = [];
for (let t = 0; t <= 20; t += 0.5) dockLine.push({ x: man.dock.x + Math.sin(man.dock.yaw) * t, z: man.dock.z + Math.cos(man.dock.yaw) * t, r: 1, col: [255, 140, 0] });
const args = process.argv.slice(2);
if (args.length >= 6) {
  const [name, ...n] = args;
  render(`preview-${name}.png`, +n[0], +n[1], +n[2], +n[3], +n[4], [...cities, sp, dk]);
} else {
  render("preview.png", B.minX, B.minZ, B.maxX, B.maxZ, 16, cities);
  render("preview-lyson.png", -260, -160, 260, 160, 0.5, [...dockLine, sp, dk]);
  render("preview-harbour.png", man.dock.x - 50, man.dock.z - 40, man.dock.x + 50, man.dock.z + 40, 0.2, [...dockLine, sp, dk]);
  render("preview-halong.png", -2450, -6650, -1350, -5850, 1.5, cities);
}
