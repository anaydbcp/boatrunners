// Places everything on the island using only Quaternius MegaKit assets:
// An Vĩnh village + harbour dock, An Hải hamlet, Đảo Bé hamlet, fields, rock paths,
// and the nature scatter (trees, bushes, rocks, flowers) + near-player grass.
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import { BIOME, PLACES, ROADS, roadDist } from "./island";
import { mulberry32, smoothstep } from "./noise";
import type { Terrain } from "./Terrain";
import { composeHouse, DEFAULT_CONV, StaticBatch, type HouseSpec, type WallConvention } from "./Builder";

export interface DressingInfo {
  spawn: THREE.Vector3;
  spawnYaw: number;
  dockEnd: THREE.Vector3;
  boatSlots: THREE.Vector3[];
}

interface Footprint {
  x: number;
  z: number;
  r: number;
}

const up = new THREE.Vector3(0, 1, 0);

export class Dressing {
  readonly group = new THREE.Group();
  private blocked: Footprint[] = [];
  private body: ReturnType<Physics["world"]["createRigidBody"]>;
  private grass: GrassField | null = null;

  constructor(
    private scene: THREE.Scene,
    private terrain: Terrain,
    private assets: Assets,
    private physics: Physics,
    private conv: WallConvention = DEFAULT_CONV,
  ) {
    this.group.name = "dressing";
    scene.add(this.group);
    this.body = physics.world.createRigidBody(R.RigidBodyDesc.fixed());
  }

  private h(x: number, z: number) {
    return this.terrain.heightAt(x, z);
  }
  private free(x: number, z: number, r: number) {
    return this.blocked.every((b) => Math.hypot(b.x - x, b.z - z) > b.r + r);
  }
  private box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number) {
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);
    this.physics.world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setRotation(q), this.body);
  }

  async build(): Promise<DressingInfo> {
    const batch = new StaticBatch(this.assets);
    const info = await this.buildHarbour(batch);
    await this.buildVillage(batch, PLACES.village.x, PLACES.village.z, 9, 1, 26);
    await this.buildVillage(batch, PLACES.anHai.x, PLACES.anHai.z, 4, 2, 16);
    await this.buildVillage(batch, PLACES.be.x + 6, PLACES.be.z + 14, 3, 3, 12);
    await this.buildFields(batch);
    await this.buildPaths(batch);
    this.group.add(batch.build("buildings"));
    await this.buildNature();
    this.grass = new GrassField(this.scene, this.terrain, this.assets, this.blocked);
    await this.grass.init();
    return info;
  }

  update(player: THREE.Vector3) {
    this.grass?.update(player);
  }

  // ---------------------------------------------------------------- harbour
  private async buildHarbour(batch: StaticBatch): Promise<DressingInfo> {
    // walk south from the harbour point until deep enough, dock runs along +z (seaward)
    const x = PLACES.harbour.x;
    let z0 = PLACES.harbour.z;
    while (this.h(x, z0) > 0.3 && z0 < 140) z0 += 1; // waterline
    z0 -= 4; // start on the sand
    const deck = 1.25;
    const len = 26;
    for (let t = 0; t < len; t += 2) {
      await batch.add("medieval/Floor_WoodDark", new THREE.Vector3(x - 1, deck, z0 + t + 1));
      await batch.add("medieval/Floor_WoodDark", new THREE.Vector3(x + 1, deck, z0 + t + 1));
      if (t % 4 === 0)
        for (const sx of [-2, 2]) await batch.add("medieval/Corner_Exterior_Wood", new THREE.Vector3(x + sx, deck - 3, z0 + t + 1));
    }
    // T-head at the end
    for (const sx of [-5, -3, 3, 5]) await batch.add("medieval/Floor_WoodDark", new THREE.Vector3(x + sx, deck, z0 + len - 1));
    for (const sx of [-6, 6]) await batch.add("medieval/Corner_Exterior_Wood", new THREE.Vector3(x + sx, deck - 3, z0 + len - 1));
    // colliders: deck strip + head
    this.box(x, deck - 0.1, z0 + len / 2, 2, 0.12, len / 2, 0);
    this.box(x, deck - 0.1, z0 + len - 1, 6, 0.12, 1, 0);
    // dock props
    const props: [string, number, number, number][] = [
      ["props/Barrel", -1.4, 3, 0.3], ["props/Crate_Wooden", 1.3, 5, 1.1], ["props/Crate_Wooden", 1.4, 6.1, 0.2],
      ["props/Rope_1", -1.3, 12, 0], ["props/Bucket_Wooden_1", 1.2, 16, 0], ["props/Barrel", -5, len - 1, 2],
    ];
    for (const [p, ox, oz, yaw] of props) await batch.add(p, new THREE.Vector3(x + ox, deck, z0 + oz), yaw);
    this.blocked.push({ x, z: z0 + len / 2, r: len / 2 + 3 });
    const dockEnd = new THREE.Vector3(x, deck, z0 + len);
    const boatSlots = [-8.5, 8.5, -8.5, 8.5].map((sx, i) => new THREE.Vector3(x + sx, 0, z0 + len - 2 - (i >> 1) * 5));
    const spawn = new THREE.Vector3(x + 2.5, this.h(x + 2.5, z0 - 2) + 0.05, z0 - 2);
    return { spawn, spawnYaw: Math.PI, dockEnd, boatSlots };
  }

  // ---------------------------------------------------------------- villages
  private async buildVillage(batch: StaticBatch, cx: number, cz: number, count: number, seed: number, radius: number) {
    const rnd = mulberry32(seed * 7919);
    const specs: HouseSpec[] = [];
    for (let i = 0; i < count; i++) {
      const big = rnd() < 0.35;
      specs.push({
        w: big ? 3 : 2,
        d: big ? 4 : 3,
        floors: big || rnd() < 0.35 ? 2 : 1,
        wall: rnd() < 0.7 ? "Plaster" : "UnevenBrick",
        upper: "Plaster",
        chimney: rnd() < 0.5,
        seed: seed * 100 + i,
      });
    }
    // square in the middle
    this.blocked.push({ x: cx, z: cz, r: 7 });
    let placed = 0;
    for (let attempt = 0; attempt < 600 && placed < specs.length; attempt++) {
      const a = rnd() * Math.PI * 2;
      const r = 10 + rnd() * radius;
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      const s = specs[placed];
      const hw = (s.w * 2) / 2, hd = (s.d * 2) / 2;
      const rad = Math.hypot(hw, hd);
      if (!this.free(x, z, rad + 1) || roadDist(x, z) < rad + 0.5) continue;
      // face the square, snapped to 90°
      const yaw = Math.round(Math.atan2(cx - x, cz - z) / (Math.PI / 2)) * (Math.PI / 2);
      // flat enough?
      let hmin = Infinity, hmax = -Infinity;
      for (const [ox, oz] of [[-hw, -hd], [hw, -hd], [-hw, hd], [hw, hd], [0, 0]]) {
        const p = new THREE.Vector3(ox, 0, oz).applyAxisAngle(up, yaw);
        const hh = this.h(x + p.x, z + p.z);
        hmin = Math.min(hmin, hh);
        hmax = Math.max(hmax, hh);
      }
      if (hmin < 0.8 || hmax - hmin > 1.6) continue;
      const base = hmin + 0.05;
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, base, z), new THREE.Quaternion().setFromAxisAngle(up, yaw), new THREE.Vector3(1, 1, 1));
      // stone foundation under the floor where the ground drops away
      if (hmax - hmin > 0.25) {
        for (let i = 0; i < s.w; i++)
          for (let j = 0; j < s.d; j++) {
            const lp = new THREE.Vector3(-hw + 1 + i * 2, 0, -hd + 1 + j * 2).applyMatrix4(m);
            await batch.add("medieval/Floor_UnevenBrick", new THREE.Vector3(lp.x, base - 0.02, lp.z), yaw);
          }
      }
      const half = await composeHouse(batch, s, m, this.conv);
      this.box(x, base + half.y, z, half.x, half.y, half.z, yaw);
      // a lantern/barrel by the door
      const door = new THREE.Vector3(1.6, 0, hd + 0.9).applyMatrix4(m);
      await batch.add(rnd() < 0.5 ? "props/Barrel" : "props/Crate_Wooden", new THREE.Vector3(door.x, this.h(door.x, door.z), door.z), rnd() * 6);
      this.blocked.push({ x, z, r: rad + 1.5 });
      placed++;
    }
    // market in the square (main village only)
    if (count >= 6) {
      const stalls: [string, number, number, number][] = [
        ["props/Stall_Empty", -3.5, 0, Math.PI / 2], ["props/Stall_Cart_Empty", 3.5, 1, -Math.PI / 2],
        ["props/FarmCrate_Apple", -2, 2.5, 0], ["props/FarmCrate_Carrot", -1, 2.8, 0.3], ["props/Barrel_Apples", 2.2, -2.4, 0],
        ["props/Bench", 0, -4.5, 0], ["props/Banner_1", 0, 5, Math.PI],
      ];
      for (const [p, ox, oz, yaw] of stalls) await batch.add(p, new THREE.Vector3(cx + ox, this.h(cx + ox, cz + oz), cz + oz), yaw);
      // paved square
      for (let i = -3; i <= 3; i++)
        for (let j = -3; j <= 3; j++) {
          if (Math.hypot(i, j) > 3.4) continue;
          const px = cx + i * 2, pz = cz + j * 2;
          await batch.add("medieval/Floor_UnevenBrick", new THREE.Vector3(px, this.h(px, pz) + 0.02, pz));
        }
    }
  }

  private async buildFields(batch: StaticBatch) {
    const { x: fx, z: fz } = PLACES.fields;
    const rnd = mulberry32(42);
    // fenced crop rows
    const W = 36, D = 24;
    for (let t = -W / 2; t < W / 2; t += 2.06) {
      for (const z of [fz - D / 2, fz + D / 2]) await batch.add("medieval/Prop_WoodenFence_Single", new THREE.Vector3(fx + t + 1, this.h(fx + t + 1, z), z));
    }
    for (let t = -D / 2; t < D / 2; t += 2.06) {
      for (const x of [fx - W / 2, fx + W / 2]) await batch.add("medieval/Prop_WoodenFence_Single", new THREE.Vector3(x, this.h(x, fz + t + 1), fz + t + 1), Math.PI / 2);
    }
    for (let row = -D / 2 + 2; row < D / 2 - 1; row += 2.2)
      for (let t = -W / 2 + 2; t < W / 2 - 1; t += 1.6) {
        const x = fx + t + (rnd() - 0.5) * 0.3, z = fz + row;
        await batch.add(rnd() < 0.5 ? "nature/Plant_1" : "nature/Plant_7", new THREE.Vector3(x, this.h(x, z), z), rnd() * 6, (0.8 + rnd() * 0.3) * natureScale("nature/Plant_1"));
      }
    await batch.add("medieval/Prop_Wagon", new THREE.Vector3(fx + W / 2 + 4, this.h(fx + W / 2 + 4, fz), fz), 0.4);
    this.blocked.push({ x: fx, z: fz, r: Math.hypot(W, D) / 2 + 1 });
  }

  private async buildPaths(batch: StaticBatch) {
    const rnd = mulberry32(7);
    const stones = ["nature/RockPath_Round_Small_1", "nature/RockPath_Round_Small_2", "nature/RockPath_Round_Small_3", "nature/RockPath_Round_Wide"];
    for (const road of ROADS)
      for (let i = 1; i < road.length; i++) {
        const [ax, az] = road[i - 1], [bx, bz] = road[i];
        const len = Math.hypot(bx - ax, bz - az);
        for (let t = 0; t < len; t += 1.4) {
          const k = t / len;
          const x = ax + (bx - ax) * k + (rnd() - 0.5) * 1.2, z = az + (bz - az) * k + (rnd() - 0.5) * 1.2;
          if (this.terrain.coastAt(x, z) < 2) continue;
          await batch.add(stones[Math.floor(rnd() * stones.length)], new THREE.Vector3(x, this.h(x, z) + 0.02, z), rnd() * 6, 0.9 + rnd() * 0.3);
        }
      }
  }

  // ---------------------------------------------------------------- nature
  private async buildNature() {
    const rnd = mulberry32(1553);
    const place: Record<string, THREE.Matrix4[]> = {};
    const CELL = 96;
    const put = (path: string, x: number, z: number, s0: number, yOff = 0) => {
      const s = s0 * natureScale(path);
      const y = this.h(x, z) + yOff;
      (place[`${path}|${Math.floor(x / CELL)},${Math.floor(z / CELL)}`] ??= []).push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(up, rnd() * Math.PI * 2), new THREE.Vector3(s, s, s)));
    };
    const pick = (arr: string[]) => arr[Math.floor(rnd() * arr.length)];
    // weighted toward the lighter variants (tri counts: CommonTree_3/5 ~3.3k, Pine_5 1.6k, TwistedTree ~10k)
    const trees = ["nature/CommonTree_3", "nature/CommonTree_5", "nature/CommonTree_3", "nature/CommonTree_5", "nature/CommonTree_4", "nature/CommonTree_2"];
    const pines = ["nature/Pine_5", "nature/Pine_4", "nature/Pine_5", "nature/Pine_2"];
    const twisted = ["nature/TwistedTree_3", "nature/TwistedTree_1"];
    const rocks = ["nature/Rock_Medium_1", "nature/Rock_Medium_2", "nature/Rock_Medium_3"];
    const pebbles = ["nature/Pebble_Round_1", "nature/Pebble_Round_2", "nature/Pebble_Round_3", "nature/Pebble_Square_1", "nature/Pebble_Square_2"];
    const flowers = ["nature/Flower_3_Group", "nature/Flower_4_Group", "nature/Flower_3_Single", "nature/Flower_4_Single"];
    const colliders: { x: number; z: number; r: number; h: number }[] = [];
    const d = this.terrain.data;
    const G = 3; // jittered grid spacing
    for (let z = d.min + 2; z < d.min + (d.n - 1) * d.step - 2; z += G)
      for (let x = d.min + 2; x < d.min + (d.n - 1) * d.step - 2; x += G) {
        const jx = x + (rnd() - 0.5) * G, jz = z + (rnd() - 0.5) * G;
        const coast = this.terrain.coastAt(jx, jz);
        if (coast < -40) continue;
        const h = this.h(jx, jz);
        const b = this.terrain.biomeAt(jx, jz);
        const slope = this.terrain.slopeAt(jx, jz);
        const r = rnd();
        const nearRoad = roadDist(jx, jz) < 3.2;
        if (h < 0.15) {
          // shallow sea: occasional rocks near cliffs
          if (coast > -12 && b === BIOME.SEA && r < 0.012 && jz < 0) put(pick(rocks), jx, jz, 1.2 + rnd() * 1.5, -0.3);
          continue;
        }
        if (!this.free(jx, jz, 1.2) || nearRoad) continue;
        const forest = d.forest[Math.round((jz - d.min) / d.step) * d.n + Math.round((jx - d.min) / d.step)];
        const north = smoothstep(-40, -90, jz);
        if (b === BIOME.SAND) {
          if (r < 0.03) put(pick(pebbles), jx, jz, 0.8 + rnd());
          else if (r < 0.04 && coast > 6) put("nature/Bush_Common_Flowers", jx, jz, 0.8);
        } else if (b === BIOME.ROCK) {
          if (r < 0.06) put(pick(rocks), jx, jz, 1 + rnd() * 1.6, -0.2);
          else if (r < 0.07 && slope < 1.4) put(pick(twisted), jx, jz, 0.9 + rnd() * 0.4);
        } else if (b === BIOME.FOREST || b === BIOME.GRASS || b === BIOME.CRATER) {
          const treeP = b === BIOME.FOREST ? 0.16 : b === BIOME.CRATER ? 0.006 : 0.018 + forest * 0.04;
          const tall = h > 13;
          if (r < treeP) {
            const kind = north > 0.6 && coast < 22 && rnd() < 0.35 ? pick(twisted) : tall && rnd() < 0.6 ? pick(pines) : pick(trees);
            const s = 0.85 + rnd() * 0.45;
            put(kind, jx, jz, s);
            colliders.push({ x: jx, z: jz, r: 0.3 * s, h: 3 * s });
            this.blocked.push({ x: jx, z: jz, r: 1.4 });
          } else if (r < treeP + 0.05) put(rnd() < 0.85 ? "nature/Bush_Common_Flowers" : "nature/Bush_Common", jx, jz, 0.8 + rnd() * 0.5);
          else if (r < treeP + 0.09) put(pick(flowers), jx, jz, 0.9 + rnd() * 0.4);
          else if (r < treeP + 0.11 && b === BIOME.FOREST) put(rnd() < 0.5 ? "nature/Fern_1" : rnd() < 0.5 ? "nature/Mushroom_Common" : "nature/Plant_1_Big", jx, jz, 0.9 + rnd() * 0.5);
          else if (r < treeP + 0.118) put(pick(rocks), jx, jz, 0.5 + rnd() * 0.6, -0.1);
        } else if (b === BIOME.PATH && r < 0.02) put(pick(pebbles), jx, jz, 0.7);
      }
    const m = new THREE.Matrix4();
    for (const [key, mats] of Object.entries(place)) {
      const path = key.split("|")[0];
      const model = await this.assets.model(path);
      for (const part of model.parts) {
        const im = new THREE.InstancedMesh(part.geometry, part.material, mats.length);
        mats.forEach((pm, i) => im.setMatrixAt(i, m.multiplyMatrices(pm, part.matrix)));
        im.castShadow = /Tree|Pine|Rock_Medium/.test(path);
        im.receiveShadow = true;
        im.computeBoundingSphere();
        this.group.add(im);
      }
    }
    for (const c of colliders) {
      const y = this.h(c.x, c.z);
      this.physics.world.createCollider(R.ColliderDesc.cylinder(c.h / 2, c.r).setTranslation(c.x, y + c.h / 2, c.z), this.body);
    }
    console.info(`[dressing] nature: ${Object.values(place).reduce((a, b) => a + b.length, 0)} instances in ${Object.keys(place).length} batches, ${colliders.length} tree colliders`);
  }
}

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

/** Dense grass + clover in 16 m cells around the player, rebuilt as you move. */
class GrassField {
  private meshes: { path: string; parts: THREE.InstancedMesh[]; cap: number }[] = [];
  private cell = 16;
  private radius = 3; // cells
  private lastKey = "";
  constructor(
    private scene: THREE.Scene,
    private terrain: Terrain,
    private assets: Assets,
    private blocked: Footprint[],
  ) {}

  async init() {
    const kinds = ["nature/Grass_Common_Short", "nature/Grass_Common_Tall", "nature/Grass_Wispy_Short", "nature/Clover_1"];
    for (const path of kinds) {
      const model = await this.assets.model(path);
      const cap = 9000;
      const parts = model.parts.map((p) => {
        const im = new THREE.InstancedMesh(p.geometry, p.material, cap);
        im.count = 0;
        im.frustumCulled = false;
        im.receiveShadow = true;
        im.userData.local = p.matrix;
        this.scene.add(im);
        return im;
      });
      this.meshes.push({ path, parts, cap });
    }
  }

  update(p: THREE.Vector3) {
    const cx = Math.floor(p.x / this.cell), cz = Math.floor(p.z / this.cell);
    const key = `${cx},${cz}`;
    if (key === this.lastKey || !this.meshes.length) return;
    this.lastKey = key;
    const counts = this.meshes.map(() => 0);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3();
    for (let dz = -this.radius; dz <= this.radius; dz++)
      for (let dx = -this.radius; dx <= this.radius; dx++) {
        if (dx * dx + dz * dz > this.radius * this.radius + 1) continue;
        const gx = cx + dx, gz = cz + dz;
        const rnd = mulberry32(gx * 73856093 ^ gz * 19349663);
        for (let k = 0; k < 120; k++) {
          const x = gx * this.cell + rnd() * this.cell, z = gz * this.cell + rnd() * this.cell;
          const b = this.terrain.biomeAt(x, z);
          if (b !== BIOME.GRASS && b !== BIOME.FOREST && b !== BIOME.CRATER && b !== BIOME.FIELD) continue;
          if (roadDist(x, z) < 1.8) continue;
          if (this.blocked.some((f) => f.r > 3 && Math.hypot(f.x - x, f.z - z) < f.r)) continue;
          const r2 = rnd();
          const kind = r2 < 0.55 ? 0 : r2 < 0.75 ? 1 : r2 < 0.85 ? 2 : 3;
          const mm = this.meshes[kind];
          if (counts[kind] >= mm.cap) continue;
          const sc = (0.8 + rnd() * 0.6) * natureScale(mm.path);
          m.compose(v.set(x, this.terrain.heightAt(x, z) - 0.05, z), q.setFromAxisAngle(up, rnd() * 6.28), s.set(sc, sc, sc));
          for (const im of mm.parts) im.setMatrixAt(counts[kind], new THREE.Matrix4().multiplyMatrices(m, im.userData.local));
          counts[kind]++;
        }
      }
    this.meshes.forEach((mm, i) =>
      mm.parts.forEach((im) => {
        im.count = counts[i];
        im.instanceMatrix.needsUpdate = true;
      }),
    );
  }
}
