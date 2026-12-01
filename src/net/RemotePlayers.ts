import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import type { AnimState, OnlinePlayer, Vec3 } from "../../shared/protocol";
import type { CharacterAsset } from "../assets/Assets";
import { CharacterView } from "../player/CharacterView";
import { SnapshotBuffer } from "./interp";
import type { Boat } from "../boats/Boat";

class Remote {
  view: CharacterView;
  label: CSS2DObject;
  snaps = new SnapshotBuffer();
  anim: AnimState = "idle";
  boatId: string | null = null;
  constructor(
    public id: string,
    public name: string,
    charAsset: CharacterAsset | null,
  ) {
    this.view = new CharacterView(charAsset);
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
    private charFor: (id: string) => CharacterAsset | null,
    private boats: Map<string, Boat>,
  ) {}

  upsert(p: OnlinePlayer, now: number) {
    let r = this.map.get(p.id);
    if (!r) {
      r = new Remote(p.id, p.name, this.charFor(p.id));
      this.map.set(p.id, r);
      this.scene.add(r.view.root);
    }
    this.state(p.id, p.p, p.r, p.a, p.boatId, now);
  }

  state(id: string, p: Vec3, r: number, a: AnimState, boatId: string | null, now: number) {
    const rp = this.map.get(id);
    if (!rp) return;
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

  update(dt: number, renderNow: number) {
    for (const r of this.map.values()) {
      const boat = r.boatId ? this.boats.get(r.boatId) : undefined;
      if (boat) {
        boat.seatWorld(r.view.root.position);
        r.view.root.rotation.y = boat.yaw;
      } else {
        const s = r.snaps.sample(renderNow - 120);
        if (s) {
          r.view.root.position.set(s.p[0], s.p[1], s.p[2]);
          r.view.root.rotation.y = s.r ?? 0;
        }
      }
      r.view.setAnim(r.anim);
      r.view.update(dt);
    }
  }

  get count() {
    return this.map.size;
  }
}
