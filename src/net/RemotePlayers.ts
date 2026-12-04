import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import type { AnimState, LookId, LookStyle, OnlinePlayer, Vec3 } from "../../shared/protocol";
import type { CharacterAsset } from "../assets/Assets";
import { CharacterView } from "../player/CharacterView";
import { SnapshotBuffer } from "./interp";
import { PADDLED, type Boat } from "../boats/Boat";

class Remote {
  view: CharacterView;
  label: CSS2DObject;
  snaps = new SnapshotBuffer();
  anim: AnimState = "idle";
  boatId: string | null = null;
  /** walking their boat's deck: where (boat-local, smoothed toward the latest word) and facing (local yaw) */
  dk: THREE.Vector3 | null = null;
  dkAt = new THREE.Vector3();
  dkYaw = 0;
  /** their boat's heading last frame and smoothed turn rate (rad/s), for the paddling side */
  lastYaw = 0;
  turnRate = 0;
  held: string | null = null;
  lantern: THREE.PointLight | null = null;
  private last = new THREE.Vector3();
  speed = 0;
  /** smoothed horizontal speed from the interpolated position, so remote feet match their motion */
  track(pos: THREE.Vector3, dt: number) {
    if (dt > 0) {
      const v = Math.hypot(pos.x - this.last.x, pos.z - this.last.z) / dt;
      this.speed += (Math.min(v, 12) - this.speed) * Math.min(1, dt * 8);
    }
    this.last.copy(pos);
  }
  exact = true;
  constructor(
    public id: string,
    public name: string,
    public look: LookId | undefined,
    public style: LookStyle | undefined,
    charAsset: CharacterAsset | null,
  ) {
    this.view = new CharacterView(charAsset, style);
    this.view.addOutline(); // real players glow a little, villagers don't
    const el = document.createElement("div");
    el.className = "nameplate";
    el.textContent = name;
    this.label = new CSS2DObject(el);
    this.label.position.set(0, 2.25, 0);
    this.view.root.add(this.label);
  }
}

/** Other players in the world: interpolated ~120 ms behind, seated in boats when driving. */
export class RemotePlayers {
  private map = new Map<string, Remote>();
  constructor(
    private scene: THREE.Scene,
    private charFor: (id: string, look?: string) => { asset: CharacterAsset | null; exact: boolean },
    private boats: Map<string, Boat>,
  ) {}

  upsert(p: OnlinePlayer, now: number) {
    let r = this.map.get(p.id);
    if (!r) {
      const c = this.charFor(p.id, p.look);
      r = new Remote(p.id, p.name, p.look, p.style, c.asset);
      r.exact = c.exact;
      this.map.set(p.id, r);
      this.scene.add(r.view.root);
    }
    this.state(p.id, p.p, p.r, p.a, p.boatId, now);
  }

  state(id: string, p: Vec3, r: number, a: AnimState, boatId: string | null, now: number, held?: string, dk?: Vec3) {
    const rp = this.map.get(id);
    if (!rp) return;
    if (dk && boatId) {
      if (!rp.dk) rp.dkAt.set(dk[0], dk[1], dk[2]);
      rp.dk = new THREE.Vector3(dk[0], dk[1], dk[2]);
      rp.dkYaw = r;
    } else rp.dk = null;
    rp.held = held ?? null;
    rp.snaps.push(now, p, [0, 0, 0, 1], r);
    rp.anim = a;
    rp.boatId = boatId;
  }

  remove(id: string) {
    const r = this.map.get(id);
    if (!r) return;
    r.label.element.remove();
    r.view.dispose();
    this.map.delete(id);
  }

  clear() {
    for (const id of [...this.map.keys()]) this.remove(id);
  }

  /** Other players as the wildlife sees them (positions from their latest state). */
  wildPlayers() {
    return [...this.map.values()].map((r) => ({ id: r.id, pos: r.view.root.position, swimming: r.anim === "swim" || r.anim === "swim_idle", exposed: !r.boatId }));
  }

  update(dt: number, renderNow: number, night = 0) {
    for (const r of this.map.values()) {
      // a friend's lantern lights up the night around them too
      if (r.held === "lantern" && !r.lantern) {
        r.lantern = new THREE.PointLight(0xffb259, 0, 22, 1.6);
        r.lantern.position.set(0, 1.25, -0.4);
        r.view.root.add(r.lantern);
      } else if (r.held !== "lantern" && r.lantern) {
        r.lantern.removeFromParent();
        r.lantern.dispose();
        r.lantern = null;
      }
      if (r.lantern) r.lantern.intensity = 1.5 + 26 * night;
      if (!r.exact) this.swapWhenLoaded(r);
      r.view.setHeld(r.held); // what they're holding is in their hand
      const boat = r.boatId ? this.boats.get(r.boatId) : undefined;
      if (boat && r.dk) {
        r.dkAt.lerp(r.dk, Math.min(1, dt * 8));
        boat.group.localToWorld(r.view.root.position.copy(r.dkAt));
        r.view.root.rotation.y = boat.yaw + r.dkYaw;
      } else if (boat) {
        if (boat.driver !== r.id && boat.passengers.includes(r.id)) boat.passengerSeatWorld(r.id, r.view.root.position);
        else boat.seatWorld(r.view.root.position);
        r.view.root.rotation.y = boat.yaw;
      } else {
        const s = r.snaps.sample(renderNow - 120);
        if (s) {
          r.view.root.position.set(s.p[0], s.p[1], s.p[2]);
          r.view.root.rotation.y = s.r ?? 0;
        }
      }
      r.track(r.view.root.position, dt);
      r.view.setAnim(r.anim, r.anim === "walk" || r.anim === "run" || r.anim === "attack" ? r.speed : undefined);
      // paddling: which side they stroke on follows how their boat is turning
      if (boat && boat.driver === r.id && PADDLED.has(boat.spec.kind) && r.anim === "paddle") {
        const yaw = boat.yaw;
        const dy = Math.atan2(Math.sin(yaw - r.lastYaw), Math.cos(yaw - r.lastYaw)) / Math.max(dt, 1e-3);
        r.turnRate += (dy - r.turnRate) * Math.min(1, dt * 4);
        r.lastYaw = yaw;
        r.view.setPaddle({ throttle: 1, turn: Math.abs(r.turnRate) > 0.15 ? Math.sign(r.turnRate) : 0 }, dt);
      } else r.view.setPaddle(null, dt);
      r.view.update(dt);
    }
  }

  /** Rebuild a remote's character once their chosen look has downloaded (keeps nameplate + animation state). */
  private swapWhenLoaded(r: Remote) {
    const c = this.charFor(r.id, r.look);
    if (!c.exact) return;
    const old = r.view;
    r.view = new CharacterView(c.asset, r.style);
    r.view.addOutline();
    r.view.root.position.copy(old.root.position);
    r.view.root.rotation.copy(old.root.rotation);
    r.view.root.add(r.label);
    if (r.lantern) r.view.root.add(r.lantern);
    old.dispose();
    this.scene.add(r.view.root);
    r.exact = true;
  }

  /** Where player `id` is (null if we don't have them). */
  posOf(id: string): THREE.Vector3 | null {
    return this.map.get(id)?.view.root.position ?? null;
  }

  nameOf(id: string): string | null {
    return this.map.get(id)?.name ?? null;
  }

  get count() {
    return this.map.size;
  }
}
