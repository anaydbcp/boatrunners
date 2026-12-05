// Streamed vegetation for the mainland. The land is far too big to scatter up front, so it's generated per 128 m
// cell, deterministically from the cell's coordinates, on demand and a few milliseconds per frame:
//   - trees, palms, bamboo and boulders for every cell out to FAR (cached as plain matrices),
//   - full instanced meshes (+ tree colliders) only for cells within NEAR of the player,
//   - one impostor billboard mesh per 512 m super-cell beyond that (the shader skips cells drawn as meshes),
//   - understory detail (bushes, ferns, flowers) only for cells within DETAIL.
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import { BIOME } from "./island";
import { builtUp, coastX, lakeAt, mainlandCoast, mainlandForest, mainlandHeight, riverAt } from "./mainland";
import { classify, REGION } from "./MainlandTerrain";
import { makeNoise, mulberry32, smoothstep } from "./noise";
import { ImpostorAtlas } from "./Impostors";
import { natureScale, windAmp, withTint, FOLIAGE, type Resource, type ResourceKind } from "./Nature";
import { addWind } from "./Wind";

const CELL = 128;
const SUPER = 512;
const NEAR = 160; // cell-centre distance for full meshes (impostors beyond)
const DETAIL = 150;
const FAR = 1500;
const up = new THREE.Vector3(0, 1, 0);
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

type Tint = [number, number, number, number];
const NO_TINT: Tint = [0, 0, 0, 0];

interface Item {
  path: string;
  m: THREE.Matrix4;
  tint: Tint;
  /** trees get an impostor when far; rocks/detail are only drawn near */
  far: boolean;
  /** where it's drawn (set when the cell's meshes are built) */
  slot?: { meshes: THREE.InstancedMesh[]; parts: THREE.Matrix4[]; i: number };
}

interface Cell {
  cx: number;
  cz: number;
  x: number;
  z: number;
  items: Item[];
  detail: Item[] | null;
  res: Resource[];
  cols: { x: number; y: number; z: number; r: number; h: number }[];
  meshes: THREE.InstancedMesh[] | null;
  detailMeshes: THREE.InstancedMesh[] | null;
  body: RAPIER.RigidBody | null;
}

const TREES = ["nature/CommonTree_1", "nature/CommonTree_2", "nature/CommonTree_3", "nature/CommonTree_4", "nature/CommonTree_5"];
const PINES = ["nature/Pine_1", "nature/Pine_2", "nature/Pine_3", "nature/Pine_4", "nature/Pine_5"];
const TWISTED = ["nature/TwistedTree_1", "nature/TwistedTree_3", "nature/TwistedTree_5"];
const PALMS = ["tropical/palm_a.glb", "tropical/palm_b.glb"];
const BAMBOO = ["tropical/bamboo_tall.glb", "tropical/bamboo_mid.glb", "tropical/bamboo_small.glb"];
const ROCKS = ["nature/Rock_Medium_1", "nature/Rock_Medium_2", "nature/Rock_Medium_3"];
const DETAIL_KINDS = ["nature/Bush_Common", "nature/Bush_Common_Flowers", "nature/Fern_1", "nature/Plant_1_Big", "nature/Flower_3_Group", "nature/Flower_4_Single", "nature/Grass_Wispy_Tall", "nature/Grass_Common_Tall", "nature/Mushroom_Common", "nature/Pebble_Round_2"];
const FAR_KINDS = [...TREES, ...PINES, ...TWISTED, ...PALMS, ...BAMBOO];

const { fbm } = makeNoise(5150);
const tmpC = new THREE.Color();

/** Cheap point sample straight from the height function (no cache): height, slope, biome, water distance. */
export function mainlandSample(x: number, z: number) {
  return sample(x, z);
}
function sample(x: number, z: number) {
  const h = mainlandHeight(x, z);
  const slope = Math.hypot(mainlandHeight(x + 2, z) - h, mainlandHeight(x, z + 2) - h) / 2;
  const coast = h < -0.2 ? -1 : mainlandCoast(x, z);
  const b = classify(x, z, h, slope, coast, tmpC);
  return { h, slope, coast, b };
}

export class MainlandNature {
  readonly group = new THREE.Group();
  private cells = new Map<string, Cell>();
  private supers = new Map<string, { mesh: THREE.InstancedMesh | null; x: number; z: number }>();
  private atlas = new ImpostorAtlas();
  private ready = false;
  private focus = new THREE.Vector3(1e9, 0, 1e9);

  constructor(
    private assets: Assets,
    private physics: Physics,
  ) {
    this.group.name = "mainland-nature";
  }

  async init(renderer: THREE.WebGLRenderer | null) {
    await Promise.all([...FAR_KINDS, ...ROCKS, ...DETAIL_KINDS].map((p) => this.assets.model(p)));
    if (renderer) {
      const models = new Map<string, THREE.Object3D>();
      for (const p of FAR_KINDS) models.set(p, (await this.assets.model(p)).template);
      this.atlas.bake(renderer, models);
    }
    this.ready = true;
  }

  static inMainland(x: number, z: number) {
    return x < -512 || x >= 512 || z < -512 || z >= 512;
  }

  // ------------------------------------------------------------------ generation
  private cellKey(cx: number, cz: number) {
    return `${cx},${cz}`;
  }

  private genCell(cx: number, cz: number): Cell {
    // nothing grows outside the streamed terrain (it would float over the sea)
    if (cx * CELL < REGION.x0 || (cx + 1) * CELL > REGION.x1 + 1024 || cz * CELL < REGION.z0 || (cz + 1) * CELL > REGION.z1)
      return { cx, cz, x: (cx + 0.5) * CELL, z: (cz + 0.5) * CELL, items: [], detail: [], res: [], cols: [], meshes: null, detailMeshes: null, body: null };
    const rnd = mulberry32((cx * 73856093) ^ (cz * 19349663) ^ 0x5eed);
    const items: Item[] = [], res: Resource[] = [], cols: Cell["cols"] = [];
    const v = new THREE.Vector3(), q = new THREE.Quaternion(), qt = new THREE.Quaternion(), ax = new THREE.Vector3(), s3 = new THREE.Vector3();
    let rid = 2e8 + ((cx + 1000) * 2000 + (cz + 1000)) * 512;
    const put = (path: string, x: number, y: number, z: number, s0: number, far: boolean, tint: Tint = NO_TINT, lean = 0.04) => {
      const s = s0 * natureScale(path);
      q.setFromAxisAngle(up, rnd() * Math.PI * 2);
      const a = rnd() * Math.PI * 2;
      q.premultiply(qt.setFromAxisAngle(ax.set(Math.cos(a), 0, Math.sin(a)), (rnd() - 0.5) * 2 * lean));
      items.push({ path, m: new THREE.Matrix4().compose(v.set(x, y, z), q, s3.set(s, s, s)), tint, far });
      return s;
    };
    const resource = (kind: ResourceKind, x: number, y: number, z: number) => res.push({ kind, x, y, z, id: rid++, ref: items[items.length - 1] });
    const leafTint = (): Tint => {
      const r = rnd();
      if (r < 0.04) return [0.95, 0.27, 0.13, 0.78]; // phượng vĩ (flame tree)
      if (r < 0.3) return [0.42, 0.74, 0.22, 0.35];
      if (r < 0.6) return [0.2, 0.46, 0.18, 0.35]; // deep tropical green
      return NO_TINT;
    };
    const G = 6;
    for (let gz = 0; gz < CELL; gz += G)
      for (let gx = 0; gx < CELL; gx += G) {
        const x = cx * CELL + gx + rnd() * G, z = cz * CELL + gz + rnd() * G;
        const r = rnd();
        // quick reject on open sea before doing the full sample
        if (coastX(z) - x < -30) continue;
        const p = sample(x, z);
        if (p.h < 0.4 || builtUp(x, z, 4)) continue;
        const y = p.h - 0.08;
        if (p.b === BIOME.BAMBOO) {
          if (r < 0.5) {
            put(BAMBOO[Math.floor(rnd() * 3)], x, y, z, 1.6 + rnd() * 0.8, true, NO_TINT, 0.08);
            resource("bamboo", x, p.h, z);
            cols.push({ x, y: p.h, z, r: 0.7, h: 6 });
          }
        } else if (p.b === BIOME.FOREST) {
          const f = mainlandForest(x, z, coastX(z) - x);
          // winding trails through the woods, and sunny glades
          const trail = Math.abs(fbm(x * 0.006 + 77, z * 0.006 - 31, 2)) < 0.04;
          const glade = smoothstep(0.25, 0.45, fbm(x * 0.018 - 5, z * 0.018 + 9, 2));
          // old growth: towering trees in the hearts of the big forests
          const ancient = smoothstep(0.3, 0.6, fbm(x * 0.004 + 12, z * 0.004 - 40, 2)) * f;
          if (!trail && r < (0.62 * f + 0.1) * (1 - glade * 0.85)) {
            const pine = p.h > 42 && rnd() < 0.7;
            const kind = pine ? PINES[Math.floor(rnd() * 5)] : rnd() < 0.08 ? TWISTED[Math.floor(rnd() * 3)] : TREES[Math.floor(rnd() * 5)];
            const giant = rnd() < 0.15 + ancient * 0.55;
            const size = giant ? 3 + rnd() * 1.9 : 1.4 + rnd() ** 1.5 * 1.4;
            const s = put(kind, x, y, z, size, true, leafTint());
            resource("tree", x, p.h, z);
            cols.push({ x, y: p.h, z, r: 0.3 * s, h: 4 * s });
          }
        } else if (p.b === BIOME.SAND) {
          if (p.coast > 5 && r < 0.06 && coastX(z) - x < 320) {
            put(PALMS[Math.floor(rnd() * 2)], x, y, z, 2.4 + rnd() * 1, true, NO_TINT, 0.16);
            resource("palm", x, p.h, z);
            cols.push({ x, y: p.h, z, r: 0.3, h: 6 });
          }
        } else if (p.b === BIOME.FIELD) {
          // a coconut palm or two standing over the paddies near the coast
          if (r < 0.006 && coastX(z) - x < 500) {
            put(PALMS[Math.floor(rnd() * 2)], x, y, z, 2.6 + rnd() * 0.8, true, NO_TINT, 0.12);
            resource("palm", x, p.h, z);
            cols.push({ x, y: p.h, z, r: 0.3, h: 6 });
          }
        } else if (p.b === BIOME.ROCK) {
          if (r < 0.12) {
            const s = put(ROCKS[Math.floor(rnd() * 3)], x, p.h - 0.4, z, 1.4 + rnd() * 2.2, false, NO_TINT, 0.3);
            if (rnd() < 0.5) resource(rnd() < 0.5 ? "ironrock" : "rock", x, p.h, z);
            cols.push({ x, y: p.h - 0.6, z, r: 0.6 * s, h: 1.1 * s });
          }
        } else if (p.b === BIOME.GRASS) {
          const grove = smoothstep(0.15, 0.5, fbm(x * 0.012, z * 0.012, 2));
          if (r < 0.015 + 0.2 * grove) {
            // palms only near the sea; inland it's broadleaf trees, some of them big lone shade trees
            const kind = coastX(z) - x < 140 && rnd() < 0.45 ? PALMS[Math.floor(rnd() * 2)] : TREES[Math.floor(rnd() * 5)];
            const lone = grove < 0.2 && rnd() < 0.5;
            const s = put(kind, x, y, z, /palm/.test(kind) ? 2.4 + rnd() : lone ? 2.6 + rnd() * 1.6 : 1.3 + rnd() ** 1.5 * 1.3, true, /palm/.test(kind) ? NO_TINT : leafTint());
            resource(/palm/.test(kind) ? "palm" : "tree", x, p.h, z);
            cols.push({ x, y: p.h, z, r: 0.3 * s, h: 4 * s });
          } else if (r > 0.995) {
            const s = put(ROCKS[Math.floor(rnd() * 3)], x, p.h - 0.3, z, 1 + rnd() * 1.2, false, NO_TINT, 0.3);
            resource("rock", x, p.h, z);
            cols.push({ x, y: p.h - 0.5, z, r: 0.6 * s, h: 1.1 * s });
          }
        }
      }
    return { cx, cz, x: (cx + 0.5) * CELL, z: (cz + 0.5) * CELL, items, detail: null, res, cols, meshes: null, detailMeshes: null, body: null };
  }

  /** Understory for a near cell: bushes (fibre, berries), ferns, flowers, tall grass, mushrooms in forests. */
  private genDetail(c: Cell) {
    const rnd = mulberry32((c.cx * 83492791) ^ (c.cz * 2971215073) ^ 0xd7);
    const out: Item[] = [];
    let rid = 2e8 + ((c.cx + 1000) * 2000 + (c.cz + 1000)) * 512 + 300;
    const v = new THREE.Vector3(), q = new THREE.Quaternion(), s3 = new THREE.Vector3();
    const put = (path: string, x: number, y: number, z: number, s0: number) => {
      const s = s0 * natureScale(path);
      q.setFromAxisAngle(up, rnd() * Math.PI * 2);
      out.push({ path, m: new THREE.Matrix4().compose(v.set(x, y, z), q, s3.set(s, s, s)), tint: NO_TINT, far: false });
    };
    const G = 4;
    for (let gz = 0; gz < CELL; gz += G)
      for (let gx = 0; gx < CELL; gx += G) {
        const x = c.cx * CELL + gx + rnd() * G, z = c.cz * CELL + gz + rnd() * G;
        const r = rnd(), u = rnd();
        if (coastX(z) - x < -10) continue;
        const p = sample(x, z);
        if (builtUp(x, z)) continue;
        if (p.h < 0.5 || p.b === BIOME.FIELD || p.b === BIOME.SAND || p.b === BIOME.ROCK || p.b === BIOME.PATH) continue;
        const forest = p.b === BIOME.FOREST;
        if (r > (forest ? 0.36 : p.b === BIOME.BAMBOO ? 0.15 : 0.12)) continue;
        const y = p.h - 0.03;
        if (u < 0.22) {
          const berry = rnd() < 0.35;
          put(berry ? "nature/Bush_Common_Flowers" : "nature/Bush_Common", x, y, z, 0.6 + rnd() * 0.6);
          c.res.push({ kind: berry ? "berrybush" : "bush", x, y: p.h, z, id: rid++, ref: out[out.length - 1] });
        } else if (u < 0.45) {
          put("nature/Fern_1", x, y, z, 0.8 + rnd() * 0.6);
          rnd(); // (ferns used to give fiber; only the red bushes do now; the draw keeps the layout the same)
        } else if (u < 0.55) put("nature/Plant_1_Big", x, y, z, 0.8 + rnd() * 0.5);
        else if (u < 0.7 && !forest) for (let i = 0; i < 5; i++) put(rnd() < 0.5 ? "nature/Flower_3_Group" : "nature/Flower_4_Single", x + (rnd() - 0.5) * 3, y, z + (rnd() - 0.5) * 3, 0.8 + rnd() * 0.4);
        else if (u < 0.85 && forest) for (let i = 0; i < 3; i++) put("nature/Mushroom_Common", x + (rnd() - 0.5) * 0.8, y, z + (rnd() - 0.5) * 0.8, 0.5 + rnd() * 0.6);
        else if (u < 0.95) put(rnd() < 0.5 ? "nature/Grass_Wispy_Tall" : "nature/Grass_Common_Tall", x, y, z, 0.9 + rnd() * 0.5);
        else {
          put("nature/Pebble_Round_2", x, y, z, 0.7 + rnd() * 0.6);
          c.res.push({ kind: "pebbles", x, y: p.h, z, id: rid++, ref: out[out.length - 1] });
        }
      }
    c.detail = out;
  }

  // ------------------------------------------------------------------ meshes
  private async meshesFor(items: Item[], shadow: boolean): Promise<THREE.InstancedMesh[]> {
    const by = new Map<string, Item[]>();
    for (const it of items) {
      let a = by.get(it.path);
      if (!a) by.set(it.path, (a = []));
      a.push(it);
    }
    const out: THREE.InstancedMesh[] = [];
    const tmp = new THREE.Matrix4();
    for (const [path, list] of by) {
      const model = await this.assets.model(path);
      const pathMeshes: THREE.InstancedMesh[] = [];
      const parts = model.parts.map((p) => p.matrix);
      list.forEach((it, i) => (it.slot = { meshes: pathMeshes, parts, i }));
      for (const part of model.parts) {
        const mat = part.material as THREE.Material;
        const tint = new Float32Array(list.length * 4);
        list.forEach((it, i) => tint.set(it.tint, i * 4));
        const im = new THREE.InstancedMesh(withTint(part.geometry, tint), mat, list.length);
        list.forEach((it, i) => im.setMatrixAt(i, this.depleted.has(it) ? ZERO : tmp.multiplyMatrices(it.m, part.matrix)));
        pathMeshes.push(im);
        if (FOLIAGE.test(mat.name) || /tropical\//.test(path)) addWind(mat, windAmp(path));
        im.castShadow = shadow;
        im.receiveShadow = true;
        im.computeBoundingSphere();
        this.group.add(im);
        out.push(im);
      }
    }
    return out;
  }

  private dropMeshes(list: THREE.InstancedMesh[] | null) {
    for (const im of list ?? []) {
      im.removeFromParent();
      // the geometry shares the model's vertex buffers (other meshes still use them): detach those first, so
      // disposing frees only our per-instance tint and the vertex-array state
      const g = im.geometry;
      for (const k of Object.keys(g.attributes)) if (k !== "aTint") g.deleteAttribute(k);
      g.setIndex(null);
      g.dispose();
      im.dispose();
    }
  }

  private buildSuper(sx: number, sz: number) {
    const items: { path: string; m: THREE.Matrix4; tint: number[] }[] = [];
    const n = SUPER / CELL;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) for (const it of this.cells.get(this.cellKey(sx * n + i, sz * n + j))!.items) if (it.far) items.push({ path: it.path, m: it.m, tint: it.tint });
    const mesh = this.atlas.mesh(items);
    if (mesh) {
      mesh.visible = true;
      this.group.add(mesh);
    }
    this.supers.set(`${sx},${sz}`, { mesh, x: (sx + 0.5) * SUPER, z: (sz + 0.5) * SUPER });
  }

  // ------------------------------------------------------------------ streaming
  private busy = false;

  update(p: THREE.Vector3) {
    if (!this.ready || this.busy) return;
    this.focus.copy(p);
    this.atlas.exclude.set(p.x, p.z, NEAR, CELL);
    const t0 = performance.now();
    const n = SUPER / CELL;
    // 1. super-cells (impostors) within FAR: generate their cells nearest-first, a few ms per frame
    const want: [number, number, number][] = [];
    const s0x = Math.floor((p.x - FAR) / SUPER), s1x = Math.floor((p.x + FAR) / SUPER);
    const s0z = Math.floor((p.z - FAR) / SUPER), s1z = Math.floor((p.z + FAR) / SUPER);
    for (let sz = s0z; sz <= s1z; sz++)
      for (let sx = s0x; sx <= s1x; sx++) {
        const d = Math.hypot(Math.max(Math.abs((sx + 0.5) * SUPER - p.x) - SUPER / 2, 0), Math.max(Math.abs((sz + 0.5) * SUPER - p.z) - SUPER / 2, 0));
        if (d > FAR) continue;
        // skip super-cells that are entirely Lý Sơn's own map, or entirely sea
        if (!MainlandNature.inMainland((sx + 0.5) * SUPER, (sz + 0.5) * SUPER) && sx >= -1 && sx < 1 && sz >= -1 && sz < 1) continue;
        if (coastX(sz * SUPER) - (sx * SUPER) < -60 && coastX((sz + 1) * SUPER) - sx * SUPER < -60) continue;
        if (!this.supers.has(`${sx},${sz}`)) want.push([sx, sz, d]);
      }
    want.sort((a, b) => a[2] - b[2]);
    for (const [sx, sz] of want) {
      let complete = true;
      for (let j = 0; j < n && performance.now() - t0 < 3; j++)
        for (let i = 0; i < n && performance.now() - t0 < 3; i++) {
          const k = this.cellKey(sx * n + i, sz * n + j);
          if (!this.cells.has(k)) this.cells.set(k, this.genCell(sx * n + i, sz * n + j));
        }
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (!this.cells.has(this.cellKey(sx * n + i, sz * n + j))) complete = false;
      if (complete) this.buildSuper(sx, sz);
      if (performance.now() - t0 > 3) break;
    }
    for (const [k, s] of this.supers) {
      if (Math.hypot(s.x - p.x, s.z - p.z) > FAR + SUPER * 1.2) {
        if (s.mesh) {
          s.mesh.removeFromParent();
          s.mesh.geometry.dispose();
          s.mesh.dispose();
        }
        this.supers.delete(k);
      }
    }
    // 2. near cells: full meshes + colliders; understory closer still
    let built = 0;
    const pc = Math.floor(p.x / CELL), pz = Math.floor(p.z / CELL);
    const R2 = Math.ceil(NEAR / CELL) + 1;
    for (let cz = pz - R2; cz <= pz + R2; cz++)
      for (let cx = pc - R2; cx <= pc + R2; cx++) {
        const k = this.cellKey(cx, cz);
        const cxm = (cx + 0.5) * CELL, czm = (cz + 0.5) * CELL;
        if (!MainlandNature.inMainland(cxm, czm)) continue;
        const d = Math.hypot(cxm - p.x, czm - p.z);
        if (d >= NEAR) continue;
        let c = this.cells.get(k);
        if (!c) {
          if (built++ > 0) continue;
          this.cells.set(k, (c = this.genCell(cx, cz)));
        }
        if (!c.meshes && built++ === 0) this.loadMeshes(c, "meshes");
        if (d < DETAIL && !c.detailMeshes && built++ === 0) {
          if (!c.detail) this.genDetail(c);
          this.loadMeshes(c, "detailMeshes");
        }
      }
    for (const c of this.cells.values()) {
      const d = Math.hypot(c.x - p.x, c.z - p.z);
      if (c.meshes) {
        const on = d < NEAR;
        for (const m of c.meshes) {
          m.visible = on;
          m.castShadow = d < 95;
        }
        if (d > NEAR + 260) {
          this.dropMeshes(c.meshes);
          c.meshes = null;
        }
      }
      if (c.detailMeshes) {
        for (const m of c.detailMeshes) m.visible = d < DETAIL + 20;
        if (d > DETAIL + 200) {
          this.dropMeshes(c.detailMeshes);
          c.detailMeshes = null;
        }
      }
      // colliders for the trees right around you
      if (!c.body && d < 140 && c.cols.length) {
        c.body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
        for (const t of c.cols) this.physics.world.createCollider(R.ColliderDesc.cylinder(t.h / 2, t.r).setTranslation(t.x, t.y + t.h / 2, t.z), c.body);
      } else if (c.body && d > 220) {
        this.physics.world.removeRigidBody(c.body);
        c.body = null;
      }
    }
    // forget cells far behind you (their super-cell impostor has been dropped too)
    if (this.cells.size > 900)
      for (const [k, c] of this.cells)
        if (!c.meshes && !c.body && Math.hypot(c.x - p.x, c.z - p.z) > FAR + SUPER * 1.5) this.cells.delete(k);
  }

  private loadMeshes(c: Cell, which: "meshes" | "detailMeshes") {
    this.busy = true;
    c[which] = [];
    const items = which === "meshes" ? c.items : c.detail!;
    void this.meshesFor(items, which === "meshes").then((ms) => {
      c[which] = ms;
      this.busy = false;
    });
  }

  private depleted = new Set<Item>();
  /** Harvested: hide the thing (grown back: show it). */
  setDepleted(r: Resource, on: boolean) {
    const it = r.ref as Item | undefined;
    if (!it) return;
    if (on) this.depleted.add(it);
    else this.depleted.delete(it);
    const s = it.slot;
    if (!s) return;
    const tmp = new THREE.Matrix4();
    s.meshes.forEach((im, k) => {
      im.setMatrixAt(s.i, on ? ZERO : tmp.multiplyMatrices(it.m, s.parts[k]));
      im.instanceMatrix.needsUpdate = true;
    });
  }
  modelOf(r: Resource): { path: string; m: THREE.Matrix4 } | null {
    const it = r.ref as Item | undefined;
    return it ? { path: it.path, m: it.m } : null;
  }

  /** Closest gatherable on the mainland (same rules as Nature.nearestResource). */
  nearestResource(p: THREE.Vector3, maxD: number, dir?: THREE.Vector3, skip?: (r: Resource) => boolean): Resource | null {
    let best: Resource | null = null, bs = Infinity;
    const c0x = Math.floor((p.x - maxD - 2) / CELL), c1x = Math.floor((p.x + maxD + 2) / CELL);
    const c0z = Math.floor((p.z - maxD - 2) / CELL), c1z = Math.floor((p.z + maxD + 2) / CELL);
    for (let cz = c0z; cz <= c1z; cz++)
      for (let cx = c0x; cx <= c1x; cx++)
        for (const r of this.cells.get(this.cellKey(cx, cz))?.res ?? []) {
          const dx = r.x - p.x, dz = r.z - p.z;
          const d = Math.hypot(dx, dz);
          const reach = r.kind === "rock" || r.kind === "ironrock" ? 1.4 : r.kind === "bamboo" ? 1.2 : r.kind === "tree" || r.kind === "palm" ? 0.5 : 0;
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

  /** (for the lake/river check in quests etc.) */
  static waterNear(x: number, z: number) {
    return riverAt(x, z).d < 60 || lakeAt(x, z).n < 1.2;
  }
}
