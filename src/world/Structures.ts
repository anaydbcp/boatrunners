// Player-built structures: turns each shared Structure record into kit pieces, colliders, and gameplay hooks
// (crafting stations, harvestable gardens, settlers' homes). Also builds the translucent "ghost" for placement.
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import { BP as BLUEPRINTS, type BlueprintId, type Structure } from "../../shared/buildings";
import { composeHouse, DEFAULT_CONV, houseShell, raisedFooting, StaticBatch } from "./Builder";
import { mergeStatic } from "./mergeStatic";
import type { Terrain } from "./Terrain";
import { waveHeight } from "./waves";

const up = new THREE.Vector3(0, 1, 0);
const DOCK_DECK = 1.25;

type Piece = [path: string, x: number, y: number, z: number, yaw: number, scale?: number];

/** Kit pieces per blueprint, in the structure's local frame (front = +z). */
function pieces(kind: BlueprintId): Piece[] {
  switch (kind) {
    case "fence":
      return [["medieval/Prop_WoodenFence_Single", 0, 0, 0, 0]];
    case "lamp":
      return [["medieval/Corner_Exterior_Wood", 0, 0, 0, 0], ["props/Lantern_Wall", 0, 1.55, 0.1, 0]];
    case "stall":
      return [["props/Stall_Empty", 0, 0, 0, 0], ["props/FarmCrate_Apple", 1.3, 0, 0.6, 0.3]];
    case "garden":
      return [
        ["medieval/Prop_WoodenFence_Single", 0, 0, 1.8, 0], ["medieval/Prop_WoodenFence_Single", 0, 0, -1.8, 0],
        ["medieval/Prop_WoodenFence_Single", 1.8, 0, 0, Math.PI / 2], ["medieval/Prop_WoodenFence_Single", -1.8, 0, 0, Math.PI / 2],
        ["nature/Bush_Common_Flowers", -0.7, 0, -0.6, 0, 0.6], ["nature/Bush_Common_Flowers", 0.7, 0, 0.5, 1.2, 0.55], ["nature/Bush_Common_Flowers", -0.4, 0, 0.9, 2.1, 0.5],
      ];
    case "hearth": {
      const p: Piece[] = [["props/Cauldron", 0, 0, 0, 0, 0.9]];
      for (let i = 0; i < 9; i++) p.push(["nature/Pebble_Round_1", Math.cos((i / 9) * Math.PI * 2) * 1, 0, Math.sin((i / 9) * Math.PI * 2) * 1, i, 1.3]);
      return p;
    }
    case "workbench":
      return [["props/Workbench", 0, 0, 0, 0], ["props/Axe_Bronze", 0.55, 0.92, 0.1, Math.PI / 2]];
    case "anvil":
      return [["props/Anvil_Log", 0, 0, 0, 0], ["props/Whetstone", 1.2, 0, -0.1, -0.5]];
    case "maptable":
      return [["props/Table_Large", 0, 0, 0, 0], ["props/Scroll_1", -0.5, 0.815, 0.1, 0.3], ["props/Book_Stack_1", 0.8, 0.815, 0.1, 0.5]];
    case "trap":
      return [["medieval/Corner_Exterior_Wood", 0, -2.7, 0, 0], ["props/Cage_Small", 0.4, -0.45, 0, 0.4, 0.65], ["props/Rope_1", 0.08, 0.9, 0.12, 0]];
    case "dock": {
      const p: Piece[] = [];
      for (const x of [-1, 1]) for (const z of [-1, 1]) p.push(["medieval/Floor_WoodDark", x, 0, z, 0]);
      for (const x of [-2, 2]) for (const z of [-2, 2]) p.push(["medieval/Corner_Exterior_Wood", x, -3, z, 0]);
      return p;
    }
    default:
      return [];
  }
}

/** The guild notice board: a roofed frame with pinned contracts (procedural: the kit has no boards). */
function noticeBoard(): THREE.Group {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x6b4a2b, roughness: 0.9 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x3e2a18, roughness: 0.9 });
  for (const x of [-1.05, 1.05]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.6, 0.14), dark);
    post.position.set(x, 1.3, 0);
    g.add(post);
  }
  const board = new THREE.Mesh(new THREE.BoxGeometry(2, 1.2, 0.08), wood);
  board.position.set(0, 1.55, 0);
  g.add(board);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.08, 0.7), new THREE.MeshStandardMaterial({ color: 0x8e3b22, roughness: 0.8 }));
  roof.position.set(0, 2.62, 0);
  roof.rotation.x = -0.15;
  g.add(roof);
  const colors = [0xf1e6c8, 0xe9dcb4, 0xf6efd8, 0xead7a8];
  for (let i = 0; i < 7; i++) {
    const note = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.42), new THREE.MeshStandardMaterial({ color: colors[i % 4], roughness: 1 }));
    note.position.set(-0.75 + (i % 4) * 0.5 + (i > 3 ? 0.25 : 0), i > 3 ? 1.3 : 1.78, 0.05);
    note.rotation.z = ((i * 37) % 10) / 60 - 0.08;
    g.add(note);
    const pin = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 4), new THREE.MeshStandardMaterial({ color: 0xc8261e }));
    pin.position.set(note.position.x, note.position.y + 0.17, 0.07);
    g.add(pin);
  }
  g.traverse((o) => ((o as THREE.Mesh).isMesh ? (((o as THREE.Mesh).castShadow = true), ((o as THREE.Mesh).receiveShadow = true)) : 0));
  return mergeStatic(g) as THREE.Group;
}

export interface BuiltStructure {
  s: Structure;
  group: THREE.Group;
  body: ReturnType<Physics["world"]["createRigidBody"]> | null;
  base: number;
  glow: THREE.Sprite | null;
  /** a home on level ground you can walk into (open door, hollow walls; Interiors furnishes it) */
  walkIn?: boolean;
  /** its ground floor's height above `base` (boarded over the high side of a gentle slope) */
  floorY?: number;
}

const HOUSE_DIMS = { hut: { w: 2, d: 3, floors: 1 }, house: { w: 3, d: 4, floors: 2 } } as const;

let glowTex: THREE.Texture | null = null;
function glowSprite() {
  if (!glowTex) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,210,140,1)");
    grad.addColorStop(0.3, "rgba(255,170,80,.5)");
    grad.addColorStop(1, "rgba(255,150,60,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    glowTex = new THREE.CanvasTexture(c);
  }
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  sp.scale.setScalar(2.2);
  return sp;
}

export class Structures {
  readonly group = new THREE.Group();
  readonly built = new Map<string, BuiltStructure>();

  constructor(
    scene: THREE.Scene,
    private terrain: Terrain,
    private assets: Assets,
    private physics: Physics,
  ) {
    this.group.name = "structures";
    scene.add(this.group);
  }

  /** Ground height a structure sits at: the lowest corner of its footprint (docks: fixed deck height). */
  baseY(kind: BlueprintId, x: number, z: number, yaw = 0) {
    if (BLUEPRINTS[kind].water) return 0;
    const r = BLUEPRINTS[kind].r * 0.6;
    let h = Infinity;
    for (const [ox, oz] of [[0, 0], [r, r], [-r, r], [r, -r], [-r, -r]]) h = Math.min(h, this.terrain.heightAt(x + ox, z + oz));
    // a home on a slope is raised on a stone plinth until its floor clears the uphill side (so every home can be
    // walked into: see footing())
    const lift = this.floorLift(kind, h, yaw, x, z);
    return lift !== null && lift > 0.26 ? h + lift - 0.26 : h;
  }

  /** The plinth and front steps under a raised home (Builder.raisedFooting), in its local frame. */
  footing(kind: BlueprintId, base: number, yaw: number, x: number, z: number) {
    if (kind !== "hut" && kind !== "house") return null;
    const c = Math.cos(yaw), n = Math.sin(yaw);
    return raisedFooting(HOUSE_DIMS[kind], this.floorY(kind, base, yaw, x, z), (lx, lz) => base - this.terrain.heightAt(x + lx * c + lz * n, z - lx * n + lz * c));
  }

  /** Is this home's site level enough to walk into (the floor isn't buried under the uphill side)? */
  walkIn(kind: BlueprintId, base: number, yaw: number, x: number, z: number) {
    const lift = this.floorLift(kind, base, yaw, x, z);
    return lift !== null && lift < 0.3;
  }

  /** How far the ground inside a home's footprint rises above its base (null: not a home). */
  floorLift(kind: BlueprintId, base: number, yaw: number, x: number, z: number): number | null {
    if (kind !== "hut" && kind !== "house") return null;
    let top = base;
    const { w, d } = HOUSE_DIMS[kind];
    const c = Math.cos(yaw), n = Math.sin(yaw);
    for (const [lx, lz] of [[-w, -d], [w, -d], [-w, d], [w, d], [0, 0]]) {
      const hx = x + lx * 0.9 * c + lz * 0.9 * n, hz = z - lx * 0.9 * n + lz * 0.9 * c;
      top = Math.max(top, this.terrain.heightAt(hx, hz));
    }
    return top - base;
  }

  /** Ground-floor height for a walk-in home (just over the highest ground inside), else 0. */
  floorY(kind: BlueprintId, base: number, yaw: number, x: number, z: number) {
    return this.walkIn(kind, base, yaw, x, z) ? (this.floorLift(kind, base, yaw, x, z) ?? 0) + 0.04 : 0;
  }

  /** Can `kind` go here? Land: dry and fairly flat. Dock: over shallow water. */
  valid(kind: BlueprintId, x: number, z: number, t: number): boolean {
    const bp = BLUEPRINTS[kind];
    const h = this.terrain.heightAt(x, z);
    if (bp.water) {
      const depth = waveHeight(x, z, t) - h;
      return depth > 0.2 && depth < 5;
    }
    if (h < 0.35) return false;
    const r = bp.r * 0.7;
    let lo = Infinity, hi = -Infinity;
    for (const [ox, oz] of [[r, r], [-r, r], [r, -r], [-r, -r], [0, 0]]) {
      const hh = this.terrain.heightAt(x + ox, z + oz);
      lo = Math.min(lo, hh);
      hi = Math.max(hi, hh);
    }
    if (hi - lo > (bp.home ? 1.6 : 0.9)) return false;
    // keep clear of other buildings (fences may line up end to end)
    for (const b of this.built.values()) {
      const other = BLUEPRINTS[b.s.kind];
      const gap = kind === "fence" && b.s.kind === "fence" ? 0.4 : (bp.r + other.r) * 0.8;
      if (Math.hypot(b.s.x - x, b.s.z - z) < gap) return false;
    }
    return true;
  }

  private async makeGroup(kind: BlueprintId, base: number, yaw: number, x: number, z: number) {
    if (kind === "noticeboard") return this.placedBoard(base, yaw, x, z);
    const batch = new StaticBatch(this.assets);
    await this.fill(batch, kind, base, yaw, x, z);
    return batch.build(`structure:${kind}`);
  }

  private placedBoard(base: number, yaw: number, x: number, z: number) {
    const g = new THREE.Group();
    const b = noticeBoard();
    g.add(b);
    g.position.set(x, base, z);
    g.rotation.y = yaw;
    return g;
  }

  /** Queue one structure's pieces into a batch (many structures can share one batch: one set of draw calls). */
  private async fill(batch: StaticBatch, kind: BlueprintId, base: number, yaw: number, x: number, z: number) {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, base, z), new THREE.Quaternion().setFromAxisAngle(up, yaw), new THREE.Vector3(1, 1, 1));
    if (kind === "hut" || kind === "house") {
      const big = kind === "house";
      const spec = { w: big ? 3 : 2, d: big ? 4 : 3, floors: big ? 2 : 1, wall: big ? "UnevenBrick" : "Plaster", upper: "Plaster", chimney: true, seed: Math.floor(x * 31 + z * 17), open: this.walkIn(kind, base, yaw, x, z), floorY: this.floorY(kind, base, yaw, x, z) } as const;
      // stone footing so a sloped site doesn't leave the floor hanging
      for (let i = 0; i < spec.w; i++)
        for (let j = 0; j < spec.d; j++) batch.add("medieval/Floor_UnevenBrick", new THREE.Vector3(-spec.w + 1 + i * 2, -0.02, -spec.d + 1 + j * 2), 0, 1, m);
      await composeHouse(batch, { ...spec }, m, DEFAULT_CONV);
      for (const p of this.footing(kind, base, yaw, x, z)?.pieces ?? []) batch.addScaled(p.path, p.pos, p.yaw, p.scale, m);
    } else {
      const deck = kind === "dock" ? DOCK_DECK : 0;
      for (const [path, px, py, pz, pyaw, sc] of pieces(kind)) batch.add(path, new THREE.Vector3(px, py + deck, pz), pyaw, sc ?? 1, m);
    }
  }

  async add(s: Structure): Promise<BuiltStructure> {
    const base = this.baseY(s.kind, s.x, s.z, s.yaw);
    const group = await this.makeGroup(s.kind, base, s.yaw, s.x, s.z);
    this.group.add(group);
    return this.register(s, base, group);
  }

  /** Many fixed structures (a whole town) merged into one batch: a handful of draw calls instead of hundreds. */
  async addMany(list: Structure[]): Promise<BuiltStructure[]> {
    const batch = new StaticBatch(this.assets);
    const bases = list.map((s) => this.baseY(s.kind, s.x, s.z, s.yaw));
    await Promise.all(list.map((s, i) => (s.kind === "noticeboard" ? null : this.fill(batch, s.kind, bases[i], s.yaw, s.x, s.z))));
    const group = await batch.build("structures:batch");
    list.forEach((s, i) => s.kind === "noticeboard" && group.add(this.placedBoard(bases[i], s.yaw, s.x, s.z)));
    this.group.add(group);
    return list.map((s, i) => this.register(s, bases[i], group));
  }

  private register(s: Structure, base: number, group: THREE.Group): BuiltStructure {
    const body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    const q = new THREE.Quaternion().setFromAxisAngle(up, s.yaw);
    const box = (hx: number, hy: number, hz: number, cy: number) =>
      this.physics.world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(s.x, base + cy, s.z).setRotation(q), body);
    const walkIn = this.walkIn(s.kind, base, s.yaw, s.x, s.z);
    switch (s.kind) {
      case "hut":
      case "house":
        if (walkIn) {
          for (const [bx, by, bz, ex, ey, ez] of houseShell({ ...HOUSE_DIMS[s.kind], floorY: this.floorY(s.kind, base, s.yaw, s.x, s.z) })) {
            const c = new THREE.Vector3(bx, by, bz).applyQuaternion(q);
            this.physics.world.createCollider(R.ColliderDesc.cuboid(ex, ey, ez).setTranslation(s.x + c.x, base + c.y, s.z + c.z).setRotation(q), body);
          }
          for (const bx of this.footing(s.kind, base, s.yaw, s.x, s.z)?.boxes ?? []) {
            const c = bx.c.clone().applyQuaternion(q);
            this.physics.world.createCollider(R.ColliderDesc.cuboid(bx.h.x, bx.h.y, bx.h.z).setTranslation(s.x + c.x, base + c.y, s.z + c.z).setRotation(q.clone().multiply(bx.q)), body);
          }
        } else if (s.kind === "hut") box(2, 1.8, 3, 1.8);
        else box(3, 3.4, 4, 3.4);
        break;
      case "dock": box(2, 0.12, 2, DOCK_DECK - 0.1); break;
      case "trap": box(0.15, 1.2, 0.15, 0.2); break;
      case "noticeboard": box(1.15, 1.3, 0.12, 1.3); break;
      case "fence": box(1.03, 0.45, 0.08, 0.45); break;
      case "lamp": box(0.12, 1.5, 0.12, 1.5); break;
      case "garden": box(1.85, 0.45, 1.85, 0.45); break;
      default: box(BLUEPRINTS[s.kind].r * 0.7, 0.5, 0.5, 0.5);
    }
    let glow: THREE.Sprite | null = null;
    if (s.kind === "lamp" || s.kind === "hearth") {
      glow = glowSprite();
      glow.position.copy(new THREE.Vector3(0, s.kind === "lamp" ? 2.35 : 0.35, s.kind === "lamp" ? 0.95 : 0).applyQuaternion(q).add(new THREE.Vector3(s.x, base, s.z)));
      if (s.kind === "hearth") glow.scale.setScalar(1.6);
      this.group.add(glow);
    }
    const b: BuiltStructure = { s, group, body, base, glow, walkIn, floorY: walkIn ? this.floorY(s.kind, base, s.yaw, s.x, s.z) : 0 };
    this.built.set(s.id, b);
    return b;
  }

  remove(id: string) {
    const b = this.built.get(id);
    if (!b) return;
    b.glow?.removeFromParent();
    if (b.body) this.physics.world.removeRigidBody(b.body);
    this.built.delete(id);
    // a shared (batched) group goes once nothing built from it is left
    if (![...this.built.values()].some((o) => o.group === b.group)) b.group.removeFromParent();
  }

  /** Lamps glow at night. */
  setNight(n: number) {
    for (const b of this.built.values()) if (b.glow) b.glow.material.opacity = b.s.kind === "hearth" ? 0.55 + 0.45 * n : 0.15 + 0.85 * n;
  }

  /** A see-through preview of `kind` for placement (green/red tint set with setGhostValid). */
  async ghost(kind: BlueprintId): Promise<THREE.Group> {
    const g = await this.makeGroup(kind, 0, 0, 0, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0x66ff88, transparent: true, opacity: 0.38, depthWrite: false });
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.material = mat;
        m.castShadow = false;
      }
    });
    g.userData.mat = mat;
    return g;
  }
}
