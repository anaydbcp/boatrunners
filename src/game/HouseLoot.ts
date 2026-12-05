// The chests in the village houses (world/Interiors.ts furnishes them). About half keep something worth taking: a
// glint over the chest shows which. E opens it: a few coins and odds and ends, now and then a pearl or a fat purse.
// It fills up again a day after you empty it (per world, per player, like the castles' chests). The rest hold
// blankets and old clothes, and say so.
import * as THREE from "three";
import { ITEMS, type ItemId } from "../../shared/items";
import { prefGet, prefSet } from "../net/identity";
import type { PlayerController } from "../player/PlayerController";
import type { Hud } from "../ui/Hud";
import type { GameAudio } from "./Audio";
import { glintTexture } from "./Finds";
import type { Inventory } from "./Inventory";

export interface HouseLootHost {
  scene: THREE.Scene;
  audio: GameAudio;
  player(): PlayerController | null;
  /** in a boat or riding */
  afloat(): boolean;
  hud(): Hud | null;
  inv(): Inventory | null;
  worldId(): string;
  /** the chests in the furnished houses round the player */
  chests(): { key: string; pos: THREE.Vector3; yaw: number }[];
}

const DAY_MS = 24 * 60 * 60_000;
const REACH = 1.7;

const PLAIN = [
  "Blankets, a spare áo bà ba and a bundle of letters. Nothing you'd take.",
  "Folded clothes smelling of camphor. Nothing of value.",
  "A child's wooden boat and some marbles. You put them back.",
  "Old fishing nets, carefully mended. Not yours to take.",
  "Incense sticks and paper offerings for Tết. You close the lid.",
];

function hash(s: string) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

export class HouseLoot {
  private looted: Record<string, number> = {};
  private loadedFor = "";
  private glints = new Map<string, THREE.Sprite>();
  private tex = glintTexture();
  private list: { key: string; pos: THREE.Vector3; yaw: number }[] = [];

  constructor(private h: HouseLootHost) {}

  /** Does this house's chest keep anything? */
  private stocked(key: string) {
    return hash(key) < 0.55;
  }

  private load() {
    const id = this.h.worldId();
    if (id === this.loadedFor) return;
    this.loadedFor = id;
    try {
      this.looted = JSON.parse(prefGet(`house_loot_${id}`) ?? "{}") ?? {};
    } catch {
      this.looted = {};
    }
  }
  private empty(key: string) {
    this.load();
    return Date.now() < (this.looted[key] ?? 0) + DAY_MS;
  }

  private near(): { key: string; pos: THREE.Vector3; yaw: number } | null {
    const p = this.h.player();
    if (!p || this.h.afloat()) return null;
    let best = null, bd = REACH;
    for (const c of this.list) {
      if (Math.abs(c.pos.y - p.pos.y) > 1.6) continue;
      const d = Math.hypot(c.pos.x - p.pos.x, c.pos.z - p.pos.z);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    return best;
  }

  prompt(): string | null {
    const c = this.near();
    if (!c) return null;
    if (!this.stocked(c.key)) return "E — look in the chest";
    if (this.empty(c.key)) return `An empty chest: refills in ${this.refillIn(c.key)}`;
    return "E — open the chest";
  }

  interact(): boolean {
    const c = this.near();
    if (!c) return false;
    if (!this.stocked(c.key)) {
      this.h.audio.rustle();
      this.h.hud()?.toast(PLAIN[Math.floor(hash(c.key + "p") * PLAIN.length)]);
      return true;
    }
    if (this.empty(c.key)) {
      this.h.hud()?.toast(`Empty: you've had what was in it. It refills in ${this.refillIn(c.key)}.`);
      return true;
    }
    this.looted[c.key] = Date.now();
    prefSet(`house_loot_${this.loadedFor}`, JSON.stringify(this.looted));
    const inv = this.h.inv();
    if (!inv) return true;
    const got = this.loot().map(([id, n]) => (inv.add(id, n) ? `${ITEMS[id].icon} +${n}` : "")).filter(Boolean);
    this.h.audio.coin();
    this.h.hud()?.toast(`📦 Tucked away in the chest: ${got.join(" ")}`);
    return true;
  }

  private loot(): [ItemId, number][] {
    const r = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
    const out: [ItemId, number][] = [["coin", r(8, 30)]];
    const extras: [ItemId, number, number][] = [
      ["rope", r(2, 3), 0.3],
      ["rice", r(2, 5), 0.25],
      ["garlic", r(2, 4), 0.25],
      ["paper", r(1, 3), 0.25],
      ["hook", r(1, 2), 0.2],
      ["iron_ingot", 1, 0.1],
      ["pearl", 1, 0.07],
      ["cannonball", r(2, 4), 0.08],
    ];
    for (const [id, n, p] of extras) if (Math.random() < p) out.push([id, n]);
    // a lucky one: a fat purse
    if (Math.random() < 0.06) out[0] = ["coin", r(60, 120)];
    return out;
  }

  private refillIn(key: string) {
    const ms = (this.looted[key] ?? 0) + DAY_MS - Date.now();
    const hrs = Math.ceil(ms / 3_600_000);
    return hrs > 1 ? `${hrs} h` : `${Math.max(1, Math.ceil(ms / 60_000))} min`;
  }

  /** Keep a glint over each stocked, unopened chest near you. */
  update(cam: THREE.Vector3) {
    this.list = this.h.chests();
    const seen = new Set<string>();
    const t = performance.now() / 1000;
    for (const c of this.list) {
      if (!this.stocked(c.key) || this.empty(c.key)) continue;
      seen.add(c.key);
      let g = this.glints.get(c.key);
      if (!g) {
        g = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, color: 0xffe08a, transparent: true, depthWrite: false }));
        g.position.copy(c.pos).add(new THREE.Vector3(0, 0.95, 0));
        this.h.scene.add(g);
        this.glints.set(c.key, g);
      }
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.2 + c.pos.x);
      (g.material as THREE.SpriteMaterial).opacity = (0.3 + pulse * 0.45) * (cam.distanceTo(c.pos) < 30 ? 1 : 0);
      g.scale.setScalar(0.55 * (0.8 + pulse * 0.4));
    }
    for (const [k, g] of this.glints)
      if (!seen.has(k)) {
        g.removeFromParent();
        g.material.dispose();
        this.glints.delete(k);
      }
  }

  reset() {
    for (const g of this.glints.values()) {
      g.removeFromParent();
      g.material.dispose();
    }
    this.glints.clear();
    this.list = [];
    this.loadedFor = "";
  }
}
