// Front doors of the walk-in houses: E opens or shuts one (it swings, and its collider swings with it). Every door
// leaf is an instance of the kit's Door_1_Round (one draw call per model part for all of them), synced from the
// same list of homes Interiors furnishes. A door won't shut on someone standing in its way, and it can always be
// opened again from either side, so nobody gets shut in.
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import { houseDoorX } from "./Builder";
import type { Home } from "./Interiors";

const PATH = "medieval/Door_1_Round";
/** how far an open door stands swung into the room (rad; furniture is kept clear of this arc, see Interiors) */
export const DOOR_OPEN = 1.7;
const SWING = 3.2; // rad/s
const up = new THREE.Vector3(0, 1, 0);

export interface Door {
  key: string;
  /** hinge (world) and the closed leaf's yaw (the leaf runs along its local +x from the hinge) */
  hinge: THREE.Vector3;
  yaw: number;
  open: boolean;
  ang: number;
  body: ReturnType<Physics["world"]["createRigidBody"]>;
  slot: number;
}

export class Doors {
  private doors = new Map<string, Door>();
  private list: Door[] = [];
  private meshes: THREE.InstancedMesh[] = [];
  private parts: { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; matrix: THREE.Matrix4 }[] | null = null;
  private cap = 0;
  private dirty = true;
  private timer = 0;
  private tmp = new THREE.Matrix4();
  readonly group = new THREE.Group();

  constructor(
    scene: THREE.Scene,
    assets: Assets,
    private physics: Physics,
    private homes: () => Home[],
  ) {
    this.group.name = "doors";
    scene.add(this.group);
    void assets.model(PATH).then((m) => {
      this.parts = m.parts;
      this.dirty = true;
    });
  }

  /** The door a player at `p` (looking along `dir`) could reach: within ~2.2 m of the leaf's middle, either side. */
  nearest(p: THREE.Vector3, dir?: THREE.Vector3, maxD = 2.2): Door | null {
    let best: Door | null = null, bs = Infinity;
    for (const d of this.list) {
      const c = this.centre(d);
      const dx = c.x - p.x, dz = c.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist > maxD || Math.abs(c.y - p.y) > 2.2) continue;
      const facing = dir && dist > 0.01 ? (dx * dir.x + dz * dir.z) / dist : 1;
      if (facing < -0.2) continue;
      const score = dist - facing * 0.5;
      if (score < bs) {
        bs = score;
        best = d;
      }
    }
    return best;
  }

  /** How far `p` is from the middle of the doorway (across the ground). */
  distTo(d: Door, p: THREE.Vector3) {
    const c = this.centre(d);
    return Math.hypot(c.x - p.x, c.z - p.z);
  }

  /** The middle of the doorway (where the leaf is when shut), world. */
  private centre(d: Door) {
    return new THREE.Vector3(0.55, 1.1, 0).applyAxisAngle(up, d.yaw).add(d.hinge);
  }

  /** Is `p` standing where the door swings (so it mustn't shut on them)? */
  inSwing(d: Door, p: THREE.Vector3, pad = 0.35) {
    const dx = p.x - d.hinge.x, dz = p.z - d.hinge.z;
    const c = Math.cos(-d.yaw), s = Math.sin(-d.yaw);
    const lx = dx * c + dz * s, lz = -dx * s + dz * c; // into the leaf's frame (x along the shut leaf, -z into the room)
    return lx > -pad && lx < 1.1 + pad && lz > -1.15 - pad && lz < pad && Math.abs(p.y - d.hinge.y - 1) < 2;
  }

  set(key: string, open: boolean) {
    const d = this.doors.get(key);
    if (d) d.open = open;
  }

  /** Keep up with the homes there are, and swing doors toward open/shut. */
  update(dt: number) {
    if ((this.timer -= dt) <= 0) {
      this.timer = 1;
      this.sync();
    }
    for (const d of this.list) {
      const want = d.open ? DOOR_OPEN : 0;
      if (d.ang === want) continue;
      const step = SWING * dt;
      d.ang = Math.abs(want - d.ang) <= step ? want : d.ang + Math.sign(want - d.ang) * step;
      this.place(d);
    }
    if (this.dirty) this.rebuild();
  }

  private sync() {
    const homes = this.homes();
    const seen = new Set<string>();
    for (const h of homes) {
      seen.add(h.key);
      if (this.doors.has(h.key)) continue;
      // the leaf hinges at wall-local (-0.55, 0, -0.10) of the door tile in the middle of the front (+z) wall
      const m = new THREE.Matrix4().compose(new THREE.Vector3(h.x, h.base, h.z), new THREE.Quaternion().setFromAxisAngle(up, h.yaw), new THREE.Vector3(1, 1, 1));
      const hinge = new THREE.Vector3(houseDoorX(h.w) - 0.55, 0, h.d * 2 / 2 - 0.1).applyMatrix4(m);
      const body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
      this.physics.world.createCollider(R.ColliderDesc.cuboid(0.53, 1.15, 0.06).setTranslation(0.53, 1.19, 0), body);
      const d: Door = { key: h.key, hinge, yaw: h.yaw, open: true, ang: DOOR_OPEN, body, slot: this.list.length };
      this.doors.set(h.key, d);
      this.list.push(d);
      this.place(d);
      this.dirty = true;
    }
    for (const [key, d] of this.doors) {
      if (seen.has(key)) continue;
      this.physics.world.removeRigidBody(d.body);
      this.doors.delete(key);
      this.list.splice(this.list.indexOf(d), 1);
      this.list.forEach((o, i) => (o.slot = i));
      this.dirty = true;
    }
  }

  /** Put a door's leaf (instance and collider) at its current swing. */
  private place(d: Door) {
    const q = new THREE.Quaternion().setFromAxisAngle(up, d.yaw + d.ang);
    d.body.setTranslation(d.hinge, true);
    d.body.setRotation(q, true);
    if (this.dirty || !this.parts) return; // (rebuild() writes every instance)
    const m = this.tmp.compose(d.hinge, q, new THREE.Vector3(1, 1, 1));
    this.parts.forEach((p, k) => {
      const im = this.meshes[k];
      im.setMatrixAt(d.slot, new THREE.Matrix4().multiplyMatrices(m, p.matrix));
      im.instanceMatrix.needsUpdate = true;
    });
  }

  /** (Re)make the instanced meshes when the set of doors changes. */
  private rebuild() {
    if (!this.parts) return;
    this.dirty = false;
    if (this.list.length > this.cap || !this.meshes.length) {
      for (const im of this.meshes) {
        im.removeFromParent();
        im.dispose();
      }
      this.cap = Math.max(64, this.list.length * 2);
      this.meshes = this.parts.map((p) => {
        const im = new THREE.InstancedMesh(p.geometry, p.material, this.cap);
        im.castShadow = true;
        im.receiveShadow = true;
        im.frustumCulled = false; // (spread over the whole map)
        this.group.add(im);
        return im;
      });
    }
    for (const im of this.meshes) im.count = this.list.length;
    for (const d of this.list) this.place(d);
  }

  dispose() {
    for (const d of this.list) this.physics.world.removeRigidBody(d.body);
    this.doors.clear();
    this.list = [];
    for (const im of this.meshes) {
      im.removeFromParent();
      im.dispose();
    }
    this.meshes = [];
    this.group.removeFromParent();
  }
}
