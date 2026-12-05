import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { RAPIER as R, type Physics } from "../engine/physics";
import { BIOME, buildIsland, DOMAIN, isleAt, PLACES, roadDist, sampleField, sampleHeight, type IslandData } from "./island";
import { MainlandTerrain } from "./MainlandTerrain";
import { makeNoise, smoothstep } from "./noise";
import type { Water } from "./Water";

const TILE = 128; // metres per tile
const LODS = [{ d: 140, step: 1 }, { d: 420, step: 2 }, { d: 1e9, step: 4 }];
const COLLIDER_DIST = 140;

// Quaternius-like stylised palette (matches the Stylized Nature MegaKit greens)
const COLORS: Record<number, THREE.Color> = {
  [BIOME.SEA]: new THREE.Color("#c9b27a"),
  [BIOME.SAND]: new THREE.Color("#d9bf86"),
  [BIOME.GRASS]: new THREE.Color("#6e9c34"),
  [BIOME.FOREST]: new THREE.Color("#52832b"),
  [BIOME.ROCK]: new THREE.Color("#857d6c"),
  [BIOME.PATH]: new THREE.Color("#b8925f"),
  [BIOME.FIELD]: new THREE.Color("#8e8a45"),
  [BIOME.CRATER]: new THREE.Color("#79a640"),
  [BIOME.BAMBOO]: new THREE.Color("#5d8f33"),
};

interface Tile {
  tx: number;
  tz: number;
  mesh: THREE.Mesh | null;
  step: number;
  body: RAPIER.RigidBody | null;
}

/** Single-island terrain: generated heightfield rendered as LOD tiles, trimesh colliders near the player. */
export class Terrain {
  readonly data: IslandData;
  readonly group = new THREE.Group();
  private tiles: Tile[] = [];
  private mat: THREE.MeshStandardMaterial;
  private colors: Float32Array;

  constructor(
    scene: THREE.Scene,
    private physics: Physics,
    water: Water,
  ) {
    const t0 = performance.now();
    this.data = buildIsland();
    console.info(`[terrain] island generated in ${Math.round(performance.now() - t0)} ms`);
    this.colors = this.bakeColors();
    this.mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
    this.mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vTerrWorld;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTerrWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      sh.fragmentShader = sh.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
varying vec3 vTerrWorld;
float tHash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float tNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(tHash(i),tHash(i+vec2(1,0)),f.x), mix(tHash(i+vec2(0,1)),tHash(i+vec2(1,1)),f.x), f.y); }`,
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
float tn = tNoise(vTerrWorld.xz * 0.35) * 0.55 + tNoise(vTerrWorld.xz * 1.7) * 0.3 + tNoise(vTerrWorld.xz * 0.05) * 0.4;
diffuseColor.rgb *= 0.8 + tn * 0.32;
// wet sand darkening near the waterline
diffuseColor.rgb *= mix(0.78, 1.0, smoothstep(-0.2, 0.6, vTerrWorld.y));`,
        );
    };
    const { min, size } = { min: this.data.min, size: (this.data.n - 1) * this.data.step };
    for (let tz = 0; tz < size / TILE; tz++)
      for (let tx = 0; tx < size / TILE; tx++) this.tiles.push({ tx, tz, mesh: null, step: 0, body: null });
    this.group.name = "terrain";
    scene.add(this.group);
    this.origin = min;
    // static water depth texture over the whole domain (2 m texels)
    const res = 512;
    const cell = size / res;
    const dep = new Float32Array(res * res);
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) dep[j * res + i] = this.heightAt(min + (i + 0.5) * cell, min + (j + 0.5) * cell);
    const tex = new THREE.DataTexture(dep, res, res, THREE.RedFormat, THREE.FloatType);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    water.setDepthWindow(tex, min, min, size);
    this.mainland = new MainlandTerrain(physics, this.mat, water);
    this.group.add(this.mainland.group);
  }
  private origin: number;
  readonly mainland: MainlandTerrain;
  private inIsland(x: number, z: number) {
    return x >= DOMAIN.min && z >= DOMAIN.min && x < DOMAIN.min + DOMAIN.size && z < DOMAIN.min + DOMAIN.size;
  }

  /** Baked ground colour (linear RGB) at the nearest heightfield sample. */
  colorAt(x: number, z: number, out = new THREE.Color()) {
    if (!this.inIsland(x, z)) return this.mainland.colorAt(x, z, out);
    const d = this.data;
    const i = Math.min(d.n - 1, Math.max(0, Math.round((x - d.min) / d.step)));
    const j = Math.min(d.n - 1, Math.max(0, Math.round((z - d.min) / d.step)));
    const k = (j * d.n + i) * 3;
    return out.setRGB(this.colors[k], this.colors[k + 1], this.colors[k + 2]);
  }

  heightAt(x: number, z: number) {
    if (!this.inIsland(x, z)) return this.mainland.heightAt(x, z);
    return sampleHeight(this.data, x, z);
  }
  biomeAt(x: number, z: number) {
    if (!this.inIsland(x, z)) return this.mainland.biomeAt(x, z);
    return sampleField(this.data, this.data.biome, x, z);
  }
  coastAt(x: number, z: number) {
    if (!this.inIsland(x, z)) return this.mainland.coastAt(x, z);
    return sampleField(this.data, this.data.coast, x, z);
  }
  slopeAt(x: number, z: number) {
    const e = 1;
    return Math.hypot(this.heightAt(x + e, z) - this.heightAt(x - e, z), this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
  }
  normalAt(x: number, z: number, out = new THREE.Vector3()) {
    const e = 1;
    return out.set(this.heightAt(x - e, z) - this.heightAt(x + e, z), 2 * e, this.heightAt(x, z - e) - this.heightAt(x, z + e)).normalize();
  }

  private bakeColors(): Float32Array {
    const d = this.data;
    const out = new Float32Array(d.n * d.n * 3);
    const c = new THREE.Color();
    const sand = COLORS[BIOME.SAND], grass = COLORS[BIOME.GRASS], rock = COLORS[BIOME.ROCK];
    const dirt = COLORS[BIOME.PATH], dirtWorn = new THREE.Color("#9c7d58");
    const dryGrass = new THREE.Color("#94904c");
    const { fbm } = makeNoise(77);
    for (let k = 0; k < d.n * d.n; k++) {
      let b = d.biome[k];
      const h = d.heights[k];
      // roads are painted below with a soft, wobbly edge; colour the strip as the ground around it first
      if (b === BIOME.PATH) b = BIOME.GRASS;
      c.copy(COLORS[b] ?? grass);
      if (b === BIOME.SEA) c.lerp(sand, Math.max(0, Math.min(1, 1 + h * 0.15))).multiplyScalar(Math.max(0.55, 1 + h * 0.02));
      if (b === BIOME.GRASS || b === BIOME.FOREST) {
        // blend toward sand near the beach, toward rock on steeper ground, lighter on hilltops
        c.lerp(sand, 1 - Math.min(1, Math.max(0, (d.coast[k] - 10) / 8)));
        c.offsetHSL(0, 0, Math.min(0.06, Math.max(-0.04, (h - 8) * 0.004)));
        c.lerp(COLORS[BIOME.FOREST], d.forest[k] * 0.5);
        // patchy ground: drier, yellower grass in open sunny stretches, lusher in hollows
        const gx = d.min + (k % d.n) * d.step, gz = d.min + Math.floor(k / d.n) * d.step;
        const dry = smoothstep(0.05, 0.55, fbm(gx * 0.011 + 300, gz * 0.011 - 120, 3)) * (1 - d.forest[k]);
        c.lerp(dryGrass, dry * 0.4);
        c.offsetHSL(0, -0.05, -0.06); // deeper, less pastel green
      }
      if (b === BIOME.ROCK) c.lerp(rock, 1);
      if (b === BIOME.CRATER || b === BIOME.FIELD) c.offsetHSL(0, -0.12, -0.02);
      // Hòn Đen is black basalt: darken its rock and sand
      if ((b === BIOME.ROCK || b === BIOME.SAND) && h > -0.3) {
        const ix = d.min + (k % d.n) * d.step, iz = d.min + Math.floor(k / d.n) * d.step;
        if (ix < -300 && iz > 200 && isleAt(ix, iz)?.kind === "basalt") c.multiplyScalar(0.42);
      }
      if (b !== BIOME.SEA && b !== BIOME.ROCK) {
        const x = d.min + (k % d.n) * d.step, z = d.min + Math.floor(k / d.n) * d.step;
        const rd = roadDist(x, z);
        if (rd < 3.5) {
          const wob = fbm(x * 0.18, z * 0.18, 2) * 0.7;
          const w = 1 - smoothstep(1.2, 2.9, rd + wob);
          // packed, darker dirt down the middle where people walk; lighter, grassy verge at the edges
          c.lerp(dirt, w * 0.92).lerp(dirtWorn, w * (1 - smoothstep(0, 1.1, rd)) * 0.35);
        }
        // An Vĩnh's square: packed earth under the flagstones, fading out raggedly into the grass (no hard rim)
        const sq = Math.hypot(x - PLACES.village.x, z - PLACES.village.z);
        if (sq < 13) {
          const w = 1 - smoothstep(6.5, 10.5, sq + fbm(x * 0.22 + 40, z * 0.22 - 7, 2) * 2.2);
          c.lerp(dirt, w * 0.85).lerp(dirtWorn, w * (1 - smoothstep(2, 7, sq)) * 0.3);
        }
      }
      out[k * 3] = c.r;
      out[k * 3 + 1] = c.g;
      out[k * 3 + 2] = c.b;
    }
    return out;
  }

  update(cam: THREE.Vector3, player: THREE.Vector3, budget = 2) {
    this.mainland.update(cam, player, 1);
    this.mainland.bakeOcean(2.5);
    let builds = 0;
    for (const t of this.tiles) {
      const dCam = this.rectDist(cam.x, cam.z, t);
      const step = LODS.find((l) => dCam < l.d)!.step;
      if (step !== t.step && builds < budget) {
        this.buildMesh(t, step);
        builds++;
      }
      const dP = this.rectDist(player.x, player.z, t);
      if (dP < COLLIDER_DIST && !t.body) this.buildCollider(t);
      else if (dP > COLLIDER_DIST + 40 && t.body) {
        this.physics.world.removeRigidBody(t.body);
        t.body = null;
      }
    }
  }

  /** Build every tile + colliders around a point immediately (before spawning). */
  prime(at: THREE.Vector3) {
    this.update(at, at, 1000);
  }

  private rectDist(x: number, z: number, t: Tile) {
    const x0 = this.origin + t.tx * TILE, z0 = this.origin + t.tz * TILE;
    const dx = Math.max(x0 - x, 0, x - (x0 + TILE));
    const dz = Math.max(z0 - z, 0, z - (z0 + TILE));
    return Math.hypot(dx, dz);
  }

  private buildMesh(t: Tile, step: number) {
    const d = this.data;
    const per = TILE / d.step; // samples per tile edge (cells)
    const n = per / step + 1;
    const i0 = t.tx * per, j0 = t.tz * per;
    const vcount = n * n + 4 * n;
    const pos = new Float32Array(vcount * 3);
    const col = new Float32Array(vcount * 3);
    const nor = new Float32Array(vcount * 3);
    let v = 0;
    const H = (gi: number, gj: number) => d.heights[Math.min(d.n - 1, Math.max(0, gj)) * d.n + Math.min(d.n - 1, Math.max(0, gi))];
    const put = (i: number, j: number, drop: number) => {
      const gi = i0 + i * step, gj = j0 + j * step;
      const k = gj * d.n + gi;
      // normals from the global heightfield (fixed 2-sample spacing) so tile edges match exactly at every LOD
      const nx = H(gi - 2, gj) - H(gi + 2, gj), nz = H(gi, gj - 2) - H(gi, gj + 2), ny = 4 * d.step;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nor[v * 3] = nx * inv;
      nor[v * 3 + 1] = ny * inv;
      nor[v * 3 + 2] = nz * inv;
      pos[v * 3] = i * step * d.step;
      pos[v * 3 + 1] = d.heights[k] - drop;
      pos[v * 3 + 2] = j * step * d.step;
      col[v * 3] = this.colors[k * 3];
      col[v * 3 + 1] = this.colors[k * 3 + 1];
      col[v * 3 + 2] = this.colors[k * 3 + 2];
      v++;
    };
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) put(i, j, 0);
    const skirt = v;
    for (let s = 0; s < n; s++) put(s, 0, 4);
    for (let s = 0; s < n; s++) put(s, n - 1, 4);
    for (let s = 0; s < n; s++) put(0, s, 4);
    for (let s = 0; s < n; s++) put(n - 1, s, 4);
    const idx: number[] = [];
    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i, b = a + 1, c = a + n, e = c + 1;
        idx.push(a, c, e, a, e, b);
      }
    const g = (i: number, j: number) => j * n + i;
    for (let s = 0; s < n - 1; s++) {
      let k = skirt + s; // top edge j=0
      idx.push(g(s, 0), g(s + 1, 0), k + 1, g(s, 0), k + 1, k);
      k = skirt + n + s; // bottom edge
      idx.push(g(s, n - 1), k, k + 1, g(s, n - 1), k + 1, g(s + 1, n - 1));
      k = skirt + 2 * n + s; // left edge
      idx.push(g(0, s), k, k + 1, g(0, s), k + 1, g(0, s + 1));
      k = skirt + 3 * n + s; // right edge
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
      t.mesh.position.set(this.origin + t.tx * TILE, 0, this.origin + t.tz * TILE);
      t.mesh.receiveShadow = true;
      t.mesh.castShadow = false; // (receives only: terrain self-shadowing filled the shadow pass)
      t.mesh.matrixAutoUpdate = false;
      t.mesh.updateMatrix();
      this.group.add(t.mesh);
    }
    t.step = step;
  }

  private buildCollider(t: Tile) {
    const d = this.data;
    const per = TILE / d.step;
    const n = per + 1;
    const i0 = t.tx * per, j0 = t.tz * per;
    const vtx = new Float32Array(n * n * 3);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        vtx[k * 3] = this.origin + (i0 + i) * d.step;
        vtx[k * 3 + 1] = d.heights[(j0 + j) * d.n + i0 + i];
        vtx[k * 3 + 2] = this.origin + (j0 + j) * d.step;
      }
    const ind = new Uint32Array((n - 1) * (n - 1) * 6);
    let p = 0;
    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i, b = a + 1, c = a + n, e = c + 1;
        ind.set([a, c, e, a, e, b], p);
        p += 6;
      }
    t.body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    this.physics.world.createCollider(R.ColliderDesc.trimesh(vtx, ind).setFriction(0.9), t.body);
  }
}
