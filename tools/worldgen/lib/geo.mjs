// Geometry helpers for the world baker: distance transforms, polygon rasterisation, noise.

export const INF = 1e20;

/**
 * Exact squared Euclidean distance transform (Felzenszwalb & Huttenlocher).
 * `feat` is a Uint8Array mask (1 = feature). Returns squared distances in cells (Float32Array),
 * and, if `withIndex`, the flat index of the nearest feature cell (Int32Array, -1 if none).
 */
export function edt(feat, w, h, withIndex = false) {
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n), ii = new Int32Array(n), io = new Int32Array(n);
  const out = new Float32Array(w * h);
  const idx = withIndex ? new Int32Array(w * h) : null;
  // columns
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const k = y * w + x;
      f[y] = feat[k] ? 0 : INF;
      ii[y] = feat[k] ? k : -1;
    }
    dt1(f, h, d, v, z, ii, io);
    for (let y = 0; y < h; y++) {
      out[y * w + x] = d[y];
      if (idx) idx[y * w + x] = io[y];
    }
  }
  // rows
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) { f[x] = out[r + x]; if (idx) ii[x] = idx[r + x]; }
    dt1(f, w, d, v, z, ii, io);
    for (let x = 0; x < w; x++) { out[r + x] = d[x]; if (idx) idx[r + x] = io[x]; }
  }
  return { d2: out, idx };
}

function dt1(f, n, d, v, z, ii, io) {
  let k = 0;
  v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
    io[q] = ii[v[k]];
  }
}

/**
 * Even-odd scanline fill of polygon rings (arrays of [x, z]) onto a grid.
 * grid = { ox, oz, cell, w, h }; sample (c, r) is at (ox + c*cell, oz + r*cell).
 */
export function rasterize(rings, grid, out, value = 1) {
  const { ox, oz, cell, w, h } = grid;
  const rows = new Map();
  for (const ring of rings) {
    const m = ring.length;
    for (let i = 0; i < m; i++) {
      const a = ring[i], b = ring[(i + 1) % m];
      if (a[1] === b[1]) continue;
      const z0 = Math.min(a[1], b[1]), z1 = Math.max(a[1], b[1]);
      const r0 = Math.max(0, Math.ceil((z0 - oz) / cell)), r1 = Math.min(h - 1, Math.floor((z1 - oz) / cell - 1e-9));
      for (let r = r0; r <= r1; r++) {
        const zz = oz + r * cell;
        if (zz < z0 || zz >= z1) continue;
        const t = (zz - a[1]) / (b[1] - a[1]);
        const x = a[0] + t * (b[0] - a[0]);
        let l = rows.get(r);
        if (!l) rows.set(r, (l = []));
        l.push(x);
      }
    }
  }
  for (const [r, xs] of rows) {
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const c0 = Math.max(0, Math.ceil((xs[i] - ox) / cell)), c1 = Math.min(w - 1, Math.floor((xs[i + 1] - ox) / cell));
      for (let c = c0; c <= c1; c++) out[r * w + c] = value;
    }
  }
}

export function ringArea(ring) {
  let a = 0;
  for (let i = 0, m = ring.length; i < m; i++) {
    const p = ring[i], q = ring[(i + 1) % m];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function ringCentroid(ring) {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, m = ring.length; i < m; i++) {
    const p = ring[i], q = ring[(i + 1) % m];
    const cr = p[0] * q[1] - q[0] * p[1];
    a += cr; cx += (p[0] + q[0]) * cr; cz += (p[1] + q[1]) * cr;
  }
  if (Math.abs(a) < 1e-12) {
    let sx = 0, sz = 0;
    for (const p of ring) { sx += p[0]; sz += p[1]; }
    return [sx / ring.length, sz / ring.length];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

export function pointInRings(x, z, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i], b = ring[j];
      if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
  }
  return inside;
}

// ---- noise
function hash2(ix, iz, seed) {
  let h = (ix * 374761393 + iz * 668265263 + seed * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function hash1(i, seed = 7) { return hash2(i, i * 31 + 17, seed); }

export function valueNoise(x, z, seed = 1) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed), c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return (a + (b - a) * sx) * (1 - sz) + (c + (d - c) * sx) * sz; // 0..1
}

export function fbm(x, z, oct = 4, seed = 1) {
  let s = 0, amp = 0.5, fr = 1, norm = 0;
  for (let o = 0; o < oct; o++) {
    s += amp * valueNoise(x * fr, z * fr, seed + o * 101);
    norm += amp; amp *= 0.5; fr *= 2.03;
  }
  return s / norm; // 0..1
}

export const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;

/** Strip Vietnamese diacritics (đ → d). */
export function toAscii(s) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
}
