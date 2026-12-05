// The fighting arenas (võ đài) beside the two great village castles: the buildings are world/Arena.ts (laid out in
// world/arenaLayout.ts); this is what goes on in them.
//
// - The arena master stands at his table before the main gate. Press E to challenge the next of the arena's five
//   champions (your place on each arena's ladder is saved). Bring a sword or a spear (he lends you a spear if you
//   have neither).
// - A bout: you walk out of one gate, the champion out of the other, the crowd roars, the bell, 3-2-1, fight.
//   Champions fight like people, not beasts: telegraphed blows you can read (a glowing strike zone on the ground,
//   a lane before a lunge, a ring before a spin or a leap) and slide through (C). A blow right after a dodge is a
//   counter, and only a counter breaks a champion's guard. Higher up the ladder they're quicker, hit harder, guard,
//   and know more moves.
// - Nobody dies in the ring: at the end of your health you yield (and come to outside the gate); step out through
//   a gate and the bout is forfeit. Win and the purse is yours, the crowd goes wild.
// - Player against player: inside the ring, your blows land on anyone else in it (they're told when they step in).
//   The one struck judges the hit (both have to be in the ring), and yields at the end of their health; the winner
//   hears it and takes a purse from the crowd.
// - Others nearby see your champion (a puppet driven by your client's broadcast) and hear the results.
import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { LOOKS, type AnimState, type LookId, type LookStyle } from "../../shared/protocol";
import type { ItemId } from "../../shared/items";
import type { Assets, CharacterAsset } from "../assets/Assets";
import type { Physics } from "../engine/physics";
import { prefGet, prefSet } from "../net/identity";
import { CharacterView } from "../player/CharacterView";
import type { PlayerController } from "../player/PlayerController";
import type { Hud } from "../ui/Hud";
import { Arena } from "../world/Arena";
import { allArenas, arenaLocal, arenaWorld, BARRIER, RING, type ArenaPlace } from "../world/arenaLayout";
import { Lanterns } from "../world/Lanterns";
import { mulberry32 } from "../world/noise";
import type { GameAudio } from "./Audio";
import { damageNumber, type CombatFx, type LaneFx, type RingFx } from "./CombatFx";
import type { Inventory } from "./Inventory";

export interface ArenasHost {
  scene: THREE.Scene;
  assets: Assets;
  physics: Physics;
  audio: GameAudio;
  loadLook(l: LookId): Promise<CharacterAsset | null>;
  player(): PlayerController | null;
  /** in a boat or riding */
  busy(): boolean;
  hud(): Hud | null;
  inv(): Inventory | null;
  fx(): CombatFx | null;
  /** the usual way you get hurt (a slide's dodge saves you; at 0 it asks spare()) */
  hurt(dmg: number, from: THREE.Vector3, what: string): void;
  /** back to full health */
  heal(): void;
  /** turn you (and the camera) to face `yaw` */
  face(yaw: number): void;
  kick(a: number): void;
  myName(): string;
  send(m: { t: "ev"; k: string; a?: number[]; s?: string; to?: string }): void;
  others(): { id: string; pos: THREE.Vector3 }[];
  nameOf(id: string): string | null;
  night(): number;
}

type Move = "combo" | "lunge" | "spin" | "leap";
interface ChampDef {
  name: string;
  title: string;
  look: LookId;
  style: LookStyle;
  weapon: "sword" | "spear";
  hp: number;
  dmg: number;
  /** windup length (1: a beginner's, plain to read; lower is quicker) */
  tempo: number;
  moves: Move[];
  /** raises a guard after a flurry of blows (only a counter breaks it) */
  guard: boolean;
  purse: number;
  scale: number;
}

const LADDERS: Record<string, ChampDef[]> = {
  cs: [
    { name: "Tèo", title: "the farmhand", look: "villager_m", style: [2, 4, 2], weapon: "spear", hp: 110, dmg: 9, tempo: 1.25, moves: ["combo"], guard: false, purse: 20, scale: 1 },
    { name: "Chị Ba", title: "of the long staff", look: "fisher_f", style: [1, 1, 3], weapon: "spear", hp: 160, dmg: 11, tempo: 1.12, moves: ["combo", "lunge"], guard: false, purse: 40, scale: 1 },
    { name: "Anh Hổ", title: "the Market Tiger", look: "ranger_m", style: [6, 4, 3], weapon: "sword", hp: 220, dmg: 13, tempo: 1, moves: ["combo", "lunge", "spin"], guard: true, purse: 70, scale: 1.05 },
    { name: "Cô Phượng", title: "the Red Phoenix", look: "ranger_f", style: [6, 2, 1], weapon: "sword", hp: 270, dmg: 14, tempo: 0.9, moves: ["combo", "spin", "lunge", "leap"], guard: true, purse: 110, scale: 1.02 },
    { name: "Võ Sư Long", title: "Champion of Châu Sa", look: "villager_m", style: [1, 4, 4], weapon: "spear", hp: 380, dmg: 16, tempo: 0.82, moves: ["combo", "lunge", "spin", "leap"], guard: true, purse: 200, scale: 1.12 },
  ],
  bt: [
    { name: "Cu Tí", title: "the stable boy", look: "villager_m", style: [3, 3, 1], weapon: "spear", hp: 110, dmg: 9, tempo: 1.25, moves: ["combo"], guard: false, purse: 20, scale: 0.96 },
    { name: "Bà Năm", title: "the fishwife", look: "fisher_f", style: [5, 6, 2], weapon: "sword", hp: 160, dmg: 11, tempo: 1.12, moves: ["combo", "spin"], guard: false, purse: 40, scale: 1 },
    { name: "Anh Sấm", title: "the Thunderclap", look: "fisher_m", style: [1, 1, 4], weapon: "sword", hp: 220, dmg: 13, tempo: 1, moves: ["combo", "leap", "lunge"], guard: true, purse: 70, scale: 1.08 },
    { name: "Cô Sương", title: "the Mist Blade", look: "ranger_f", style: [0, 5, 1], weapon: "spear", hp: 270, dmg: 14, tempo: 0.9, moves: ["combo", "lunge", "spin", "leap"], guard: true, purse: 110, scale: 1 },
    { name: "Đô Úy Kiên", title: "Champion of Ba Tơ", look: "ranger_m", style: [1, 2, 3], weapon: "sword", hp: 380, dmg: 16, tempo: 0.82, moves: ["combo", "lunge", "spin", "leap"], guard: true, purse: 200, scale: 1.12 },
  ],
};
const MASTERS: Record<string, string> = { cs: "Trọng tài Quang", bt: "Trọng tài Hiền" };
const RED = 0xff4a2a, GOLD = 0xffc35a;
/** the telegraphs painted on the sand: a deep red that reads in bright sun */
const TELL = 0xc81e10;
/** how high a sitting spectator's root sits above the bench's tier floor (bench seat height) */
const SIT_Y = 0.42;

/** facing (the characters' convention: forward is (−sin y, −cos y)) */
const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz);
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

interface Spectator {
  view: CharacterView;
  pos: THREE.Vector3;
  yaw: number;
  anim: AnimState;
  next: number;
}

interface Site {
  place: ArenaPlace;
  idx: number;
  arena: Arena;
  crowd: Spectator[];
  master: CharacterView | null;
  masterPos: THREE.Vector3;
  masterYaw: number;
  /** 0..1: how excited the crowd is */
  hype: number;
}

interface Champ {
  site: Site;
  def: ChampDef;
  rank: number;
  view: CharacterView;
  label: CSS2DObject;
  pos: THREE.Vector3;
  y: number;
  yaw: number;
  hp: number;
  max: number;
  tempo: number;
  state: "salute" | "stalk" | "move" | "stagger" | "guard" | "down" | "won";
  t: number;
  move: Move | null;
  /** stage within the move, its clock, whether this stage's blow has been struck */
  stage: number;
  st: number;
  struck: boolean;
  aim: THREE.Vector3;
  from: THREE.Vector3;
  dashLen: number;
  rest: number;
  strafe: number;
  lane: LaneFx | null;
  ring: RingFx | null;
  wave: { fx: RingFx; r: number; hit: boolean } | null;
  hits: number[];
  freeze: number;
  enraged: boolean;
  spin: number;
}

/** A champion seen from another player's bout: just a body that follows the broadcast. */
interface Puppet {
  view: CharacterView;
  to: THREE.Vector3;
  yaw: number;
  seen: number;
  anim: number;
}
const PUPPET_ANIMS: AnimState[] = ["idle", "walk", "run", "attack", "tumble", "wave", "sit", "jump"];

export class Arenas {
  private sites: Site[] = [];
  private lanterns: Lanterns;
  private champ: Champ | null = null;
  private puppets = new Map<string, Puppet>();
  private bar: HTMLElement;
  private barFill: HTMLElement;
  private barName: HTMLElement;
  private sendT = 0;
  /** a blow from another player in a ring: who, and when (you yield to them) */
  private lastPvp: { id: string; t: number } | null = null;
  /** recovering after yielding: no more blows land for a moment */
  private yieldedUntil = 0;
  private wasInRing: string | null = null;
  private outro: number | null = null;
  private rnd = mulberry32(4242);

  constructor(private h: ArenasHost) {
    this.lanterns = new Lanterns(h.scene);
    this.bar = document.createElement("div");
    this.bar.style.cssText =
      "position:fixed;bottom:92px;left:50%;transform:translateX(-50%);width:min(440px,70vw);pointer-events:none;display:none;z-index:30;text-align:center;font:600 14px/1.2 system-ui,sans-serif;color:#ffe7b0;text-shadow:0 1px 3px #000";
    this.barName = document.createElement("div");
    this.barName.style.marginBottom = "4px";
    const track = document.createElement("div");
    track.style.cssText = "height:10px;border-radius:5px;background:rgba(30,18,4,.75);border:1px solid #8a5a12;overflow:hidden";
    this.barFill = document.createElement("div");
    this.barFill.style.cssText = "height:100%;width:100%;background:linear-gradient(90deg,#a8640c,#ffc84a);transition:width .2s";
    track.appendChild(this.barFill);
    this.bar.append(this.barName, track);
    document.body.appendChild(this.bar);
  }

  /** In a champion bout right now. */
  get inBout() {
    return !!this.champ && this.champ.state !== "down" && this.champ.state !== "won";
  }

  private rankKey(s: Site) {
    return `arena_${s.place.spec.id}`;
  }
  private rankOf(s: Site) {
    return Math.max(0, Math.min(5, Number(prefGet(this.rankKey(s)) ?? 0) || 0));
  }

  // ------------------------------------------------------------------ building

  private ensure(cam: THREE.Vector3) {
    allArenas().forEach((place, idx) => {
      if (this.sites.some((s) => s.place === place) || Math.hypot(cam.x - place.x, cam.z - place.z) > 1100) return;
      const arena = new Arena(place, this.h.physics);
      this.h.scene.add(arena.group);
      const site: Site = { place, idx, arena, crowd: [], master: null, masterPos: arena.spots.master, masterYaw: arena.spots.masterYaw, hype: 0 };
      this.sites.push(site);
      void arena.build(this.h.assets).then(() => {
        this.lanterns.addStrings(arena.strings);
        void this.populate(site);
      });
    });
  }

  /** The crowd in the stands and the arena master at his table. */
  private async populate(s: Site) {
    const r = mulberry32(s.idx * 977 + 13);
    const seats = s.arena.seats.filter(() => r() < 0.22).slice(0, 26);
    const jobs = seats.map(async (seat) => {
      const asset = await this.h.loadLook(LOOKS[Math.floor(r() * LOOKS.length)]);
      const view = new CharacterView(asset, [Math.floor(r() * 7), Math.floor(r() * 7), Math.floor(r() * 5)]);
      const pos = seat.pos.clone();
      view.root.position.set(pos.x, pos.y + SIT_Y, pos.z);
      view.root.rotation.y = seat.yaw;
      view.setAnim("sit");
      // (a crowd's shadows cost a whole extra pass of skinned meshes and nobody sees them up in the stands)
      view.root.traverse((o) => (o.castShadow = false));
      this.h.scene.add(view.root);
      s.crowd.push({ view, pos, yaw: seat.yaw, anim: "sit", next: r() * 3 });
    });
    const masterJob = this.h.loadLook("villager_m").then((asset) => {
      const v = new CharacterView(asset, [5, 4, 2]);
      v.root.position.copy(s.masterPos);
      v.root.rotation.y = s.masterYaw;
      const el = document.createElement("div");
      el.className = "nameplate npc";
      el.textContent = `${MASTERS[s.place.spec.id] ?? "Trọng tài"} · arena master`;
      const label = new CSS2DObject(el);
      label.position.set(0, 2.15, 0);
      v.root.add(label);
      this.h.scene.add(v.root);
      s.master = v;
    });
    await Promise.all([...jobs, masterJob]).catch((e) => console.warn("[arena] crowd failed", e));
  }

  // ------------------------------------------------------------------ talking to the arena master

  private nearMaster(): Site | null {
    const p = this.h.player();
    if (!p || this.h.busy() || this.champ) return null;
    for (const s of this.sites) if (s.master && Math.hypot(p.pos.x - s.masterPos.x, p.pos.z - s.masterPos.z) < 3.4) return s;
    return null;
  }

  prompt(): string | null {
    const s = this.nearMaster();
    if (!s) return null;
    const ladder = LADDERS[s.place.spec.id];
    const rank = this.rankOf(s);
    if (rank >= ladder.length) {
      const c = ladder[ladder.length - 1];
      return `E: Rematch ${c.name}, ${c.title} (🪙 ${Math.round(c.purse / 4)})`;
    }
    const c = ladder[rank];
    return `E: Challenge ${c.name}, ${c.title} · bout ${rank + 1} of ${ladder.length} (🪙 ${c.purse})`;
  }

  interact(): boolean {
    const s = this.nearMaster();
    if (!s) return false;
    const inv = this.h.inv(), hud = this.h.hud();
    if (!inv) return true;
    let weapon: ItemId | null = inv.held === "sword" || inv.held === "spear" ? inv.held : inv.count("sword") > 0 ? "sword" : inv.count("spear") > 0 ? "spear" : null;
    if (!weapon) {
      inv.add("spear", 1);
      weapon = "spear";
      hud?.toast(`${MASTERS[s.place.spec.id]}: “No blade? Take a spear from the rack. Bring it back with honour.” 🔱 +1`);
    }
    if (inv.held !== weapon) {
      const slot = inv.hotbar.indexOf(weapon);
      if (slot >= 0) inv.select(slot);
      else inv.equip(weapon, -1);
    }
    if (!prefGet("arena_told")) {
      prefSet("arena_told", "1");
      hud?.toast("Watch the ground: a glow shows where a blow will land. Slide (C) through it, then strike back for a counter. Nobody dies here: at the end of your strength you yield.");
    }
    this.startBout(s);
    return true;
  }

  // ------------------------------------------------------------------ a bout

  private async startBout(s: Site) {
    const p = this.h.player()!;
    const ladder = LADDERS[s.place.spec.id];
    const rank = Math.min(this.rankOf(s), ladder.length - 1);
    const def = ladder[rank];
    // you, in through the main gate; the champion, in through theirs
    const me = arenaWorld(s.place, 0, 6.5);
    p.teleport(me.x, s.place.y + 0.05, me.z);
    this.h.face(s.place.yaw);
    const at = arenaWorld(s.place, 0, -6.5);
    const asset = await this.h.loadLook(def.look);
    const view = new CharacterView(asset, def.style);
    view.root.scale.setScalar(def.scale);
    view.setHeld(def.weapon);
    view.addOutline(0xff7040, 0.012);
    const el = document.createElement("div");
    el.className = "nameplate npc";
    el.textContent = def.name;
    const label = new CSS2DObject(el);
    label.position.set(0, 2.25, 0);
    view.root.add(label);
    this.h.scene.add(view.root);
    const c: Champ = {
      site: s, def, rank, view, label, pos: new THREE.Vector3(at.x, s.place.y, at.z), y: 0, yaw: s.place.yaw + Math.PI, hp: def.hp, max: def.hp, tempo: def.tempo,
      state: "salute", t: 0, move: null, stage: 0, st: 0, struck: false, aim: new THREE.Vector3(), from: new THREE.Vector3(), dashLen: 0, rest: 1.2, strafe: 1,
      lane: null, ring: null, wave: null, hits: [], freeze: 0, enraged: false, spin: 0,
    };
    this.champ = c;
    this.outro = null;
    view.setAnim("wave");
    const hud = this.h.hud();
    hud?.combatPop(`${def.name}`, "arena");
    hud?.toast(`Bout ${rank + 1} of ${ladder.length}: ${def.name}, ${def.title}. ${def.moves.length > 1 ? `Knows: ${def.moves.join(", ")}.` : ""}`);
    this.h.audio.gong(0.8);
    this.cheer(s, 0.9, true);
    this.barName.textContent = `${def.name} · ${def.title}`;
    this.barFill.style.width = "100%";
    this.bar.style.display = "block";
    this.announce(s, `⚔ ${this.h.myName()} steps into the ring against ${def.name}!`);
    for (const [i, n] of ["3", "2", "1"].entries()) window.setTimeout(() => this.champ === c && c.state === "salute" && hud?.combatPop(n, "count"), 700 + i * 800);
  }

  private endBout(won: boolean, why?: string) {
    const c = this.champ;
    if (!c || c.state === "down" || c.state === "won") return;
    const s = c.site, hud = this.h.hud();
    this.clearTelegraphs(c);
    c.t = 0;
    if (won) {
      c.state = "down";
      c.view.setAnim("tumble");
      const ladder = LADDERS[s.place.spec.id];
      const rematch = this.rankOf(s) >= ladder.length;
      const purse = rematch ? Math.round(c.def.purse / 4) : c.def.purse;
      if (!rematch) prefSet(this.rankKey(s), String(c.rank + 1));
      const got = this.h.inv()?.add("coin", purse) ?? 0;
      this.h.audio.coin();
      hud?.combatPop("VICTORY!", "arena");
      hud?.toast(`${c.def.name} yields! The purse is yours: 🪙 +${got}.${!rematch && c.rank + 1 >= ladder.length ? ` You are the champion of ${s.place.spec.name}!` : !rematch ? ` Next: ${ladder[c.rank + 1].name}, ${ladder[c.rank + 1].title}.` : ""}`);
      this.cheer(s, 1, true);
      this.confetti(s);
      this.announce(s, `🏆 ${this.h.myName()} defeats ${c.def.name} at ${s.place.spec.name}!`);
    } else {
      c.state = "won";
      c.view.setAnim("wave");
      hud?.combatPop(why === "forfeit" ? "FORFEIT" : "YOU YIELD", "boss");
      hud?.toast(why === "forfeit" ? "You left the ring: the bout is forfeit." : `${c.def.name} wins the bout. Rest, and come back for another try.`);
      this.cheer(s, 0.7, true);
      this.announce(s, `${c.def.name} beats ${this.h.myName()} at ${s.place.spec.name}.`);
      if (why !== "forfeit") window.setTimeout(() => this.recover(s), 2200);
    }
    this.outro = 4;
    this.bar.style.display = "none";
  }

  /** After yielding: back to full health, outside the main gate. */
  private recover(s: Site) {
    const p = this.h.player();
    this.h.heal();
    if (!p) return;
    const w = arenaWorld(s.place, 3, RING + 13 + 6);
    p.teleport(w.x, s.place.y + 0.05, w.z);
    this.h.face(s.place.yaw + Math.PI);
  }

  /** At the end of your health in a ring: yield instead of dying (true: handled). */
  spare(): boolean {
    const now = performance.now();
    if (this.inBout) {
      this.endBout(false);
      this.yieldedUntil = now + 3000;
      return true;
    }
    const p = this.h.player();
    if (!p || !this.lastPvp || now - this.lastPvp.t > 6000) return false;
    const s = this.siteAt(p.pos, 1.5);
    if (!s) return false;
    const winner = this.lastPvp.id;
    this.lastPvp = null;
    this.yieldedUntil = now + 3000;
    this.h.send({ t: "ev", k: "pvpwon", a: [s.idx], to: winner });
    const wn = this.h.nameOf(winner) ?? "Your opponent";
    this.h.hud()?.combatPop("YOU YIELD", "boss");
    this.h.hud()?.toast(`You yield to ${wn}.`);
    this.cheer(s, 1, true);
    this.announce(s, `⚔ ${wn} defeats ${this.h.myName()} in the ring at ${s.place.spec.name}!`, true);
    window.setTimeout(() => this.recover(s), 1800);
    return true;
  }

  // ------------------------------------------------------------------ the champion's fighting

  private clearTelegraphs(c: Champ) {
    c.lane?.dispose();
    c.ring?.dispose();
    c.wave?.fx.dispose();
    c.lane = c.ring = c.wave = null;
  }

  /** Hit the player if they're in reach (the usual hurt: a slide dodges it). */
  private blow(c: Champ, dmg: number, reach: number, front: boolean) {
    const p = this.h.player();
    if (!p) return;
    const dx = p.pos.x - c.pos.x, dz = p.pos.z - c.pos.z, d = Math.hypot(dx, dz);
    if (d > reach || Math.abs(p.pos.y - (c.site.place.y + c.y)) > 1.8) return;
    if (front && d > 0.4) {
      const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
      if ((dx * fx + dz * fz) / d < 0.25) return;
    }
    this.h.hurt(Math.round(dmg), c.pos, c.def.name);
    if (!p.dodging) this.cheer(c.site, 0.45);
  }

  private pickMove(c: Champ, d: number): Move | "approach" {
    const has = (m: Move) => c.def.moves.includes(m);
    const r = this.rnd();
    if (d > 6.5) return has("lunge") && r < 0.55 ? "lunge" : has("leap") && r < 0.85 ? "leap" : "approach";
    if (d > 3.2) return has("leap") && r < 0.3 ? "leap" : has("lunge") && r < 0.55 ? "lunge" : "approach";
    return has("spin") && r < 0.35 ? "spin" : "combo";
  }

  private begin(c: Champ, m: Move | "approach") {
    c.state = "move";
    c.move = m === "approach" ? null : m;
    c.stage = 0;
    c.st = 0;
    c.struck = false;
    c.t = 0;
    const fx = this.h.fx();
    if (m === "approach") return;
    const p = this.h.player()!;
    this.h.audio.windup(0.8);
    if (m === "combo") c.lane = fx?.lane(TELL, true) ?? null;
    if (m === "lunge") {
      c.lane = fx?.lane(TELL, true) ?? null;
      c.from.copy(c.pos);
    }
    if (m === "spin") c.ring = fx?.ring(TELL, 0.6, true) ?? null;
    if (m === "leap") {
      c.ring = fx?.ring(TELL, 0.5, true) ?? null;
      c.from.copy(c.pos);
      // where you are now (inside the ring)
      const l = arenaLocal(c.site.place, p.pos.x, p.pos.z), lr = Math.hypot(l.lx, l.lz), k = lr > RING - 1.5 ? (RING - 1.5) / lr : 1;
      const w = arenaWorld(c.site.place, l.lx * k, l.lz * k);
      c.aim.set(w.x, c.site.place.y, w.z);
    }
  }

  private finishMove(c: Champ) {
    this.clearTelegraphs(c);
    c.state = "stalk";
    c.move = null;
    c.t = 0;
    c.rest = (0.6 + this.rnd() * 0.8) * c.tempo;
    c.strafe = this.rnd() < 0.5 ? -1 : 1;
  }

  /** Keep inside the ring. */
  private clampRing(c: Champ) {
    const pl = c.site.place, l = arenaLocal(pl, c.pos.x, c.pos.z), r = Math.hypot(l.lx, l.lz), max = RING - 0.7;
    if (r > max) {
      const w = arenaWorld(pl, (l.lx * max) / r, (l.lz * max) / r);
      c.pos.x = w.x;
      c.pos.z = w.z;
    }
  }

  private turnTo(c: Champ, x: number, z: number, rate: number, dt: number) {
    const want = yawTo(x - c.pos.x, z - c.pos.z);
    const d = angDiff(want, c.yaw);
    c.yaw += Math.sign(d) * Math.min(Math.abs(d), rate * dt);
  }

  private stepChamp(c: Champ, dt: number) {
    const p = this.h.player();
    if (!p) return;
    const fx = this.h.fx();
    c.t += dt;
    const dx = p.pos.x - c.pos.x, dz = p.pos.z - c.pos.z, d = Math.hypot(dx, dz);
    const fwdX = -Math.sin(c.yaw), fwdZ = -Math.cos(c.yaw);
    let speed = 0;
    if (c.freeze > 0) {
      c.freeze -= dt;
      return;
    }
    // the last champion grows furious at half health: quicker
    if (!c.enraged && c.rank >= 4 && c.hp < c.max / 2) {
      c.enraged = true;
      c.tempo *= 0.85;
      this.h.hud()?.combatPop(`${c.def.name} is furious!`, "boss");
      this.h.audio.roar(0.6);
      this.cheer(c.site, 0.8, true);
    }
    // leaving the ring forfeits; so does getting in a boat or on a horse
    const pl = arenaLocal(c.site.place, p.pos.x, p.pos.z);
    if (c.state !== "salute" && (Math.hypot(pl.lx, pl.lz) > BARRIER + 3 || this.h.busy())) return this.endBout(false, "forfeit");

    switch (c.state) {
      case "salute":
        this.turnTo(c, p.pos.x, p.pos.z, 3, dt);
        if (c.t > 3.1) {
          c.state = "stalk";
          c.t = 0;
          c.rest = 0.6;
          this.h.hud()?.combatPop("FIGHT!", "count");
          this.h.audio.gong(1);
          this.cheer(c.site, 1, true);
        }
        break;
      case "stalk": {
        // circle you at a fencer's distance, then pick a move
        this.turnTo(c, p.pos.x, p.pos.z, 5, dt);
        const want = c.def.moves.length > 1 ? 3.6 : 2.8;
        const radial = THREE.MathUtils.clamp((d - want) * 1.2, -1.6, 2.6);
        const sx = -fwdZ * c.strafe, sz = fwdX * c.strafe;
        c.pos.x += (fwdX * radial + sx * 1.5) * dt;
        c.pos.z += (fwdZ * radial + sz * 1.5) * dt;
        speed = Math.hypot(radial, 1.5);
        c.rest -= dt;
        if (c.rest <= 0) this.begin(c, this.pickMove(c, d));
        break;
      }
      case "guard":
        // shield up, backing off a step
        this.turnTo(c, p.pos.x, p.pos.z, 8, dt);
        c.pos.x -= fwdX * 0.9 * dt;
        c.pos.z -= fwdZ * 0.9 * dt;
        speed = 0.9;
        if (c.t > 1.3) this.finishMove(c);
        break;
      case "stagger":
        if (c.t > 0.75) this.finishMove(c);
        break;
      case "move":
        speed = this.stepMove(c, dt, d, fx);
        break;
      case "down":
      case "won":
        break;
    }
    this.clampRing(c);
    // the body: its pose and place
    const v = c.view;
    if (c.state === "down") {
      if (c.t > 0.9 && v.anim !== "sit") v.setAnim("sit");
    } else if (c.state === "won") {
      if (c.t > 2.2 && v.anim !== "dance") v.setAnim("dance");
    } else if (c.state === "salute") {
      if (c.t > 1.6 && v.anim === "wave") v.setAnim("idle");
    } else if (c.move === "leap" && c.stage === 1) v.setAnim("jump");
    else if (v.anim !== "attack" || c.state !== "move") v.setAnim(speed > 3 ? "run" : speed > 0.3 ? "walk" : "idle", speed);
    if (c.spin > 0) {
      c.spin = Math.max(0, c.spin - dt);
      c.yaw += dt * 18;
    }
    v.root.position.set(c.pos.x, c.site.place.y + c.y, c.pos.z);
    v.root.rotation.y = c.yaw;
  }

  /** One frame of the move in hand; returns how fast the champion is moving. */
  private stepMove(c: Champ, dt: number, d: number, fx: CombatFx | null): number {
    const p = this.h.player()!;
    const pl = c.site.place;
    c.st += dt;
    const T = c.tempo;
    const fwdX = -Math.sin(c.yaw), fwdZ = -Math.cos(c.yaw);
    const telegraphSparks = (k: number) => {
      if (this.rnd() < dt * 14 * k) fx?.sparks(new THREE.Vector3(c.pos.x + fwdX * 0.5, pl.y + 1.5 * c.def.scale, c.pos.z + fwdZ * 0.5), RED, 2, 1.5);
    };
    if (!c.move) {
      // close in at a run, then a combo (a lunge if you keep running)
      this.turnTo(c, p.pos.x, p.pos.z, 7, dt);
      const sp = 4.6;
      c.pos.x += fwdX * sp * dt;
      c.pos.z += fwdZ * sp * dt;
      if (d < 2.7) this.begin(c, "combo");
      else if (c.st > 3 && c.def.moves.includes("lunge")) this.begin(c, "lunge");
      return sp;
    }
    switch (c.move) {
      case "combo": {
        const n = c.rank >= 2 ? 3 : 2;
        const wind = (c.stage === 0 ? 0.75 : 0.5) * T, after = 0.3;
        if (c.st < wind) {
          // winding up: turning to follow you (circle to the side to make him miss), the strike zone glowing
          this.turnTo(c, p.pos.x, p.pos.z, 2.6, dt);
          c.lane?.set(c.pos.x, pl.y, c.pos.z, c.yaw + Math.PI, 3.0, 2.4, 0.15 + 0.55 * (c.st / wind));
          telegraphSparks(1);
          return 0;
        }
        if (!c.struck) {
          c.struck = true;
          c.view.swing();
          this.h.audio.swoosh(0.8);
          c.pos.x += fwdX * 0.6;
          c.pos.z += fwdZ * 0.6;
          c.lane?.set(c.pos.x, pl.y, c.pos.z, c.yaw + Math.PI, 3.0, 2.4, 0.9);
          this.blow(c, c.def.dmg, 3.0, true);
        }
        c.lane?.set(c.pos.x, pl.y, c.pos.z, c.yaw + Math.PI, 3.0, 2.4, Math.max(0, 0.9 - (c.st - wind) * 4));
        if (c.st > wind + after) {
          c.stage++;
          c.st = 0;
          c.struck = false;
          if (c.stage >= n) this.finishMove(c);
          else this.h.audio.windup(0.5);
        }
        return 0;
      }
      case "lunge": {
        const wind = 0.85 * T;
        if (c.stage === 0) {
          this.turnTo(c, p.pos.x, p.pos.z, 3, dt);
          // the lane: as far as the ring allows, up to 11 m
          let len = 11;
          for (; len > 3; len -= 0.5) {
            const l = arenaLocal(pl, c.pos.x + fwdX * len, c.pos.z + fwdZ * len);
            if (Math.hypot(l.lx, l.lz) < RING - 0.8) break;
          }
          c.dashLen = len;
          c.lane?.set(c.pos.x, pl.y, c.pos.z, c.yaw + Math.PI, len, 2.4, 0.15 + 0.6 * (c.st / wind));
          telegraphSparks(1.5);
          if (c.st >= wind) {
            c.stage = 1;
            c.st = 0;
            c.from.copy(c.pos);
            c.view.setAnim("run", 8);
            this.h.audio.swoosh(1);
          }
          return 0;
        }
        if (c.stage === 1) {
          const sp = 17;
          c.pos.x += fwdX * sp * dt;
          c.pos.z += fwdZ * sp * dt;
          c.lane?.set(c.from.x, pl.y, c.from.z, c.yaw + Math.PI, c.dashLen, 2.4, 0.8);
          if (!c.struck && Math.hypot(p.pos.x - c.pos.x, p.pos.z - c.pos.z) < 1.5) {
            c.struck = true;
            c.view.swing();
            this.blow(c, c.def.dmg * 1.3, 1.6, false);
          }
          if (c.pos.distanceTo(c.from) >= c.dashLen) {
            c.stage = 2;
            c.st = 0;
            c.lane?.dispose();
            c.lane = null;
          }
          return sp;
        }
        // overbalanced at the end of it: open to a punish
        if (c.st > 0.75) this.finishMove(c);
        return 0;
      }
      case "spin": {
        const wind = 0.9 * T, R = 3.5;
        if (c.stage === 0) {
          c.ring?.set(c.pos.x, pl.y, c.pos.z, R * (0.6 + 0.4 * (c.st / wind)), 0.2 + 0.6 * (c.st / wind));
          telegraphSparks(1.5);
          if (c.st >= wind) {
            c.stage = 1;
            c.st = 0;
            c.spin = 0.35;
            c.view.swing();
            this.h.audio.swoosh(1);
            fx?.spray(c.pos.x, pl.y, c.pos.z, R * 0.8, RED, 18);
            this.blow(c, c.def.dmg * 1.2, R + 0.2, false);
          }
          return 0;
        }
        c.ring?.set(c.pos.x, pl.y, c.pos.z, R, Math.max(0, 0.8 - c.st * 3));
        if (c.st > 0.7) this.finishMove(c);
        return 0;
      }
      case "leap": {
        const wind = 0.8 * T, air = 0.65, R = 2.7;
        if (c.stage === 0) {
          this.turnTo(c, c.aim.x, c.aim.z, 6, dt);
          c.ring?.set(c.aim.x, pl.y, c.aim.z, R, 0.2 + 0.65 * (c.st / wind));
          telegraphSparks(2);
          if (c.st >= wind) {
            c.stage = 1;
            c.st = 0;
            c.from.copy(c.pos);
            this.h.audio.swoosh(0.9);
          }
          return 0;
        }
        if (c.stage === 1) {
          const k = Math.min(1, c.st / air);
          c.pos.lerpVectors(c.from, c.aim, k);
          c.y = Math.sin(k * Math.PI) * 3.6;
          c.ring?.set(c.aim.x, pl.y, c.aim.z, R, 0.85);
          if (k >= 1) {
            c.y = 0;
            c.stage = 2;
            c.st = 0;
            c.view.swing();
            this.h.audio.slam(0.8);
            this.h.kick(0.35);
            fx?.spray(c.pos.x, pl.y, c.pos.z, 1.2, 0xc8a070, 24);
            this.blow(c, c.def.dmg * 1.4, R, false);
            c.ring?.dispose();
            c.ring = null;
            // and a shockwave rolling out across the sand: slide through it or jump it
            const w = fx?.ring(GOLD, 0.9);
            if (w) c.wave = { fx: w, r: R, hit: false };
          }
          return 9;
        }
        if (c.wave) {
          const prev = c.wave.r;
          c.wave.r += 9 * dt;
          c.wave.fx.set(c.pos.x, pl.y, c.pos.z, c.wave.r, Math.max(0, 1 - c.wave.r / 10));
          if (this.rnd() < 0.6) fx?.spray(c.pos.x, pl.y, c.pos.z, c.wave.r, 0xd8b070, 2);
          const pd = Math.hypot(p.pos.x - c.pos.x, p.pos.z - c.pos.z);
          if (!c.wave.hit && pd > prev && pd <= c.wave.r && p.pos.y - pl.y < 0.5) {
            c.wave.hit = true;
            this.blow(c, c.def.dmg * 0.8, 99, false);
          }
          if (c.wave.r > 10) {
            c.wave.fx.dispose();
            c.wave = null;
          }
        }
        if (c.st > 1.0 && !c.wave) this.finishMove(c);
        return 0;
      }
    }
    return 0;
  }

  // ------------------------------------------------------------------ your blows

  /**
   * Your blow from `from` along `dir`: lands on your champion (or, in a ring, another player) in front of you.
   * Returns where it landed (Game spills the blood and plays the bite), or `blocked` (turned aside by a guard).
   */
  strike(from: THREE.Vector3, dir: THREE.Vector3, range: number, dmg: number, arc: number, counter: boolean): { pos: THREE.Vector3; at: THREE.Vector3; ground: number; kill: boolean; blocked?: boolean } | null {
    const c = this.champ;
    if (c && c.state !== "down" && c.state !== "won" && c.state !== "salute") {
      const dx = c.pos.x - from.x, dz = c.pos.z - from.z, d = Math.hypot(dx, dz);
      if (d <= range + 0.7 && Math.abs(c.site.place.y + c.y - from.y) < 2.5 && (d < 0.3 || (dx * dir.x + dz * dir.z) / d >= arc)) {
        const pos = new THREE.Vector3(c.pos.x, c.site.place.y + c.y + 1.2 * c.def.scale, c.pos.z);
        // facing you: in his guard?
        const facing = (-Math.sin(c.yaw) * -dx + -Math.cos(c.yaw) * -dz) / Math.max(d, 0.01) > 0.2;
        if (c.state === "guard" && facing && !counter) {
          this.h.audio.clang();
          this.h.fx()?.sparks(pos, 0xfff0c0, 16, 6, dir.clone().negate());
          this.h.hud()?.combatPop("BLOCKED", "dodge");
          this.h.kick(0.12);
          return { pos, at: c.pos.clone(), ground: c.site.place.y, kill: false, blocked: true };
        }
        c.hp -= dmg;
        const kill = c.hp <= 0;
        damageNumber(this.h.scene, c.pos.clone().setY(c.site.place.y + c.y), dmg, kill ? "kill" : counter ? "crit" : "hit");
        this.h.audio.hit(kill);
        this.barFill.style.width = `${Math.max(0, (c.hp / c.max) * 100)}%`;
        c.freeze = counter ? 0.14 : 0.07;
        // pushed back a little
        c.pos.x += (dx / Math.max(d, 0.01)) * (counter ? 0.9 : 0.35);
        c.pos.z += (dz / Math.max(d, 0.01)) * (counter ? 0.9 : 0.35);
        this.cheer(c.site, counter ? 0.8 : 0.5, counter);
        if (kill) this.endBout(true);
        else if (counter || c.state === "guard") {
          // a counter (or a blow that broke the guard) staggers him out of whatever he was doing
          if (c.state === "guard") this.h.hud()?.combatPop("GUARD BROKEN!", "counter");
          this.clearTelegraphs(c);
          c.state = "stagger";
          c.move = null;
          c.t = 0;
          c.view.setAnim("idle");
        } else if (c.def.guard && c.state === "stalk") {
          // a flurry of blows and he raises his guard
          const now = performance.now();
          c.hits = c.hits.filter((t) => now - t < 1600);
          c.hits.push(now);
          if (c.hits.length >= 2) {
            c.hits = [];
            c.state = "guard";
            c.t = 0;
          }
        }
        return { pos, at: c.pos.clone(), ground: c.site.place.y, kill };
      }
    }
    // in a ring with others: blows land on them (they judge it)
    const s = this.siteAt(from, 0.8);
    if (!s || this.inBout) return null;
    let best: { id: string; pos: THREE.Vector3 } | null = null, bd = Infinity;
    for (const o of this.h.others()) {
      if (Math.hypot(o.pos.x - s.place.x, o.pos.z - s.place.z) > RING + 0.8) continue;
      const dx = o.pos.x - from.x, dz = o.pos.z - from.z, d = Math.hypot(dx, dz);
      if (d > range + 0.6 || Math.abs(o.pos.y - from.y) > 2.5 || (d > 0.3 && (dx * dir.x + dz * dir.z) / d < arc)) continue;
      if (d < bd) {
        bd = d;
        best = o;
      }
    }
    if (!best) return null;
    this.h.send({ t: "ev", k: "pvp", a: [Math.round(dmg), Math.round(from.x * 10) / 10, Math.round(from.z * 10) / 10], to: best.id });
    damageNumber(this.h.scene, best.pos, dmg, counter ? "crit" : "hit");
    this.h.audio.hit(false);
    this.cheer(s, 0.5);
    return { pos: best.pos.clone().setY(best.pos.y + 1.15), at: best.pos.clone(), ground: best.pos.y, kill: false };
  }

  // ------------------------------------------------------------------ the network

  onEvent(from: string, k: string, a: number[], s?: string) {
    const p = this.h.player();
    if (k === "pvp") {
      if (!p || performance.now() < this.yieldedUntil || this.inBout) return;
      const site = this.siteAt(p.pos, 1);
      const them = this.h.others().find((o) => o.id === from)?.pos ?? new THREE.Vector3(a[1], p.pos.y, a[2]);
      if (!site || Math.hypot(them.x - site.place.x, them.z - site.place.z) > RING + 1.5 || them.distanceTo(p.pos) > 7) return;
      this.lastPvp = { id: from, t: performance.now() };
      this.cheer(site, 0.5);
      this.h.hurt(Math.max(1, Math.min(80, a[0] || 0)), them, this.h.nameOf(from) ?? "a rival");
    } else if (k === "pvpwon") {
      const site = this.sites.find((x) => x.idx === a[0]);
      const got = this.h.inv()?.add("coin", 15) ?? 0;
      this.h.audio.coin();
      this.h.hud()?.combatPop("VICTORY!", "arena");
      this.h.hud()?.toast(`${this.h.nameOf(from) ?? "Your opponent"} yields! The crowd throws you coins: 🪙 +${got}`);
      if (site) {
        this.cheer(site, 1, true);
        this.confetti(site);
      }
    } else if (k === "arena") {
      const site = this.sites.find((x) => x.idx === a[0]);
      if (site && p && Math.hypot(p.pos.x - site.place.x, p.pos.z - site.place.z) < 160 && s) {
        this.h.hud()?.toast(s);
        if (a[1]) this.cheer(site, 1, true);
      }
    } else if (k === "champ") this.puppet(from, a);
    else if (k === "champx") this.dropPuppet(from);
  }

  /** Tell those nearby (they see a toast if they're at that arena). */
  private announce(s: Site, text: string, big = false) {
    this.h.send({ t: "ev", k: "arena", a: [s.idx, big ? 1 : 0], s: text });
  }

  /** Your champion's state for others watching: [arena, x, z, yaw, anim, hp%, rank, y]. */
  private broadcast(c: Champ) {
    const a = c.view.anim;
    const code = Math.max(0, PUPPET_ANIMS.indexOf(a === "dance" ? "wave" : a));
    this.h.send({ t: "ev", k: "champ", a: [c.site.idx, Math.round(c.pos.x * 10) / 10, Math.round(c.pos.z * 10) / 10, Math.round(c.yaw * 100) / 100, code, Math.round((c.hp / c.max) * 100), c.rank, Math.round(c.y * 10) / 10] });
  }

  private puppet(from: string, a: number[]) {
    const site = this.sites.find((x) => x.idx === a[0]);
    const p = this.h.player();
    if (!site || !p || Math.hypot(p.pos.x - site.place.x, p.pos.z - site.place.z) > 250) return;
    let pp = this.puppets.get(from);
    if (!pp) {
      const def = LADDERS[site.place.spec.id][Math.max(0, Math.min(4, a[6] | 0))];
      const view = new CharacterView(null);
      const made: Puppet = { view, to: new THREE.Vector3(a[1], site.place.y, a[2]), yaw: a[3], seen: performance.now(), anim: 0 };
      this.puppets.set(from, made);
      void this.h.loadLook(def.look).then((asset) => {
        if (this.puppets.get(from) !== made) return;
        made.view.root.removeFromParent();
        made.view = new CharacterView(asset, def.style);
        made.view.root.scale.setScalar(def.scale);
        made.view.setHeld(def.weapon);
        made.view.addOutline(0xff7040, 0.012);
        made.view.root.position.copy(made.to);
        this.h.scene.add(made.view.root);
      });
      pp = made;
    }
    pp.to.set(a[1], site.place.y + (a[7] || 0), a[2]);
    pp.yaw = a[3];
    pp.seen = performance.now();
    const anim = PUPPET_ANIMS[a[4] | 0] ?? "idle";
    if (anim === "attack") pp.view.swing();
    else pp.view.setAnim(anim, anim === "run" ? 5 : anim === "walk" ? 1.5 : undefined);
  }

  private dropPuppet(from: string) {
    const pp = this.puppets.get(from);
    if (!pp) return;
    pp.view.root.removeFromParent();
    pp.view.dispose();
    this.puppets.delete(from);
  }

  // ------------------------------------------------------------------ the crowd

  private cheer(s: Site, amount: number, big = false) {
    s.hype = Math.min(1, s.hype + amount);
    const p = this.h.player();
    const d = p ? Math.hypot(p.pos.x - s.place.x, p.pos.z - s.place.z) : 999;
    if (big || this.rnd() < 0.5) this.h.audio.crowd(Math.max(0, 1 - d / 90) * (big ? 1 : 0.6), big);
    // the excited ones jump up at once
    for (const sp of s.crowd) if (this.rnd() < amount * 0.7) sp.next = 0;
  }

  /** Gold and red streamers bursting over the ring. */
  private confetti(s: Site) {
    const fx = this.h.fx();
    if (!fx) return;
    for (let i = 0; i < 9; i++)
      window.setTimeout(() => {
        const a = this.rnd() * Math.PI * 2, r = 4 + this.rnd() * 8;
        const w = arenaWorld(s.place, Math.cos(a) * r, Math.sin(a) * r);
        const at = new THREE.Vector3(w.x, s.place.y + 6 + this.rnd() * 3, w.z);
        fx.sparks(at, i % 2 ? GOLD : 0xff5a3a, 30, 6);
        fx.mist(at, i % 2 ? GOLD : 0xff8a5a, 8, 1.5, -0.6);
      }, i * 260);
  }

  private crowdTick = 0;
  private updateCrowd(s: Site, dt: number, near: boolean) {
    s.hype = Math.max(0, s.hype - dt * 0.12);
    // somebody's fighting here: everyone's at least on the edge of their seat
    const busy = (this.champ?.site === s && this.inBout) || [...this.puppets.values()].some((pp) => Math.hypot(pp.to.x - s.place.x, pp.to.z - s.place.z) < RING + 2);
    const mood = Math.max(s.hype, busy ? 0.3 : 0);
    if (!near) return;
    const night = this.h.night();
    // (their animation runs at half rate: a stand full of mixers adds up)
    const tick = (this.crowdTick = (this.crowdTick + 1) % 2) === 0;
    for (const sp of s.crowd) {
      sp.next -= dt;
      if (sp.next <= 0) {
        sp.next = 1.5 + this.rnd() * 3.5;
        const r = this.rnd();
        // (quiet nights: fewer of them cheering)
        const up = r < mood * (night > 0.6 ? 0.6 : 1);
        const a: AnimState = up ? (this.rnd() < 0.55 ? "wave" : "dance") : mood > 0.25 && this.rnd() < 0.3 ? "idle" : "sit";
        if (a !== sp.anim) {
          sp.anim = a;
          sp.view.setAnim(a);
          sp.view.root.position.y = sp.pos.y + (a === "sit" ? SIT_Y : 0);
        }
      }
      if (tick) sp.view.update(dt * 2);
    }
  }

  // ------------------------------------------------------------------ frame

  update(dt: number, cam: THREE.Vector3) {
    this.ensure(cam);
    const p = this.h.player();
    for (const s of this.sites) {
      const d = Math.hypot(s.place.x - cam.x, s.place.z - cam.z);
      s.arena.group.visible = d < 1150;
      s.arena.cull(d);
      const near = d < 140;
      for (const sp of s.crowd) sp.view.root.visible = d < 170;
      this.updateCrowd(s, dt, near);
      // the arena master turns to face you as you come up
      if (s.master) {
        s.master.root.visible = d < 260;
        if (near && p) {
          const md = Math.hypot(p.pos.x - s.masterPos.x, p.pos.z - s.masterPos.z);
          const want = md < 7 ? yawTo(p.pos.x - s.masterPos.x, p.pos.z - s.masterPos.z) : s.masterYaw;
          s.master.root.rotation.y += angDiff(want, s.master.root.rotation.y) * Math.min(1, dt * 4);
          s.master.setAnim(md < 3.4 && !this.champ ? "talk" : "idle");
          s.master.update(dt);
        }
      }
    }
    this.lanterns.setNight(this.h.night());

    // stepping into a ring: the rules
    const s = p ? this.siteAt(p.pos, 0) : null;
    const id = s?.place.spec.id ?? null;
    if (id && id !== this.wasInRing && !this.champ) this.h.hud()?.toast(`⚔ The ring at ${s!.place.spec.name}: blows land on anyone else in here. Fall and you yield (no dying in the ring).`);
    this.wasInRing = id;

    const c = this.champ;
    if (c) {
      this.stepChamp(c, dt);
      c.view.update(dt);
      this.sendT -= dt;
      if (this.sendT <= 0) {
        this.sendT = 0.25;
        this.broadcast(c);
      }
      if (this.outro !== null) {
        this.outro -= dt;
        if (this.outro <= 0) {
          this.clearTelegraphs(c);
          c.label.element.remove();
          c.view.root.removeFromParent();
          c.view.dispose();
          this.champ = null;
          this.outro = null;
          this.h.send({ t: "ev", k: "champx" });
        }
      }
    }
    // others' champions
    const now = performance.now();
    for (const [from, pp] of this.puppets) {
      if (now - pp.seen > 3000) {
        this.dropPuppet(from);
        continue;
      }
      const r = pp.view.root;
      r.position.lerp(pp.to, Math.min(1, dt * 8));
      r.rotation.y += angDiff(pp.yaw, r.rotation.y) * Math.min(1, dt * 10);
      pp.view.update(dt);
    }
  }

  private siteAt(pos: THREE.Vector3, margin: number): Site | null {
    for (const s of this.sites) if (Math.hypot(pos.x - s.place.x, pos.z - s.place.z) < RING + margin && Math.abs(pos.y - s.place.y) < 3) return s;
    return null;
  }

  /** Leaving the world: take the arenas down (they're built again on approach). */
  reset() {
    this.clearAll();
    this.lanterns.dispose();
    this.lanterns = new Lanterns(this.h.scene);
  }

  private clearAll() {
    for (const s of this.sites) {
      s.arena.dispose();
      for (const sp of s.crowd) {
        sp.view.root.removeFromParent();
        sp.view.dispose();
      }
      s.master?.root.removeFromParent();
      s.master?.dispose();
    }
    if (this.champ) {
      this.clearTelegraphs(this.champ);
      this.champ.view.root.removeFromParent();
      this.champ.view.dispose();
    }
    for (const k of [...this.puppets.keys()]) this.dropPuppet(k);
    this.sites = [];
    this.champ = null;
    this.outro = null;
    this.bar.style.display = "none";
  }

  dispose() {
    this.clearAll();
    this.lanterns.dispose();
    this.bar.remove();
  }
}
