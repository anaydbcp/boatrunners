// Terrarium tile helpers shared by fetch-elevation.mjs and bake.mjs.
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

export const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
export const CACHE = join(HERE, "cache");
export const TILE_DIR = join(CACHE, "terrarium");
export const TILE_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
export const tilePath = (z, x, y) => join(TILE_DIR, String(z), String(x), `${y}.png`);

export const lon2tx = (lon, z) => ((lon + 180) / 360) * 2 ** z;
export const lat2ty = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};
export const tx2lon = (x, z) => (x / 2 ** z) * 360 - 180;
export const ty2lat = (y, z) => {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};

/** Decode a Terrarium PNG into Float32Array(256*256) of metres. */
export function decodeTerrarium(buf) {
  const png = PNG.sync.read(buf);
  const { width, height, data } = png;
  const out = new Float32Array(width * height);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    out[i] = data[j] * 256 + data[j + 1] + data[j + 2] / 256 - 32768;
  }
  return out;
}

/**
 * Elevation source: samples the highest available zoom among `zooms` (descending) from the on-disk cache.
 * Decoded tiles are kept in an LRU-ish map.
 */
export class Elevation {
  constructor(zooms = [12, 10, 7], maxTiles = 1500) {
    this.zooms = zooms;
    this.cache = new Map();
    this.maxTiles = maxTiles;
    this.missing = new Set();
  }
  tile(z, x, y) {
    const k = (z * 1e7 + x) * 1e5 + y;
    let t = this.cache.get(k);
    if (t !== undefined) return t;
    const p = tilePath(z, x, y);
    t = existsSync(p) ? decodeTerrarium(readFileSync(p)) : null;
    if (this.cache.size >= this.maxTiles) {
      // drop oldest quarter
      let n = this.maxTiles >> 2;
      for (const key of this.cache.keys()) { this.cache.delete(key); if (--n <= 0) break; }
    }
    this.cache.set(k, t);
    return t;
  }
  /** Bilinear sample at zoom z; returns NaN if tile missing. */
  sampleZ(lat, lon, z) {
    const fx = lon2tx(lon, z) * 256 - 0.5;
    const fy = lat2ty(lat, z) * 256 - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const v00 = this.px(z, x0, y0), v10 = this.px(z, x0 + 1, y0);
    const v01 = this.px(z, x0, y0 + 1), v11 = this.px(z, x0 + 1, y0 + 1);
    return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
  }
  px(z, gx, gy) {
    const t = this.tile(z, gx >> 8, gy >> 8);
    if (!t) return NaN;
    return t[(gy & 255) * 256 + (gx & 255)];
  }
  /** Sample using the finest zoom ≤ maxZoom that has data (all four neighbours present). */
  sample(lat, lon, maxZoom = 99) {
    for (const z of this.zooms) {
      if (z > maxZoom) continue;
      const v = this.sampleZ(lat, lon, z);
      if (!Number.isNaN(v)) return v;
    }
    return NaN;
  }
}
