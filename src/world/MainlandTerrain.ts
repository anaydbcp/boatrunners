// Streams the mainland: a cache of 128 m field tiles (2 m samples of height, biome, water distance, colour) that
// every query reads from, LOD render tiles (256 m) around the camera, and trimesh colliders near the player.
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { RAPIER as R, type Physics } from "../engine/physics";
import { BIOME } from "./island";
import { coastX, lakeAt, mainlandCoast, mainlandForest, mainlandHeight, paddyAt, riverAt, roadDist, terraceAt, TOWN, VILLAGES } from "./mainland";
import { makeNoise, smoothstep } from "./noise";
import { castleGround } from "./castleLayout";
import type { Water } from "./Water";

const FT = 128; // field tile size (m)
const FS = 2; // field sample spacing (m)
const FN = FT / FS + 1; // samples per edge
const RT = 256; // render tile size (m)
const LODS = [{ d: 380, step: 2 }, { d: 950, step: 8 }, { d: 2100, step: 16 }];
/** Streamed area: the whole mainland out past the Trường Sơn, which rise into an impassable wall at the far west. */
export const REGION = { x0: -6656, x1: -512, z0: -6144, z1: 6144 };

const PAL = {
  sea: new THREE.Color("#c9b27a"),
  sand: new THREE.Color("#dcc28a"),
  grass: new THREE.Color("#6e9c34"),
  forest: new THREE.Color("#4f7f2a"),
  rock: new THREE.Color("#857d6c"),
  path: new THREE.Color("#b8925f"),
  bamboo: new THREE.Color("#5d8f33"),
  paddyYoung: new THREE.Color("#79b23c"),
  paddyRipe: new THREE.Color("#b7b44a"),
  paddyWet: new THREE.Color("#5f8a74"),
  dike: new THREE.Color("#8a7a4e"),
  worn: new THREE.Color("#9c7d58"),
  dust: new THREE.Color("#c9ae7f"),
};
const TMP_G = new THREE.Color(), TMP_E = new THREE.Color();

interface FieldTile {
  h: Float32Array;
  coast: Float32Array;
  biome: Uint8Array;
  col: Uint8Array;
}

interface RenderTile {
  tx: number;
  tz: number;
  mesh: THREE.Mesh | null;
  step: number;
  empty: boolean | null;
}

const { fbm } = makeNoise(4242);
const hash2 = (a: number, b: number) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/** Biome + colour for one point given its height, slope and water distance. */
export function classify(x: number, z: number, h: number, slope: number, coast: number, out: THREE.Color): number {
  const d = coastX(z) - x;
  let b: number = BIOME.GRASS;
  /** 0..1 how much this is a town's or village's packed-earth floor (soft-edged) */
  let earth = 0;
  if (h < -0.2) b = BIOME.SEA;
  else if (slope > 0.95) b = BIOME.ROCK;
  else if (coast < 30 && h < 2.8 && d < 260) b = BIOME.SAND;
  else if (Math.hypot(x - TOWN.x, z - TOWN.z) < 165) {
    // Quảng Ngãi: packed-earth main street, market square and river lane, grass between the houses; every edge is
    // a soft, ragged blend (not a hard switch), so the town floor grows out of the ground around it
    const n = fbm(x * 0.2, z * 0.2, 1);
    const street = (1 - smoothstep(3.4, 6.4, Math.abs(z - TOWN.z) - n * 0.9)) * (1 - smoothstep(74, 88, Math.abs(x - TOWN.x)));
    const square = 1 - smoothstep(17, 24, Math.hypot(x - TOWN.x - 62, z - TOWN.z) - fbm(x * 0.15, z * 0.15, 1) * 2.4);
    const lane = (1 - smoothstep(1.8, 4.2, Math.abs(x - TOWN.x - 62) - n * 0.6)) * smoothstep(TOWN.z, TOWN.z + 6, z) * (1 - smoothstep(TOWN.z + 112, TOWN.z + 124, z));
    earth = Math.max(street, square, lane);
    b = earth > 0.5 ? BIOME.PATH : BIOME.GRASS;
  } else if (castleGround(x, z)) b = [0, BIOME.GRASS, BIOME.PATH, BIOME.ROCK][castleGround(x, z)]; // a castle's courts, streets and yards (scorched round a boss's)
  else if (roadDist(x, z) < 2.4 + fbm(x * 0.2, z * 0.2, 1) * 0.6) b = BIOME.PATH;
  else if (terraceAt(x, z) > 0.5 && slope < 0.45) b = BIOME.FIELD;
  else if (VILLAGES.some((v) => Math.hypot(x - v.x, z - v.z) < v.r * 1.1)) {
    // village: a packed-earth square in the middle fading out into the grass around the houses
    const n = fbm(x * 0.15, z * 0.15, 1) * 2.4;
    for (const v of VILLAGES) earth = Math.max(earth, 1 - smoothstep(10, 17, Math.hypot(x - v.x, z - v.z) - n));
    b = earth > 0.5 ? BIOME.PATH : BIOME.GRASS;
  } else {
    const rv = riverAt(x, z);
    const bank = rv.river ? rv.d - rv.half : 999;
    const paddy = paddyAt(x, z, d, h);
    if (bank > 3 && bank < 26 && fbm(x * 0.03, z * 0.03, 2) > 0.05) b = BIOME.BAMBOO;
    else if (paddy > 0.35 && slope < 0.18) b = BIOME.FIELD;
    else if (mainlandForest(x, z, d) > 0.5) b = BIOME.FOREST;
  }
  switch (b) {
    case BIOME.SEA:
      out.copy(PAL.sea).multiplyScalar(Math.max(0.55, 1 + h * 0.03));
      break;
    case BIOME.SAND:
      out.copy(PAL.sand);
      break;
    case BIOME.ROCK:
      out.copy(PAL.rock);
      break;
    case BIOME.BAMBOO:
      out.copy(PAL.bamboo);
      break;
    case BIOME.FIELD: {
      // paddy plots ~26 x 18 m on a slightly rotated grid, separated by earth dikes
      const u = x * 0.95 + z * 0.31, v = -x * 0.31 + z * 0.95;
      const pu = u / 26, pv = v / 18;
      const fu = pu - Math.floor(pu), fv = pv - Math.floor(pv);
      if (fu < 0.06 || fv < 0.08) out.copy(PAL.dike);
      else {
        const r = hash2(Math.floor(pu), Math.floor(pv));
        out.copy(r < 0.45 ? PAL.paddyYoung : r < 0.75 ? PAL.paddyRipe : PAL.paddyWet).offsetHSL(0, 0, (r - 0.5) * 0.06);
      }
      break;
    }
    case BIOME.FOREST:
      out.copy(PAL.forest);
      break;
    case BIOME.PATH:
      out.copy(PAL.path).offsetHSL(0, 0, fbm(x * 0.3, z * 0.3, 2) * 0.04);
      break;
    default:
      out.copy(PAL.grass).lerp(PAL.sand, 1 - Math.min(1, Math.max(0, (coast - 8) / 20)));
      out.offsetHSL(0, -0.05, Math.min(0.05, Math.max(-0.05, (h - 10) * 0.0015)) - 0.04);
  }
  if (earth > 0) {
    // blend the grass and the trodden earth by weight; the earth itself is uneven: darker worn tracks, dusty pale
    // patches, and a few grassy flecks where it thins out
    const g = TMP_G.copy(PAL.grass).lerp(PAL.sand, 1 - Math.min(1, Math.max(0, (coast - 8) / 20)));
    g.offsetHSL(0, -0.05, -0.04);
    const e = TMP_E.copy(PAL.path).lerp(PAL.worn, smoothstep(-0.1, 0.45, fbm(x * 0.07 + 13, z * 0.07 - 5, 2)) * 0.55);
    e.lerp(PAL.dust, smoothstep(0.15, 0.6, fbm(x * 0.16 - 31, z * 0.16 + 9, 2)) * 0.35);
    e.offsetHSL(0, 0, fbm(x * 0.45, z * 0.45, 1) * 0.03);
    const fleck = (1 - earth) * smoothstep(0.1, 0.5, fbm(x * 0.6 + 7, z * 0.6, 1));
    out.copy(g).lerp(e, Math.max(0, earth * 0.95 - fleck * 0.5));
  }
  if (h > 60) out.lerp(PAL.rock, Math.min(0.5, (h - 60) / 120)); // highlands go craggy
  return b;
}

export class MainlandTerrain {
  readonly group = new THREE.Group();
  private field = new Map<string, FieldTile>();
  private tiles: RenderTile[] = [];
  private colliders = new Map<string, RAPIER.RigidBody | null>();
  // water depth texture over the whole mainland, baked a few rows per frame (rivers & lagoons get shallow colours/foam)
  private ocean = { w: (REGION.x1 - REGION.x0) / 8, h: (REGION.z1 - REGION.z0) / 8, cell: 8, data: null as Float32Array | null, row: 0, done: false };
  private c = new THREE.Color();

  constructor(
    private physics: Physics,
    private mat: THREE.Material,
    private water: Water,
  ) {
    this.group.name = "mainland";
    for (let tz = REGION.z0; tz < REGION.z1; tz += RT) for (let tx = REGION.x0; tx < REGION.x1; tx += RT) this.tiles.push({ tx, tz, mesh: null, step: 0, empty: null });
  }

  static contains(x: number, z: number) {
    return x < -512 || x >= 512 || z < -512 || z >= 512;
  }

  // ------------------------------------------------------------------ field cache
  private tile(cx: number, cz: number): FieldTile {
    const key = `${cx},${cz}`;
    let t = this.field.get(key);
    if (t) {
      // LRU: move to the back
      this.field.delete(key);
      this.field.set(key, t);
      return t;
    }
    const x0 = cx * FT, z0 = cz * FT;
    const h = new Float32Array(FN * FN), coast = new Float32Array(FN * FN), biome = new Uint8Array(FN * FN), col = new Uint8Array(FN * FN * 3);
    for (let j = 0; j < FN; j++) for (let i = 0; i < FN; i++) h[j * FN + i] = mainlandHeight(x0 + i * FS, z0 + j * FS);
    for (let j = 0; j < FN; j++)
      for (let i = 0; i < FN; i++) {
        const k = j * FN + i, x = x0 + i * FS, z = z0 + j * FS;
        const hx = h[j * FN + Math.min(FN - 1, i + 1)] - h[j * FN + Math.max(0, i - 1)];
        const hz = h[Math.min(FN - 1, j + 1) * FN + i] - h[Math.max(0, j - 1) * FN + i];
        const slope = Math.hypot(hx, hz) / (2 * FS);
        coast[k] = h[k] < -0.2 ? -1 : mainlandCoast(x, z);
        biome[k] = classify(x, z, h[k], slope, coast[k], this.c);
        col[k * 3] = Math.min(255, this.c.r * 255);
        col[k * 3 + 1] = Math.min(255, this.c.g * 255);
        col[k * 3 + 2] = Math.min(255, this.c.b * 255);
      }
    t = { h, coast, biome, col };
    this.field.set(key, t);
    if (this.field.size > 420) this.field.delete(this.field.keys().next().value!);
    return t;
  }

  private at(x: number, z: number) {
    const cx = Math.floor(x / FT), cz = Math.floor(z / FT);
    const t = this.tile(cx, cz);
    const fx = (x - cx * FT) / FS, fz = (z - cz * FT) / FS;
    return { t, fx, fz };
  }

  heightAt(x: number, z: number) {
    const { t, fx, fz } = this.at(x, z);
    const i = Math.min(FN - 2, Math.floor(fx)), j = Math.min(FN - 2, Math.floor(fz));
    const tx = fx - i, tz = fz - j, h = t.h;
    const a = h[j * FN + i], b = h[j * FN + i + 1], c = h[(j + 1) * FN + i], e = h[(j + 1) * FN + i + 1];
    if (tx > tz) return a + (b - a) * tx + (e - b) * tz;
    return a + (e - c) * tx + (c - a) * tz;
  }
  private nearest(x: number, z: number) {
    const { t, fx, fz } = this.at(x, z);
    return { t, k: Math.min(FN - 1, Math.round(fz)) * FN + Math.min(FN - 1, Math.round(fx)) };
  }
  biomeAt(x: number, z: number) {
    const { t, k } = this.nearest(x, z);
    return t.biome[k];
  }
  coastAt(x: number, z: number) {
    const { t, k } = this.nearest(x, z);
    return t.coast[k];
  }
  colorAt(x: number, z: number, out: THREE.Color) {
    const { t, k } = this.nearest(x, z);
    return out.setRGB(t.col[k * 3] / 255, t.col[k * 3 + 1] / 255, t.col[k * 3 + 2] / 255);
  }
  forestAt(x: number, z: number) {
    return mainlandForest(x, z, coastX(z) - x);
  }

  // ------------------------------------------------------------------ rendering
  private rectDist(x: number, z: number, tx: number, tz: number, size: number) {
    const dx = Math.max(tx - x, 0, x - (tx + size)), dz = Math.max(tz - z, 0, z - (tz + size));
    return Math.hypot(dx, dz);
  }

  update(cam: THREE.Vector3, player: THREE.Vector3, budget: number) {
    const todo: { t: RenderTile; step: number; d: number }[] = [];
    for (const t of this.tiles) {
      const d = this.rectDist(cam.x, cam.z, t.tx, t.tz, RT);
      if (d > LODS[LODS.length - 1].d + 200) {
        if (t.mesh) {
          t.mesh.geometry.dispose();
          t.mesh.removeFromParent();
          t.mesh = null;
          t.step = 0;
        }
        continue;
      }
      if (t.empty === null) {
        // all-sea tiles (deeper than the waves can show) never get a mesh
        let hi = -Infinity;
        for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) hi = Math.max(hi, mainlandHeight(t.tx + (i * RT) / 4, t.tz + (j * RT) / 4));
        t.empty = hi < -6;
      }
      if (t.empty) continue;
      const lod = LODS.find((l) => d < l.d);
      if (!lod) continue; // in the hysteresis band: keep whatever is there
      if (lod.step !== t.step) todo.push({ t, step: lod.step, d });
    }
    // nearest first, a few milliseconds a frame (after a ferry ride the whole view refills in well under a second)
    todo.sort((a, b) => a.d - b.d);
    const t0 = performance.now();
    for (let i = 0; i < todo.length; i++) {
      if (i >= budget && performance.now() - t0 > 4) break;
      this.buildMesh(todo[i].t, todo[i].step);
    }
    // colliders: 128 m field tiles within reach of the player
    const want = new Set<string>();
    const pcx = Math.floor(player.x / FT), pcz = Math.floor(player.z / FT);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const cx = pcx + dx, cz = pcz + dz;
        if (!MainlandTerrain.contains(cx * FT + FT / 2, cz * FT + FT / 2)) continue;
        if (this.rectDist(player.x, player.z, cx * FT, cz * FT, FT) > 150) continue;
        want.add(`${cx},${cz}`);
      }
    for (const [k, body] of this.colliders)
      if (!want.has(k)) {
        if (body) this.physics.world.removeRigidBody(body);
        this.colliders.delete(k);
      }
    for (const k of want)
      if (!this.colliders.has(k)) {
        const [cx, cz] = k.split(",").map(Number);
        this.buildCollider(cx, cz);
      }
  }

  private sampleColor(x: number, z: number, step: number, out: THREE.Color) {
    if (step <= 2) return this.colorAt(x, z, out);
    // far tiles: classify from the function directly (no cache), slope from a coarse difference
    const h = mainlandHeight(x, z);
    const slope = Math.hypot(mainlandHeight(x + step, z) - h, mainlandHeight(x, z + step) - h) / step;
    const lk = lakeAt(x, z);
    const coast = h < -0.2 ? -1 : Math.min(coastX(z) - x, lk.lake ? (lk.n - 1) * 150 : Infinity);
    classify(x, z, h, slope, coast, out);
    return out;
  }

  private buildMesh(t: RenderTile, step: number) {
    const n = RT / step + 1;
    const vcount = n * n + 4 * n;
    const pos = new Float32Array(vcount * 3), col = new Float32Array(vcount * 3), nor = new Float32Array(vcount * 3);
    const H = (x: number, z: number) => (step <= 2 ? this.heightAt(x, z) : mainlandHeight(x, z));
    let v = 0;
    const put = (i: number, j: number, drop: number) => {
      const x = t.tx + i * step, z = t.tz + j * step;
      const h = H(x, z);
      const e = Math.max(2, step);
      const nx = H(x - e, z) - H(x + e, z), nz = H(x, z - e) - H(x, z + e), ny = 2 * e;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nor.set([nx * inv, ny * inv, nz * inv], v * 3);
      pos.set([i * step, h - drop, j * step], v * 3);
      this.sampleColor(x, z, step, this.c);
      col.set([this.c.r, this.c.g, this.c.b], v * 3);
      v++;
    };
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) put(i, j, 0);
    const skirt = v;
    for (let s = 0; s < n; s++) put(s, 0, 6);
    for (let s = 0; s < n; s++) put(s, n - 1, 6);
    for (let s = 0; s < n; s++) put(0, s, 6);
    for (let s = 0; s < n; s++) put(n - 1, s, 6);
    const idx: number[] = [];
    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i, b = a + 1, c = a + n, e = c + 1;
        idx.push(a, c, e, a, e, b);
      }
    const g = (i: number, j: number) => j * n + i;
    for (let s = 0; s < n - 1; s++) {
      let k = skirt + s;
      idx.push(g(s, 0), g(s + 1, 0), k + 1, g(s, 0), k + 1, k);
      k = skirt + n + s;
      idx.push(g(s, n - 1), k, k + 1, g(s, n - 1), k + 1, g(s + 1, n - 1));
      k = skirt + 2 * n + s;
      idx.push(g(0, s), k, k + 1, g(0, s), k + 1, g(0, s + 1));
      k = skirt + 3 * n + s;
      idx.push(g(n - 1, s), g(n - 1, s + 1), k + 1, g(n - 1, s), k + 1, k);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    if (t.mesh) {
      t.mesh.geometry.dispose();
      t.mesh.geometry = geo;
    } else {
      t.mesh = new THREE.Mesh(geo, this.mat);
      t.mesh.position.set(t.tx, 0, t.tz);
      t.mesh.receiveShadow = true;
      t.mesh.matrixAutoUpdate = false;
      t.mesh.updateMatrix();
      this.group.add(t.mesh);
    }
    t.step = step;
  }

  /** Bake part of the mainland depth texture (time-sliced). */
  bakeOcean(budgetMs: number) {
    const o = this.ocean;
    if (o.done) return;
    o.data ??= new Float32Array(o.w * o.h);
    const t0 = performance.now();
    while (o.row < o.h && performance.now() - t0 < budgetMs) {
      const z = REGION.z0 + (o.row + 0.5) * o.cell;
      for (let i = 0; i < o.w; i++) o.data[o.row * o.w + i] = mainlandHeight(REGION.x0 + (i + 0.5) * o.cell, z);
      o.row++;
    }
    if (o.row < o.h) return;
    o.done = true;
    const tex = new THREE.DataTexture(o.data, o.w, o.h, THREE.RedFormat, THREE.FloatType);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.water.setOcean(tex, REGION.x0, REGION.z0, o.w * o.cell, o.h * o.cell);
  }

  private buildCollider(cx: number, cz: number) {
    const t = this.tile(cx, cz);
    let hi = -Infinity;
    for (let k = 0; k < t.h.length; k++) hi = Math.max(hi, t.h[k]);
    if (hi < -4) {
      // open sea: nothing for a boat or swimmer to touch
      this.colliders.set(`${cx},${cz}`, null);
      return;
    }
    const vtx = new Float32Array(FN * FN * 3);
    for (let j = 0; j < FN; j++)
      for (let i = 0; i < FN; i++) {
        const k = j * FN + i;
        vtx[k * 3] = cx * FT + i * FS;
        vtx[k * 3 + 1] = t.h[k];
        vtx[k * 3 + 2] = cz * FT + j * FS;
      }
    const ind = new Uint32Array((FN - 1) * (FN - 1) * 6);
    let p = 0;
    for (let j = 0; j < FN - 1; j++)
      for (let i = 0; i < FN - 1; i++) {
        const a = j * FN + i, b = a + 1, c = a + FN, e = c + 1;
        ind.set([a, c, e, a, e, b], p);
        p += 6;
      }
    const body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    this.physics.world.createCollider(R.ColliderDesc.trimesh(vtx, ind).setFriction(0.9), body);
    this.colliders.set(`${cx},${cz}`, body);
  }

  /** Smoothness helper for others (e.g. water depth windows). */
  static smooth = smoothstep;
}
