// Treasure on the beaches: walk the sand and something glints. Coins washed up from a wreck, a pearl in a split
// oyster, a bottle (which may hold a treasure map: Finds.openBottle), driftwood with rope still on it, and once in a
// while the lid of a half-buried sea chest with a skull for company. E picks it up / digs it out.
//
// Where they lie is worked out from the clock and the shore (cells of coast, 15-minute tides): no network, and each
// tide washes up a fresh lot. What you've picked up stays gone for you until the tide after (saved per world).
import * as THREE from "three";
import { ITEMS, type ItemId } from "../../shared/items";
import type { Assets } from "../assets/Assets";
import { prefGet, prefSet } from "../net/identity";
import type { PlayerController } from "../player/PlayerController";
import type { Hud } from "../ui/Hud";
import type { GameAudio } from "./Audio";
import { glintTexture } from "./Finds";
import type { Inventory } from "./Inventory";

export interface BeachHost {
  scene: THREE.Scene;
  assets: Assets;
  audio: GameAudio;
  now(): number;
  player(): PlayerController | null;
  /** in a boat or riding */
  afloat(): boolean;
  heightAt(x: number, z: number): number;
  hud(): Hud | null;
  inv(): Inventory | null;
  worldId(): string;
  /** read a bottle's message (or find a treasure map in it) */
  openBottle(): void;
}

type Kind = "coins" | "pearl" | "bottle" | "driftwood" | "chest";

interface Find {
  key: string;
  kind: Kind;
  pos: THREE.Vector3;
  yaw: number;
  obj: THREE.Object3D | null;
  glint: THREE.Sprite;
}

const CELL = 42;
const TIDE_MS = 15 * 60_000;
const RANGE = 3; // cells each way
const REACH = 2.1;

const LOOK: Record<Kind, { model: string | null; size: number; sink: number; tilt?: number; prompt: string; glint: number }> = {
  coins: { model: "pirate/coins.glb", size: 0.32, sink: 0.12, prompt: "E — scoop up the coins in the sand", glint: 0.9 },
  pearl: { model: null, size: 0, sink: 0, prompt: "E — prise open the oyster", glint: 0.6 },
  bottle: { model: "props/Bottle_1", size: 0.36, sink: 0.04, tilt: Math.PI / 2 - 0.25, prompt: "E — pick up the bottle", glint: 0.7 },
  driftwood: { model: "props/Barrel", size: 0.9, sink: 0.45, tilt: 1.2, prompt: "E — pull the broken barrel out of the sand", glint: 0.6 },
  chest: { model: "pirate/chest.glb", size: 0.8, sink: 0.38, tilt: 0.18, prompt: "E — dig out the sea chest", glint: 1.3 },
};

function hash(a: number, b: number, c = 0, d = 0) {
  const s = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719 + d * 4.581) * 43758.5453;
  return s - Math.floor(s);
}

export class Beachcombing {
  private finds = new Map<string, Find>();
  private taken = new Set<string>();
  private loadedFor = "";
  private seed = 0;
  private tex = glintTexture();
  private timer = 0;
  private dying: { obj: THREE.Object3D; t: number }[] = [];

  constructor(private h: BeachHost) {}

  private load() {
    const id = this.h.worldId();
    if (id === this.loadedFor) return;
    this.loadedFor = id;
    this.seed = [...id].reduce((s, c) => (s * 31 + c.charCodeAt(0)) % 9973, 7);
    try {
      this.taken = new Set(JSON.parse(prefGet(`beach_${id}`) ?? "[]"));
    } catch {
      this.taken = new Set();
    }
  }

  /** Is (x, z) a beach: dry sand just above the sea, gently sloped, with water a few metres off? */
  private beach(x: number, z: number) {
    const y = this.h.heightAt(x, z);
    if (y < 0.2 || y > 1.7) return null;
    let wet = false;
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const hh = this.h.heightAt(x + Math.cos(a) * 6, z + Math.sin(a) * 6);
      if (hh > y + 2.2) return null; // a cliff or a bank behind it, not open sand
      if (hh < -0.15 || this.h.heightAt(x + Math.cos(a) * 13, z + Math.sin(a) * 13) < -0.15) wet = true;
    }
    return wet ? y : null;
  }

  /** What the tide left in this cell, if anything. */
  private at(ci: number, cj: number, tide: number): Omit<Find, "obj" | "glint"> | null {
    if (hash(ci, cj, tide, this.seed) > 0.8) return null;
    for (let k = 0; k < 14; k++) {
      const x = (ci + hash(ci, cj, tide, k + 1)) * CELL, z = (cj + hash(cj, ci, tide, k + 7)) * CELL;
      const y = this.beach(x, z);
      if (y === null) continue;
      const r = hash(ci + 0.5, cj, tide, this.seed + 3);
      const kind: Kind = r < 0.4 ? "coins" : r < 0.53 ? "pearl" : r < 0.7 ? "bottle" : r < 0.9 ? "driftwood" : "chest";
      return { key: `${tide}:${ci}:${cj}`, kind, pos: new THREE.Vector3(x, y, z), yaw: hash(cj, ci, tide, 99) * Math.PI * 2 };
    }
    return null;
  }

  private spawn(f: Omit<Find, "obj" | "glint">) {
    const look = LOOK[f.kind];
    // additive and white-hot, so it still flashes against bright sand at noon
    const glint = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, color: f.kind === "pearl" ? 0xf4f0ff : 0xfff4d0, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    glint.position.copy(f.pos).add(new THREE.Vector3(0, 0.35 + look.size * 0.5, 0));
    this.h.scene.add(glint);
    const find: Find = { ...f, obj: null, glint };
    this.finds.set(f.key, find);
    const models: [string, number, number, number, number][] = [];
    if (look.model) models.push([look.model, look.size, look.sink, look.tilt ?? 0, 0]);
    if (f.kind === "chest") models.push(["pirate/skull.glb", 0.28, 0.05, 0.3, 1.1]);
    if (f.kind === "pearl") models.push(["props/Coin", 0.06, 0, 0, 0]); // (a pale glimmer: the pearl itself)
    if (!models.length) return;
    const g = new THREE.Group();
    g.position.copy(f.pos);
    g.rotation.y = f.yaw;
    this.h.scene.add(g);
    find.obj = g;
    for (const [path, size, sink, tilt, off] of models)
      void this.h.assets.instance(path).then((m) => {
        if (!this.finds.has(f.key)) return;
        const box = new THREE.Box3().setFromObject(m);
        const sc = size / Math.max(0.01, box.max.y - box.min.y, (box.max.x - box.min.x) * 0.6);
        m.scale.setScalar(sc);
        const holder = new THREE.Group();
        holder.add(m);
        m.position.y = -box.min.y * sc;
        holder.rotation.z = tilt;
        holder.position.set(off, -sink, off * 0.4);
        if (path === "props/Coin") m.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.isMesh) mesh.material = new THREE.MeshStandardMaterial({ color: 0xf6f1ff, roughness: 0.15, metalness: 0.3 });
        });
        g.add(holder);
        g.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : 0));
      });
  }

  private drop(f: Find, dig = false) {
    this.finds.delete(f.key);
    f.glint.removeFromParent();
    f.glint.material.dispose();
    if (f.obj) {
      if (dig) this.dying.push({ obj: f.obj, t: 0 });
      else f.obj.removeFromParent();
    }
  }

  private near(): Find | null {
    const p = this.h.player();
    if (!p || this.h.afloat()) return null;
    let best: Find | null = null, bd = REACH;
    for (const f of this.finds.values()) {
      if (Math.abs(f.pos.y - p.pos.y) > 2) continue;
      const d = Math.hypot(f.pos.x - p.pos.x, f.pos.z - p.pos.z);
      if (d < bd) {
        bd = d;
        best = f;
      }
    }
    return best;
  }

  prompt(): string | null {
    const f = this.near();
    return f ? LOOK[f.kind].prompt : null;
  }

  interact(): boolean {
    const f = this.near();
    if (!f) return false;
    this.taken.add(f.key);
    // keep only this tide's and the last one's
    const tide = Math.floor(this.h.now() / TIDE_MS);
    for (const k of this.taken) if (Number(k.split(":")[0]) < tide - 1) this.taken.delete(k);
    prefSet(`beach_${this.loadedFor}`, JSON.stringify([...this.taken]));
    this.drop(f, true);
    const r = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
    switch (f.kind) {
      case "coins":
        return this.give([["coin", r(6, 20)]], "🪙 Coins in the sand, washed up from some wreck:");
      case "pearl":
        return Math.random() < 0.75 ? this.give([["pearl", 1]], "🦪 A split oyster with a pearl in it!") : this.give([["coin", r(3, 8)]], "🦪 The oyster's empty, but there are a few coins under it:");
      case "bottle":
        this.h.openBottle();
        return true;
      case "driftwood": {
        const items: [ItemId, number][] = [["rope", r(1, 3)]];
        if (Math.random() < 0.4) items.push(["hook", 1]);
        if (Math.random() < 0.3) items.push(["coin", r(5, 15)]);
        return this.give(items, "🛢️ A broken barrel, rope still lashed round it:");
      }
      case "chest": {
        const items: [ItemId, number][] = [["coin", r(40, 90)]];
        if (Math.random() < 0.35) items.push(["pearl", r(1, 2)]);
        if (Math.random() < 0.3) items.push(["iron_ingot", r(1, 2)]);
        if (Math.random() < 0.3) items.push(["cannonball", r(3, 6)]);
        this.h.audio.crunch();
        return this.give(items, "⛏️💰 You dig out a sea chest!");
      }
    }
  }

  private give(items: [ItemId, number][], msg: string) {
    const inv = this.h.inv();
    if (!inv) return true;
    const got = items.map(([id, n]) => (inv.add(id, n) ? `${ITEMS[id].icon} +${n}` : "")).filter(Boolean);
    this.h.audio.coin();
    this.h.hud()?.toast(`${msg} ${got.join(" ")}`);
    return true;
  }

  update(dt: number, cam: THREE.Vector3) {
    const t = performance.now() / 1000;
    // dug-up things sink away
    for (let i = this.dying.length - 1; i >= 0; i--) {
      const d = this.dying[i];
      d.t += dt;
      d.obj.scale.setScalar(Math.max(0.01, 1 - d.t * 1.6));
      if (d.t > 0.6) {
        d.obj.removeFromParent();
        this.dying.splice(i, 1);
      }
    }
    for (const f of this.finds.values()) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.6 + f.pos.x * 0.7);
      const d = cam.distanceTo(f.pos);
      (f.glint.material as THREE.SpriteMaterial).opacity = d < 75 ? 0.45 + pulse * 0.55 : 0;
      // a sharp twinkle every few seconds, bigger the further off you are (so it catches the eye down the beach)
      const tw = Math.pow(Math.max(0, Math.sin(t * 1.3 + f.pos.z)), 12);
      f.glint.scale.setScalar(LOOK[f.kind].glint * (0.7 + pulse * 0.5 + tw * 0.9) * (1 + Math.min(1.5, d / 30)));
    }
    if ((this.timer -= dt) > 0) return;
    this.timer = 1;
    const p = this.h.player();
    if (!p) return;
    this.load();
    const tide = Math.floor(this.h.now() / TIDE_MS);
    const ci0 = Math.floor(p.pos.x / CELL), cj0 = Math.floor(p.pos.z / CELL);
    const want = new Set<string>();
    for (let i = ci0 - RANGE; i <= ci0 + RANGE; i++)
      for (let j = cj0 - RANGE; j <= cj0 + RANGE; j++) {
        const key = `${tide}:${i}:${j}`;
        if (this.taken.has(key)) continue;
        if (this.finds.has(key)) {
          want.add(key);
          continue;
        }
        const f = this.at(i, j, tide);
        if (!f) continue;
        want.add(key);
        this.spawn(f);
      }
    for (const f of [...this.finds.values()]) if (!want.has(f.key)) this.drop(f);
  }

  reset() {
    for (const f of [...this.finds.values()]) this.drop(f);
    for (const d of this.dying) d.obj.removeFromParent();
    this.dying = [];
    this.loadedFor = "";
  }

  /** dev: the finds around you */
  debug() {
    return [...this.finds.values()].map((f) => [f.kind, Math.round(f.pos.x), Math.round(f.pos.z)]);
  }
}
