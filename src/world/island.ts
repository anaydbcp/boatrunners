// Hand-designed starter island inspired by Lý Sơn (Quảng Ngãi): an elongated volcanic island with
// two craters (Thới Lới, Giếng Tiền), cliffs on the north shore, beaches + An Vĩnh harbour on the
// south shore, and the small islet Đảo Bé to the north-west.
// Units: metres. x = east, z = south (north is -z). Sea level y = 0.
import { lerp, makeNoise, smoothstep } from "./noise";
import { LAKES, PIRATE_ISLE, RIVERS, TOWN, VILLAGES } from "./mainland";

export type V2 = [number, number];

export const DOMAIN = { min: -512, size: 1024, step: 1 }; // heightfield covers [-512, 512]^2 at 1 m

/** Main island outline (clockwise from the west tip, north side first). */
const MAIN: V2[] = [
  [-242, 12], [-228, -18], [-200, -44], [-158, -68], [-110, -86], [-60, -98], [-10, -106], [40, -110],
  [88, -116], [128, -126], [160, -142], [186, -136], [200, -112], [214, -86], [234, -60], [246, -24],
  [242, 14], [226, 48], [196, 76], [152, 94], [104, 102], [62, 98], [30, 92], [10, 90],
  [-6, 80], [-26, 74], [-46, 80], [-60, 92], [-86, 100], [-124, 98], [-162, 88], [-200, 70], [-228, 46],
];

/** Đảo Bé (An Bình) islet. */
function islet(): V2[] {
  const pts: V2[] = [];
  const cx = -286, cz = -262;
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const r = 1 + 0.12 * Math.sin(a * 3 + 1) + 0.07 * Math.sin(a * 5 - 0.5);
    pts.push([cx + Math.cos(a) * 72 * r, cz + Math.sin(a) * 52 * r]);
  }
  return pts.reverse(); // clockwise like MAIN (doesn't matter for unsigned distance)
}
const BE = islet();

export const PLACES = {
  harbour: { x: -26, z: 70 }, // An Vĩnh beach where the dock starts
  village: { x: -22, z: 34 }, // An Vĩnh village square
  anHai: { x: 120, z: 66 }, // An Hải hamlet (east, south shore)
  thoiLoi: { x: 92, z: -34, rim: 22, floor: 15, bowl: 30, outer: 100 },
  giengTien: { x: -132, z: -22, rim: 15, floor: 10.5, bowl: 18, outer: 62 },
  be: { x: -286, z: -262 },
  beHarbour: { x: -270, z: -214 },
  hangCau: { x: 182, z: -128 }, // NE cliffs / sea arch
  fields: { x: 44, z: 20 }, // terraced fields between the two roads (kept clear of both)
};

/** Outlying islands, each with its own landscape and resource (see Nature.ts / shared/items.ts). */
export interface Isle {
  name: string;
  sub: string;
  kind: "bamboo" | "basalt" | "atoll";
  x: number;
  z: number;
  rx: number;
  rz: number;
  rot: number;
}
export const ISLES: Isle[] = [
  { name: "Hòn Tre", sub: "Rừng tre · bamboo island", kind: "bamboo", x: 330, z: 330, rx: 115, rz: 80, rot: 0.5 },
  { name: "Hòn Đen", sub: "Đá bazan · black basalt, pearl beds", kind: "basalt", x: -390, z: 290, rx: 70, rz: 55, rot: -0.3 },
  { name: "Bãi San Hô", sub: "Đảo san hô · coral atoll", kind: "atoll", x: 380, z: -360, rx: 85, rz: 60, rot: 0.9 },
];

/** Signed distance (m, + inside) to a wobbly rotated ellipse; `norm` is the elliptical radius (1 = coast). */
function isleDist(x: number, z: number, s: Isle): { d: number; norm: number } {
  const dx = x - s.x, dz = z - s.z;
  const c = Math.cos(s.rot), sn = Math.sin(s.rot);
  const u = dx * c + dz * sn, v = -dx * sn + dz * c;
  const a = Math.atan2(v / s.rz, u / s.rx);
  const norm = Math.hypot(u / s.rx, v / s.rz);
  const wob = 1 + 0.12 * Math.sin(a * 3 + s.x * 0.01) + 0.07 * Math.sin(a * 5 - s.z * 0.01);
  return { d: (wob - norm) * Math.min(s.rx, s.rz), norm: norm / wob };
}
export function isleAt(x: number, z: number): Isle | null {
  for (const s of ISLES) if (isleDist(x, z, s).norm < 1.5) return s;
  return null;
}

/** Named areas for the location banner. Larger radius = lower priority. */
export const NAMED_AREAS: { name: string; sub: string; x: number; z: number; r: number }[] = [
  { name: "An Vĩnh", sub: "Làng · village & harbour", x: -22, z: 50, r: 55 },
  { name: "An Hải", sub: "Làng · village", x: 120, z: 60, r: 45 },
  { name: "Núi Thới Lới", sub: "Miệng núi lửa · volcanic crater", x: 92, z: -34, r: 70 },
  { name: "Giếng Tiền", sub: "Miệng núi lửa · crater", x: -132, z: -22, r: 48 },
  { name: "Hang Câu", sub: "Vách đá · sea cliffs", x: 182, z: -122, r: 45 },
  { name: "Đảo Bé", sub: "An Bình · islet", x: -286, z: -262, r: 90 },
  ...ISLES.map((s) => ({ name: s.name, sub: s.sub, x: s.x, z: s.z, r: Math.max(s.rx, s.rz) + 20 })),
  { name: "Lý Sơn", sub: "Đảo · island", x: 0, z: 0, r: 270 },
  // the mainland
  { name: TOWN.name, sub: "Thị xã · market town", x: TOWN.x, z: TOWN.z, r: 170 },
  { name: "Núi Ấn", sub: "Núi · the seal mountain", x: -1780, z: -700, r: 150 },
  ...VILLAGES.map((v) => ({ name: v.name, sub: v.sub, x: v.x, z: v.z, r: v.r + 25 })),
  ...LAKES.map((l) => ({ name: l.name, sub: l.sub, x: l.x, z: l.z, r: Math.max(l.rx, l.rz) })),
  ...RIVERS.slice(0, 4).flatMap((rv) => rv.pts.slice(0, -1).map(([x, z]) => ({ name: rv.name, sub: rv.name.startsWith("Suối") ? "Suối · stream" : "Sông · river", x, z, r: 75 }))),
  { name: PIRATE_ISLE.name, sub: "Đảo · the pirates' island — beware", x: PIRATE_ISLE.x, z: PIRATE_ISLE.z, r: PIRATE_ISLE.r + 60 },
  { name: "Cửa Đại", sub: "Cửa sông · Trà Khúc river mouth", x: -1040, z: -100, r: 110 },
  { name: "Trường Sơn", sub: "Dãy núi · the long mountains", x: -3700, z: 0, r: 900 },
  { name: "Đất liền", sub: "Quảng Ngãi · the mainland", x: -2900, z: 0, r: 1950 },
];

function polyDist(x: number, z: number, poly: V2[]): number {
  // signed distance: positive inside
  let d = Infinity;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    const ex = xi - xj, ez = zi - zj;
    const wx = x - xj, wz = z - zj;
    const t = Math.max(0, Math.min(1, (wx * ex + wz * ez) / (ex * ex + ez * ez)));
    const dx = wx - ex * t, dz = wz - ez * t;
    d = Math.min(d, dx * dx + dz * dz);
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return (inside ? 1 : -1) * Math.sqrt(d);
}

export const BIOME = { SEA: 0, SAND: 1, GRASS: 2, FOREST: 3, ROCK: 4, PATH: 5, FIELD: 6, CRATER: 7, BAMBOO: 8 } as const;

export interface IslandData {
  n: number; // samples per edge
  min: number;
  step: number;
  heights: Float32Array;
  biome: Uint8Array;
  coast: Float32Array; // signed coast distance (+ inland)
  forest: Float32Array; // 0..1 tree density
}

/** Village road network (polylines). */
export const ROADS: V2[][] = [
  // harbour -> village square -> up toward Thới Lới
  [[-26, 72], [-24, 56], [-22, 40], [-10, 22], [20, 6], [52, -6], [70, -20]],
  // village -> west toward Giếng Tiền
  [[-22, 40], [-50, 30], [-84, 14], [-110, -4]],
  // village -> east along the south shore to An Hải
  [[-10, 22], [30, 40], [70, 54], [110, 62], [130, 64]],
];

function segDist(x: number, z: number, a: V2, b: V2) {
  const ex = b[0] - a[0], ez = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez)));
  return Math.hypot(x - a[0] - ex * t, z - a[1] - ez * t);
}
export function roadDist(x: number, z: number): number {
  let d = Infinity;
  for (const r of ROADS) for (let i = 1; i < r.length; i++) d = Math.min(d, segDist(x, z, r[i - 1], r[i]));
  return d;
}

/** Build the whole heightfield. ~1M samples; takes a few hundred ms. */
export function buildIsland(seed = 1553): IslandData {
  const { fbm, simplex } = makeNoise(seed);
  const { min, size, step } = DOMAIN;
  const n = size / step + 1;
  // coast distance on a coarse 4 m grid, then bilinear (polygon SDF is the expensive bit)
  const cs = 4, cn = size / cs + 1;
  const coarse = new Float32Array(cn * cn);
  for (let j = 0; j < cn; j++)
    for (let i = 0; i < cn; i++) {
      const x = min + i * cs, z = min + j * cs;
      let c = Math.max(polyDist(x, z, MAIN), polyDist(x, z, BE));
      for (const s of ISLES) c = Math.max(c, isleDist(x, z, s).d);
      coarse[j * cn + i] = c;
    }
  const coastAt = (x: number, z: number) => {
    const fx = (x - min) / cs, fz = (z - min) / cs;
    const i = Math.min(cn - 2, Math.max(0, Math.floor(fx))), j = Math.min(cn - 2, Math.max(0, Math.floor(fz)));
    const tx = fx - i, tz = fz - j;
    const a = coarse[j * cn + i], b = coarse[j * cn + i + 1], c = coarse[(j + 1) * cn + i], d = coarse[(j + 1) * cn + i + 1];
    return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
  };

  const heights = new Float32Array(n * n);
  const biome = new Uint8Array(n * n);
  const coast = new Float32Array(n * n);
  const forest = new Float32Array(n * n);
  const crater = (x: number, z: number, c: typeof PLACES.thoiLoi) => {
    const r = Math.hypot(x - c.x, z - c.z) * (1 + 0.06 * simplex(x * 0.03, z * 0.03));
    if (r < c.bowl) return lerp(c.floor, c.rim, smoothstep(c.bowl * 0.25, c.bowl, r));
    return c.rim * (1 - smoothstep(c.bowl, c.outer, r));
  };

  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = min + i * step, z = min + j * step;
      // wobble the coastline a little at fine scale
      const d = coastAt(x, z) + fbm(x * 0.045, z * 0.045, 3) * 3.5;
      const k = j * n + i;
      coast[k] = d;
      let h: number;
      if (d < 0) {
        const t = -d;
        h = -0.5 - Math.min(t * 0.1, 10) - Math.max(0, t - 120) * 0.06;
        h = Math.max(h, -30) + fbm(x * 0.02, z * 0.02, 2) * 0.8;
      } else if (isleAt(x, z)) {
        const s = isleAt(x, z)!;
        const n1 = fbm(x * 0.02 + s.x, z * 0.02, 3) * 0.5 + 0.5;
        if (s.kind === "bamboo") h = -0.5 + smoothstep(0, 14, d) * 2.4 + smoothstep(8, 55, d) * (5 + 9 * n1);
        else if (s.kind === "basalt") h = -0.5 + smoothstep(0, 5, d) * (8 + 7 * n1) + smoothstep(8, 40, d) * 9 * n1;
        else h = -0.5 + smoothstep(0, 22, d) * 2.0 + smoothstep(20, 50, d) * 1.2 * n1; // low coral cay
        h += fbm(x * 0.09, z * 0.09, 2) * 0.2 * smoothstep(4, 20, d);
      } else {
        // cliffs: north shore (z << 0), the NE hook and the west tip; beaches on the south
        const north = smoothstep(-30, -85, z + fbm(x * 0.01, 3.1, 2) * 25);
        const westTip = smoothstep(-190, -235, x) * 0.7;
        const isBe = Math.hypot(x - PLACES.be.x, z - PLACES.be.z) < 110;
        let cliff = Math.min(1, north + westTip) * smoothstep(-0.3, 0.3, simplex(x * 0.02, z * 0.02) + 0.6);
        if (isBe) cliff = smoothstep(-200, -300, z) * 0.6;
        const beach = -0.5 + smoothstep(0, 16, d) * 2.4;
        const cliffH = -0.5 + smoothstep(0, 3.5, d) * (7 + 5 * (fbm(x * 0.02, z * 0.02, 2) * 0.5 + 0.5));
        h = lerp(beach, cliffH, cliff);
        // rolling interior
        h += smoothstep(8, 60, d) * (2.5 + 3.5 * (fbm(x * 0.008, z * 0.008, 3) * 0.5 + 0.5));
        // craters
        h = Math.max(h, h * 0.4 + crater(x, z, PLACES.thoiLoi), h * 0.4 + crater(x, z, PLACES.giengTien));
        if (isBe) h = Math.min(h, -0.5 + smoothstep(0, 14, d) * 2.2 + smoothstep(10, 45, d) * 7);
        // village plateau + fields terrace
        const pv = 1 - smoothstep(40, 66, Math.hypot(x - PLACES.village.x, (z - PLACES.village.z) * 1.15));
        h = lerp(h, 3.6, pv * smoothstep(4, 22, d));
        const pf = 1 - smoothstep(26, 44, Math.hypot(x - PLACES.fields.x, z - PLACES.fields.z));
        h = lerp(h, 4.4, pf * 0.9 * smoothstep(8, 24, d));
        // roads: gently flatten across the road
        const rd = roadDist(x, z);
        if (rd < 5 && d > 2) {
          const sx = Math.max(-1, Math.min(1, (h - 3.6) * 0.04));
          h -= (1 - smoothstep(1.5, 5, rd)) * sx * 0.3;
        }
        h += fbm(x * 0.09, z * 0.09, 2) * 0.25 * smoothstep(4, 20, d);
      }
      heights[k] = h;
      forest[k] = smoothstep(0.05, 0.45, fbm(x * 0.012 + 40, z * 0.012 - 7, 3)) * smoothstep(14, 30, d);
    }

  // biome pass (needs slopes)
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const h = heights[k], d = coast[k];
      const hx = heights[j * n + Math.min(n - 1, i + 1)] - heights[j * n + Math.max(0, i - 1)];
      const hz = heights[Math.min(n - 1, j + 1) * n + i] - heights[Math.max(0, j - 1) * n + i];
      const slope = Math.hypot(hx, hz) / (2 * step);
      const x = min + i * step, z = min + j * step;
      let b: number = BIOME.GRASS;
      const isle = d > -2 ? isleAt(x, z) : null;
      if (isle && h >= -0.2) {
        if (isle.kind === "bamboo") b = slope > 1.15 ? BIOME.ROCK : d < 12 && h < 2.2 ? BIOME.SAND : BIOME.BAMBOO;
        else if (isle.kind === "basalt") b = slope > 0.7 ? BIOME.ROCK : d < 7 && h < 2 ? BIOME.SAND : BIOME.GRASS;
        else b = d > 34 ? BIOME.GRASS : BIOME.SAND;
        biome[k] = b;
        continue;
      }
      if (h < -0.2) b = BIOME.SEA;
      else if (slope > 1.15) b = BIOME.ROCK;
      else if (d < 14 && h < 2.2) b = BIOME.SAND;
      else if (roadDist(x, z) < 2.2) b = BIOME.PATH;
      else if (Math.abs(x - PLACES.fields.x) < 21 && Math.abs(z - PLACES.fields.z) < 15) b = BIOME.FIELD; // fenced 36x24 plot + margin
      else if (Math.hypot(x - PLACES.thoiLoi.x, z - PLACES.thoiLoi.z) < PLACES.thoiLoi.bowl * 0.8) b = BIOME.CRATER;
      else if (forest[k] > 0.5) b = BIOME.FOREST;
      biome[k] = b;
    }
  return { n, min, step, heights, biome, coast, forest };
}

/** Bilinear terrain height from the baked field (sea floor beyond the domain). */
export function sampleHeight(d: IslandData, x: number, z: number): number {
  const fx = (x - d.min) / d.step, fz = (z - d.min) / d.step;
  if (fx < 0 || fz < 0 || fx >= d.n - 1 || fz >= d.n - 1) return -30;
  const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
  const h = d.heights, n = d.n;
  const a = h[j * n + i], b = h[j * n + i + 1], c = h[(j + 1) * n + i], e = h[(j + 1) * n + i + 1];
  // match mesh triangulation (diagonal a->e)
  if (tx > tz) return a + (b - a) * tx + (e - b) * tz;
  return a + (e - c) * tx + (c - a) * tz;
}

export function sampleField(d: IslandData, f: Float32Array | Uint8Array, x: number, z: number): number {
  const i = Math.round((x - d.min) / d.step), j = Math.round((z - d.min) / d.step);
  if (i < 0 || j < 0 || i >= d.n || j >= d.n) return 0;
  return f[j * d.n + i];
}
