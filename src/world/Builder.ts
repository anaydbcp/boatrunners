import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Assets } from "../assets/Assets";

/**
 * Collects static model placements and merges them into one mesh per material, so a whole
 * village of modular MegaKit pieces renders in a handful of draw calls.
 */
export class StaticBatch {
  private items: { geo: THREE.BufferGeometry; mat: THREE.Material; m: THREE.Matrix4 }[] = [];
  private pending: { path: string; m: THREE.Matrix4 }[] = [];
  constructor(private assets: Assets) {}

  /**
   * Queue a placement. Models are fetched in parallel (the load starts here, nothing waits on it) and resolved in
   * build(), so building a village no longer does one network round-trip per new piece in sequence.
   */
  add(path: string, pos: THREE.Vector3, yaw = 0, scale = 1, parent?: THREE.Matrix4): void {
    const m = new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(scale, scale, scale));
    if (parent) m.premultiply(parent);
    this.pending.push({ path, m });
    void this.assets.model(path).catch(() => {});
  }

  /** Queue a placement with a non-uniform scale. */
  addScaled(path: string, pos: THREE.Vector3, yaw: number, scale: THREE.Vector3, parent?: THREE.Matrix4): void {
    const m = new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), scale);
    if (parent) m.premultiply(parent);
    this.pending.push({ path, m });
    void this.assets.model(path).catch(() => {});
  }

  private async resolve() {
    const paths = [...new Set(this.pending.map((p) => p.path))];
    const models = new Map(await Promise.all(paths.map(async (p) => [p, await this.assets.model(p)] as const)));
    for (const { path, m } of this.pending) this.place(models.get(path)!, m);
    this.pending = [];
  }

  private place(model: Awaited<ReturnType<Assets["model"]>>, m: THREE.Matrix4) {
    for (const p of model.parts) {
      const mats = Array.isArray(p.material) ? p.material : [p.material];
      if (mats.length === 1) this.items.push({ geo: p.geometry, mat: mats[0], m: m.clone().multiply(p.matrix) });
      else {
        // multi-material geometry: split by groups
        for (const g of p.geometry.groups) {
          const sub = p.geometry.clone();
          sub.clearGroups();
          const idx = sub.index!;
          sub.setIndex(Array.from(idx.array.slice(g.start, g.start + g.count)));
          this.items.push({ geo: sub, mat: mats[g.materialIndex ?? 0], m: m.clone().multiply(p.matrix) });
        }
      }
    }
  }

  async build(name = "static"): Promise<THREE.Group> {
    await this.resolve();
    const out = new THREE.Group();
    out.name = name;
    const groups = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[] }>();
    for (const it of this.items) {
      const g = normalise(it.geo.index ? it.geo.toNonIndexed() : it.geo.clone(), it.mat);
      g.applyMatrix4(it.m);
      const key = `${it.mat.uuid}|${Object.keys(g.attributes).sort().join(",")}`;
      let grp = groups.get(key);
      if (!grp) groups.set(key, (grp = { mat: it.mat, geos: [] }));
      grp.geos.push(g);
    }
    for (const { mat, geos } of groups.values()) {
      for (let i = 0; i < geos.length; i += 400) {
        const merged = mergeGeometries(geos.slice(i, i + 400), false);
        if (!merged) continue;
        merged.computeBoundingSphere();
        const mesh = new THREE.Mesh(merged, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        out.add(mesh);
      }
    }
    this.items = [];
    return out;
  }
}

/** Make attribute sets uniform per material: float RGBA colour when the material uses vertex colours,
 *  uv1 when any texture samples channel 1, and nothing else beyond position/normal/uv. */
function normalise(g: THREE.BufferGeometry, mat: THREE.Material): THREE.BufferGeometry {
  const m = mat as THREE.MeshStandardMaterial;
  const n = g.attributes.position.count;
  const usesUv1 = [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap, m.emissiveMap, m.alphaMap].some((t) => t && t.channel === 1);
  for (const key of Object.keys(g.attributes)) if (!["position", "normal", "uv", "uv1", "color"].includes(key)) g.deleteAttribute(key);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (usesUv1) {
    if (!g.attributes.uv1) g.setAttribute("uv1", g.attributes.uv.clone());
  } else if (g.attributes.uv1) g.deleteAttribute("uv1");
  if (m.vertexColors) {
    const src = g.attributes.color as THREE.BufferAttribute | undefined;
    const rgba = new Float32Array(n * 4).fill(1);
    if (src) for (let i = 0; i < n; i++) {
      rgba[i * 4] = src.getX(i);
      rgba[i * 4 + 1] = src.getY(i);
      rgba[i * 4 + 2] = src.getZ(i);
      rgba[i * 4 + 3] = src.itemSize === 4 ? src.getW(i) : 1;
    }
    g.setAttribute("color", new THREE.BufferAttribute(rgba, 4));
  } else if (g.attributes.color) g.deleteAttribute("color");
  for (const k of Object.keys(g.attributes)) {
    const a = g.attributes[k] as THREE.BufferAttribute;
    if (!(a.array instanceof Float32Array)) {
      const f = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) f[i * a.itemSize + c] = a.getComponent(i, c);
      g.setAttribute(k, new THREE.BufferAttribute(f, a.itemSize));
    }
  }
  g.morphAttributes = {};
  return g;
}

export type WallKind = "Plaster" | "UnevenBrick";

export interface HouseSpec {
  w: number; // tiles along local x (2 m each)
  d: number; // tiles along local z
  floors: 1 | 2;
  wall: WallKind;
  upper?: WallKind;
  chimney?: boolean;
  seed: number;
  /** walk-in: the front door stands open (swung inward) so you can go inside */
  open?: boolean;
  /** ground-floor boards this far up (a walk-in house on a gentle slope floors over the high side) */
  floorY?: number;
}

/** Where a house's front door is (local x of the door's wall tile; the door is on the +z wall). */
export function houseDoorX(w: number) {
  return -w + 1 + Math.floor(w / 2) * 2;
}

/**
 * Colliders for a walk-in house in its local frame (door on +z, floor at y = 0): a floor, four wall slabs with a gap
 * at the front door, the upper floor as a ceiling and a cap under the roof. Boxes as [cx, cy, cz, hx, hy, hz].
 */
export function houseShell(spec: { w: number; d: number; floors: number; floorY?: number }): [number, number, number, number, number, number][] {
  const W = spec.w * 2, D = spec.d * 2, top = spec.floors * 3;
  const t = 0.15, c = 0.055; // walls: exterior face on the footprint edge, interior plaster 0.2 m in
  const hy = top / 2;
  const door = houseDoorX(spec.w), gap = 0.62, lintel = 2.45;
  const out: [number, number, number, number, number, number][] = [
    [0, (spec.floorY ?? 0) - 0.15, 0, W / 2, 0.15, D / 2], // floor
    [0, hy, -D / 2 + c, W / 2, hy, t], // back
    [W / 2 - c, hy, 0, t, hy, D / 2], // right
    [-W / 2 + c, hy, 0, t, hy, D / 2], // left
    [(door - gap - W / 2) / 2, hy, D / 2 - c, (door - gap + W / 2) / 2, hy, t], // front, left of the door
    [(door + gap + W / 2) / 2, hy, D / 2 - c, (W / 2 - door - gap) / 2, hy, t], // front, right of the door
    [door, (lintel + top) / 2, D / 2 - c, gap, (top - lintel) / 2, t], // over the door
    [0, top + 0.1, 0, W / 2, 0.1, D / 2], // under the roof
  ];
  if (spec.floors > 1) out.push([0, 3.05, 0, W / 2, 0.05, D / 2]); // the upper floor (no stairs up yet)
  return out.filter((b) => b[3] > 0.01);
}

/** A box in some local frame: centre, half extents, rotation. */
export interface LocalBox {
  c: THREE.Vector3;
  h: THREE.Vector3;
  q: THREE.Quaternion;
}

/** A sloping slab from (x0, y0, z0) up to (x1, y1, z1), `w` wide, its top along the line (for stairs). */
export function rampBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, w: number): LocalBox {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const run = Math.hypot(dx, dz), len = Math.hypot(run, dy);
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.atan2(dy, run), Math.atan2(dx, dz), 0, "YXZ"));
  const n = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const c = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2).addScaledVector(n, -0.15);
  return { c, h: new THREE.Vector3(w / 2, 0.15, len / 2 + 0.2), q };
}

/**
 * What a walk-in house on sloping ground stands on (local frame as composeHouse: walls from y = 0, door on +z):
 * a stone plinth round the footprint from the ground up to y = 0 where the plot falls away, and, when the ground in
 * front of the door is more than a step below the threshold (`thr`, the floor height), a short flight of stone steps
 * up to it. `below(lx, lz)`: how far the ground at a local point lies below y = 0. Returns the pieces to draw
 * (Medieval kit paths, local position, yaw, scale) and colliders: a block under the floor and a ramp up the steps.
 */
export function raisedFooting(spec: { w: number; d: number }, thr: number, below: (lx: number, lz: number) => number) {
  const W = spec.w * 2, D = spec.d * 2;
  const pieces: { path: string; pos: THREE.Vector3; yaw: number; scale: THREE.Vector3 }[] = [];
  const boxes: LocalBox[] = [];
  let drop = 0;
  for (const [x, z] of [[-W / 2, -D / 2], [W / 2, -D / 2], [-W / 2, D / 2], [W / 2, D / 2], [0, D / 2], [0, -D / 2], [-W / 2, 0], [W / 2, 0]]) drop = Math.max(drop, below(x * 0.98, z * 0.98));
  if (drop > 0.06) {
    const sides: { out: number; n: number; at: (k: number) => [number, number] }[] = [
      { out: 0, n: spec.w, at: (k) => [-W / 2 + 1 + k * 2, D / 2] },
      { out: Math.PI, n: spec.w, at: (k) => [W / 2 - 1 - k * 2, -D / 2] },
      { out: Math.PI / 2, n: spec.d, at: (k) => [W / 2, D / 2 - 1 - k * 2] },
      { out: -Math.PI / 2, n: spec.d, at: (k) => [-W / 2, -D / 2 + 1 + k * 2] },
    ];
    for (const sd of sides)
      for (let k = 0; k < sd.n; k++) {
        const [x, z] = sd.at(k);
        // each stretch of plinth only as deep as the ground below it (plus a little, buried)
        const dd = Math.max(below(x, z), below(x + Math.cos(sd.out) * 0.95, z - Math.sin(sd.out) * 0.95), below(x - Math.cos(sd.out) * 0.95, z + Math.sin(sd.out) * 0.95));
        if (dd <= 0.03) continue;
        pieces.push({ path: "medieval/Wall_UnevenBrick_Straight", pos: new THREE.Vector3(x, -dd - 0.12, z), yaw: sd.out, scale: new THREE.Vector3(1, (dd + 0.12) / 3.12, 1) });
      }
    if (drop > 0.3) boxes.push({ c: new THREE.Vector3(0, -drop / 2 - 0.2, 0), h: new THREE.Vector3(W / 2, drop / 2, D / 2), q: new THREE.Quaternion() });
  }
  // steps up to the door
  const door = houseDoorX(spec.w);
  let n = 1, rise = thr + below(door, D / 2 + 2);
  if (rise > 1.05) {
    n = 2;
    rise = Math.max(rise, thr + below(door, D / 2 + 4));
  }
  if (rise > 0.32) {
    const r = rise / n;
    for (let k = 0; k < n; k++) {
      const z = D / 2 + 2 * n - 1 - 2 * k, y = thr - rise + k * r;
      pieces.push({ path: "medieval/Stairs_Exterior_Straight", pos: new THREE.Vector3(door, y, z), yaw: 0, scale: new THREE.Vector3(0.55, r, 1) });
      for (let j = 0; j < k; j++) pieces.push({ path: "medieval/Stairs_Exterior_Platform", pos: new THREE.Vector3(door, thr - rise + j * r, z), yaw: 0, scale: new THREE.Vector3(0.55, r, 1) });
      // and solid ground under the bottom step's foot, sunk in
      if (k === 0) pieces.push({ path: "medieval/Stairs_Exterior_Platform", pos: new THREE.Vector3(door, thr - rise - r, z), yaw: 0, scale: new THREE.Vector3(0.55, r, 1) });
    }
    boxes.push(rampBox(door, thr - rise, D / 2 + 2 * n, door, thr, D / 2 - 0.15, 1.2));
  }
  return { pieces, boxes, drop };
}

const ROOFS = new Set(["4x4", "4x6", "4x8", "6x4", "6x6", "6x8", "6x10", "6x12", "6x14", "8x8", "8x10", "8x12", "8x14"]);

/**
 * Compose a medieval house from Medieval Village MegaKit pieces into `batch`.
 * Local frame: footprint centred on origin, front (door) faces +z, ground floor at y = 0.
 * Returns half-extents for a collider.
 */
export async function composeHouse(batch: StaticBatch, spec: HouseSpec, world: THREE.Matrix4, conv: WallConvention) {
  const T = 2, H = 3;
  const W = spec.w * T, D = spec.d * T;
  const rnd = mulberry(spec.seed);
  const add = (p: string, x: number, y: number, z: number, yaw: number) => batch.add(`medieval/${p}`, new THREE.Vector3(x, y, z), yaw, 1, world);
  for (let f = 0; f < spec.floors; f++) {
    const y = f * H;
    const kind = f === 0 ? spec.wall : spec.upper ?? spec.wall;
    // floor
    for (let i = 0; i < spec.w; i++)
      for (let j = 0; j < spec.d; j++) await add(f === 0 ? "Floor_WoodLight" : "Floor_WoodDark", -W / 2 + T / 2 + i * T, f === 0 ? spec.floorY ?? 0 : y, -D / 2 + T / 2 + j * T, 0);
    // walls: [side outward yaw, tile count, position fn]
    const sides: { out: number; n: number; at: (k: number) => [number, number] }[] = [
      { out: 0, n: spec.w, at: (k) => [-W / 2 + T / 2 + k * T, D / 2] }, // front (+z)
      { out: Math.PI, n: spec.w, at: (k) => [W / 2 - T / 2 - k * T, -D / 2] }, // back (-z)
      { out: Math.PI / 2, n: spec.d, at: (k) => [W / 2, D / 2 - T / 2 - k * T] }, // right (+x)
      { out: -Math.PI / 2, n: spec.d, at: (k) => [-W / 2, -D / 2 + T / 2 + k * T] }, // left (-x)
    ];
    for (const s of sides) {
      for (let k = 0; k < s.n; k++) {
        const [x, z] = s.at(k);
        let piece = `Wall_${kind}_Straight`;
        const mid = Math.floor(s.n / 2);
        if (f === 0 && s.out === 0 && k === mid) piece = `Wall_${kind}_Door_Round`;
        else if (rnd() < 0.55) piece = kind === "Plaster" ? (rnd() < 0.5 ? "Wall_Plaster_Window_Wide_Round" : "Wall_Plaster_Window_Thin_Round") : rnd() < 0.5 ? "Wall_UnevenBrick_Window_Wide_Round" : "Wall_UnevenBrick_Window_Thin_Round";
        await add(piece, x, y, z, s.out + conv.wallYaw);
        if (piece.includes("Window")) {
          // glazed frame in the opening + shutters outside (mostly open), so windows aren't bare holes
          const size = piece.includes("Wide") ? "Wide" : "Thin";
          await add(`Window_${size}_Round1`, x, y, z, s.out + conv.wallYaw);
          const r = rnd();
          if (r < 0.7) await add(`WindowShutters_${size}_Round_${r < 0.6 ? "Open" : "Closed"}`, x, y, z, s.out + conv.wallYaw);
        } else if (!piece.includes("Door") && f === spec.floors - 1 && s.out !== 0 && rnd() < 0.3) {
          // ivy hanging from the eaves on side/back walls
          const ox = Math.sin(s.out) * 0.1, oz = Math.cos(s.out) * 0.1;
          await add(rnd() < 0.5 ? "Prop_Vine1" : "Prop_Vine2", x + ox, y + 2.75, z + oz, s.out + conv.wallYaw);
        }
        if (piece.includes("Door") && !spec.open) {
          // door leaf hinges at its origin: wall-local (-0.55, 0, -0.10)
          // (a walk-in house's door opens and shuts: world/Doors.ts draws it)
          const o = new THREE.Vector3(-0.55, 0, -0.1).applyAxisAngle(new THREE.Vector3(0, 1, 0), s.out);
          await add(piece.includes("Round") ? "Door_1_Round" : "Door_1_Flat", x + o.x, y, z + o.z, s.out + conv.wallYaw);
        }
      }
    }
    // corner posts: rotY 0 at (+X,-Z), +90 at (-X,-Z), 180 at (-X,+Z), -90 at (+X,+Z)
    const corners: [number, number, number][] = [[W / 2, -D / 2, 0], [-W / 2, -D / 2, Math.PI / 2], [-W / 2, D / 2, Math.PI], [W / 2, D / 2, -Math.PI / 2]];
    for (const [cx, cz, ry] of corners) await add("Corner_Exterior_Wood", cx, y, cz, ry);
  }
  // lantern on the front wall beside the door
  const doorX = -W / 2 + T / 2 + Math.floor(spec.w / 2) * T;
  await batch.add("props/Lantern_Wall", new THREE.Vector3(doorX - 1, 1.35, D / 2 + 0.09), 0, 1, world);
  // roof: ridge runs along z; gables at front/back
  const top = spec.floors * H;
  const key = `${W}x${D}`;
  const roofKey = ROOFS.has(key) ? key : ROOFS.has(`${W}x${D + 2}`) ? `${W}x${D + 2}` : "4x6";
  await add(`Roof_RoundTiles_${roofKey}`, 0, top, 0, conv.roofYaw);
  const gable = `Roof_Front_Brick${Math.min(8, W)}`;
  await add(gable, 0, top, D / 2, conv.gableYaw);
  await add(gable, 0, top, -D / 2, conv.gableYaw + Math.PI);
  if (spec.chimney) await add("Prop_Chimney", W / 2 - 1, top + 0.5, -D / 4, 0);
  return new THREE.Vector3(W / 2, top / 2 + 1, D / 2);
}

/** Orientation offsets for MegaKit pieces (verified visually; adjust here if a piece faces inward). */
export interface WallConvention {
  wallYaw: number; // extra yaw so the wall's exterior faces the side's outward direction
  roofYaw: number;
  gableYaw: number;
}
export const DEFAULT_CONV: WallConvention = { wallYaw: 0, roofYaw: 0, gableYaw: 0 };

function mulberry(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
