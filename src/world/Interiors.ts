// Walk-in houses: furniture inside the homes you can enter (open door, hollow walls; see Builder.houseShell).
// Only the houses near the player are furnished: each one's props are merged into a small batch (a few draw calls)
// with simple colliders for the big pieces, built when you come within ~24 m and dropped again when you leave.
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import { houseDoorX, StaticBatch } from "./Builder";
import { mulberry32 } from "./noise";

/** A house to furnish: centre, floor height, facing (door on local +z), size in 2 m tiles. */
export interface Home {
  key: string;
  x: number;
  z: number;
  base: number;
  yaw: number;
  w: number;
  d: number;
  floors: number;
  seed: number;
  /** ground-floor height above `base` */
  floorY?: number;
}

/** [model, x, y, z, yaw, collider half-extents (x, height, z) or none] in the house's local frame. */
type Prop = [string, number, number, number, number, [number, number, number]?];

const up = new THREE.Vector3(0, 1, 0);
const NEAR = 24, FAR = 40, MAX_BUILT = 6;

/**
 * Furniture for a room of `w` x `d` tiles with the door at houseDoorX(w) on the +z wall. Two layouts: the one-room
 * cottage (bed, chest, cabinet, a stool by the fire) and the big house's hall (dining table with chairs, bookcase,
 * dresser, a cooking pot by the hearth and a bed by the front window). The lane in from the door, and the arc the
 * door swings through (Doors.ts: about 1.2 m into the room from its hinge 0.55 m left of the doorway), are kept clear.
 */
function layout(h: Home): Prop[] {
  const rnd = mulberry32(h.seed * 9973 + 7);
  const W = h.w * 2, D = h.d * 2;
  const bed = rnd() < 0.5 ? "props/Bed_Twin1" : "props/Bed_Twin2";
  const iw = W / 2 - 0.25, id = D / 2 - 0.25; // inner half extents
  if (h.d <= 2) {
    // a little one-room house 4 m deep (the castle villages): bed in the back corner away from the door, a chest
    // at its foot, a cabinet on the far wall; wider ones get a table or a cauldron too. The door (houseDoorX: +1 m,
    // or the middle for 3 tiles) swings through x ≈ door-0.7..door+0.6, z > 0.8: all of it kept clear.
    const door = houseDoorX(h.w);
    const p: Prop[] = [
      [bed, -iw + 0.95, 0, -id + 1.22, 0, [0.94, 0.4, 1.2]],
      ["props/Nightstand_Shelf", -iw + 2.3, 0, -id + 0.22, 0, [0.35, 0.6, 0.2]],
      ["props/CandleStick", -iw + 2.25, 1.21, -id + 0.2, 0.3],
      ["props/Chest_Wood", -iw + 0.7, 0, id - 0.45, Math.PI, [0.64, 0.35, 0.38]],
      ["props/Shelf_Simple", -iw - 0.05, 1.55, 0.95, Math.PI / 2],
      ["props/BookGroup_Small_1", -iw + 0.15, 1.66, 0.95, Math.PI / 2],
      ["props/Cabinet", iw - 0.2, 0, -0.35, -Math.PI / 2, [0.68, 0.5, 0.18]],
      ["props/Pot_1", iw - 0.2, 1.0, -0.6, 0.4],
      ["props/Mug", iw - 0.2, 1.0, -0.05, 1.2],
    ];
    if (iw - 0.75 > door + 0.9) p.push(["props/Barrel", iw - 0.4, 0, id - 0.45, rnd() * 6, [0.35, 0.45, 0.35]]);
    if (h.w >= 4) {
      p.push(
        ["props/Table_Large", 0.9, 0, -0.9, 0, [1.42, 0.4, 0.55]],
        ["props/Chair_1", 0.3, 0, 0.1, Math.PI],
        ["props/Chair_1", 1.5, 0, 0.1, Math.PI],
        ["props/Table_Plate", 0.4, 0.815, -0.75, 0],
        ["props/CandleStick_Triple", 1.3, 0.815, -0.95, 0],
      );
    } else if (h.w === 3) {
      p.push(["props/Cauldron", 1.55, 0, -1.15, rnd() * 6, [0.5, 0.4, 0.47]], ["props/Stool", 0.95, 0, -0.2, rnd() * 6]);
    } else if (rnd() < 0.6) p.push(["props/Peg_Rack", 0.55, 1.6, -id - 0.05, 0]);
    if (rnd() < 0.5) p.push(["props/Bag", -iw + 1.6, 0, id - 0.4, rnd() * 6]);
    return p;
  }
  if (h.w <= 2) {
    // cottage: door at x = +1 on the front wall
    const p: Prop[] = [
      [bed, -iw + 0.95, 0, -id + 1.22, 0, [0.94, 0.4, 1.2]],
      ["props/Nightstand_Shelf", 0.55, 0, -id + 0.22, 0, [0.35, 0.6, 0.2]],
      ["props/CandleStick", 0.5, 1.21, -id + 0.2, 0.3],
      ["props/Chest_Wood", -iw + 0.7, 0, -id + 2.85, 0, [0.64, 0.35, 0.38]],
      ["props/Cabinet", iw - 0.2, 0, -id + 1.4, -Math.PI / 2, [0.68, 0.5, 0.18]],
      ["props/Pot_1", iw - 0.2, 1.0, -id + 1.1, 0.4],
      ["props/Mug", iw - 0.2, 1.0, -id + 1.7, 1.2],
      ["props/Shelf_Simple", -iw - 0.05, 1.55, id - 1.3, Math.PI / 2],
      ["props/BookGroup_Small_1", -iw + 0.15, 1.66, id - 1.3, Math.PI / 2],
      ["props/Barrel", -iw + 0.4, 0, id - 0.45, rnd() * 6, [0.35, 0.45, 0.35]],
      ["props/Stool", 0.2, 0, -id + 2.4, rnd() * 6],
      ["props/Bucket_Wooden_1", -iw + 0.35, 0, id - 1.1, rnd() * 6],
    ];
    if (rnd() < 0.6) p.push(["props/Peg_Rack", 0.9, 1.6, -id - 0.05, 0]);
    if (rnd() < 0.5) p.push(["props/Bag", -iw + 1.35, 0, id - 0.4, rnd() * 6]);
    return p;
  }
  // townhouse hall: door at x = 0
  const p: Prop[] = [
    ["props/Table_Large", 0, 0, -0.6, 0, [1.42, 0.4, 0.55]],
    ["props/Chair_1", -0.7, 0, 0.45, Math.PI],
    ["props/Chair_1", 0.7, 0, 0.45, Math.PI],
    ["props/Chair_1", -0.7, 0, -1.65, 0],
    ["props/Chair_1", 0.7, 0, -1.65, 0],
    ["props/Table_Plate", -0.55, 0.815, -0.45, 0],
    ["props/Table_Plate", 0.55, 0.815, -0.45, 0],
    ["props/Mug", 0.1, 0.815, -0.75, 0.5],
    ["props/CandleStick_Triple", -0.1, 0.815, -0.6, 0],
    ["props/Bookcase_2", -iw + 0.95, 0, -id + 0.22, 0, [0.73, 1.25, 0.22]],
    ["props/Cabinet", iw - 0.9, 0, -id + 0.2, 0, [0.68, 0.5, 0.18]],
    ["props/CandleStick", iw - 0.6, 1.0, -id + 0.2, 0],
    ["props/Vase_2", iw - 1.25, 1.0, -id + 0.2, 0],
    // (the bed runs along the left wall, its head to the front: clear of the door's swing, x > -0.75 by the door)
    [bed, -iw + 0.95, 0, id - 1.22, Math.PI, [0.94, 0.4, 1.2]],
    ["props/Chest_Wood", iw - 0.4, 0, -0.9, -Math.PI / 2, [0.64, 0.35, 0.38]],
    ["props/Cauldron", iw - 0.6, 0, id - 0.65, rnd() * 6, [0.5, 0.4, 0.47]],
    ["props/Shelf_Small_Bottles", iw + 0.05, 1.35, 1.2, -Math.PI / 2],
    ["props/Barrel", iw - 0.4, 0, 1.6, rnd() * 6, [0.35, 0.45, 0.35]],
    ["props/Shelf_Simple", -iw - 0.05, 1.6, -0.6, Math.PI / 2],
    ["props/BookGroup_Small_1", -iw + 0.15, 1.71, -0.4, Math.PI / 2],
  ];
  if (h.floors > 1) p.push(["props/Chandelier", 0, 3.0, -0.6, 0]);
  if (rnd() < 0.5) p.push(["props/Bag", iw - 0.45, 0, 0.3, rnd() * 6]);
  return p;
}

interface Built {
  /** where its wooden chest stands (world; the chest's front faces `yaw`) */
  chest: { pos: THREE.Vector3; yaw: number } | null;
  group: THREE.Group | null;
  body: ReturnType<Physics["world"]["createRigidBody"]> | null;
  loading: boolean;
  gone: boolean;
}

export class Interiors {
  readonly group = new THREE.Group();
  private built = new Map<string, Built>();
  private timer = 0;
  /** the homes within ~45 m of the player (refreshed with the furniture), for inside() */
  private close: Home[] = [];

  constructor(
    scene: THREE.Scene,
    private assets: Assets,
    private physics: Physics,
    /** every walk-in house in the world right now */
    private homes: () => Home[],
  ) {
    this.group.name = "interiors";
    scene.add(this.group);
  }

  update(dt: number, player: THREE.Vector3) {
    if ((this.timer -= dt) > 0) return;
    this.timer = 0.5;
    const homes = this.homes();
    const near: { h: Home; d: number }[] = [];
    this.close = [];
    for (const h of homes) {
      const d = Math.hypot(h.x - player.x, h.z - player.z);
      if (d < NEAR) near.push({ h, d });
      if (d < 45) this.close.push(h);
    }
    near.sort((a, b) => a.d - b.d);
    for (const { h } of near.slice(0, MAX_BUILT)) if (!this.built.has(h.key)) void this.build(h);
    // drop the ones left behind (or whose house was taken down)
    for (const [key, b] of this.built) {
      const h = homes.find((o) => o.key === key);
      if (!h || Math.hypot(h.x - player.x, h.z - player.z) > FAR) this.drop(key, b);
    }
  }

  /** The chests in the furnished houses round the player, by house. */
  chests(): { key: string; pos: THREE.Vector3; yaw: number }[] {
    const out: { key: string; pos: THREE.Vector3; yaw: number }[] = [];
    for (const [key, b] of this.built) if (b.chest && b.group) out.push({ key, ...b.chest });
    return out;
  }

  /** Is (x, z) under the roof of one of the houses near the player (with `y`, also below its eaves)? */
  inside(x: number, z: number, y?: number) {
    for (const h of this.close) {
      const dx = x - h.x, dz = z - h.z;
      const c = Math.cos(h.yaw), s = Math.sin(h.yaw);
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      if (Math.abs(lx) < h.w + 0.1 && Math.abs(lz) < h.d + 0.1 && (y === undefined || (y > h.base - 1 && y < h.base + h.floors * 3 + 0.5))) return true;
    }
    return false;
  }

  private async build(h: Home) {
    const b: Built = { chest: null, group: null, body: null, loading: true, gone: false };
    this.built.set(h.key, b);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(h.x, h.base + (h.floorY ?? 0), h.z), new THREE.Quaternion().setFromAxisAngle(up, h.yaw), new THREE.Vector3(1, 1, 1));
    const batch = new StaticBatch(this.assets);
    const props = layout(h);
    const chest = props.find((p) => p[0] === "props/Chest_Wood");
    if (chest) b.chest = { pos: new THREE.Vector3(chest[1], chest[2], chest[3]).applyMatrix4(m), yaw: h.yaw + chest[4] };
    const door = houseDoorX(h.w);
    for (const [path, x, y, z, yaw] of props) batch.add(path, new THREE.Vector3(x, y, z), yaw, 1, m);
    // a rug of dark boards in front of the door, so the threshold reads as a way in
    batch.add("medieval/Floor_WoodDark_Half3", new THREE.Vector3(door, 0.012, h.d), 0, 1, m);
    let group: THREE.Group;
    try {
      group = await batch.build(`interior:${h.key}`);
    } catch {
      this.built.delete(h.key);
      return;
    }
    b.loading = false;
    if (b.gone) {
      disposeGroup(group);
      return;
    }
    group.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = false) : 0));
    this.group.add(group);
    b.group = group;
    // furniture you bump into instead of walking through
    const q = new THREE.Quaternion().setFromAxisAngle(up, h.yaw);
    const body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    for (const [, x, y, z, yaw, box] of props) {
      if (!box) continue;
      const c = new THREE.Vector3(x, y + box[1], z).applyMatrix4(m);
      const qq = q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(up, yaw));
      this.physics.world.createCollider(R.ColliderDesc.cuboid(box[0], box[1], box[2]).setTranslation(c.x, c.y, c.z).setRotation(qq), body);
    }
    b.body = body;
  }

  private drop(key: string, b: Built) {
    this.built.delete(key);
    b.gone = true;
    if (b.group) disposeGroup(b.group);
    if (b.body) this.physics.world.removeRigidBody(b.body);
  }

  dispose() {
    for (const [k, b] of this.built) this.drop(k, b);
  }
}

/** Merged interior geometry is ours alone (the materials are the kit's shared ones). */
function disposeGroup(g: THREE.Group) {
  g.removeFromParent();
  g.traverse((o) => (o as THREE.Mesh).isMesh && (o as THREE.Mesh).geometry.dispose());
}
