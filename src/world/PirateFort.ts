// The pirates' stronghold on Đảo Hải Tặc: a stone fortress keep on the hill behind a wooden palisade, towers,
// cannons pointed at the sea, the crew's houses, a moored pirate ship at the jetty, and the treasure chest in the
// middle of the yard (guarded — see Wildlife's pirate garrison). Quaternius Pirate Kit + Ultimate Fantasy RTS.
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import { PIRATE_ISLE } from "./mainland";
import { mergeStatic } from "./mergeStatic";

export class PirateFort {
  readonly group = new THREE.Group();
  private body: ReturnType<Physics["world"]["createRigidBody"]> | null = null;
  private boxes: { c: THREE.Vector3; h: THREE.Vector3; yaw: number }[] = [];
  /** world position of the treasure chest */
  readonly chest: THREE.Vector3;
  /** the moored ship (bobs on the waves; can be taken if the fort falls) */
  ship: THREE.Object3D | null = null;
  readonly shipSpot: THREE.Vector3;

  constructor(
    private physics: Physics,
    private heightAt: (x: number, z: number) => number,
  ) {
    this.group.name = "pirate-fort";
    const f = PIRATE_ISLE.fort;
    this.chest = new THREE.Vector3(f.x, this.heightAt(f.x, f.z + 6), f.z + 6);
    this.shipSpot = new THREE.Vector3(PIRATE_ISLE.dock.x + 3, 0, PIRATE_ISLE.dock.z + 32);
  }

  /** Place a kit model: centred on (x, z), bottom on the ground (or `y`), scaled (uniform, or x stretched to `len`). */
  private async put(a: Assets, path: string, x: number, z: number, o: { scale?: number; len?: number; yaw?: number; y?: number; collide?: [number, number, number] } = {}) {
    const m = await a.instance(path);
    const box = new THREE.Box3().setFromObject(m);
    const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
    const s = o.scale ?? 1, sx = o.len ? o.len / size.x : s;
    m.scale.set(sx, s, s);
    m.position.set(-c.x * sx, -box.min.y * s, -c.z * s);
    const h = new THREE.Group();
    h.add(m);
    const y = o.y ?? this.heightAt(x, z) - 0.2;
    h.position.set(x, y, z);
    h.rotation.y = o.yaw ?? 0;
    h.traverse((q) => ((q as THREE.Mesh).isMesh ? (((q as THREE.Mesh).castShadow = true), ((q as THREE.Mesh).receiveShadow = true)) : 0));
    this.group.add(h);
    if (o.collide) this.boxes.push({ c: new THREE.Vector3(x, y + o.collide[1], z), h: new THREE.Vector3(...o.collide), yaw: o.yaw ?? 0 });
    return h;
  }

  async build(a: Assets) {
    const f = PIRATE_ISLE.fort;
    const cx = f.x, cz = f.z + 6; // the yard
    const W = 56, D = 46;
    const jobs: Promise<unknown>[] = [];
    // the keep: an RTS fortress blown up to castle size behind the yard
    jobs.push(this.put(a, "castle/castle_fortress.glb", cx, cz - D / 2 - 14, { scale: 13, collide: [13, 9, 12] }));
    // palisade: gate on the south (sea) side, plain walls elsewhere
    jobs.push(this.put(a, "castle/wall_towers.glb", cx, cz + D / 2, { scale: 12, len: 24 }));
    for (const s of [-1, 1]) {
      jobs.push(this.put(a, "castle/wooden_wall.glb", cx + s * (12 + (W / 2 - 12) / 2), cz + D / 2, { scale: 12, len: W / 2 - 12, collide: [(W / 2 - 12) / 2, 4, 1.6] }));
      jobs.push(this.put(a, "castle/wooden_wall.glb", cx + (s * W) / 2, cz, { scale: 12, len: D, yaw: Math.PI / 2, collide: [D / 2, 4, 1.6] }));
      jobs.push(this.put(a, "castle/stone_tower2.glb", cx + (s * W) / 2, cz + D / 2, { scale: 11, collide: [4, 7, 3.5] }));
      // cannons on the slope, aimed out to sea
      for (const k of [0, 1]) jobs.push(this.put(a, "pirate/cannon.glb", cx + s * (8 + k * 9), cz + D / 2 + 7, { scale: 1.6, yaw: Math.PI }));
    }
    // gate posts either side of the 5 m passage
    for (const s of [-1, 1]) this.boxes.push({ c: new THREE.Vector3(cx + s * 7.5, this.heightAt(cx, cz + D / 2) + 4, cz + D / 2), h: new THREE.Vector3(5, 4, 1.6), yaw: 0 });
    // the crew's houses round the yard
    jobs.push(this.put(a, "pirate/house_a.glb", cx - 17, cz - 10, { yaw: Math.PI / 2, collide: [2.4, 3, 6.6] }));
    jobs.push(this.put(a, "pirate/house_c.glb", cx + 17, cz - 8, { yaw: -Math.PI / 2, collide: [2, 5, 4.2] }));
    jobs.push(this.put(a, "pirate/house_b.glb", cx + 18, cz + 10, { yaw: -Math.PI / 2, collide: [1.9, 4.5, 1.9] }));
    // the treasure, with barrels, chests and skulls on posts
    jobs.push(this.put(a, "pirate/chest_gold.glb", this.chest.x, this.chest.z, { scale: 1 }));
    for (const [x, z, p, s] of [[-4, 3, "barrel", 1.3], [-5, 4.5, "barrel", 1.3], [4.5, 2, "chest", 1], [-9, -2, "barrel", 1.3], [7, -3, "chest", 1]] as const) jobs.push(this.put(a, `pirate/${p}.glb`, cx + x, cz + z, { scale: s }));
    for (const s of [-1, 1]) {
      jobs.push(this.put(a, "pirate/post.glb", cx + s * 4, cz + D / 2 + 3, { y: this.heightAt(cx, cz + D / 2 + 3) + 1.6 }));
      jobs.push(this.put(a, "pirate/skull.glb", cx + s * 4, cz + D / 2 + 3, { y: this.heightAt(cx, cz + D / 2 + 3) + 2.7, scale: 1.2 }));
    }
    // the jetty and the moored ship
    const d = PIRATE_ISLE.dock;
    for (let k = 0; k < 5; k++) jobs.push(this.put(a, "pirate/dock.glb", d.x, d.z + k * 2.6, { y: 1.2, scale: 1.2 }));
    this.ship = await this.put(a, "pirate/sail_ship.glb", this.shipSpot.x, this.shipSpot.z, { scale: 4.2, y: -0.4, yaw: 0.25 });
    this.ship.userData.dynamic = true; // (it bobs on the swell)
    await Promise.all(jobs);
    mergeStatic(this.group);
    this.body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    for (const b of this.boxes) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), b.yaw);
      this.physics.world.createCollider(R.ColliderDesc.cuboid(b.h.x, b.h.y, b.h.z).setTranslation(b.c.x, b.c.y, b.c.z).setRotation(q), this.body);
    }
  }

  /** The moored ship rides the swell. */
  update(t: number, wave: (x: number, z: number) => number) {
    if (!this.ship) return;
    this.ship.position.y = wave(this.shipSpot.x, this.shipSpot.z) - 0.4;
    this.ship.rotation.z = Math.sin(t * 0.6) * 0.03;
  }

  dispose() {
    this.group.removeFromParent();
    if (this.body) this.physics.world.removeRigidBody(this.body);
  }
}
