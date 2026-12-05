// Client-side villagers: each village has residents who walk between the square, doorsteps, stalls, workstations
// and (in An Vĩnh) the dock by day, stop to chat with each other, and go home at night. Press E to hear what they
// have to say. They're decorative and identical for everyone only in spirit (not networked).
import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { LOOKS, type LookId, type LookStyle } from "../../shared/protocol";
import { HARBOUR } from "../../shared/harbour";
import type { CharacterAsset } from "../assets/Assets";
import { CharacterView } from "../player/CharacterView";
import type { Dressing } from "../world/Dressing";
import type { Terrain } from "../world/Terrain";
import { mulberry32 } from "../world/noise";
import { harmed, strikeVillagers, updateHarm, type HarmState } from "./NpcHarm";

const NAMES = ["Bà Lan", "Ông Tư", "Chị Hoa", "Anh Minh", "Cô Thảo", "Chú Bảy", "Bé Na", "Anh Tuấn", "Chị Mai", "Ông Sáu", "Cô Hằng", "Anh Phúc"];
const SETTLERS = ["Cô Ngọc", "Anh Hải", "Chị Thu", "Ông Đức", "Bà Hương", "Anh Khoa", "Chị Linh", "Chú Nam"];
const LINES = [
  "Chào! The squid boats go out before dawn. The deeper the water, the better the catch.",
  "The guild posts new contracts on the board every day. Good coin in them.",
  "Need iron? The dark volcanic rock along the north cliffs has ore in it.",
  "Hang Câu's sea cliffs are a sight at sunset. Row around the north-east point.",
  "Lost your way? Make a map at the crafting table, then chart where you've been at the cartography table.",
  "The fishmonger at the cart buys mackerel, squid, and tuna if you're lucky.",
  "Our garlic fields are the pride of Lý Sơn. Mind the fences!",
  "At night, carry a lantern. The smith can make you one.",
  "Đảo Bé is just across the strait to the north-west. A calm row on a good day.",
  "Climb Thới Lới and you can see the whole island.",
];

interface Npc {
  name: string;
  village: number;
  /** settlers (player-built homes) wander their own yard instead of a village */
  ownSpots?: THREE.Vector3[];
  homeId?: string;
  home: THREE.Vector3;
  pos: THREE.Vector3;
  yaw: number;
  target: THREE.Vector3 | null;
  /** waypoints still to walk after `target` (trips between houses go via the square) */
  via: THREE.Vector3[];
  /** stuck check: where it was a moment ago */
  stuckAt: THREE.Vector3;
  stuckT: number;
  wait: number;
  talk: boolean;
  view: CharacterView;
  label: CSS2DObject;
  rnd: () => number;
  away: boolean; // indoors for the night
  /** stands at their post (the shipwrights): never wanders, never goes home */
  fixed?: boolean;
  /** what they talk about (castle folk); default: the island's LINES */
  lines?: string[];
  /** a market seller behind a stall: calls out and gestures over the wares, turns back to the counter after */
  seller?: { yaw: number; gest: number };
  /** hurt or frightened (see NpcHarm) */
  harm?: HarmState;
}

export class Npcs {
  private list: Npc[] = [];
  private spots: THREE.Vector3[][] = [];
  private tmp = new THREE.Vector3();

  constructor(
    private scene: THREE.Scene,
    private terrain: Terrain,
    private dressing: Dressing,
    private loadLook: (l: LookId) => Promise<CharacterAsset | null>,
  ) {}

  async spawn() {
    const d = this.dressing;
    const counts = [7, 3, 2];
    const rnd = mulberry32(4242);
    // places worth walking to, per village
    this.spots = d.squares.map((sq, v) => {
      const s: THREE.Vector3[] = [];
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        s.push(new THREE.Vector3(sq.x + Math.cos(a) * 4.5, 0, sq.z + Math.sin(a) * 4.5));
      }
      for (const door of d.doors.filter((x) => x.village === v)) s.push(new THREE.Vector3(door.x, 0, door.z));
      if (v === 0) {
        for (const st of d.stations) s.push(new THREE.Vector3(st.x + 1.6, 0, st.z + 1.2));
        s.push(new THREE.Vector3(HARBOUR.x + 2.6, 0, HARBOUR.z0 - 3)); // dock head on the beach
      }
      return s;
    });
    let n = 0;
    for (let v = 0; v < d.squares.length; v++) {
      const homes = d.doors.filter((x) => x.village === v);
      for (let i = 0; i < counts[v] && homes.length; i++) {
        const look = LOOKS[Math.floor(rnd() * LOOKS.length)];
        const style: LookStyle = [Math.floor(rnd() * 7), Math.floor(rnd() * 7), Math.floor(rnd() * 5)];
        const asset = await this.loadLook(look);
        const home = homes[i % homes.length];
        const view = new CharacterView(asset, style);
        const el = document.createElement("div");
        el.className = "nameplate npc";
        const name = NAMES[n++ % NAMES.length];
        el.textContent = name;
        const label = new CSS2DObject(el);
        label.position.set(0, 2.15, 0);
        view.root.add(label);
        this.scene.add(view.root);
        const start = this.spots[v][Math.floor(rnd() * this.spots[v].length)].clone();
        const r = mulberry32(n * 977);
        this.list.push({ name, village: v, home: new THREE.Vector3(home.x, 0, home.z), pos: start, yaw: r() * 6, target: null, via: [], stuckAt: start.clone(), stuckT: 0, wait: r() * 4, talk: false, view, label, rnd: r, away: false });
      }
    }
  }

  /** A settler moves into a player-built home (`door` = doorstep) and pootles around it. */
  async addResident(homeId: string, door: THREE.Vector3) {
    if (this.list.some((n) => n.homeId === homeId)) return;
    const seed = [...homeId].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);
    const rnd = mulberry32(seed);
    const look = LOOKS[Math.floor(rnd() * LOOKS.length)];
    const asset = await this.loadLook(look);
    const view = new CharacterView(asset, [Math.floor(rnd() * 7), Math.floor(rnd() * 7), Math.floor(rnd() * 5)]);
    const el = document.createElement("div");
    el.className = "nameplate npc";
    const name = SETTLERS[Math.abs(seed) % SETTLERS.length];
    el.textContent = name;
    const label = new CSS2DObject(el);
    label.position.set(0, 2.15, 0);
    view.root.add(label);
    this.scene.add(view.root);
    const ownSpots = [door.clone(), ...[0, 1, 2, 3].map((i) => new THREE.Vector3(door.x + Math.cos(i * 1.7) * 5, 0, door.z + Math.sin(i * 1.7) * 5))];
    this.list.push({ name, village: 0, ownSpots, homeId, home: door.clone(), pos: door.clone(), yaw: 0, target: null, via: [], stuckAt: door.clone(), stuckT: 0, wait: 2, talk: false, view, label, rnd, away: false });
  }

  /** Someone who keeps to one spot (a shipwright in his yard): looks around, chats with passers-by. */
  async addFixed(name: string, pos: THREE.Vector3, yaw: number, look: LookId, style: LookStyle) {
    const asset = await this.loadLook(look);
    const view = new CharacterView(asset, style);
    const el = document.createElement("div");
    el.className = "nameplate npc";
    el.textContent = name;
    const label = new CSS2DObject(el);
    label.position.set(0, 2.15, 0);
    view.root.add(label);
    this.scene.add(view.root);
    const rnd = mulberry32(name.length * 131);
    this.list.push({ name, village: 0, home: pos.clone(), pos: pos.clone(), yaw, target: null, via: [], stuckAt: pos.clone(), stuckT: 0, wait: 0, talk: false, view, label, rnd, away: false, fixed: true });
  }

  /** A seller who keeps to a market stall (or a stable): faces the counter, beckons and haggles with passers-by. */
  async addSeller(name: string, pos: THREE.Vector3, yaw: number, look: LookId, style: LookStyle) {
    await this.addFixed(name, pos, yaw, look, style);
    const n = this.list.find((x) => x.fixed && x.name === name && x.home.equals(pos));
    if (n) n.seller = { yaw, gest: n.rnd() };
  }

  /** Castle folk: strolls between `spots` (keep them on open ground in sight of each other), says one of `lines`. */
  async addWanderer(name: string, spots: THREE.Vector3[], lines: string[], seed: number) {
    const rnd = mulberry32(seed);
    const look = LOOKS[Math.floor(rnd() * LOOKS.length)];
    const asset = await this.loadLook(look);
    const view = new CharacterView(asset, [Math.floor(rnd() * 7), Math.floor(rnd() * 7), Math.floor(rnd() * 5)]);
    const el = document.createElement("div");
    el.className = "nameplate npc";
    el.textContent = name;
    const label = new CSS2DObject(el);
    label.position.set(0, 2.15, 0);
    view.root.add(label);
    this.scene.add(view.root);
    const start = spots[0].clone();
    this.list.push({ name, village: 0, ownSpots: spots, lines, home: start.clone(), pos: start, yaw: rnd() * 6, target: null, via: [], stuckAt: start.clone(), stuckT: 0, wait: rnd() * 3, talk: false, view, label, rnd, away: false });
  }

  /**
   * Is something solid (a wall, a closed door, furniture, a stall, a castle wall…) where a villager standing on the
   * ground at (x, y, z) would be? Supplied by the game (a physics query); villagers walk round such things.
   */
  solidAt: ((x: number, y: number, z: number) => boolean) | null = null;
  /** Houses besides An Vĩnh's (the towns' and villages', players' homes): kept out of, like those. */
  moreHouses: () => readonly { x: number; z: number; hw: number; hd: number; yaw: number }[] = () => [];

  /** Where everyone out and about is standing (so a door doesn't shut on them). */
  positions(): THREE.Vector3[] {
    return this.list.filter((n) => !n.away).map((n) => n.pos);
  }

  /** Raised walkable floors that aren't terrain (castle terraces): height there, or null. */
  groundAt: (x: number, z: number) => number | null = () => null;

  /** A weapon blow from `from` toward `dir`: hits the nearest villager in front (see NpcHarm). */
  strike(from: THREE.Vector3, dir: THREE.Vector3, range: number, dmg: number) {
    return strikeVillagers(this.list, this.scene, from, dir, range, dmg);
  }

  removeResident(homeId: string) {
    const i = this.list.findIndex((n) => n.homeId === homeId);
    if (i < 0) return;
    const n = this.list[i];
    n.label.element.remove();
    n.view.dispose();
    this.list.splice(i, 1);
  }

  /** Nearest villager you could talk to. */
  nearest(p: THREE.Vector3, maxD = 2.6): Npc | null {
    let best: Npc | null = null, bd = maxD;
    for (const n of this.list) {
      if (n.away || n.fixed || harmed(n)) continue;
      const d = Math.hypot(n.pos.x - p.x, n.pos.z - p.z);
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    return best;
  }

  /** Face the player and say something useful. */
  greet(n: Npc, p: THREE.Vector3): string {
    n.target = null;
    n.via = [];
    n.wait = 4;
    n.yaw = Math.atan2(-(p.x - n.pos.x), -(p.z - n.pos.z));
    const lines = n.lines ?? LINES;
    return `${n.name}: “${lines[Math.floor(n.rnd() * lines.length)]}”`;
  }

  update(dt: number, player: THREE.Vector3, night: number, labels = true) {
    for (const n of this.list) {
      const far = Math.hypot(n.pos.x - player.x, n.pos.z - player.z) > 160;
      n.view.root.visible = !far && !n.away;
      // a name only shows up close, when you could talk to them (CSS2DRenderer owns style.display)
      n.label.visible = labels && !n.away && Math.hypot(n.pos.x - player.x, n.pos.z - player.z) < 3.2;
      if (n.harm && updateHarm(n, dt, far, (x, z) => this.terrain.heightAt(x, z), (p) => this.collide(p))) continue;
      if (far) continue;
      if (n.fixed) {
        // turn to face you when you come up to the yard
        const near = Math.hypot(n.pos.x - player.x, n.pos.z - player.z) < 9;
        const want = near && (!n.seller || Math.hypot(n.pos.x - player.x, n.pos.z - player.z) < 5) ? Math.atan2(-(player.x - n.pos.x), -(player.z - n.pos.z)) : n.yaw;
        let dy = Math.atan2(Math.sin(want - n.yaw), Math.cos(want - n.yaw));
        n.yaw += dy * Math.min(1, dt * 3);
        n.label.visible = labels && Math.hypot(n.pos.x - player.x, n.pos.z - player.z) < 6;
        n.view.root.position.copy(n.pos);
        n.view.root.rotation.y = n.yaw;
        let fixedAnim: "idle" | "talk" | "wave" = near ? "talk" : "idle";
        if (n.seller) {
          // sellers turn back to their counter, and every few seconds show off the goods or call out to the street
          const close = Math.hypot(n.pos.x - player.x, n.pos.z - player.z) < 5;
          if (!close) n.yaw += Math.atan2(Math.sin(n.seller.yaw - n.yaw), Math.cos(n.seller.yaw - n.yaw)) * Math.min(1, dt * 2);
          n.wait -= dt;
          if (n.wait <= 0) {
            n.wait = 2.5 + n.rnd() * 4;
            n.seller.gest = n.rnd();
          }
          const g = n.seller.gest;
          fixedAnim = close ? (g < 0.3 ? "wave" : "talk") : near ? (g < 0.5 ? "wave" : "talk") : g < 0.4 ? "talk" : g < 0.55 ? "wave" : "idle";
        }
        n.view.setAnim(fixedAnim);
        n.view.update(dt);
        continue;
      }
      const goHome = night > 0.6;
      if (n.away) {
        if (!goHome) n.away = false;
        continue;
      }
      let anim: "idle" | "walk" | "talk" = "idle";
      let speed = 0;
      if (n.target) {
        const dx = n.target.x - n.pos.x, dz = n.target.z - n.pos.z;
        const d = Math.hypot(dx, dz);
        // politely stop for the player
        const blocked = Math.hypot(player.x - n.pos.x, player.z - n.pos.z) < 1.1;
        if (d < 0.4 && n.via.length) n.target = n.via.shift()!;
        else if (d < 0.4) {
          n.target = null;
          if (goHome && n.pos.distanceTo(this.tmp.set(n.home.x, n.pos.y, n.home.z)) < 1) n.away = true;
          n.wait = 3 + n.rnd() * 8;
        } else if (!blocked) {
          speed = 1.25;
          const step = Math.min(d, speed * dt);
          const ox = n.pos.x, oz = n.pos.z;
          n.pos.x += (dx / d) * step;
          n.pos.z += (dz / d) * step;
          this.collide(n.pos);
          this.avoidSolid(n.pos, ox, oz);
          // wedged against something for a while: give up on this trip
          n.stuckT += dt;
          if (n.stuckT > 3) {
            if (n.pos.distanceTo(n.stuckAt) < 0.6) {
              n.target = null;
              n.via = [];
              n.wait = 1;
            }
            n.stuckT = 0;
            n.stuckAt.copy(n.pos);
          }
          const want = Math.atan2(-dx, -dz);
          let dy = want - n.yaw;
          dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          n.yaw += dy * Math.min(1, dt * 6);
          anim = "walk";
        }
      } else {
        n.wait -= dt;
        // chat with a neighbour if one is close
        n.talk = this.list.some((o) => o !== n && !o.away && !o.target && Math.hypot(o.pos.x - n.pos.x, o.pos.z - n.pos.z) < 2.6);
        anim = n.talk ? "talk" : "idle";
        if (n.wait <= 0) {
          let dest: THREE.Vector3;
          if (goHome) dest = n.home.clone();
          else {
            const s = n.ownSpots ?? this.spots[n.village];
            // somewhere open to stand (not inside a house, a stall or the furniture)
            dest = s[0].clone();
            for (let tries = 0; tries < 5; tries++) {
              dest = s[Math.floor(n.rnd() * s.length)].clone();
              dest.x += (n.rnd() - 0.5) * 1.5;
              dest.z += (n.rnd() - 0.5) * 1.5;
              if (!this.solidHere(dest) && !this.inHouse(dest)) break;
            }
          }
          this.route(n, dest);
        }
      }
      n.pos.y = this.groundAt(n.pos.x, n.pos.z) ?? this.terrain.heightAt(n.pos.x, n.pos.z);
      n.view.root.position.copy(n.pos);
      n.view.root.rotation.y = n.yaw;
      n.view.setAnim(anim, anim === "walk" ? speed : undefined);
      n.view.update(dt);
    }
  }

  /**
   * Walk to `dest`. Houses face the square, so going from one doorstep to another straight would cut through
   * them: go out to the square's edge, across, and back out instead.
   */
  private route(n: Npc, dest: THREE.Vector3) {
    n.via = [];
    n.stuckT = 0;
    n.stuckAt.copy(n.pos);
    const sq = !n.ownSpots ? this.dressing.squares[n.village] : null;
    if (sq) {
      const edge = (p: THREE.Vector3) => {
        const dx = p.x - sq.x, dz = p.z - sq.z, d = Math.hypot(dx, dz) || 1;
        return new THREE.Vector3(sq.x + (dx / d) * 5, 0, sq.z + (dz / d) * 5);
      };
      const out = Math.hypot(n.pos.x - sq.x, n.pos.z - sq.z) > 7, to = Math.hypot(dest.x - sq.x, dest.z - sq.z) > 7;
      if (out && to) {
        n.target = edge(n.pos);
        n.via = [edge(dest), dest];
        return;
      }
    }
    n.target = dest;
  }

  private solidHere(p: THREE.Vector3) {
    if (!this.solidAt) return false;
    const y = this.groundAt(p.x, p.z) ?? this.terrain.heightAt(p.x, p.z);
    return this.solidAt(p.x, y, p.z);
  }

  /** Stepped into something solid (from ox, oz): slide along it on one axis, or stay put. */
  private avoidSolid(p: THREE.Vector3, ox: number, oz: number) {
    if (!this.solidHere(p)) return;
    const nx = p.x, nz = p.z;
    // already wedged in where they stood? let them walk on out
    p.set(ox, p.y, oz);
    if (this.solidHere(p)) {
      p.set(nx, p.y, nz);
      return;
    }
    if (!this.solidHere(p.set(nx, p.y, oz))) return;
    if (!this.solidHere(p.set(ox, p.y, nz))) return;
    p.set(ox, p.y, oz);
  }

  private inHouse(p: THREE.Vector3) {
    for (const list of [this.dressing.houses, this.moreHouses()])
      for (const h of list) {
        const dx = p.x - h.x, dz = p.z - h.z;
        if (dx * dx + dz * dz > 100) continue;
        const c = Math.cos(h.yaw), s = Math.sin(h.yaw);
        if (Math.abs(dx * c - dz * s) < h.hw + 0.35 && Math.abs(dx * s + dz * c) < h.hd + 0.35) return true;
      }
    return false;
  }

  /** Keep a villager out of house footprints (slide along the walls): they live outdoors, clear of the furniture. */
  private collide(p: THREE.Vector3) {
    for (const h of [...this.dressing.houses, ...this.moreHouses()]) {
      const dx = p.x - h.x, dz = p.z - h.z;
      if (dx * dx + dz * dz > 100) continue;
      // into the house's frame (yaw about +y)
      const c = Math.cos(h.yaw), s = Math.sin(h.yaw);
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      const ex = h.hw + 0.35, ez = h.hd + 0.35;
      if (Math.abs(lx) >= ex || Math.abs(lz) >= ez) continue;
      // push out through the nearest wall
      let ox = lx, oz = lz;
      if (ex - Math.abs(lx) < ez - Math.abs(lz)) ox = Math.sign(lx || 1) * ex;
      else oz = Math.sign(lz || 1) * ez;
      p.x = h.x + ox * c + oz * s;
      p.z = h.z - ox * s + oz * c;
    }
  }

  dispose() {
    for (const n of this.list) {
      n.label.element.remove();
      n.view.dispose();
    }
    this.list = [];
  }
}
