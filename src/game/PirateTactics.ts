// Helpers for how pirates fight (see Wildlife): a readable, telegraphed sword swing, the ring of attackers that
// surrounds a player and takes turns, the landing party's wedge formation, and the rim light that marks a pirate out
// from the villagers.
import * as THREE from "three";

/** The swing's timeline (s): a slow, readable wind-up (per crew), a fast blow, then a recovery you can punish. */
export const STRIKE_SECS = 0.14;
export const RECOVER_SECS = 0.62;
/** At most this many of a group swing at one player at once; the rest circle, waiting their turn. */
export const MAX_ATTACKERS = 2;

/**
 * Time into the Universal Animation Library "chop" clip (1.53 s: arm raised by 0.3 s, blade down at ~0.47 s) for
 * attack phase `atk` (1 wind-up, 2 strike + recovery) `t` seconds in, with wind-up length `windup`. The raise is
 * stretched over most of the wind-up and then held, so the blow is plain to see coming.
 */
export function swordClipTime(atk: number, t: number, windup: number): number {
  if (atk === 1) {
    const f = Math.min(1, t / (windup * 0.7));
    return 0.3 * (1 - (1 - f) * (1 - f));
  }
  if (t < STRIKE_SECS) return 0.3 + 0.18 * (t / STRIKE_SECS);
  return 0.48 + 0.77 * Math.min(1, (t - STRIKE_SECS) / RECOVER_SECS);
}

/**
 * Spread a group of fighters evenly round the point (cx, cz), keeping their order round it so nobody has to cross
 * over: sets each one's `ring` angle (atan2(dx, dz) convention, as yaw). Allocation-free apart from the sort.
 */
export function assignRing<T extends { pos: THREE.Vector3; ring: number; ringTmp: number }>(group: T[], cx: number, cz: number) {
  const n = group.length;
  if (!n) return;
  for (const f of group) f.ringTmp = Math.atan2(f.pos.x - cx, f.pos.z - cz);
  group.sort((a, b) => a.ringTmp - b.ringTmp);
  const sp = (Math.PI * 2) / n;
  // the rotation of the even spread that moves everyone least: the circular mean of their offsets from it
  let sx = 0, sz = 0;
  for (let i = 0; i < n; i++) {
    const o = group[i].ringTmp - i * sp;
    sx += Math.sin(o);
    sz += Math.cos(o);
  }
  const off = Math.atan2(sx, sz);
  for (let i = 0; i < n; i++) group[i].ring = off + i * sp;
}

/** The landing party's wedge behind its leader (right, back) in metres, by place in the party. */
export const WEDGE: [number, number][] = [
  [0, 0],
  [-1.8, -1.8],
  [1.8, -1.8],
  [-3.4, -3.6],
  [3.4, -3.6],
  [0, -4.2],
];

/** Per-pirate shader uniforms: a rim light round the silhouette, and a flat flash (hit, wind-up). */
export interface Glow {
  rim: { value: THREE.Color };
  flash: { value: THREE.Color };
}

/**
 * Give this pirate its own materials with a Fresnel rim light (and a flash term) in the emissive, so pirates read
 * as pirates at a glance, glow a little more at night, and can flash when struck. Every material shares one
 * compiled program; the uniforms are per pirate.
 */
export function addGlow(root: THREE.Object3D): Glow {
  const g: Glow = { rim: { value: new THREE.Color(0, 0, 0) }, flash: { value: new THREE.Color(0, 0, 0) } };
  const done = new Map<THREE.Material, THREE.Material>();
  const conv = (m: THREE.Material): THREE.Material => {
    let c = done.get(m);
    if (c) return c;
    c = m.clone();
    c.onBeforeCompile = (sh) => {
      sh.uniforms.uRim = g.rim;
      sh.uniforms.uFlash = g.flash;
      sh.fragmentShader =
        "uniform vec3 uRim;\nuniform vec3 uFlash;\n" +
        sh.fragmentShader.replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          {
            float fr = 1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
            totalEmissiveRadiance += uRim * (fr * fr * fr) + uFlash;
          }`,
        );
    };
    c.customProgramCacheKey = () => "pirate-glow";
    done.set(m, c);
    return c;
  };
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || mesh.userData.outline) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(conv) : conv(mesh.material);
  });
  return g;
}

/** Keep `p` out of house footprints (slide along the walls), as the villagers do. */
export function pushOutOfHouses(houses: readonly { x: number; z: number; hw: number; hd: number; yaw: number }[], p: THREE.Vector3, pad = 0.4) {
  for (const h of houses) {
    const dx = p.x - h.x, dz = p.z - h.z;
    if (dx * dx + dz * dz > 144) continue;
    const c = Math.cos(h.yaw), s = Math.sin(h.yaw);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    const ex = h.hw + pad, ez = h.hd + pad;
    if (Math.abs(lx) >= ex || Math.abs(lz) >= ez) continue;
    let ox = lx, oz = lz;
    if (ex - Math.abs(lx) < ez - Math.abs(lz)) ox = Math.sign(lx || 1) * ex;
    else oz = Math.sign(lz || 1) * ez;
    p.x = h.x + ox * c + oz * s;
    p.z = h.z - ox * s + oz * c;
  }
}
