// The castles on the mainland (world/mainland.ts CASTLES, built by world/Palace.ts, planned in world/castleLayout.ts).
//
// - Built once when you come within sight of one; hidden past 1150 m, small props and the village culled sooner.
// - Village castles (gold roofs, red lacquer, jade towers) are full of people: townsfolk stroll the plaza, the
//   avenue, the inner courtyard and the village street, and chat when you press E.
// - Boss castles (crimson roofs, black stone) are held by a garrison and a warlord (game/Wildlife.ts spawnCastles).
//   His health bar shows while you're near him.
// - Chests everywhere worth climbing for: corner tower rooms up on the ramparts, the pavilions' upper floors, the
//   flag tower's top, the gate pavilion, the great hall… Each refills a day after you empty it (per world, per
//   player). In a boss castle a chest can't be opened while guards stand near it, and the warlord's treasure not
//   until he's dead.
import * as THREE from "three";
import { ITEMS, type ItemId } from "../../shared/items";
import type { Assets } from "../assets/Assets";
import type { Physics } from "../engine/physics";
import { prefGet, prefSet } from "../net/identity";
import type { PlayerController } from "../player/PlayerController";
import type { Hud } from "../ui/Hud";
import { folkRegionsOf, lootSpotsOf, toWorld, type LootSpot } from "../world/castleLayout";
import { CASTLES, type CastleSpec } from "../world/mainland";
import { Palace } from "../world/Palace";
import type { GameAudio } from "./Audio";
import type { Inventory } from "./Inventory";
import type { Npcs } from "./Npcs";
import type { Wildlife } from "./Wildlife";

export interface CastlesHost {
  scene: THREE.Scene;
  assets: Assets;
  physics: Physics;
  audio: GameAudio;
  heightAt(x: number, z: number): number;
  player(): PlayerController | null;
  /** in a boat or riding: no chests */
  afloat(): boolean;
  hud(): Hud | null;
  inv(): Inventory | null;
  npcs(): Npcs | null;
  wildlife(): Wildlife | null;
  worldId(): string;
}

interface Chest {
  key: string;
  castle: CastleSpec;
  spot: LootSpot;
  pos: THREE.Vector3;
  obj: THREE.Object3D | null;
  glint: THREE.Sprite;
}

const DAY_MS = 24 * 60 * 60_000;
const REACH = 2.4;

const FOLK = ["Bà Tư", "Ông Năm", "Chị Lan", "Anh Hùng", "Cô Mai", "Chú Bảy", "Bé Na", "Ông Đồ", "Bà Sáu", "Anh Tâm", "Chị Hoa", "Ông Lý", "Cậu Tí", "Bà Hai", "Anh Khoa", "Cô Thu", "Lính canh Phúc", "Thầy Minh"];
const FOLK_LINES = [
  "The lord keeps a chest up in every corner tower. Climb the wall stairs and see for yourself.",
  "Walk the ramparts at dusk: you can see clear out to the islands.",
  "The great hall's roof took forty years of tiles. Gold glaze, every one.",
  "Market day is every day here. Buy before the boats come in, sell after.",
  "They say the warlord at Hắc Long has a treasure behind his throne. They also say nobody's come back.",
  "Seven tiers on the pagoda, one for each of the founders. Ring the bell and wish.",
  "Mind the moat. The carp are bigger than you think.",
  "My grandfather fired one of the nine cannons, once. Nobody's let him forget it.",
  "Up the grand stairs, through the ceremonial gate: that's where the mandarins walk.",
  "The drowned citadel at Sa Huỳnh glows green at night. Don't go there without a sword.",
  "The pavilions by the hall have balconies. Best view of the courtyard lanterns.",
  "Lost? Every street outside leads to a gate, and every gate to the plaza.",
];

export class Castles {
  private palaces = new Map<string, Palace>();
  private chests: Chest[] = [];
  private settled = new Set<string>();
  private looted: Record<string, number> = {};
  private loadedFor = "";
  private glintTex = glintTexture();
  private bar: HTMLElement;
  private barFill: HTMLElement;
  private barName: HTMLElement;

  constructor(private h: CastlesHost) {
    this.bar = document.createElement("div");
    this.bar.style.cssText =
      "position:fixed;top:64px;left:50%;transform:translateX(-50%);width:min(440px,70vw);pointer-events:none;display:none;z-index:30;text-align:center;font:600 14px/1.2 system-ui,sans-serif;color:#ffd9c8;text-shadow:0 1px 3px #000";
    this.barName = document.createElement("div");
    this.barName.style.marginBottom = "4px";
    const track = document.createElement("div");
    track.style.cssText = "height:10px;border-radius:5px;background:rgba(20,6,6,.75);border:1px solid #6a1a12;overflow:hidden";
    this.barFill = document.createElement("div");
    this.barFill.style.cssText = "height:100%;width:100%;background:linear-gradient(90deg,#7a0d08,#d23a1c);transition:width .2s";
    track.appendChild(this.barFill);
    this.bar.append(this.barName, track);
    document.body.appendChild(this.bar);
  }

  /** The built castle with this id (town.ts uses the village castles' spots). */
  get(id: string) {
    return this.palaces.get(id);
  }
  all() {
    return this.palaces.values();
  }

  /** Build any castle within sight of `p` (once). */
  ensure(p: THREE.Vector3) {
    for (const spec of CASTLES) {
      if (this.palaces.has(spec.id) || Math.hypot(p.x - spec.x, p.z - spec.z) > 1300) continue;
      const pal = new Palace({ ...spec, y: this.h.heightAt(spec.x, spec.z) }, this.h.physics, (x, z) => this.h.heightAt(x, z));
      this.palaces.set(spec.id, pal);
      this.h.scene.add(pal.group);
      void pal.build(this.h.assets).then(() => {
        if (!this.palaces.has(spec.id)) return;
        this.placeChests(spec, pal.spec.y);
        if (spec.kind === "village" && !this.settled.has(spec.id)) {
          this.settled.add(spec.id);
          void this.settle(spec, pal.spec.y);
        }
      });
    }
  }

  // ------------------------------------------------------------------ people

  /** Townsfolk for a village castle: a few to each open space, strolling about it. */
  private async settle(c: CastleSpec, y0: number) {
    const npcs = this.h.npcs();
    if (!npcs) return;
    const regions = folkRegionsOf(c);
    const per = [4, 2, 2, 2, 3, 4, 2];
    let k = [...c.id].reduce((a, ch) => a + ch.charCodeAt(0), 0);
    const jobs: Promise<void>[] = [];
    regions.forEach((r, ri) => {
      for (let i = 0; i < (per[ri] ?? 2); i++) {
        const seed = k++ * 7919;
        const rnd = (n: number) => ((Math.sin(seed * 0.013 + n * 12.9898) * 43758.5453) % 1 + 1) % 1;
        const spots: THREE.Vector3[] = [];
        for (let j = 0; j < 4; j++) {
          const lx = r.x0 + rnd(j * 2) * (r.x1 - r.x0), lz = r.z0 + rnd(j * 2 + 1) * (r.z1 - r.z0);
          const w = toWorld(c, lx, lz);
          spots.push(new THREE.Vector3(w.x, y0 + r.y, w.z));
        }
        jobs.push(npcs.addWanderer(FOLK[seed % FOLK.length], spots, FOLK_LINES, seed));
      }
    });
    await Promise.all(jobs).catch((e) => console.warn("[castles] townsfolk failed", e));
  }

  // ------------------------------------------------------------------ chests

  private placeChests(c: CastleSpec, y0: number) {
    for (const [i, s] of lootSpotsOf(c).entries()) {
      const w = toWorld(c, s.x, s.z);
      const pos = new THREE.Vector3(w.x, y0 + s.y, w.z);
      const glint = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glintTex, color: s.vault ? 0xffb020 : 0xffe08a, transparent: true, depthWrite: false }));
      glint.position.copy(pos).add(new THREE.Vector3(0, 1.3, 0));
      glint.scale.setScalar(s.vault ? 1.6 : 1.1);
      this.h.scene.add(glint);
      const ch: Chest = { key: `${c.id}:${i}`, castle: c, spot: s, pos, obj: null, glint };
      this.chests.push(ch);
      void this.h.assets.instance(s.vault ? "pirate/chest_gold.glb" : "pirate/chest.glb").then((m) => {
        const box = new THREE.Box3().setFromObject(m);
        const sc = (s.vault ? 1.25 : 0.85) / Math.max(0.01, box.max.y - box.min.y);
        m.scale.setScalar(sc);
        m.position.y = -box.min.y * sc;
        const g = new THREE.Group();
        g.add(m);
        g.position.copy(pos);
        g.rotation.y = c.yaw + s.yaw;
        g.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) o.castShadow = true;
        });
        this.h.scene.add(g);
        ch.obj = g;
      });
    }
  }

  private loadLooted() {
    const id = this.h.worldId();
    if (id === this.loadedFor) return;
    this.loadedFor = id;
    try {
      this.looted = JSON.parse(prefGet(`castle_loot_${id}`) ?? "{}") ?? {};
    } catch {
      this.looted = {};
    }
  }
  private isEmpty(ch: Chest) {
    this.loadLooted();
    return Date.now() < (this.looted[ch.key] ?? 0) + DAY_MS;
  }

  private chestNear(p: THREE.Vector3): Chest | null {
    let best: Chest | null = null, bd = REACH;
    for (const ch of this.chests) {
      if (Math.abs(ch.pos.y - p.y) > 2) continue;
      const d = Math.hypot(ch.pos.x - p.x, ch.pos.z - p.z);
      if (d < bd) {
        bd = d;
        best = ch;
      }
    }
    return best;
  }

  /** Why this chest can't be opened right now (null = it can). */
  private barred(ch: Chest): string | null {
    if (ch.castle.kind !== "boss") return null;
    const wl = this.h.wildlife();
    if (ch.spot.vault) {
      if (wl?.warlords().some((w) => !w.dead && w.pos.distanceTo(ch.pos) < 90)) return "☠ The warlord's treasure — he still lives. Defeat him first!";
      return null;
    }
    if (wl?.guarded(ch.pos, 16)) return "⚔ Guards are watching this chest. Deal with them first!";
    return null;
  }

  prompt(): string | null {
    const p = this.h.player();
    if (!p || this.h.afloat()) return null;
    const ch = this.chestNear(p.pos);
    if (!ch) return null;
    if (this.isEmpty(ch)) return `An empty chest (${ch.spot.where}): refills in ${this.refillIn(ch)}`;
    const bar = this.barred(ch);
    if (bar) return bar;
    return ch.spot.vault ? "E — open the warlord's treasure" : `E — open the chest (${ch.spot.where})`;
  }

  interact(): boolean {
    const p = this.h.player();
    if (!p || this.h.afloat()) return false;
    const ch = this.chestNear(p.pos);
    if (!ch) return false;
    if (this.isEmpty(ch)) {
      this.h.hud()?.toast(`Empty. Someone's been here: it refills in ${this.refillIn(ch)}.`);
      return true;
    }
    const bar = this.barred(ch);
    if (bar) {
      this.h.hud()?.toast(bar);
      return true;
    }
    this.looted[ch.key] = Date.now();
    prefSet(`castle_loot_${this.loadedFor}`, JSON.stringify(this.looted));
    this.give(this.lootFor(ch), ch.spot.vault ? `👑 The warlord's hoard of ${ch.castle.name}!` : `📦 In the chest (${ch.spot.where}):`);
    return true;
  }

  private refillIn(ch: Chest) {
    const ms = (this.looted[ch.key] ?? 0) + DAY_MS - Date.now();
    const hrs = Math.ceil(ms / 3_600_000);
    return hrs > 1 ? `${hrs} h` : `${Math.max(1, Math.ceil(ms / 60_000))} min`;
  }

  private lootFor(ch: Chest): [ItemId, number][] {
    const r = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
    if (ch.spot.vault) return [["coin", r(450, 750)], ["pearl", r(3, 5)], ["iron_ingot", r(2, 4)], ["renown", 3]];
    const boss = ch.castle.kind === "boss";
    // higher up = better: the towers and the gate pavilion are a climb
    const high = ch.spot.y > 8;
    const out: [ItemId, number][] = [["coin", boss ? r(70, 150) : r(25, 70) + (high ? 30 : 0)]];
    const extras: [ItemId, number, number][] = boss
      ? [["cannonball", r(4, 9), 0.6], ["iron_ingot", r(1, 3), 0.5], ["pearl", 1, 0.35], ["shark_tooth", 1, 0.3], ["rope", r(2, 4), 0.4]]
      : [["rice", r(3, 6), 0.4], ["paper", r(2, 4), 0.35], ["rope", r(2, 4), 0.35], ["iron_ingot", 1, 0.3], ["garlic", r(2, 4), 0.3], ["pearl", 1, high ? 0.3 : 0.1]];
    for (const [id, n, p] of extras) if (Math.random() < p) out.push([id, n]);
    return out;
  }

  private give(items: [ItemId, number][], msg: string) {
    const inv = this.h.inv();
    if (!inv) return;
    const got = items.map(([id, n]) => (inv.add(id, n) ? `${ITEMS[id].icon} +${n}` : "")).filter(Boolean);
    this.h.audio.coin();
    this.h.hud()?.toast(`${msg} ${got.join(" ")}`);
  }

  // ------------------------------------------------------------------ frame

  update(_dt: number, cam: THREE.Vector3) {
    for (const pal of this.palaces.values()) {
      const d = Math.hypot(pal.group.position.x - cam.x, pal.group.position.z - cam.z);
      pal.group.visible = d < 1150;
      pal.cull(d);
    }
    const t = performance.now() / 1000;
    for (const ch of this.chests) {
      const d = ch.pos.distanceTo(cam);
      const empty = d < 60 && this.isEmpty(ch);
      const show = d < 60 && !empty;
      ch.glint.visible = show;
      if (ch.obj) ch.obj.visible = d < 400;
      if (show) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 2.4 + ch.pos.x);
        (ch.glint.material as THREE.SpriteMaterial).opacity = 0.35 + pulse * 0.5;
        ch.glint.scale.setScalar((ch.spot.vault ? 1.6 : 1.1) * (0.8 + pulse * 0.4));
      }
    }
    // the warlord's health bar while you're near him
    const p = this.h.player();
    const lords = this.h.wildlife()?.warlords() ?? [];
    let shown = false;
    if (p)
      for (const [i, w] of lords.entries()) {
        if (w.dead || w.pos.distanceTo(p.pos) > 40) continue;
        const c = CASTLES.filter((x) => x.kind === "boss")[i];
        this.barName.textContent = `☠ ${c?.id === "sh" ? "The Drowned General" : "Hắc Long, the Pirate Warlord"} — ${c?.name ?? ""}`;
        this.barFill.style.width = `${Math.max(0, (100 * w.hp) / w.max).toFixed(1)}%`;
        shown = true;
        break;
      }
    this.bar.style.display = shown ? "block" : "none";
  }

  /** Leaving the world: pull the castles down (they're rebuilt on approach); the townsfolk stay with Npcs. */
  reset() {
    for (const pal of this.palaces.values()) pal.dispose();
    this.palaces.clear();
    for (const ch of this.chests) {
      ch.obj?.removeFromParent();
      ch.glint.removeFromParent();
    }
    this.chests = [];
    this.bar.style.display = "none";
    this.loadedFor = "";
  }

  dispose() {
    for (const pal of this.palaces.values()) pal.dispose();
    this.palaces.clear();
    for (const ch of this.chests) {
      ch.obj?.removeFromParent();
      ch.glint.removeFromParent();
    }
    this.chests = [];
    this.bar.remove();
  }
}

function glintTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,240,190,0.7)");
  g.addColorStop(1, "rgba(255,230,160,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  x.fillStyle = "rgba(255,255,255,0.9)";
  x.fillRect(31, 6, 2, 52);
  x.fillRect(6, 31, 52, 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
