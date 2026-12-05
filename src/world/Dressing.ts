// Places everything on the island using only Quaternius MegaKit assets:
// An Vĩnh village + harbour dock, An Hải hamlet, Đảo Bé hamlet, fields, rock paths,
// and the nature scatter (trees, bushes, rocks, flowers) + near-player grass.
import type { TradeId } from "../../shared/items";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RAPIER as R, type Physics } from "../engine/physics";
import { mergeStatic } from "./mergeStatic";
import type { Assets } from "../assets/Assets";
import { BIOME, PLACES, ROADS, roadDist } from "./island";
import { makeNoise, mulberry32, smoothstep } from "./noise";
import { setWindTime } from "./Wind";
import { Nature, natureScale } from "./Nature";
import { HARBOUR, HARBOUR_BOAT_SLOTS, HARBOUR_SPAWN, HARBOUR_SPAWN_YAW } from "../../shared/harbour";
import type { Station } from "../../shared/items";
import type { Terrain } from "./Terrain";
import { composeHouse, DEFAULT_CONV, houseShell, raisedFooting, StaticBatch, type HouseSpec, type WallConvention } from "./Builder";

/** One garlic plant: a fan of slim leaves around a white neck (vertex-coloured, so a whole field is one draw). */
function garlicGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const col = (g: THREE.BufferGeometry, c: THREE.Color, tip?: THREE.Color) => {
    const n = g.attributes.position.count, arr = new Float32Array(n * 3);
    const pos = g.attributes.position;
    let maxY = 0;
    for (let i = 0; i < n; i++) maxY = Math.max(maxY, pos.getY(i));
    for (let i = 0; i < n; i++) {
      const k = tip ? pos.getY(i) / maxY : 0;
      const cc = tip ? c.clone().lerp(tip, k) : c;
      arr.set([cc.r, cc.g, cc.b], i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    return g;
  };
  const neck = new THREE.CylinderGeometry(0.025, 0.035, 0.12, 6);
  neck.translate(0, 0.06, 0);
  parts.push(col(neck, new THREE.Color("#eee8d6")));
  const leaf = new THREE.Color("#4f8a4a"), leafTip = new THREE.Color("#8fbf6a");
  for (let i = 0; i < 6; i++) {
    const g = new THREE.ConeGeometry(0.018, 0.45 + (i % 3) * 0.08, 3);
    g.translate(0, 0.25, 0);
    g.rotateZ(0.25 + (i % 2) * 0.15);
    g.rotateY((i / 6) * Math.PI * 2);
    g.translate(0, 0.08, 0);
    parts.push(col(g.toNonIndexed(), leaf, leafTip));
  }
  const geos = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of geos) for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal" && k !== "color") g.deleteAttribute(k);
  const merged = mergeGeometries(geos)!;
  merged.computeVertexNormals();
  return merged;
}

export interface StationSpot {
  kind: Station | "market" | "quests" | "ferry" | "shipwright" | "bigmap";
  /** shipyards: which one (index into YARDS) */
  yard?: number;
  /** markets: which price list */
  market?: "anvinh" | "quangngai";
  /** market stalls: what this one deals in (none: the whole market) */
  trade?: TradeId;
  /** ferry landings: where the boatman takes you */
  dest?: { x: number; y: number; z: number; yaw: number; name: string };
  /** set for stations players built (structure id) */
  sid?: string;
  x: number;
  y: number;
  z: number;
}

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
  readonly nature: Nature;
  /** House doorsteps (NPC homes), by village index (0 An Vĩnh, 1 An Hải, 2 Đảo Bé). */
  readonly doors: { x: number; z: number; village: number }[] = [];
  /** village house footprints (centre, half extents, facing) so villagers can walk around them */
  readonly houses: { x: number; z: number; hw: number; hd: number; yaw: number }[] = [];
  /** Village square centres, same indexing. */
  readonly squares: { x: number; z: number }[] = [];
  /** Workstations in the An Vĩnh square (E to craft). */
  readonly stations: StationSpot[] = [];
  /** Where the market sellers stand behind their stalls (character yaw: faces -z at 0). */
  readonly sellers: { x: number; z: number; yaw: number }[] = [];
  /** Village houses with their kit spec, for walk-in interiors (local frame: door on +z, floor at `base`). */
  readonly homes: { x: number; z: number; base: number; yaw: number; spec: HouseSpec }[] = [];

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
    this.nature = new Nature(scene, terrain, assets, physics, this.body, this.blocked);
  }

  private h(x: number, z: number) {
    return this.terrain.heightAt(x, z);
  }
  /** Keep grass and scattered dressing out of a footprint (town buildings built later, e.g. walk-in houses). */
  blockFootprint(x: number, z: number, r: number) {
    this.blocked.push({ x, z, r });
    this.nature.forgetGrass(x, z, r);
  }
  private free(x: number, z: number, r: number) {
    return this.blocked.every((b) => Math.hypot(b.x - x, b.z - z) > b.r + r);
  }
  private box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number) {
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);
    this.physics.world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setRotation(q), this.body);
  }

  private glass: THREE.MeshStandardMaterial[] = [];

  /**
   * Window/door glass: opaque dark panes with a little sheen (the interiors are empty shells), glowing warm at
   * night like lamplit rooms. `night` is 0 by day .. 1 at night.
   */
  setNight(night: number) {
    for (const g of this.glass) g.emissiveIntensity = 0.05 + 1.1 * night;
  }

  async build(): Promise<DressingInfo> {
    for (const path of ["medieval/Window_Wide_Round1", "medieval/Window_Thin_Round1", "medieval/Door_1_Round", "medieval/Door_1_Flat"])
      for (const p of (await this.assets.model(path)).parts) {
        const m = p.material as THREE.MeshStandardMaterial;
        if (!/Glass/i.test(m.name) || this.glass.includes(m)) continue;
        Object.assign(m, { transparent: false, opacity: 1, depthWrite: true, roughness: 0.2, metalness: 0.3 });
        m.color.set("#3b5160");
        m.emissive.set("#ffb45c");
        m.needsUpdate = true;
        this.glass.push(m);
      }
    this.setNight(0);
    // the kit's rock textures are a cool lavender grey that reads blue under the sky light; warm them to basalt/sandstone
    for (const [path, tint] of [["nature/Rock_Medium_1", "#d9cbb6"], ["nature/RockPath_Round_Small_1", "#e4d6c0"]] as const)
      for (const p of (await this.assets.model(path)).parts) (p.material as THREE.MeshStandardMaterial).color?.set(tint);
    // the pier's flat-colour planks read grey-violet next to the textured dock head: warm them to the same brown
    const pierTint: Record<string, string> = { LightWood: "#9c6c45", Wood: "#5e3c25" };
    for (const p of (await this.assets.model("pirate/dock_long.glb")).parts) {
      const m = p.material as THREE.MeshStandardMaterial;
      if (pierTint[m.name]) m.color.set(pierTint[m.name]);
    }
    const batch = new StaticBatch(this.assets);
    const info = await this.buildHarbour(batch);
    await this.buildVillage(batch, PLACES.village.x, PLACES.village.z, 9, 1, 26);
    await this.buildVillage(batch, PLACES.anHai.x, PLACES.anHai.z, 4, 2, 16);
    await this.buildVillage(batch, PLACES.be.x + 6, PLACES.be.z + 14, 3, 3, 12);
    await this.buildFields(batch);
    await this.buildPaths(batch);
    this.group.add(await batch.build("buildings"));
    await this.nature.build();
    return info;
  }

  /** Grass density for the quality setting: cells around the player and blades per 16 m cell. */
  setGrassDensity(density: number, detail: number) {
    this.nature.setQuality(density, detail);
  }

  update(player: THREE.Vector3) {
    this.nature.update(player);
    setWindTime(performance.now() / 1000);
  }

  // ---------------------------------------------------------------- harbour
  private async buildHarbour(batch: StaticBatch): Promise<DressingInfo> {
    // dock runs along +z (seaward) from the shared harbour layout, so the server's spawn/boat slots match it
    const { x, z0, len, deck } = HARBOUR;
    if (import.meta.env.DEV) {
      let wl = PLACES.harbour.z;
      while (this.h(x, wl) > 0.3 && wl < 140) wl += 1;
      if (Math.abs(wl - 4 - z0) > 2) console.warn(`[harbour] terrain waterline moved: dock z0 should be ~${wl - 4}, shared/harbour.ts says ${z0}`);
    }
    // Quaternius pirate-kit dock: a rope-railed pier (3 stretched "dock_long" sections) out to a T-head of piling
    // sections ("dock"), where the boats moor either side
    const HEAD = 4.9; // T-head depth (z)
    const pierLen = len - HEAD;
    const seg = pierLen / 3;
    const place = (path: string, px: number, py: number, pz: number, sx: number, sy: number, sz: number, yaw = 0) =>
      batch.add(path, new THREE.Vector3(), 0, 1, new THREE.Matrix4().compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromAxisAngle(up, yaw), new THREE.Vector3(sx, sy, sz)));
    // dock_long: 9.2 wide, deck at y 3.78, 21.7 long (raw units)
    const pk = 0.4;
    for (let i = 0; i < 3; i++) place("pirate/dock_long.glb", x, deck - 3.78 * pk, z0 + seg * (i + 0.5), pk, pk, seg / 21.69);
    // dock: 2.18 wide, 2.66 long, deck at y 0.49, pilings to -2 (raw units)
    const hk = HEAD / 2.66;
    for (const sx of [-4, 0, 4]) place("pirate/dock.glb", x + sx, deck - 0.49 * hk, z0 + pierLen + HEAD / 2, 4 / 2.18, hk, hk, sx < 0 ? Math.PI : 0);
    // the pier's own legs stop short of the sea bed out here: carry them down on pilings
    const wood = new THREE.MeshStandardMaterial({ color: 0x4a3222, roughness: 0.95 });
    const piles = new THREE.Group();
    for (let i = 1; i <= 3; i++)
      for (const px of [-1.75, 1.75]) {
        const pz = z0 + seg * i - 0.3, bed = this.h(x + px, pz) - 0.3, top = deck - 0.15;
        if (top - bed < 0.6) continue;
        const pile = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, top - bed, 7), wood);
        pile.position.set(x + px, (top + bed) / 2, pz);
        pile.castShadow = true;
        piles.add(pile);
      }
    this.group.add(mergeStatic(piles));
    // colliders: pier strip + head
    this.box(x, deck - 0.1, z0 + pierLen / 2, 1.85, 0.12, pierLen / 2, 0);
    this.box(x, deck - 0.1, z0 + pierLen + HEAD / 2, 6, 0.12, HEAD / 2, 0);
    // dock props
    const props: [string, number, number, number][] = [
      ["props/Barrel", -1.1, 3, 0.3], ["props/Crate_Wooden", 1.0, 5, 1.1], ["props/Crate_Wooden", 1.1, 6.1, 0.2],
      ["props/Rope_1", -1.0, 12, 0], ["props/Bucket_Wooden_1", 1.0, 16, 0], ["props/Barrel", -5, len - 1.5, 2],
      ["props/Crate_Wooden", 5.2, len - 3.8, 0.4], ["props/Barrel", 4.4, len - 4, 1.2],
    ];
    for (const [p, ox, oz, yaw] of props) await batch.add(p, new THREE.Vector3(x + ox, deck, z0 + oz), yaw);
    this.blocked.push({ x, z: z0 + len / 2, r: len / 2 + 3 });
    const dockEnd = new THREE.Vector3(x, deck, z0 + len);
    const boatSlots = HARBOUR_BOAT_SLOTS.map((v) => new THREE.Vector3(...v));
    const [sx, , sz] = HARBOUR_SPAWN;
    const spawn = new THREE.Vector3(sx, this.h(sx, sz) + 0.05, sz);
    return { spawn, spawnYaw: HARBOUR_SPAWN_YAW, dockEnd, boatSlots };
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
    const village = this.squares.length;
    this.squares.push({ x: cx, z: cz });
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
      // on a slope the house is raised on a stone plinth until its floor clears the uphill side, so every house
      // can be walked into (front steps up to the door where the ground falls away: Builder.raisedFooting)
      const base = Math.max(hmin + 0.05, hmax - 0.26);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, base, z), new THREE.Quaternion().setFromAxisAngle(up, yaw), new THREE.Vector3(1, 1, 1));
      // stone foundation under the floor where the ground drops away
      if (hmax - hmin > 0.25) {
        for (let i = 0; i < s.w; i++)
          for (let j = 0; j < s.d; j++) {
            const lp = new THREE.Vector3(-hw + 1 + i * 2, 0, -hd + 1 + j * 2).applyMatrix4(m);
            await batch.add("medieval/Floor_UnevenBrick", new THREE.Vector3(lp.x, base - 0.02, lp.z), yaw);
          }
      }
      // every house is walk-in: open door, hollow walls, furniture by Interiors
      s.open = true;
      s.floorY = Math.max(0, hmax - base) + 0.04;
      await composeHouse(batch, s, m, this.conv);
      for (const [bx, by, bz, ex, ey, ez] of houseShell(s)) {
        const c = new THREE.Vector3(bx, by, bz).applyMatrix4(m);
        this.box(c.x, c.y, c.z, ex, ey, ez, yaw);
      }
      const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);
      const foot = raisedFooting(s, s.floorY, (lx, lz) => {
        const p = new THREE.Vector3(lx, 0, lz).applyMatrix4(m);
        return base - this.h(p.x, p.z);
      });
      for (const p of foot.pieces) batch.addScaled(p.path, p.pos, p.yaw, p.scale, m);
      for (const bx of foot.boxes) {
        const c = bx.c.clone().applyMatrix4(m);
        this.physics.world.createCollider(R.ColliderDesc.cuboid(bx.h.x, bx.h.y, bx.h.z).setTranslation(c.x, c.y, c.z).setRotation(q.clone().multiply(bx.q)), this.body);
      }
      this.homes.push({ x, z, base, yaw, spec: s });
      // a lantern/barrel by the door
      // (to the side of the doorway, clear of any front steps)
      const door = new THREE.Vector3(-hw + 1 + Math.floor(s.w / 2) * 2 + 1.55, 0, hd + 0.9).applyMatrix4(m);
      await batch.add(rnd() < 0.5 ? "props/Barrel" : "props/Crate_Wooden", new THREE.Vector3(door.x, this.h(door.x, door.z), door.z), rnd() * 6);
      await this.dressYard(batch, s, m, yaw, hw, hd, rnd); // before blocking the house itself, the patch sits against it
      const doorstep = new THREE.Vector3(-hw + 1 + Math.floor(s.w / 2) * 2, 0, hd + 1.3).applyMatrix4(m);
      this.doors.push({ x: doorstep.x, z: doorstep.z, village });
      this.houses.push({ x, z, hw, hd, yaw });
      this.blocked.push({ x, z, r: rad + 1.5 });
      placed++;
    }
    // market in the square (main village only)
    if (count >= 6) {
      this.buildStations(batch, cx, cz);
      const stalls: [string, number, number, number][] = [
        ["props/Stall_Empty", -3.5, 0, Math.PI / 2], ["props/Stall_Cart_Empty", 3.5, 1, -Math.PI / 2],
        ["props/FarmCrate_Apple", -2, 2.5, 0], ["props/FarmCrate_Carrot", -1, 2.8, 0.3], ["props/Barrel_Apples", 2.2, -2.4, 0],
        ["props/Bench", 0, -4.5, 0], ["props/Banner_1", 0, 5, Math.PI],
      ];
      for (const [p, ox, oz, yaw] of stalls) await batch.add(p, new THREE.Vector3(cx + ox, this.h(cx + ox, cz + oz), cz + oz), yaw);
      // a seller behind each stall (the stall faces +x, the cart -x), and the stall trades too, like the fish cart
      this.sellers.push({ x: cx - 4.6, z: cz, yaw: -Math.PI / 2 }, { x: cx + 4.6, z: cz + 0.4, yaw: Math.PI / 2 });
      this.stations.push({ kind: "market", x: cx - 2.1, y: this.h(cx - 2.1, cz), z: cz });
      this.layFlagstones(cx, cz);
    }
  }

  /**
   * The square's paving: worn flagstones (the same rock-path stones as the roads) laid in rings, each one sitting on
   * and tilted with the ground, thinning out toward the edge so the square fades into the packed earth around it
   * (Terrain paints the soft-edged dirt underneath) instead of ending in a hard-edged disc of flat tiles.
   */
  private layFlagstones(cx: number, cz: number) {
    const rnd = mulberry32(31);
    const stones = ["nature/RockPath_Round_Small_1", "nature/RockPath_Round_Small_2", "nature/RockPath_Round_Small_3"];
    const nrm = new THREE.Vector3(), q = new THREE.Quaternion(), qy = new THREE.Quaternion();
    for (let ring = 0; ring <= 6; ring++) {
      const r = ring * 1.2;
      const n = ring === 0 ? 1 : Math.round((2 * Math.PI * r) / 1.2);
      for (let k = 0; k < n; k++) {
        // the outer rings break up: fewer stones, more gaps, so there's no edge to see
        if (ring >= 4 && rnd() < (ring - 3) * 0.24) continue;
        const a = (k / n) * Math.PI * 2 + ring * 0.7 + (rnd() - 0.5) * 0.25;
        const rr = r + (rnd() - 0.5) * 0.35;
        const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
        const y = Math.min(this.h(x, z), this.h(x + 0.5, z), this.h(x - 0.5, z), this.h(x, z + 0.5), this.h(x, z - 0.5)) - 0.03;
        this.terrain.normalAt(x, z, nrm);
        q.setFromUnitVectors(up, nrm).multiply(qy.setFromAxisAngle(up, a + Math.PI / 2 + (rnd() - 0.5) * 0.5));
        const s = (ring >= 5 ? 0.75 : 0.9) + rnd() * 0.2;
        this.nature.addPathStone(stones[Math.floor(rnd() * stones.length)], new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q.clone(), new THREE.Vector3(s, s, s)));
      }
    }
  }

  /**
   * Village workstations around the square: a carpenter's bench (crafting), a smith's anvil and whetstone
   * (smithing) and a map-maker's table with scrolls and books (cartography).
   */
  private buildStations(batch: StaticBatch, cx: number, cz: number) {
    const place = (kind: StationSpot["kind"], ox: number, oz: number, pieces: [string, number, number, number, number][], half: [number, number]) => {
      const x = cx + ox, z = cz + oz;
      const yaw = Math.atan2(cx - x, cz - z); // face the middle of the square
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, this.h(x, z), z), new THREE.Quaternion().setFromAxisAngle(up, yaw), new THREE.Vector3(1, 1, 1));
      for (const [path, lx, ly, lz, ry] of pieces) batch.add(path, new THREE.Vector3(lx, ly, lz), ry, 1, m);
      this.box(x, this.h(x, z) + 0.5, z, half[0], 0.5, half[1], yaw);
      this.stations.push({ kind, x, y: this.h(x, z), z });
      this.blocked.push({ x, z, r: 1.6 });
    };
    place("crafting", 5.8, -3.2, [
      ["props/Workbench", 0, 0, 0, 0],
      ["props/Axe_Bronze", 0.55, 0.9 + 0.02, 0.1, Math.PI / 2],
      ["props/Rope_2", -0.5, 0.9, 0, 0.4],
      ["props/Crate_Wooden", 1.6, 0, -0.2, 0.2],
    ], [1.1, 0.6]);
    place("smithing", -5.9, -3.0, [
      ["props/Anvil_Log", 0, 0, 0, 0],
      ["props/Whetstone", 1.3, 0, -0.1, -0.5],
      ["props/Bucket_Metal", -0.9, 0, 0.3, 0],
      ["props/Pickaxe_Bronze", -0.8, 0.5, -0.4, 0.3],
    ], [1.2, 0.6]);
    place("cartography", 4.8, 4.6, [
      ["props/Table_Large", 0, 0, 0, 0],
      ["props/Scroll_1", -0.5, 0.815, 0.1, 0.3],
      ["props/Scroll_1", 0.1, 0.815, -0.15, -0.2],
      ["props/Book_Stack_1", 0.9, 0.815, 0.1, 0.5],
      ["props/CandleStick", -1.0, 0.815, -0.2, 0],
      ["props/BookStand", 1.9, 0, 0.3, -0.4],
    ], [1.5, 0.6]);
    // the guild's notice board on the north edge of the square, with contracts pinned along the top rail
    place("quests", 0, -6.8, [
      ["medieval/Prop_WoodenFence_Single", 0, 0, 0, 0],
      ["medieval/Prop_WoodenFence_Single", 0, 0.8, 0, 0],
      ["props/Scroll_2", -0.5, 1.62, 0, 0.2],
      ["props/Scroll_1", 0.35, 1.62, 0, -0.3],
      ["props/Banner_2", 1.45, 0, 0, 0],
    ], [1.1, 0.3]);
    // the fishmonger's cart already stands in the market; it doubles as the shop
    this.stations.push({ kind: "market", x: cx + 3.5, y: this.h(cx + 3.5, cz + 1), z: cz + 1 });
  }

  /** Lived-in touches outside a house: a bench by the door and, where there's room, a small fenced vegetable patch. */
  private async dressYard(batch: StaticBatch, s: HouseSpec, m: THREE.Matrix4, yaw: number, hw: number, hd: number, rnd: () => number) {
    const local = (lx: number, lz: number) => new THREE.Vector3(lx, 0, lz).applyMatrix4(m);
    const ground = (p: THREE.Vector3) => p.setY(this.h(p.x, p.z));
    const doorX = -hw + 1 + Math.floor(s.w / 2) * 2;
    if (rnd() < 0.6) {
      const p = local(doorX - 2.1, hd + 0.55);
      if (roadDist(p.x, p.z) > 2) await batch.add("props/Bench", ground(p), yaw);
    }
    // vegetable patch against one side wall (2 m wide, house-deep), only on flat, free ground off the road
    const side = rnd() < 0.5 ? -1 : 1;
    const gx = side * (hw + 1.4);
    const c = local(gx, 0);
    if (rnd() < 0.65 && this.free(c.x, c.z, hd) && roadDist(c.x, c.z) > hd + 1) {
      let hmin = Infinity, hmax = -Infinity;
      for (const [ox, oz] of [[-1, -hd], [1, -hd], [-1, hd], [1, hd]]) {
        const p = local(gx + ox, oz);
        const hh = this.h(p.x, p.z);
        hmin = Math.min(hmin, hh);
        hmax = Math.max(hmax, hh);
      }
      if (hmax - hmin < 0.8) {
        const fence = "medieval/Prop_WoodenFence_Single";
        const outer = side * (hw + 2.45);
        for (let z = -hd + 1.03; z < hd - 0.5; z += 2.06) await batch.add(fence, ground(local(outer, z)), yaw + Math.PI / 2);
        for (const z of [-hd, hd]) await batch.add(fence, ground(local(gx, z)), yaw);
        for (let row = -hd + 0.8; row < hd - 0.5; row += 0.9)
          for (const ox of [-0.45, 0.45]) {
            const p = local(gx + ox + (rnd() - 0.5) * 0.15, row);
            const kind = rnd() < 0.5 ? "nature/Plant_7" : "nature/Plant_1";
            await batch.add(kind, ground(p), rnd() * 6, (0.7 + rnd() * 0.3) * natureScale(kind));
          }
        if (rnd() < 0.5) await batch.add("props/Bucket_Wooden_1", ground(local(gx - side * 0.4, hd + 0.5)), rnd() * 6);
        this.blocked.push({ x: c.x, z: c.z, r: Math.max(1.6, hd) });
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
    // Lý Sơn garlic: raised beds of sandy soil, rows of blue-green shoots
    const mats: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    for (let row = -D / 2 + 1.6; row < D / 2 - 1; row += 1.1)
      for (let t = -W / 2 + 1.2; t < W / 2 - 0.8; t += 0.42) {
        const x = fx + t + (rnd() - 0.5) * 0.12, z = fz + row + (rnd() - 0.5) * 0.1;
        const s = 0.8 + rnd() * 0.45;
        q.setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.15, rnd() * 6.28, (rnd() - 0.5) * 0.15));
        mats.push(new THREE.Matrix4().compose(v.set(x, this.h(x, z) - 0.02, z), q, sc.set(s, s * (0.85 + rnd() * 0.3), s)));
      }
    const garlic = new THREE.InstancedMesh(garlicGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), mats.length);
    mats.forEach((m, i) => garlic.setMatrixAt(i, m));
    garlic.receiveShadow = true;
    garlic.computeBoundingSphere();
    this.group.add(garlic);
    // pale sandy beds under the rows (the island farmers spread white coral sand on their garlic fields)
    const bedMat = new THREE.MeshStandardMaterial({ color: 0xe6dcc2, roughness: 1 });
    for (let row = -D / 2 + 1.6; row < D / 2 - 1; row += 1.1) {
      // a strip draped over the ground (1 m segments) so it never sinks into the slope
      const g = new THREE.PlaneGeometry(W - 2, 0.6, Math.ceil(W - 2), 1);
      g.rotateX(-Math.PI / 2);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = fx + pos.getX(i), z = fz + row + pos.getZ(i);
        pos.setXYZ(i, x, this.h(x, z) + 0.035, z);
      }
      g.computeVertexNormals();
      const bed = new THREE.Mesh(g, bedMat);
      bed.receiveShadow = true;
      this.group.add(bed);
    }
    await batch.add("medieval/Prop_Wagon", new THREE.Vector3(fx + W / 2 + 4, this.h(fx + W / 2 + 4, fz), fz), 0.4);
    this.blocked.push({ x: fx, z: fz, r: Math.hypot(W, D) / 2 + 1 });
  }

  /**
   * Cobbled centre strip along each road: rock-path tiles laid end to end, aligned with the road and tilted to the
   * terrain, so the road reads as one continuous path instead of scattered clumps. The dirt verge is painted by
   * Terrain (soft-edged); the stones skip the paved village square, the beach and overlaps at junctions.
   */
  private async buildPaths(batch: StaticBatch) {
    const rnd = mulberry32(7);
    const stones = ["nature/RockPath_Round_Small_1", "nature/RockPath_Round_Small_2", "nature/RockPath_Round_Small_3"];
    const STEP = 1.3; // tiles are ~1.4 m long along their local z
    const laid: { x: number; z: number }[] = [];
    const nrm = new THREE.Vector3(), q = new THREE.Quaternion(), qy = new THREE.Quaternion(), m = new THREE.Matrix4();
    const origin = new THREE.Vector3();
    for (const road of ROADS) {
      // walk the polyline at a constant spacing, carrying the remainder across corners so joints don't bunch up
      let carry = 0;
      for (let i = 1; i < road.length; i++) {
        const [ax, az] = road[i - 1], [bx, bz] = road[i];
        const len = Math.hypot(bx - ax, bz - az);
        const yaw = Math.atan2(bx - ax, bz - az);
        let t = carry;
        for (; t < len; t += STEP) {
          const k = t / len;
          const x = ax + (bx - ax) * k, z = az + (bz - az) * k;
          if (this.terrain.coastAt(x, z) < 2) continue;
          if (Math.hypot(x - PLACES.village.x, z - PLACES.village.z) < 7.6) continue; // paved square
          if (laid.some((p) => Math.hypot(p.x - x, p.z - z) < STEP * 0.8)) continue; // road junctions
          laid.push({ x, z });
          // two lanes of tiles, the second staggered by half a tile so the joints don't line up
          const px = Math.cos(yaw), pz = -Math.sin(yaw); // perpendicular to the road
          const dx = Math.sin(yaw), dz = Math.cos(yaw); // along the road
          for (const [side, along] of [[-0.55, 0], [0.55, STEP / 2]]) {
            const sx = x + px * side + dx * along, sz = z + pz * side + dz * along;
            // sit on the lowest corner so no edge floats, and follow the slope
            const y = Math.min(this.h(sx, sz), this.h(sx + 0.5, sz), this.h(sx - 0.5, sz), this.h(sx, sz + 0.6), this.h(sx, sz - 0.6)) - 0.03;
            this.terrain.normalAt(sx, sz, nrm);
            q.setFromUnitVectors(up, nrm).multiply(qy.setFromAxisAngle(up, yaw + (rnd() < 0.5 ? 0 : Math.PI) + (rnd() - 0.5) * 0.25));
            const s = 0.95 + rnd() * 0.15;
            m.compose(origin.set(sx, y, sz), q, new THREE.Vector3(s, s, s));
            this.nature.addPathStone(stones[Math.floor(rnd() * stones.length)], m.clone());
          }
        }
        carry = t - len;
      }
    }
  }
}
