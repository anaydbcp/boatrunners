// Things put down on the ground: Q drops whatever's in your hand, right in front of you. Everyone in the world sees
// it (relayed "ev" messages: drop_item / take_item) and anyone can pick it up with E. Drops fade after a while, and
// someone who joins later doesn't see the older ones.
import * as THREE from "three";
import type { Assets } from "../assets/Assets";
import { ITEMS, isItem, type ItemId } from "../../shared/items";
import type { ClientMsg } from "../../shared/protocol";
import { itemModel } from "./ItemModels";

export interface DropsHost {
  scene: THREE.Scene;
  assets: Assets;
  myId(): string;
  /** my feet, or null when not on foot */
  me(): THREE.Vector3 | null;
  send(m: ClientMsg): void;
  /** put into my inventory; returns how many fit */
  give(id: ItemId, n: number): number;
  toast(text: string): void;
  pickup(html: string): void;
}

const LIFE_MS = 10 * 60_000;
const REACH = 2.2;

interface Drop {
  key: string;
  id: ItemId;
  n: number;
  obj: THREE.Group;
  y: number;
  until: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export class Drops {
  private list = new Map<string, Drop>();
  private seq = 0;
  private t = 0;

  constructor(private h: DropsHost) {}

  /** Put `n` of `id` down at x, y (ground), z, and tell everyone. */
  drop(id: ItemId, n: number, x: number, y: number, z: number) {
    const key = `${this.h.myId().slice(0, 12)}.${Date.now().toString(36)}${this.seq++}`;
    this.add(key, id, n, x, y, z);
    this.h.send({ t: "ev", k: "drop_item", s: `${key}|${id}`, a: [r2(x), r2(y), r2(z), n] });
  }

  onEvent(k: string, a: number[], s: string | undefined) {
    if (!s) return;
    if (k === "drop_item") {
      const [key, id] = s.split("|");
      if (key && isItem(id) && a.length >= 4 && Number.isInteger(a[3]) && a[3] > 0) this.add(key, id, Math.min(a[3], 9999), a[0], a[1], a[2]);
    } else if (k === "take_item") this.remove(s);
  }

  /** What E would pick up here. */
  prompt(): string | null {
    const d = this.nearest();
    return d ? `E — pick up ${d.n > 1 ? `${d.n}× ` : ""}${ITEMS[d.id].name.toLowerCase()}` : null;
  }

  /** E: pick up the nearest drop (true if there was one in reach). */
  interact(): boolean {
    const d = this.nearest();
    if (!d) return false;
    const got = this.h.give(d.id, d.n);
    if (got <= 0) {
      this.h.toast(`No room for more ${ITEMS[d.id].name.toLowerCase()}.`);
      return true;
    }
    this.remove(d.key);
    this.h.send({ t: "ev", k: "take_item", s: d.key });
    this.h.pickup(`<span class="pick"><b>+${got}</b> ${ITEMS[d.id].name}</span>`);
    // what didn't fit stays on the ground
    if (got < d.n) this.drop(d.id, d.n - got, d.obj.position.x, d.y, d.obj.position.z);
    return true;
  }

  update(dt: number) {
    this.t += dt;
    const now = Date.now();
    for (const d of this.list.values()) {
      if (now > d.until) {
        this.remove(d.key);
        continue;
      }
      // a slow turn and bob so it catches the eye
      d.obj.rotation.y += dt * 0.8;
      d.obj.position.y = d.y + 0.25 + Math.sin(this.t * 2 + d.obj.id) * 0.05;
    }
  }

  private add(key: string, id: ItemId, n: number, x: number, y: number, z: number) {
    if (this.list.has(key) || ![x, y, z].every(Number.isFinite)) return;
    const obj = new THREE.Group();
    obj.position.set(x, y + 0.25, z);
    this.h.scene.add(obj);
    this.list.set(key, { key, id, n, obj, y, until: Date.now() + LIFE_MS });
    void itemModel(this.h.assets, id).then(async (m) => {
      // small things (a fish, a pearl) go in a sack so they can be seen on the ground
      const size = new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3());
      const big = Math.max(size.x, size.y, size.z);
      let o = m;
      if (big < 0.15) {
        try {
          o = await this.h.assets.instance("props/Pouch_Large");
          const sz = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
          o.scale.setScalar(0.35 / Math.max(sz.x, sz.y, sz.z, 0.01));
        } catch {
          /* the item itself, small */
        }
      } else if (big > 0.9) m.scale.setScalar(0.9 / big);
      if (this.list.get(key)?.obj === obj) obj.add(o);
    });
  }

  private remove(key: string) {
    const d = this.list.get(key);
    if (!d) return;
    d.obj.removeFromParent();
    this.list.delete(key);
  }

  private nearest(): Drop | null {
    const me = this.h.me();
    if (!me) return null;
    let best: Drop | null = null, bd = REACH;
    for (const d of this.list.values()) {
      const dd = Math.hypot(d.obj.position.x - me.x, d.obj.position.z - me.z);
      if (dd < bd && Math.abs(d.y - me.y) < 2) {
        bd = dd;
        best = d;
      }
    }
    return best;
  }
}
