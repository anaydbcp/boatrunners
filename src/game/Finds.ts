// Things to find at sea.
//
// - Flotsam: barrels and crates of washed-off cargo, and bottles, drifting out on the open water. Where and when
//   they float is worked out from the shared clock (cells of sea, slots of time), so every player sees the same
//   ones; whoever hauls one in first tells the others ("ev": flot) and it's gone for everyone.
// - A bottle holds a message: a sailor's last words, a rumour … or a treasure map. A map puts a red X on the chart
//   you carry (key M / the map in your hand). Go there, stand on the X and dig (E) for a chest.
// - Sunken wrecks lie in fixed spots, heeled over with their masts out of the water and bubbles rising. Swim over
//   one and dive (E) to bring up what's left in her hold (refills every day).
import * as THREE from "three";
import type { ClientMsg } from "../../shared/protocol";
import { ITEMS, type ItemId } from "../../shared/items";
import type { Assets } from "../assets/Assets";
import type { Boat } from "../boats/Boat";
import { prefGet, prefSet } from "../net/identity";
import type { PlayerController } from "../player/PlayerController";
import type { Hud } from "../ui/Hud";
import { ISLES } from "../world/island";
import { PIRATE_ISLE } from "../world/mainland";
import { waveHeight, waveTime } from "../world/waves";
import type { GameAudio } from "./Audio";
import type { Inventory } from "./Inventory";
import type { Naval } from "./Naval";

export interface FindsHost {
  scene: THREE.Scene;
  assets: Assets;
  audio: GameAudio;
  now(): number;
  myId(): string;
  player(): PlayerController | null;
  myBoat(): Boat | null;
  myRide(): Boat | null;
  heightAt(x: number, z: number): number;
  hud(): Hud | null;
  inv(): Inventory | null;
  naval(): Naval | null;
  send(m: ClientMsg): void;
  chat(text: string): void;
}

const CELL = 240;
const SLOT_MS = 9 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

function hash(a: number, b: number, c = 0) {
  const s = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

type FlotKind = "barrel" | "crate" | "bottle";
interface Flot {
  key: string;
  kind: FlotKind;
  x: number;
  z: number;
  seed: number;
  obj: THREE.Object3D | null;
  glint: THREE.Sprite;
}

/** The wrecks: where they lie and what they were. */
export const WRECKS = [
  { name: "the junk Bình An", x: -620, z: -520, model: "pirate/ship.glb", heel: 0.6, yaw: 0.7 },
  { name: "a salt trader", x: 560, z: 90, model: "pirate/small_ship.glb", heel: -0.75, yaw: 2.1 },
  { name: "an old war junk", x: 230, z: -780, model: "pirate/sail_ship.glb", heel: 0.5, yaw: -0.4 },
  { name: "a lost fishing boat", x: -160, z: 960, model: "pirate/small_ship.glb", heel: 0.85, yaw: 1.2 },
  { name: "a pirate brig", x: -720, z: -1950, model: "pirate/ship.glb", heel: -0.55, yaw: 2.6 },
  { name: "a merchantman", x: 1450, z: -1150, model: "pirate/sail_ship.glb", heel: 0.7, yaw: -1.9 },
];

/** Places a treasure map can send you: islands and their beaches. */
const TREASURE_AREAS = [
  ...ISLES.map((s) => ({ name: s.name, x: s.x, z: s.z, r: Math.min(s.rx, s.rz) * 0.75 })),
  { name: "Đảo Bé", x: -286, z: -262, r: 70 },
  { name: "Hang Câu", x: 182, z: -122, r: 45 },
  { name: "the far side of Lý Sơn", x: 60, z: -170, r: 90 },
  { name: PIRATE_ISLE.name, x: PIRATE_ISLE.x, z: PIRATE_ISLE.z, r: PIRATE_ISLE.r * 0.7 },
];

const MESSAGES = [
  "“If anyone finds this: the fish off Hòn Đen bite best at dusk. Tell my brother he owes me a jar of nước mắm.”",
  "“Day 9 adrift. Saw a green ship with no crew pass at midnight. The others say I dreamed it. I did not.”",
  "“Never anchor near the deep water east of the island. Something down there wraps the hull and pulls.”",
  "“To whoever reads this: I'm sorry I took your boat. It sank. — a friend”",
  "“The garlic of Lý Sơn is the finest in all the land. Buy it at An Vĩnh. (This message was paid for.)”",
  "“When the sky to the east goes black, turn for home. Do not wait to see the wind.”",
  "“Three whirlpools turn in this sea, and none stays still for long. Watch the water go smooth before it starts.”",
  "“We buried the captain's share where the pirates can't find it. The map is in the other bottle.”",
];

export interface Treasure {
  id: string;
  x: number;
  z: number;
  area: string;
}

export class Finds {
  private flots = new Map<string, Flot>();
  private taken = new Set<string>();
  private wreckObjs: (THREE.Object3D | null)[] = [];
  private bubbleT = 0;
  private treasures: Treasure[] = [];
  private looted: Record<string, number> = {};
  private glintTex: THREE.Texture;
  private diving = 0;
  private diveWreck = -1;
  private fade: HTMLElement;
  private chest: { obj: THREE.Object3D; t: number } | null = null;

  constructor(private h: FindsHost) {
    this.glintTex = glintTexture();
    this.fade = document.createElement("div");
    this.fade.className = "dive-fade";
    document.body.appendChild(this.fade);
    void this.placeWrecks();
  }

  private worldId = "";
  /** Which world's maps and looted wrecks to load / save. */
  setWorld(id: string) {
    this.worldId = id;
    try {
      this.treasures = JSON.parse(prefGet(`treasure_${id}`) ?? "[]");
      this.looted = JSON.parse(prefGet(`wrecks_${id}`) ?? "{}");
    } catch {
      this.treasures = [];
      this.looted = {};
    }
  }

  /** Red X's for the charts. */
  marks(): { x: number; z: number; icon: string }[] {
    return this.treasures.map((t) => ({ x: t.x, z: t.z, icon: "x" }));
  }

  // ------------------------------------------------------------------ wrecks

  private async placeWrecks() {
    for (const w of WRECKS) {
      const m = await this.h.assets.instance(w.model).catch(() => null);
      if (!m) {
        this.wreckObjs.push(null);
        continue;
      }
      // bleached, waterlogged timbers
      m.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((mt) => {
          const c = (mt as THREE.MeshStandardMaterial).clone();
          c.color?.lerp(new THREE.Color(0x4d6a66), 0.45);
          return c;
        });
        mesh.material = Array.isArray(mesh.material) ? mats : mats[0];
      });
      const box = new THREE.Box3().setFromObject(m);
      const len = Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
      const s = 16 / len;
      const holder = new THREE.Group();
      m.scale.setScalar(s);
      m.position.y = -box.min.y * s;
      holder.add(m);
      // down by the bow, heeled hard over, half under: the masts and one rail break the surface
      holder.rotation.set(0.12, w.yaw, w.heel, "YXZ");
      const floor = this.h.heightAt(w.x, w.z);
      holder.position.set(w.x, Math.max(floor, -4.2), w.z);
      this.h.scene.add(holder);
      this.wreckObjs.push(holder);
    }
  }

  private wreckNear(p: THREE.Vector3) {
    return WRECKS.findIndex((w) => Math.hypot(p.x - w.x, p.z - w.z) < 14);
  }

  private dayKey() {
    return Math.floor(this.h.now() / DAY_MS);
  }

  // ------------------------------------------------------------------ flotsam

  private flotAt(ci: number, cj: number, slot: number): Omit<Flot, "obj" | "glint"> | null {
    const r = hash(ci, cj, slot);
    if (r > 0.3) return null;
    const x = (ci + 0.15 + hash(ci + 3, cj, slot) * 0.7) * CELL;
    const z = (cj + 0.15 + hash(ci, cj + 5, slot) * 0.7) * CELL;
    if (this.h.heightAt(x, z) > -3) return null; // open water only
    const k = hash(ci + 9, cj - 4, slot);
    const kind: FlotKind = k < 0.32 ? "bottle" : k < 0.68 ? "barrel" : "crate";
    return { key: `${ci},${cj},${slot}`, kind, x, z, seed: r * 1000 };
  }

  private updateFlotsam(me: THREE.Vector3, ms: number, t: number, dt: number) {
    const slot = Math.floor(ms / SLOT_MS);
    const ci = Math.floor(me.x / CELL), cj = Math.floor(me.z / CELL);
    const want = new Set<string>();
    for (let j = cj - 2; j <= cj + 2; j++)
      for (let i = ci - 2; i <= ci + 2; i++) {
        const f = this.flotAt(i, j, slot);
        if (!f || this.taken.has(f.key)) continue;
        want.add(f.key);
        if (!this.flots.has(f.key)) this.spawnFlot(f);
      }
    for (const [k, f] of this.flots)
      if (!want.has(k)) {
        f.obj?.removeFromParent();
        f.glint.removeFromParent();
        this.flots.delete(k);
      }
    for (const f of this.flots.values()) {
      // it drifts a little and bobs on the swell
      const dx = Math.sin(ms / 9000 + f.seed) * 3, dz = Math.cos(ms / 11000 + f.seed) * 3;
      const x = f.x + dx, z = f.z + dz;
      const y = waveHeight(x, z, t);
      if (f.obj) {
        f.obj.position.set(x, y - (f.kind === "bottle" ? 0.12 : 0.6), z);
        f.obj.rotation.y += dt * 0.15;
        f.obj.rotation.z = Math.sin(ms / 900 + f.seed) * (f.kind === "bottle" ? 0.5 : 0.12);
      }
      // a glint of sun on it, so it can be spotted from a distance
      const d = Math.hypot(me.x - x, me.z - z);
      f.glint.position.set(x, y + 0.9, z);
      const pulse = 0.5 + 0.5 * Math.sin(ms / 260 + f.seed);
      f.glint.scale.setScalar(THREE.MathUtils.clamp(d * 0.045, 1.6, 16) * (0.5 + pulse * 0.8));
      (f.glint.material as THREE.SpriteMaterial).opacity = d < 8 ? 0 : 0.35 + pulse * 0.55;
    }
  }

  private spawnFlot(f: Omit<Flot, "obj" | "glint">) {
    const glint = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glintTex, color: 0xffcf3a, transparent: true, depthWrite: false, fog: false }));
    glint.renderOrder = 21;
    this.h.scene.add(glint);
    const fl: Flot = { ...f, obj: null, glint };
    this.flots.set(f.key, fl);
    const path = { barrel: "pirate/barrel.glb", crate: "props/Crate_Wooden.gltf", bottle: "props/Bottle_1.gltf" }[f.kind];
    const size = { barrel: 1.2, crate: 1.1, bottle: 0.55 }[f.kind];
    void this.h.assets
      .instance(path)
      .then((m) => {
        if (this.flots.get(f.key) !== fl) return;
        const box = new THREE.Box3().setFromObject(m);
        const s = size / Math.max(0.01, box.max.y - box.min.y);
        m.scale.setScalar(s);
        m.position.y = -box.min.y * s;
        const g = new THREE.Group();
        g.add(m);
        if (f.kind === "bottle") g.children[0].rotation.x = Math.PI / 2.4; // floating on its side
        this.h.scene.add(g);
        fl.obj = g;
      })
      .catch(() => {});
  }

  private flotNear(p: THREE.Vector3) {
    let best: Flot | null = null, bd = 5;
    for (const f of this.flots.values()) {
      if (!f.obj) continue;
      const d = Math.hypot(p.x - f.obj.position.x, p.z - f.obj.position.z);
      if (d < bd) {
        bd = d;
        best = f;
      }
    }
    return best;
  }

  private haulIn(f: Flot) {
    this.taken.add(f.key);
    this.h.send({ t: "ev", k: "flot", s: f.key });
    f.obj?.removeFromParent();
    f.glint.removeFromParent();
    this.flots.delete(f.key);
    this.h.audio.splash();
    const rnd = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
    if (f.kind === "bottle") return this.openBottle();
    const pool: [ItemId, number][][] = [
      [["rope", rnd(1, 3)], ["wood", rnd(2, 5)]],
      [["rice", rnd(2, 5)], ["garlic", rnd(1, 3)]],
      [["coin", rnd(25, 70)]],
      [["iron_ingot", 1], ["rope", rnd(1, 2)]],
      [["paper", rnd(1, 3)], ["coin", rnd(10, 30)]],
      [["cannonball", rnd(2, 5)]],
      [["fiber", rnd(3, 6)], ["coconut", rnd(1, 3)]],
    ];
    const got = pool[Math.floor(Math.random() * pool.length)];
    this.give(got, f.kind === "barrel" ? "🛢️ You haul in a floating barrel:" : "📦 You haul in a drifting crate:");
  }

  private openBottle() {
    // a map one time in three (and always when you have none)
    if (Math.random() < 0.38 || (this.treasures.length === 0 && Math.random() < 0.6)) {
      const t = this.newTreasure();
      if (t) {
        this.h.audio.ping();
        this.h.hud()?.toast(`🍾🗺️ A treasure map in the bottle! The X is on ${t.area}. It's marked on your map (hold it, left click to read).`);
        this.h.chat(`🗺️ Treasure map: an X marked on ${t.area}. Stand on it and press E to dig.`);
        return;
      }
    }
    const msg = MESSAGES[Math.floor(Math.random() * MESSAGES.length)];
    this.h.audio.rustle();
    this.h.hud()?.toast("🍾 A message in a bottle…");
    this.h.chat(`🍾 ${msg}`);
  }

  private newTreasure(): Treasure | null {
    if (this.treasures.length >= 3) return null;
    for (let tries = 0; tries < 40; tries++) {
      const a = TREASURE_AREAS[Math.floor(Math.random() * TREASURE_AREAS.length)];
      const ang = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * a.r;
      const x = a.x + Math.cos(ang) * r, z = a.z + Math.sin(ang) * r;
      const h = this.h.heightAt(x, z);
      if (h < 0.6 || h > 22) continue;
      const t = { id: Math.random().toString(36).slice(2, 9), x: Math.round(x), z: Math.round(z), area: a.name };
      this.treasures.push(t);
      this.saveTreasure();
      return t;
    }
    return null;
  }

  private saveTreasure() {
    prefSet(`treasure_${this.worldId}`, JSON.stringify(this.treasures));
  }

  private treasureNear(p: THREE.Vector3, r = 3.2) {
    return this.treasures.find((t) => Math.hypot(p.x - t.x, p.z - t.z) < r) ?? null;
  }

  private dig(t: Treasure) {
    this.treasures = this.treasures.filter((o) => o !== t);
    this.saveTreasure();
    this.h.audio.chop();
    const rnd = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
    const loot: [ItemId, number][] = [["coin", rnd(160, 360)], ["pearl", rnd(1, 3)]];
    if (Math.random() < 0.5) loot.push(["iron_ingot", rnd(1, 3)]);
    if (Math.random() < 0.35) loot.push(["cannonball", rnd(4, 8)]);
    this.give(loot, "⛏️💰 You dig up a buried chest!");
    // the chest comes up out of the sand
    const y = this.h.heightAt(t.x, t.z);
    void this.h.assets.instance("pirate/chest_gold.glb").then((m) => {
      const box = new THREE.Box3().setFromObject(m);
      const s = 1.1 / Math.max(0.01, box.max.y - box.min.y);
      m.scale.setScalar(s);
      const g = new THREE.Group();
      m.position.y = -box.min.y * s;
      g.add(m);
      g.position.set(t.x, y - 1.2, t.z);
      this.h.scene.add(g);
      this.chest = { obj: g, t: 0 };
    });
    for (let i = 0; i < 8; i++) this.h.naval()?.puff(new THREE.Vector3(t.x + (Math.random() - 0.5) * 2, y + 0.3, t.z + (Math.random() - 0.5) * 2), 0xd8c49a, 0.9, 1, 1.5, 1.2);
  }

  // ------------------------------------------------------------------ E

  prompt(): string | null {
    const p = this.h.player();
    if (!p || this.diving > 0) return null;
    const f = this.flotNear(p.pos);
    if (f) return `E — haul in the ${f.kind === "bottle" ? "bottle" : `floating ${f.kind}`}`;
    if (this.h.myBoat() || this.h.myRide()) return null;
    const t = this.treasureNear(p.pos);
    if (t && p.mode === "walk") return "E — dig here (the X on your map!)";
    if (p.mode === "swim") {
      const i = this.wreckNear(p.pos);
      if (i >= 0) return this.looted[i] === this.dayKey() ? `The wreck of ${WRECKS[i].name}: already looted today` : `E — dive down to the wreck of ${WRECKS[i].name}`;
    }
    return null;
  }

  interact(): boolean {
    const p = this.h.player();
    if (!p || this.diving > 0) return false;
    const f = this.flotNear(p.pos);
    if (f) {
      this.haulIn(f);
      return true;
    }
    if (this.h.myBoat() || this.h.myRide()) return false;
    const t = this.treasureNear(p.pos);
    if (t && p.mode === "walk") {
      this.dig(t);
      return true;
    }
    if (p.mode === "swim") {
      const i = this.wreckNear(p.pos);
      if (i >= 0 && this.looted[i] !== this.dayKey()) {
        this.diving = 2.6;
        this.diveWreck = i;
        this.fade.classList.add("on");
        this.h.audio.splash(true);
        this.h.hud()?.toast("🫧 You take a deep breath and dive…");
        return true;
      }
      if (i >= 0) return true;
    }
    return false;
  }

  private surface() {
    const i = this.diveWreck;
    this.fade.classList.remove("on");
    this.looted[i] = this.dayKey();
    prefSet(`wrecks_${this.worldId}`, JSON.stringify(this.looted));
    const rnd = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
    const loot: [ItemId, number][] = [["coin", rnd(60, 150)]];
    const extra: [ItemId, number][] = [
      ["iron_ingot", rnd(1, 2)],
      ["cannonball", rnd(3, 6)],
      ["rope", rnd(2, 4)],
      ["pearl", 1],
    ];
    for (const e of extra) if (Math.random() < 0.5) loot.push(e);
    if (Math.random() < 0.12) loot.push(["pearl", rnd(2, 4)]);
    this.give(loot, `🫧 You surface from the wreck of ${WRECKS[i].name} with:`);
    this.h.audio.splash(true);
  }

  // ------------------------------------------------------------------ frame

  update(dt: number) {
    const p = this.h.player();
    if (!p) return;
    const ms = this.h.now();
    const t = waveTime(ms);
    const me = p.mode === "boat" ? (this.h.myBoat() ?? this.h.myRide())?.group.position ?? p.pos : p.pos;
    this.updateFlotsam(me, ms, t, dt);
    if (this.diving > 0) {
      this.diving -= dt;
      if (this.diving <= 0) this.surface();
    }
    // bubbles over the wrecks
    this.bubbleT -= dt;
    if (this.bubbleT <= 0) {
      this.bubbleT = 0.35;
      for (const w of WRECKS) {
        if (Math.hypot(me.x - w.x, me.z - w.z) > 220) continue;
        const a = Math.random() * Math.PI * 2, r = Math.random() * 6;
        const x = w.x + Math.cos(a) * r, z = w.z + Math.sin(a) * r;
        this.h.naval()?.puff(new THREE.Vector3(x, waveHeight(x, z, t) + 0.05, z), 0xeaf8ff, 0.5 + Math.random() * 0.4, 0.9, 0.6, 1.1);
      }
    }
    // a dug-up chest rises, then sinks back after a while
    if (this.chest) {
      const c = this.chest;
      c.t += dt;
      const ground = this.h.heightAt(c.obj.position.x, c.obj.position.z);
      c.obj.position.y = ground - 1.2 + Math.min(1, c.t / 1.2) * 1.2 - Math.max(0, c.t - 25) * 0.1;
      if (c.t > 40) {
        c.obj.removeFromParent();
        this.chest = null;
      }
    }
    // close to the X: a nudge
    if (!this.h.myBoat() && !this.h.myRide()) {
      const near = this.treasureNear(p.pos, 30);
      if (near && near !== this.nudged && !this.treasureNear(p.pos)) {
        this.nudged = near;
        this.h.hud()?.toast("🗺️ The X is right around here… look for the spot.");
      }
    }
  }
  private nudged: Treasure | null = null;

  onEvent(k: string, s: string | undefined) {
    if (k !== "flot" || !s) return;
    this.taken.add(s);
    const f = this.flots.get(s);
    if (f) {
      f.obj?.removeFromParent();
      f.glint.removeFromParent();
      this.flots.delete(s);
    }
  }

  private give(items: [ItemId, number][], msg: string) {
    const inv = this.h.inv();
    if (!inv) return;
    const got = items.map(([id, n]) => (inv.add(id, n) ? `${ITEMS[id].icon} +${n}` : "")).filter(Boolean);
    this.h.audio.coin();
    this.h.hud()?.toast(`${msg} ${got.join(" ")}`);
  }

  // ------------------------------------------------------------------ debug

  /** dev: the flotsam around you, and drop a map in your hands */
  debug() {
    return { flots: [...this.flots.values()].map((f) => [f.kind, Math.round(f.x), Math.round(f.z)]), treasures: this.treasures };
  }
  debugMap() {
    return this.newTreasure();
  }
}

function glintTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.2, "rgba(255,250,220,0.8)");
  g.addColorStop(1, "rgba(255,240,200,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  // a four-point star
  x.fillStyle = "rgba(255,255,255,0.9)";
  x.fillRect(31, 4, 2, 56);
  x.fillRect(4, 31, 56, 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
