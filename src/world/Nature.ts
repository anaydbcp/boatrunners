// Layered, Quaternius-MegaKit-style nature for Lý Sơn.
//
// Two systems:
//  * Scatter: everything static (trees + understory, rock outcrops, flower patches, tall grass tufts, cliff plants,
//    dune grass, path pebbles). Laid out once by simple ecological rules over noise fields, rendered as instanced
//    meshes bucketed into cells per visibility class, and shown/hidden by distance so small things only cost
//    anything near the player while canopies stay visible across the island.
//  * GrassCarpet: a dense carpet of grass clumps around the player built from cached 12 m chunks, densest at your
//    feet and thinning with distance; every blade is tinted toward the ground colour underneath so the carpet
//    melts into the terrain where it ends.
import { MainlandNature } from "./MainlandNature";
import { builtUp, CASTLES } from "./mainland";
import { castleGround } from "./castleLayout";
/** Inside a palace wall (the paved compound). */
const PALACE_PAVED = (x: number, z: number) => CASTLES.some((p) => { const dx = x - p.x, dz = z - p.z, c = Math.cos(p.yaw), s = Math.sin(p.yaw); return Math.abs(dx * c - dz * s) < p.w / 2 + 30 && Math.abs(dx * s + dz * c) < p.d / 2 + 30; });
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import { BIOME, PLACES, isleAt, roadDist } from "./island";
import { makeNoise, mulberry32, smoothstep } from "./noise";
import type { Terrain } from "./Terrain";
import { addWind } from "./Wind";
import { ImpostorAtlas } from "./Impostors";

/** Something you can gather from with E (nothing is removed; each spot has a per-player cooldown). */
export type ResourceKind = "tree" | "deadtree" | "rock" | "ironrock" | "bush" | "berrybush" | "plant" | "bamboo" | "palm" | "oyster" | "rice" | "garlic" | "pebbles";
/** Which drawn instance a resource is (so harvesting can make it visibly disappear). */
export interface ScatterToken {
  key: string;
  index: number;
  path: string;
  m: THREE.Matrix4;
}
export interface Resource {
  kind: ResourceKind;
  x: number;
  y: number;
  z: number;
  /** island: the scatter instance · mainland: { cell, item } */
  ref?: unknown;
  id: number;
}

export interface Footprint {
  x: number;
  z: number;
  r: number;
}

const up = new THREE.Vector3(0, 1, 0);

/** The Stylized Nature MegaKit is authored ~2x real size; bring it to human scale. */
export function natureScale(path: string): number {
  if (/TwistedTree/.test(path)) return 0.55;
  if (/CommonTree|Pine|DeadTree/.test(path)) return 0.8;
  if (/Grass|Clover/.test(path)) return 0.42;
  if (/Flower|Plant_1|Plant_7/.test(path)) return 0.42;
  if (/Fern|Mushroom/.test(path)) return 0.6;
  if (/Bush/.test(path)) return 0.75;
  return 1;
}

type VisClass = "canopy" | "large" | "path" | "mid" | "small";
/** Bucket size (m), draw distance (m), shadows. */
const CLASSES: Record<VisClass, { cell: number; far: number; shadow: boolean }> = {
  // big cells for things seen from afar (few draw calls), small cells only where culling by distance pays off
  canopy: { cell: 128, far: 1100, shadow: true }, // full detail near, billboard impostors beyond IMPOSTOR_D
  large: { cell: 256, far: 700, shadow: true },
  path: { cell: 128, far: 170, shadow: false },
  mid: { cell: 96, far: 135, shadow: false },
  small: { cell: 64, far: 75, shadow: false },
};

type Tint = [number, number, number, number];
/** Tree buckets farther than this (centre distance, m) are drawn as impostors. */
const IMPOSTOR_D = 290;
const NO_TINT: Tint = [0, 0, 0, 0];

interface Bucket {
  path: string;
  cls: VisClass;
  cx: number;
  cz: number;
  mats: THREE.Matrix4[];
  tints: Tint[];
}

interface Drawn {
  meshes: THREE.InstancedMesh[];
  cls: VisClass;
  x: number;
  z: number;
  on: boolean;
}

export function windAmp(path: string) {
  if (/bamboo/.test(path)) return 0.03;
  if (/palm/.test(path)) return 0.014;
  if (/Tree|Pine/.test(path)) return 0.011;
  if (/Grass|Clover/.test(path)) return 0.11;
  return 0.05;
}

export const FOLIAGE = /^(Leaves|Flowers|Grass|Leaf)/;

/** A geometry sharing `src`'s vertex buffers (uploaded to the GPU once), plus its own per-instance aTint. */
export function withTint(src: THREE.BufferGeometry, tint: Float32Array): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(src.attributes)) g.setAttribute(k, a);
  g.setIndex(src.index);
  for (const gr of src.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  g.setAttribute("aTint", new THREE.InstancedBufferAttribute(tint, 4));
  return g;
}

/** Static instanced scatter with per-class distance culling. */
class Scatter {
  private buckets = new Map<string, Bucket>();
  private drawn: Drawn[] = [];
  /** one impostor mesh per canopy cell, all tree kinds together */
  private impostors: { mesh: THREE.InstancedMesh; x: number; z: number; on: boolean }[] = [];
  count = 0;

  add(path: string, cls: VisClass, m: THREE.Matrix4, tint: Tint = NO_TINT): ScatterToken {
    const c = CLASSES[cls].cell;
    const p = new THREE.Vector3().setFromMatrixPosition(m);
    const cx = Math.floor(p.x / c), cz = Math.floor(p.z / c);
    const key = `${path}|${cls}|${cx},${cz}`;
    let b = this.buckets.get(key);
    if (!b) this.buckets.set(key, (b = { path, cls, cx, cz, mats: [], tints: [] }));
    b.mats.push(m);
    b.tints.push(tint);
    this.count++;
    return { key, index: b.mats.length - 1, path, m };
  }

  /** built buckets by key: their meshes (one per model part) and each part's local matrix */
  private byKey = new Map<string, { meshes: THREE.InstancedMesh[]; parts: THREE.Matrix4[] }>();
  private static ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
  /** Hide (harvested) or show (grown back) one instance. */
  setShown(t: ScatterToken, on: boolean) {
    const e = this.byKey.get(t.key);
    if (!e) return;
    const tmp = new THREE.Matrix4();
    e.meshes.forEach((im, k) => {
      im.setMatrixAt(t.index, on ? tmp.multiplyMatrices(t.m, e.parts[k]) : Scatter.ZERO);
      im.instanceMatrix.needsUpdate = true;
    });
  }

  async build(assets: Assets, group: THREE.Group, renderer: THREE.WebGLRenderer | null) {
    const tmp = new THREE.Matrix4();
    await Promise.all([...new Set([...this.buckets.values()].map((b) => b.path))].map((p) => assets.model(p))); // fetch in parallel
    // far LOD: bake every tree kind into one impostor atlas, then one quad mesh per canopy cell
    if (renderer) {
      const atlas = new ImpostorAtlas();
      const models = new Map<string, THREE.Object3D>();
      for (const b of this.buckets.values()) if (b.cls === "canopy" && !models.has(b.path)) models.set(b.path, (await assets.model(b.path)).template);
      atlas.bake(renderer, models);
      const cells = new Map<string, { x: number; z: number; items: { path: string; m: THREE.Matrix4; tint: number[] }[] }>();
      const C = CLASSES.canopy.cell;
      for (const b of this.buckets.values()) {
        if (b.cls !== "canopy") continue;
        const key = `${b.cx},${b.cz}`;
        let c = cells.get(key);
        if (!c) cells.set(key, (c = { x: (b.cx + 0.5) * C, z: (b.cz + 0.5) * C, items: [] }));
        b.mats.forEach((m, i) => c!.items.push({ path: b.path, m, tint: b.tints[i] }));
      }
      for (const c of cells.values()) {
        const mesh = atlas.mesh(c.items);
        if (!mesh) continue;
        group.add(mesh);
        this.impostors.push({ mesh, x: c.x, z: c.z, on: false });
      }
    }
    for (const [key, b] of this.buckets) {
      const model = await assets.model(b.path);
      const c = CLASSES[b.cls];
      const meshes: THREE.InstancedMesh[] = [];
      this.byKey.set(key, { meshes, parts: model.parts.map((p) => p.matrix) });
      for (const part of model.parts) {
        const mat = part.material as THREE.Material;
        const tint = new Float32Array(b.mats.length * 4);
        b.tints.forEach((t, i) => tint.set(t, i * 4));
        const im = new THREE.InstancedMesh(withTint(part.geometry, tint), mat, b.mats.length);
        b.mats.forEach((pm, i) => im.setMatrixAt(i, tmp.multiplyMatrices(pm, part.matrix)));
        if (FOLIAGE.test(mat.name) || /tropical\//.test(b.path)) addWind(mat, windAmp(b.path));
        im.castShadow = c.shadow;
        im.receiveShadow = true;
        im.computeBoundingSphere();
        group.add(im);
        meshes.push(im);
      }
      this.drawn.push({ meshes, cls: b.cls, x: (b.cx + 0.5) * c.cell, z: (b.cz + 0.5) * c.cell, on: true });
    }
    this.buckets.clear();
  }

  /**
   * Show buckets within their class distance (+ half a cell), with a little hysteresis. Trees get a cheap LOD:
   * only buckets near you cast shadows, and far away the trunks are dropped (the canopies hide them anyway).
   */
  updateVisibility(p: THREE.Vector3, scale: number) {
    for (const d of this.drawn) {
      const c = CLASSES[d.cls];
      const far = c.far * (d.cls === "canopy" || d.cls === "large" ? 1 : scale) + c.cell * 0.71;
      const dist = Math.hypot(d.x - p.x, d.z - p.z);
      let on = d.on ? dist < far * 1.08 : dist < far;
      if (d.cls === "canopy" && this.impostors.length) on = d.on ? dist < IMPOSTOR_D + 15 : dist < IMPOSTOR_D - 15;
      d.on = on;
      for (const m of d.meshes) {
        m.visible = on;
        if (c.shadow) m.castShadow = dist < 70 + c.cell * 0.71; // (the sun's shadow box is only ±45 m)
      }
    }
    for (const im of this.impostors) {
      const dist = Math.hypot(im.x - p.x, im.z - p.z);
      const on = im.on ? dist > IMPOSTOR_D - 15 : dist > IMPOSTOR_D + 15;
      im.on = on && dist < CLASSES.canopy.far;
      im.mesh.visible = im.on;
    }
  }
}

/** Grass clumps around the player: cached 12 m chunks, density by distance tier, tinted to the ground. */
class GrassCarpet {
  private static CH = 12;
  private static KINDS = ["nature/Grass_Common_Short", "nature/Grass_Common_Tall", "nature/Grass_Wispy_Short", "nature/Clover_1"];
  private meshes: { parts: THREE.InstancedMesh[]; cap: number }[] = [];
  private chunks = new Map<string, { m: Float32Array[]; t: Float32Array[]; n: number[] }>();
  private lastKey = "";
  density = 1; // quality scale
  radius = 46;

  constructor(
    private scene: THREE.Scene,
    private terrain: Terrain,
    private assets: Assets,
    private blocked: Footprint[],
  ) {}

  async init() {
    await Promise.all(GrassCarpet.KINDS.map((p) => this.assets.model(p)));
    for (const path of GrassCarpet.KINDS) {
      const model = await this.assets.model(path);
      const cap = path.endsWith("Short") ? 16000 : 6000;
      const parts = model.parts.map((p) => {
        const im = new THREE.InstancedMesh(withTint(p.geometry, new Float32Array(cap * 4)), p.material, cap);
        im.count = 0;
        im.frustumCulled = false;
        im.receiveShadow = true;
        im.userData.local = p.matrix;
        addWind(p.material as THREE.Material, 0.11);
        this.scene.add(im);
        return im;
      });
      this.meshes.push({ parts, cap });
    }
  }

  private chunk(ci: number, cj: number) {
    const key = `${ci},${cj}`;
    let c = this.chunks.get(key);
    if (c) return c;
    const CH = GrassCarpet.CH;
    const rnd = mulberry32((ci * 73856093) ^ (cj * 19349663) ^ 0x9e37);
    const per: { m: number[]; t: number[] }[] = GrassCarpet.KINDS.map(() => ({ m: [], t: [] }));
    const mat = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3(), col = new THREE.Color();
    const warm = new THREE.Color("#8fc43a"), dune = new THREE.Color("#c9b46a");
    const T = this.terrain;
    const N = CH * CH * 4; // candidates: 4 / m² before biome filtering
    for (let k = 0; k < N; k++) {
      const x0 = ci * CH + rnd() * CH, z0 = cj * CH + rnd() * CH;
      const pick = rnd(), sc = rnd(), yaw = rnd() * 6.283, lean = rnd();
      let x = x0, z = z0;
      if (MainlandNature.inMainland(x, z) && builtUp(x, z)) {
        // paved palace courtyards and village squares: only a little grass at the edges of town
        if (PALACE_PAVED(x, z) || castleGround(x, z) === 2) continue;
      }
      const b = T.biomeAt(x, z);
      let dens = 0;
      let rice = false;
      if (b === BIOME.FIELD && MainlandNature.inMainland(x, z)) {
        // rice: snap to planting rows (0.5 m apart along the plot grid), skip the earth dikes between plots
        const u = x * 0.95 + z * 0.31, w = -x * 0.31 + z * 0.95;
        const fu = u / 26 - Math.floor(u / 26), fw = w / 18 - Math.floor(w / 18);
        if (fu < 0.07 || fw < 0.09) continue;
        const su = Math.round(u / 0.5) * 0.5, sw = Math.round(w / 0.55) * 0.55;
        x = su * 0.95 - sw * 0.31;
        z = su * 0.31 + sw * 0.95;
        rice = true;
      }
      if (b === BIOME.GRASS || b === BIOME.FOREST || b === BIOME.CRATER) dens = 1;
      else if (b === BIOME.BAMBOO) dens = 0.45;
      else if (b === BIOME.FIELD) dens = rice ? 0.9 : 0.25;
      else if (b === BIOME.SAND) dens = T.coastAt(x, z) > 9 ? 0.12 : 0;
      else if (b === BIOME.PATH) dens = 0.15;
      if (dens <= 0) continue;
      const rd = roadDist(x, z);
      if (rd < 1.4) continue;
      if (rd < 2.8) dens *= 0.35;
      if (rnd() > dens) continue;
      if (this.blocked.some((f) => f.r > 2.5 && Math.hypot(f.x - x, f.z - z) < f.r - 0.5)) continue;
      // species mix: mostly a short carpet, some taller tufts, wispy in open meadow, clover patches
      const kind = rice ? (pick < 0.8 ? 2 : 0) : pick < 0.72 ? 0 : pick < 0.86 ? 1 : pick < 0.94 ? 2 : 3;
      const base = natureScale(GrassCarpet.KINDS[kind]);
      const size = base * (0.55 + sc * 0.5) * (b === BIOME.SAND ? 0.75 : 1);
      q.setFromAxisAngle(up, yaw);
      if (lean > 0.6) q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (lean - 0.6) * 0.5));
      mat.compose(v.set(x, T.heightAt(x, z) - 0.04, z), q, s.set(size, size * (0.85 + sc * 0.4), size));
      // tint toward a warm yellow-green, nudged by the ground colour (dry patches go golden, lush ones deeper)
      T.colorAt(x, z, col);
      col.lerp(b === BIOME.SAND ? dune : warm, rice ? 0.2 : 0.55);
      per[kind].m.push(...mat.elements);
      per[kind].t.push(col.r * 1.15, col.g * 1.15, col.b, b === BIOME.SAND ? 0.6 : rice ? 0.7 : 0.38);
    }
    c = { m: per.map((p) => new Float32Array(p.m)), t: per.map((p) => new Float32Array(p.t)), n: per.map((p) => p.t.length / 4) };
    this.chunks.set(key, c);
    if (this.chunks.size > 500) this.chunks.delete(this.chunks.keys().next().value!); // drop the oldest
    return c;
  }

  /** Regrow the grass around (x, z) (a building went up there: its footprint is now blocked). */
  forget(x: number, z: number, r: number) {
    const CH = GrassCarpet.CH;
    for (let cj = Math.floor((z - r) / CH); cj <= Math.floor((z + r) / CH); cj++)
      for (let ci = Math.floor((x - r) / CH); ci <= Math.floor((x + r) / CH); ci++) this.chunks.delete(`${ci},${cj}`);
    this.lastKey = "";
  }

  update(p: THREE.Vector3) {
    const CH = GrassCarpet.CH;
    const pi = Math.floor(p.x / 4), pj = Math.floor(p.z / 4); // refresh every 4 m of travel
    const key = `${pi},${pj},${this.density}`;
    if (key === this.lastKey || !this.meshes.length) return;
    this.lastKey = key;
    const counts = this.meshes.map(() => 0);
    const R = this.radius;
    const c0 = Math.floor((p.x - R) / CH), c1 = Math.floor((p.x + R) / CH);
    const r0 = Math.floor((p.z - R) / CH), r1 = Math.floor((p.z + R) / CH);
    const tmp = new THREE.Matrix4();
    for (let cj = r0; cj <= r1; cj++)
      for (let ci = c0; ci <= c1; ci++) {
        const d = Math.hypot((ci + 0.5) * CH - p.x, (cj + 0.5) * CH - p.z);
        if (d > R) continue;
        // density tiers: full at your feet, thinning out to a sprinkle at the edge
        const f = (d < 15 ? 1 : d < 28 ? 0.32 : 0.1) * this.density;
        const c = this.chunk(ci, cj);
        for (let k = 0; k < this.meshes.length; k++) {
          const mm = this.meshes[k];
          // the far ring is short grass only: the heavier wispy/tall clumps don't read at that distance
          const fk = d < 28 || k === 0 ? f : f * 0.25;
          const take = Math.min(Math.floor(c.n[k] * fk), mm.cap - counts[k]);
          if (take <= 0) continue;
          for (const im of mm.parts) {
            const local = im.userData.local as THREE.Matrix4;
            const dst = im.instanceMatrix.array as Float32Array;
            if (local.equals(tmp.identity())) dst.set(c.m[k].subarray(0, take * 16), counts[k] * 16);
            else for (let i = 0; i < take; i++) tmp.fromArray(c.m[k], i * 16).multiply(local).toArray(dst, (counts[k] + i) * 16);
            (im.geometry.getAttribute("aTint").array as Float32Array).set(c.t[k].subarray(0, take * 4), counts[k] * 4);
          }
          counts[k] += take;
        }
      }
    this.meshes.forEach((mm, k) =>
      mm.parts.forEach((im) => {
        im.count = counts[k];
        im.instanceMatrix.needsUpdate = true;
        (im.geometry.getAttribute("aTint") as THREE.BufferAttribute).needsUpdate = true;
      }),
    );
  }
}

export class Nature {
  private scatter = new Scatter();
  /** boulders that get a convex-hull collider (you can't walk or row through them) */
  private rocks: { path: string; m: THREE.Matrix4 }[] = [];
  private res = new Map<string, Resource[]>();
  private resN = 0;
  private static RC = 8;

  private addResource(kind: ResourceKind, x: number, z: number, ref?: ScatterToken) {
    const k = `${Math.floor(x / Nature.RC)},${Math.floor(z / Nature.RC)}`;
    let a = this.res.get(k);
    if (!a) this.res.set(k, (a = []));
    a.push({ kind, x, y: this.terrain.heightAt(x, z), z, id: this.resN++, ref });
  }

  /** Harvested: hide it (and grown back: show it again). */
  setDepleted(r: Resource, depleted: boolean) {
    if (this.mainland && MainlandNature.inMainland(r.x, r.z)) return this.mainland.setDepleted(r, depleted);
    if (r.ref) this.scatter.setShown(r.ref as ScatterToken, !depleted);
  }

  /** The model path and matrix behind a resource (for the falling-tree / crumbling-rock effects). */
  modelOf(r: Resource): { path: string; m: THREE.Matrix4 } | null {
    if (this.mainland && MainlandNature.inMainland(r.x, r.z)) return this.mainland.modelOf(r);
    const t = r.ref as ScatterToken | undefined;
    return t ? { path: t.path, m: t.m } : null;
  }

  /** Add a gatherable at runtime (e.g. a player's garden). Returns its id for removal. */
  addDynamicResource(kind: ResourceKind, x: number, z: number): number {
    this.addResource(kind, x, z);
    return this.resN - 1;
  }
  removeResource(id: number) {
    for (const arr of this.res.values()) {
      const i = arr.findIndex((r) => r.id === id);
      if (i >= 0) arr.splice(i, 1);
    }
  }

  /** Closest gatherable within `maxD` of `p`, preferring things in front of you (`dir`, horizontal). */
  nearestResource(p: THREE.Vector3, maxD: number, dir?: THREE.Vector3, skip?: (r: Resource) => boolean): Resource | null {
    const found = this.mainland && MainlandNature.inMainland(p.x, p.z) ? this.mainland.nearestResource(p, maxD, dir, skip) : this.nearestIslandResource(p, maxD, dir, skip);
    return found ?? this.fieldCrop(p);
  }

  /** Standing in a field: Lý Sơn's garlic plot, or a mainland rice paddy (3 m patches, each with its own regrow). */
  private fieldCrop(p: THREE.Vector3): Resource | null {
    if (this.terrain.biomeAt(p.x, p.z) !== BIOME.FIELD) return null;
    const gx = Math.floor(p.x / 3), gz = Math.floor(p.z / 3);
    const kind: ResourceKind = MainlandNature.inMainland(p.x, p.z) ? "rice" : "garlic";
    return { kind, x: (gx + 0.5) * 3, y: p.y, z: (gz + 0.5) * 3, id: 3e8 + (gx + 5000) * 10000 + (gz + 5000) };
  }

  private nearestIslandResource(p: THREE.Vector3, maxD: number, dir?: THREE.Vector3, skip?: (r: Resource) => boolean): Resource | null {
    const C = Nature.RC;
    let best: Resource | null = null, bs = Infinity;
    for (let cz = Math.floor((p.z - maxD) / C); cz <= Math.floor((p.z + maxD) / C); cz++)
      for (let cx = Math.floor((p.x - maxD) / C); cx <= Math.floor((p.x + maxD) / C); cx++)
        for (const r of this.res.get(`${cx},${cz}`) ?? []) {
          const dx = r.x - p.x, dz = r.z - p.z;
          const d = Math.hypot(dx, dz);
          // trees and boulders are wide: measure to their edge
          const reach = r.kind === "rock" || r.kind === "ironrock" ? 1.4 : r.kind === "bamboo" ? 1.2 : r.kind === "tree" || r.kind === "deadtree" || r.kind === "palm" ? 0.5 : 0;
          if (d - reach > maxD || Math.abs(r.y - p.y) > 3 || skip?.(r)) continue;
          const facing = dir && d > 0.01 ? (dx * dir.x + dz * dir.z) / d : 1;
          const score = d - reach - facing * 0.8;
          if (score < bs) {
            bs = score;
            best = r;
          }
        }
    return best;
  }
  private grass: GrassCarpet;
  /** streamed trees & undergrowth for the mainland (made in build()) */
  mainland: MainlandNature | null = null;
  private visTimer = 0;
  private visScale = 1;
  /** set before build() to bake distant-tree impostors */
  renderer: THREE.WebGLRenderer | null = null;
  readonly group = new THREE.Group();

  constructor(
    private scene: THREE.Scene,
    private terrain: Terrain,
    private assets: Assets,
    private physics: Physics,
    private body: ReturnType<Physics["world"]["createRigidBody"]>,
    private blocked: Footprint[],
  ) {
    this.group.name = "nature";
    scene.add(this.group);
    this.grass = new GrassCarpet(scene, terrain, assets, blocked);
  }

  /** A footprint was blocked after the grass grew: lay that patch out again. */
  forgetGrass(x: number, z: number, r: number) {
    this.grass.forget(x, z, r);
  }

  /** Quality: grass density multiplier and how far mid/small detail is drawn (0.5 .. 1). */
  setQuality(grassDensity: number, detailScale: number) {
    this.grass.density = grassDensity;
    this.visScale = detailScale;
    this.visTimer = 0;
  }

  update(p: THREE.Vector3) {
    this.grass.update(p);
    this.mainland?.update(p);
    if (--this.visTimer <= 0) {
      this.visTimer = 10; // every ~10 frames is plenty
      this.scatter.updateVisibility(p, this.visScale);
    }
  }

  /** Path pebbles/flagstones are scattered by Dressing but drawn through the same culling. */
  addPathStone(path: string, m: THREE.Matrix4) {
    this.scatter.add(path, "path", m);
  }

  async build() {
    const t0 = performance.now();
    this.layOut();
    const t1 = performance.now();
    await this.scatter.build(this.assets, this.group, this.renderer);
    await this.rockColliders();
    await this.grass.init();
    this.mainland = new MainlandNature(this.assets, this.physics);
    this.scene.add(this.mainland.group);
    await this.mainland.init(this.renderer);
    console.info(`[nature] ${this.scatter.count} scattered instances · layout ${Math.round(t1 - t0)} ms · meshes ${Math.round(performance.now() - t1)} ms`);
  }

  /** Convex hulls from each boulder's own mesh (downsampled), so collisions match what you see. */
  private async rockColliders() {
    const hulls = new Map<string, Float32Array>();
    const v = new THREE.Vector3();
    for (const { path, m } of this.rocks) {
      let local = hulls.get(path);
      if (!local) {
        const model = await this.assets.model(path);
        const pts: number[] = [];
        for (const part of model.parts) {
          const pos = part.geometry.attributes.position;
          const step = Math.max(1, Math.floor(pos.count / 48));
          for (let i = 0; i < pos.count; i += step) v.fromBufferAttribute(pos, i).applyMatrix4(part.matrix).toArray(pts, pts.length);
        }
        local = new Float32Array(pts);
        hulls.set(path, local);
      }
      const world = new Float32Array(local.length);
      for (let i = 0; i < local.length; i += 3) v.fromArray(local, i).applyMatrix4(m).toArray(world, i);
      const desc = R.ColliderDesc.convexHull(world);
      if (desc) this.physics.world.createCollider(desc.setFriction(0.8), this.body);
    }
    console.info(`[nature] ${this.rocks.length} boulder colliders`);
    this.rocks = [];
  }

  // ------------------------------------------------------------------ layout
  private layOut() {
    const T = this.terrain;
    const d = T.data;
    const rnd = mulberry32(1553);
    const { fbm } = makeNoise(911);
    const free = (x: number, z: number, r: number) => this.blocked.every((b) => Math.hypot(b.x - x, b.z - z) > b.r + r);
    const pick = <T>(arr: T[]) => arr[Math.floor(rnd() * arr.length)];
    const v = new THREE.Vector3(), q = new THREE.Quaternion(), qt = new THREE.Quaternion(), ax = new THREE.Vector3();

    /** Place a model: yaw random, optional lean, sunk a little, scaled (in kit units × natureScale). */
    const put = (path: string, cls: VisClass, x: number, z: number, s0: number, opts: { sink?: number; lean?: number; tint?: Tint } = {}) => {
      const s = s0 * natureScale(path);
      q.setFromAxisAngle(up, rnd() * Math.PI * 2);
      if (opts.lean) {
        const a = rnd() * Math.PI * 2;
        q.premultiply(qt.setFromAxisAngle(ax.set(Math.cos(a), 0, Math.sin(a)), (rnd() - 0.5) * 2 * opts.lean));
      }
      const y = T.heightAt(x, z) - (opts.sink ?? 0) * s;
      const m = new THREE.Matrix4().compose(v.set(x, y, z), q, new THREE.Vector3(s, s, s));
      const tok = this.scatter.add(path, cls, m, opts.tint);
      if (cls === "large" && /Rock_Medium/.test(path)) {
        this.rocks.push({ path, m });
        // the dark volcanic rock of cliffs and the north shore carries iron
        const iron = T.biomeAt(x, z) === BIOME.ROCK || (z < -60 && rnd() < 0.5);
        if (T.heightAt(x, z) > 0.2) this.addResource(iron ? "ironrock" : "rock", x, z, tok);
      }
      if (cls === "mid" && T.heightAt(x, z) > 0.3) {
        if (/Bush_Common_Flowers/.test(path)) this.addResource("berrybush", x, z, tok);
        else if (/Bush_Common/.test(path)) this.addResource("bush", x, z, tok);
        else if (/Fern|Grass_.*Tall|Plant_1_Big/.test(path)) this.addResource("plant", x, z, tok);
      }
      // loose pebbles: stone you can pick up by hand (for your first pickaxe)
      // (every loose pebble can be picked up: ones you couldn't take read as "picked clean" while still lying there)
      if ((cls === "small" || cls === "mid") && /Pebble/.test(path) && T.heightAt(x, z) > 0.03 && (cls === "mid" || (rnd(), true))) this.addResource("pebbles", x, z, tok);
      return tok;
    };
    const ok = (x: number, z: number, r = 0.8) => T.heightAt(x, z) > 0.35 && roadDist(x, z) > 2.6 && free(x, z, r);

    // palette for canopy variety: mostly greens, a few flame trees (phượng vĩ) and golden ones as accents
    const leafTint = (): Tint => {
      const r = rnd();
      if (r < 0.05) return [0.95, 0.27, 0.13, 0.78]; // flame tree red
      if (r < 0.1) return [0.98, 0.7, 0.2, 0.62]; // golden
      if (r < 0.35) return [0.46, 0.78, 0.25, 0.35]; // fresh light green
      if (r < 0.55) return [0.24, 0.52, 0.2, 0.3]; // deep green
      return NO_TINT;
    };
    const trees = ["nature/CommonTree_1", "nature/CommonTree_2", "nature/CommonTree_3", "nature/CommonTree_4", "nature/CommonTree_5", "nature/CommonTree_3", "nature/CommonTree_5"];
    const pines = ["nature/Pine_1", "nature/Pine_2", "nature/Pine_3", "nature/Pine_4", "nature/Pine_5"];
    const twisted = ["nature/TwistedTree_1", "nature/TwistedTree_2", "nature/TwistedTree_3", "nature/TwistedTree_4", "nature/TwistedTree_5"];
    const dead = ["nature/DeadTree_1", "nature/DeadTree_2", "nature/DeadTree_3", "nature/DeadTree_4", "nature/DeadTree_5"];
    const rocks = ["nature/Rock_Medium_1", "nature/Rock_Medium_2", "nature/Rock_Medium_3"];
    const pebbles = ["nature/Pebble_Round_1", "nature/Pebble_Round_2", "nature/Pebble_Round_3", "nature/Pebble_Square_1", "nature/Pebble_Square_2", "nature/Pebble_Square_3"];
    // Flower_4_Group is ~1.7k tris; the singles and Flower_3 clumps carry patches far more cheaply
    const flowerKinds = [["nature/Flower_3_Group", "nature/Flower_3_Single"], ["nature/Flower_4_Single", "nature/Flower_3_Single"]];
    const colliders: { x: number; z: number; r: number; h: number }[] = [];

    const tree = (x: number, z: number, kind: string, s: number) => {
      const tok = put(kind, "canopy", x, z, s, { lean: 0.04, tint: /Dead/.test(kind) ? NO_TINT : leafTint() });
      this.addResource(/Dead/.test(kind) ? "deadtree" : "tree", x, z, tok);
      colliders.push({ x, z, r: 0.3 * s, h: 3 * s });
      this.blocked.push({ x, z, r: 1.2 });
    };
    const understory = (x: number, z: number, forest: boolean, n: number) => {
      for (let i = 0; i < n; i++) {
        const a = rnd() * Math.PI * 2, rr = 1.1 + rnd() * 2.2;
        const ux = x + Math.cos(a) * rr, uz = z + Math.sin(a) * rr;
        if (!ok(ux, uz, 0.2)) continue;
        const u = rnd();
        if (u < 0.38) put("nature/Fern_1", "mid", ux, uz, 0.8 + rnd() * 0.6);
        else if (u < 0.6) put(rnd() < 0.6 ? "nature/Bush_Common" : "nature/Bush_Common_Flowers", "mid", ux, uz, 0.6 + rnd() * 0.6);
        else if (u < 0.66) put("nature/Plant_1_Big", "mid", ux, uz, 0.8 + rnd() * 0.5);
        else if (u < 0.86 && forest) mushrooms(ux, uz);
        else put(rnd() < 0.5 ? "nature/Grass_Wispy_Tall" : "nature/Grass_Common_Tall", "mid", ux, uz, 0.9 + rnd() * 0.5);
      }
    };
    const mushrooms = (x: number, z: number) => {
      const n = 2 + Math.floor(rnd() * 5);
      for (let i = 0; i < n; i++) put("nature/Mushroom_Common", "small", x + (rnd() - 0.5) * 0.8, z + (rnd() - 0.5) * 0.8, 0.5 + rnd() * 0.7, { lean: 0.15 });
    };
    /** A rock outcrop: 2–4 leaning, half-buried boulders with grass, ferns and a bush or two around the base. */
    const outcrop = (x: number, z: number, big: number) => {
      const n = 2 + Math.floor(rnd() * 3);
      for (let i = 0; i < n; i++) {
        const a = rnd() * Math.PI * 2, rr = i === 0 ? 0 : 1.2 + rnd() * 2 * big;
        const s = (i === 0 ? 1.6 : 0.9) * big * (0.75 + rnd() * 0.5);
        put(pick(rocks), "large", x + Math.cos(a) * rr, z + Math.sin(a) * rr, s, { sink: 0.22, lean: 0.25 });
      }
      for (let i = 0; i < 4 + n * 2; i++) {
        const a = rnd() * Math.PI * 2, rr = (1.6 + rnd() * 2.2) * big;
        const ux = x + Math.cos(a) * rr, uz = z + Math.sin(a) * rr;
        if (!ok(ux, uz, 0.1)) continue;
        const u = rnd();
        if (u < 0.4) put(rnd() < 0.5 ? "nature/Grass_Wispy_Tall" : "nature/Grass_Common_Tall", "mid", ux, uz, 0.9 + rnd() * 0.6);
        else if (u < 0.65) put("nature/Fern_1", "mid", ux, uz, 0.7 + rnd() * 0.5);
        else if (u < 0.8) put("nature/Bush_Common", "mid", ux, uz, 0.6 + rnd() * 0.5);
        else if (rnd() < 0.5) put(pick(pebbles), "small", ux, uz, 0.7 + rnd() * 0.8);
      }
      this.blocked.push({ x, z, r: 2.2 * big }); // (rock colliders are Misha's "fix collisions with rocks" card)
    };
    /** A patch of one wildflower species, like a seeded clump. */
    const flowerPatch = (x: number, z: number) => {
      const [group, single] = pick(flowerKinds);
      const n = 4 + Math.floor(rnd() * 8);
      for (let i = 0; i < n; i++) {
        const a = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * 2.2;
        const fx = x + Math.cos(a) * rr, fz = z + Math.sin(a) * rr;
        if (!ok(fx, fz, 0)) continue;
        put(rnd() < 0.45 ? group : single, "mid", fx, fz, 0.8 + rnd() * 0.5);
      }
      if (rnd() < 0.5) put("nature/Plant_7_Big", "small", x + 1, z - 0.5, 1 + rnd() * 0.5);
    };

    const G = 2.5; // jittered grid spacing
    const span = (d.n - 1) * d.step;
    for (let z = d.min + 2; z < d.min + span - 2; z += G)
      for (let x = d.min + 2; x < d.min + span - 2; x += G) {
        const jx = x + (rnd() - 0.5) * G, jz = z + (rnd() - 0.5) * G;
        const coast = T.coastAt(jx, jz);
        const r = rnd();
        if (coast < -40) continue;
        const h = T.heightAt(jx, jz);
        const b = T.biomeAt(jx, jz);
        if (h < 0.15 && coast > -5 && isleAt(jx, jz)?.kind === "basalt" && r < 0.07) {
          // Hòn Đen's oyster beds: clusters of shells and stones at the waterline
          for (let i = 3 + Math.floor(rnd() * 4); i > 0; i--)
            put(pick(pebbles), "mid", jx + (rnd() - 0.5) * 1.6, jz + (rnd() - 0.5) * 1.6, 1 + rnd() * 0.8, { sink: 0.02 });
          this.addResource("oyster", jx, jz);
          continue;
        }
        if (h < 0.15) {
          // sea stacks and surf rocks off the cliffs
          if (coast > -14 && b === BIOME.SEA && r < 0.006 && jz < 10) put(pick(rocks), "large", jx, jz, 1.6 + rnd() * 2, { sink: 0.35, lean: 0.3 });
          continue;
        }
        if (roadDist(jx, jz) < 2.6) continue; // (no loose pebbles along the roads: they read as clutter)
        if (!free(jx, jz, 1)) continue;
        const forest = d.forest[Math.round((jz - d.min) / d.step) * d.n + Math.round((jx - d.min) / d.step)];
        const grove = smoothstep(-0.15, 0.45, fbm(jx * 0.022, jz * 0.022, 3));
        const meadow = smoothstep(0.1, 0.5, fbm(jx * 0.045 + 120, jz * 0.045 - 60, 2));
        const rocky = smoothstep(0.3, 0.65, fbm(jx * 0.035 + 500, jz * 0.035 + 77, 2));
        const north = smoothstep(-40, -90, jz);
        const slope = T.slopeAt(jx, jz);

        const isle = isleAt(jx, jz);
        // palms on the beaches: everywhere on the coral atoll, scattered elsewhere (rare on Lý Sơn itself)
        if ((b === BIOME.SAND || (isle?.kind === "atoll" && b === BIOME.GRASS)) && coast > 3) {
          const palmP = isle?.kind === "atoll" ? 0.07 : isle ? 0.012 : jz > 40 ? 0.004 : 0;
          if (r < palmP) {
            const tok = put(rnd() < 0.5 ? "tropical/palm_a.glb" : "tropical/palm_b.glb", "canopy", jx, jz, 2.5 + rnd() * 0.9, { lean: 0.14 });
            this.addResource("palm", jx, jz, tok);
            colliders.push({ x: jx, z: jz, r: 0.3, h: 6 });
            this.blocked.push({ x: jx, z: jz, r: 1.2 });
            continue;
          }
        }
        if (b === BIOME.BAMBOO) {
          // bamboo grows in dense clumps of stems with ferns underneath
          if (r < 0.085) {
            const n = 2 + Math.floor(rnd() * 4);
            let first: ScatterToken | undefined;
            for (let i = 0; i < n; i++) {
              const a = rnd() * Math.PI * 2, rr = i === 0 ? 0 : 0.7 + rnd() * 1.1;
              const u = rnd();
              const kind = u < 0.45 ? "tropical/bamboo_tall.glb" : u < 0.8 ? "tropical/bamboo_mid.glb" : "tropical/bamboo_small.glb";
              // stems from young bright green to deep olive
              const t = rnd();
              const tint: Tint = t < 0.35 ? [0.42, 0.62, 0.22, 0.45] : t < 0.6 ? [0.6, 0.66, 0.28, 0.35] : NO_TINT;
              const tok = put(kind, kind.includes("tall") ? "canopy" : "mid", jx + Math.cos(a) * rr, jz + Math.sin(a) * rr, 1.7 + rnd() * 0.8, { lean: 0.06, tint });
              first ??= tok;
            }
            this.addResource("bamboo", jx, jz, first);
            colliders.push({ x: jx, z: jz, r: 0.9, h: 6 });
            this.blocked.push({ x: jx, z: jz, r: 1.8 });
          } else if (r < 0.15) put(rnd() < 0.6 ? "nature/Fern_1" : "nature/Plant_1_Big", "mid", jx, jz, 0.8 + rnd() * 0.6);
          continue;
        }
        if (b === BIOME.SAND) {
          if (coast > 6 && r < 0.03) put(rnd() < 0.6 ? "nature/Grass_Wispy_Short" : "nature/Grass_Wispy_Tall", "mid", jx, jz, 0.8 + rnd() * 0.5, { tint: [0.85, 0.78, 0.45, 0.55] });
          else if (r < 0.034 && coast > 3) put(pick(pebbles), "small", jx, jz, 0.7 + rnd());
          else if (r < 0.037 && rocky > 0.5) outcrop(jx, jz, 0.7);
        } else if (b === BIOME.ROCK) {
          if (r < 0.03) outcrop(jx, jz, 1 + rnd() * 0.6);
          else if (r < 0.045 && slope < 1.4) tree(jx, jz, rnd() < 0.7 ? pick(twisted) : pick(dead), 0.8 + rnd() * 0.4);
          else if (r < 0.09) put(rnd() < 0.5 ? "nature/Fern_1" : "nature/Grass_Wispy_Tall", "mid", jx, jz, 0.7 + rnd() * 0.5);
        } else if (b === BIOME.FOREST || b === BIOME.GRASS || b === BIOME.CRATER) {
          const treeP = b === BIOME.FOREST ? 0.05 + grove * 0.13 : b === BIOME.CRATER ? 0.001 + grove * 0.008 : 0.001 + grove * 0.045 + forest * 0.02;
          if (r < treeP) {
            const tall = h > 13;
            const kind = north > 0.6 && coast < 22 && rnd() < 0.35 ? pick(twisted) : tall && rnd() < 0.55 ? pick(pines) : pick(trees);
            // saplings at the edges of groves, old giants in their hearts
            const sapling = grove < 0.55 && rnd() < 0.3;
            // (taller and far more varied than before: lone shade trees and grove giants tower over you)
            const s = sapling ? 0.55 + rnd() * 0.35 : (1.05 + rnd() ** 1.5 * 1.3) * (0.85 + grove * 0.55);
            tree(jx, jz, kind, s);
            understory(jx, jz, b === BIOME.FOREST || grove > 0.5, sapling ? 1 : 1 + Math.floor(rnd() * 4));
          } else if (r < treeP + 0.0025 && grove > 0.65) tree(jx, jz, pick(dead), 0.6 + rnd() * 0.3);
          else if (r < treeP + 0.0025 + 0.012 * rocky) outcrop(jx, jz, 0.8 + rnd() * 0.7);
          else if (r < treeP + 0.0145 + 0.035 * meadow) flowerPatch(jx, jz);
          else if (r < treeP + 0.07 + 0.08 * meadow) {
            // mid-distance texture: tall tufts, bushes, low plants
            const u = rnd();
            if (u < 0.55) put(rnd() < 0.5 ? "nature/Grass_Wispy_Tall" : "nature/Grass_Common_Tall", "mid", jx, jz, 0.9 + rnd() * 0.6);
            else if (u < 0.75) put(rnd() < 0.55 ? "nature/Bush_Common_Flowers" : "nature/Bush_Common", "mid", jx, jz, 0.55 + rnd() * 0.6);
            else if (u < 0.9) put(rnd() < 0.5 ? "nature/Plant_1" : "nature/Plant_7_Big", "small", jx, jz, 1 + rnd() * 0.6);
            else put("nature/Clover_2", "small", jx, jz, 1 + rnd() * 0.5);
          }
        }
      }

    // around An Vĩnh: dead trees and pebble piles, so a newcomer can make a first axe and pickaxe by hand
    for (let i = 0, placed = 0; i < 60 && placed < 14; i++) {
      const a = rnd() * Math.PI * 2, rr = 38 + rnd() * 45;
      const x = PLACES.village.x + Math.cos(a) * rr, z = PLACES.village.z + Math.sin(a) * rr;
      if (!ok(x, z, 1.5)) continue;
      placed++;
      if (placed % 2) tree(x, z, pick(dead), 0.7 + rnd() * 0.3);
      else for (let k = 0; k < 3; k++) put(pick(pebbles), "small", x + (rnd() - 0.5) * 1.5, z + (rnd() - 0.5) * 1.5, 1.2 + rnd() * 0.6);
    }
    for (const c of colliders) {
      const y = T.heightAt(c.x, c.z);
      this.physics.world.createCollider(R.ColliderDesc.cylinder(c.h / 2, c.r).setTranslation(c.x, y + c.h / 2, c.z), this.body);
    }
  }
}
