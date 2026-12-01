import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Assets } from "../assets/Assets";

/**
 * Collects static model placements and merges them into one mesh per material, so a whole
 * village of modular MegaKit pieces renders in a handful of draw calls.
 */
export class StaticBatch {
  private items: { geo: THREE.BufferGeometry; mat: THREE.Material; m: THREE.Matrix4 }[] = [];
  constructor(private assets: Assets) {}

  async add(path: string, pos: THREE.Vector3, yaw = 0, scale = 1, parent?: THREE.Matrix4) {
    const model = await this.assets.model(path);
    const m = new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(scale, scale, scale));
    if (parent) m.premultiply(parent);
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
    return model.bounds;
  }

  build(name = "static"): THREE.Group {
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
      for (let j = 0; j < spec.d; j++) await add(f === 0 ? "Floor_WoodLight" : "Floor_WoodDark", -W / 2 + T / 2 + i * T, y, -D / 2 + T / 2 + j * T, 0);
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
        if (piece.includes("Door")) {
          // door leaf hinges at its origin: wall-local (-0.55, 0, -0.10)
          const o = new THREE.Vector3(-0.55, 0, -0.1).applyAxisAngle(new THREE.Vector3(0, 1, 0), s.out);
          await add(piece.includes("Round") ? "Door_1_Round" : "Door_1_Flat", x + o.x, y, z + o.z, s.out + conv.wallYaw);
        }
      }
    }
    // corner posts: rotY 0 at (+X,-Z), +90 at (-X,-Z), 180 at (-X,+Z), -90 at (+X,+Z)
    const corners: [number, number, number][] = [[W / 2, -D / 2, 0], [-W / 2, -D / 2, Math.PI / 2], [-W / 2, D / 2, Math.PI], [W / 2, D / 2, -Math.PI / 2]];
    for (const [cx, cz, ry] of corners) await add("Corner_Exterior_Wood", cx, y, cz, ry);
  }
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
