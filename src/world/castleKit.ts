// Tools for building castles out of Quaternius kit pieces cheaply:
// - KitBatch: thousands of placements of a few dozen kit pieces, drawn as one InstancedMesh per piece part.
// - Palettes: per-castle recolouring of the kit's shared materials (gold tiles and red lacquer for a village
//   castle, crimson tiles on black stone for a warlord's), done in the shader so the kit's textures keep their detail.
// - tiledRoof: the upswept Vietnamese hip roof (the kit has no Asian roofs), skinned with the kit's own round-tile
//   material so it matches everything else.
// - Colliders: boxes and stair ramps in the castle's local frame.
import * as THREE from "three";
import type { Assets } from "../assets/Assets";
import { withTint } from "./Nature";

// ------------------------------------------------------------------ palettes

/** material name → [tint colour, how much (0..1), brightness gain] */
export type Palette = Record<string, [number, number, number]>;

export const PALETTES = {
  /** Huế imperial: golden glazed tiles, red lacquer, cream-yellow plaster, warm brick */
  imperial: {
    MI_RoundTiles: [0xf4c24a, 1, 2.25],
    MI_WoodTrim: [0xb8231a, 0.85, 2.3],
    MI_Plaster: [0xf3d58a, 0.6, 1.25],
    MI_UnevenBrick: [0xcdbb98, 0.45, 1.35],
    MI_Brick: [0xd9b27c, 0.35, 1.2],
    MI_Banner: [0xf2c230, 0.9, 3.4],
    MI_Trim_Cloth: [0xf2c230, 0.8, 3],
  } as Palette,
  /** the side halls and towers of a village castle: green glazed tiles */
  jade: {
    MI_RoundTiles: [0x3f9a63, 1, 2.1],
    MI_WoodTrim: [0xb8231a, 0.85, 2.3],
    MI_Plaster: [0xf3d58a, 0.6, 1.25],
    MI_UnevenBrick: [0xcdbb98, 0.45, 1.35],
  } as Palette,
  /** a warlord's seized citadel: blood-red tiles, black lacquer, soot-dark basalt */
  warlord: {
    MI_RoundTiles: [0x8e1712, 1, 1.9],
    MI_WoodTrim: [0x2b2020, 0.9, 1.4],
    MI_Plaster: [0x5d5752, 0.8, 1.1],
    MI_UnevenBrick: [0x4c4a55, 0.85, 1.25],
    MI_Brick: [0x4a4448, 0.75, 1.2],
    MI_RockTrim: [0x45434a, 0.6, 1.2],
    MI_Banner: [0x8a0f0c, 0.95, 1.8],
    MI_Trim_Cloth: [0x8a0f0c, 0.9, 1.8],
    Stone: [0x3e3c44, 0.85, 1.2],
    Stone_Light: [0x55525c, 0.85, 1.2],
  } as Palette,
  /** the warlord's towers and side halls: black tiles */
  ash: {
    MI_RoundTiles: [0x2d2a33, 1, 1.7],
    MI_WoodTrim: [0x2b2020, 0.9, 1.4],
    MI_Plaster: [0x5d5752, 0.8, 1.1],
    MI_UnevenBrick: [0x4c4a55, 0.85, 1.25],
  } as Palette,
  /** a burnt village: everything sooty */
  ruin: {
    MI_Plaster: [0x6e665e, 0.7, 1.1],
    MI_WoodTrim: [0x2e2520, 0.8, 1.2],
    MI_UnevenBrick: [0x5a5650, 0.6, 1.1],
    MI_RoundTiles: [0x4a2a22, 0.8, 1.3],
  } as Palette,
  /** village houses: the kit as authored */
  town: {} as Palette,
};
export type PaletteId = keyof typeof PALETTES;

const tinted = new Map<string, THREE.Material>();
/** A recoloured copy of a kit material (cached per palette). */
export function tint(mat: THREE.Material, pal: PaletteId): THREE.Material {
  const rule = PALETTES[pal][mat.name];
  if (!rule) return mat;
  const key = `${pal}:${mat.uuid}`;
  let m = tinted.get(key);
  if (m) return m;
  m = mat.clone();
  const [col, amt, gain] = rule;
  const c = new THREE.Color(col);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTint = { value: c };
    sh.uniforms.uTintAmt = { value: amt };
    sh.uniforms.uTintGain = { value: gain };
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uTint; uniform float uTintAmt; uniform float uTintGain;")
      .replace(
        "#include <color_fragment>",
        "#include <color_fragment>\n{ float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)); diffuseColor.rgb = mix(diffuseColor.rgb, clamp(lum * uTintGain, 0.0, 1.6) * uTint, uTintAmt); }",
      );
  };
  m.customProgramCacheKey = () => `tint:${col}:${amt}:${gain}`;
  tinted.set(key, m);
  return m;
}

// ------------------------------------------------------------------ instanced kit placements

const up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();

export class KitBatch {
  private byPath = new Map<string, { pal: PaletteId; ms: THREE.Matrix4[] }[]>();
  count = 0;

  /** Place `path` at (x, y, z) turned `yaw`, scaled (uniform, or per axis), in palette `pal`. */
  add(path: string, x: number, y: number, z: number, yaw = 0, pal: PaletteId = "town", sx = 1, sy = sx, sz = sx) {
    const m = new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromAxisAngle(up, yaw), _s.set(sx, sy, sz));
    this.addMatrix(path, m, pal);
  }
  addMatrix(path: string, m: THREE.Matrix4, pal: PaletteId = "town") {
    let list = this.byPath.get(path);
    if (!list) this.byPath.set(path, (list = []));
    let e = list.find((q) => q.pal === pal);
    if (!e) list.push((e = { pal, ms: [] }));
    e.ms.push(m);
    this.count++;
  }

  /** One InstancedMesh per (piece part, palette). */
  async build(assets: Assets, name: string): Promise<THREE.Group> {
    const out = new THREE.Group();
    out.name = name;
    const paths = [...this.byPath.keys()];
    const models = await Promise.all(paths.map((p) => assets.model(p).catch(() => null)));
    const tmp = new THREE.Matrix4();
    paths.forEach((path, i) => {
      const model = models[i];
      if (!model) return;
      for (const { pal, ms } of this.byPath.get(path)!) {
        for (const part of model.parts) {
          const mat = Array.isArray(part.material) ? part.material.map((m) => tint(m, pal)) : tint(part.material, pal);
          // foliage materials are shared with Nature.ts, whose wind shader reads a per-instance aTint (zeros = as is)
          const im = new THREE.InstancedMesh(withTint(part.geometry, new Float32Array(ms.length * 4)), mat, ms.length);
          ms.forEach((m, k) => im.setMatrixAt(k, tmp.multiplyMatrices(m, part.matrix)));
          im.instanceMatrix.needsUpdate = true;
          im.computeBoundingSphere();
          im.castShadow = true;
          im.receiveShadow = true;
          out.add(im);
        }
      }
    });
    this.byPath.clear();
    return out;
  }
}

// ------------------------------------------------------------------ the Vietnamese roof

/**
 * Hip roof with upswept eaves and corners (ridge along x), footprint w × d including the overhang, rise h, the
 * eaves and corners curling up by `lift`. UVs in metres so the kit's round-tile texture lies at its natural size,
 * tile rows running down the slope.
 */
export function tiledRoof(w: number, d: number, h: number, lift: number, mat: THREE.Material, segs = 16) {
  const nx = segs, nz = Math.max(6, Math.round((segs * d) / w));
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const hw = w / 2, hd = d / 2;
  for (let j = 0; j <= nz; j++)
    for (let i = 0; i <= nx; i++) {
      const x = -hw + (i / nx) * w, z = -hd + (j / nz) * d;
      const edge = Math.min(hd - Math.abs(z), hw - Math.abs(x));
      const e = Math.min(1, edge / hd);
      let y = h * Math.pow(e, 0.85);
      const near = 1 - Math.min(1, edge / (hd * 0.35));
      y += lift * near * near;
      const cx = Math.abs(x) / hw, cz = Math.abs(z) / hd;
      y += lift * 1.6 * Math.pow(Math.min(cx, cz), 6);
      pos.push(x, y, z);
      // on the long slopes rows run along x; on the hip ends they run along z
      const hipEnd = hw - Math.abs(x) < hd - Math.abs(z);
      uv.push(hipEnd ? z / 2.2 : x / 2.2, hipEnd ? x / 2.2 : z / 2.2);
    }
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, e = c + 1;
      idx.push(a, c, b, b, c, e);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** Height of a tiledRoof(w, d, h, lift) surface above its origin at local (x, z) (the same formula as the mesh). */
export function roofRise(w: number, d: number, h: number, lift: number, x: number, z: number) {
  const hw = w / 2, hd = d / 2;
  const edge = Math.max(0, Math.min(hd - Math.abs(z), hw - Math.abs(x)));
  let y = h * Math.pow(Math.min(1, edge / hd), 0.85);
  const near = 1 - Math.min(1, edge / (hd * 0.35));
  y += lift * near * near;
  y += lift * 1.6 * Math.pow(Math.min(Math.abs(x) / hw, Math.abs(z) / hd), 6);
  return y;
}

/**
 * How far a roof's surface rises above its origin along the line of the walls under it (a centred wx × wz
 * half-extent rectangle): the lowest point all round. Set a roof this much lower than the wall top and it sits on
 * the walls with no gap (and with equal overhangs all round, it meets them along their whole length).
 */
export function roofSeat(w: number, d: number, h: number, lift: number, wx: number, wz: number) {
  let lo = Infinity;
  for (let i = 0; i <= 24; i++) {
    const t = -1 + (i / 24) * 2;
    lo = Math.min(lo, roofRise(w, d, h, lift, t * wx, wz), roofRise(w, d, h, lift, wx, t * wz));
  }
  return lo;
}

/** The kit's round-tile and wood-trim materials (from a roof piece), for procedural roofs and beams. */
export async function kitMaterials(assets: Assets) {
  const roofModel = await assets.model("medieval/Roof_RoundTiles_4x4");
  const mats = roofModel.parts.flatMap((p) => (Array.isArray(p.material) ? p.material : [p.material]));
  const tiles = mats.find((m) => m.name === "MI_RoundTiles") ?? mats[0];
  const wood = mats.find((m) => m.name === "MI_WoodTrim") ?? mats[0];
  return { tiles, wood };
}

// ------------------------------------------------------------------ colliders

export interface ColBox {
  c: THREE.Vector3;
  h: THREE.Vector3;
  q: THREE.Quaternion;
}

export class Colliders {
  list: ColBox[] = [];
  /** axis-aligned (in the castle frame, optionally turned by yaw) box from its min corner y */
  box(cx: number, y0: number, cz: number, hx: number, hy: number, hz: number, yaw = 0) {
    this.list.push({ c: new THREE.Vector3(cx, y0 + hy, cz), h: new THREE.Vector3(hx, hy, hz), q: new THREE.Quaternion().setFromAxisAngle(up, yaw) });
  }
  /** box spanning x0..x1, y0..y1, z0..z1 */
  span(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
    this.box((x0 + x1) / 2, y0, (z0 + z1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, Math.abs(z1 - z0) / 2);
  }
  /** a stair ramp from (x0, y0, z0) up to (x1, y1, z1), `w` wide: a thin slab whose top runs along the step noses */
  ramp(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, w: number) {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const run = Math.hypot(dx, dz), len = Math.hypot(run, dy);
    const yaw = Math.atan2(dx, dz), pitch = -Math.atan2(dy, run);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ"));
    const n = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const c = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2).addScaledVector(n, -0.15);
    this.list.push({ c, h: new THREE.Vector3(w / 2, 0.15, len / 2 + 0.3), q });
  }
}
