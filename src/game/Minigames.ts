// Silly games to play with friends.
//
// - The Lý Sơn boat race: sail through the start buoy off An Vĩnh and round the island through every buoy in
//   order. Your time is told to everyone; beat the record and you're paid for it.
// - The fishing contest: every 45 minutes (on the shared clock) the harbour master calls six minutes of fishing.
//   Each catch scores (tuna most); scores are shared as they come in, and the best basket takes the purse.
// - Cliff diving: jump off something high into the sea and somersault on the way down (Space in mid-air).
//   Height and flips score; land mid-flip and it's a belly flop.
import * as THREE from "three";
import type { ClientMsg } from "../../shared/protocol";
import { ITEMS, type ItemId } from "../../shared/items";
import type { Assets } from "../assets/Assets";
import type { Boat } from "../boats/Boat";
import { prefGet, prefSet } from "../net/identity";
import type { PlayerController } from "../player/PlayerController";
import type { Hud } from "../ui/Hud";
import { waveHeight, waveTime } from "../world/waves";
import type { GameAudio } from "./Audio";
import type { Inventory } from "./Inventory";

export interface GamesHost {
  scene: THREE.Scene;
  assets: Assets;
  audio: GameAudio;
  now(): number;
  myId(): string;
  myName(): string;
  player(): PlayerController | null;
  myBoat(): Boat | null;
  myRide(): Boat | null;
  hud(): Hud | null;
  inv(): Inventory | null;
  send(m: ClientMsg): void;
  nameOf(id: string): string;
  chat(text: string): void;
}

/** The race marks, anticlockwise round Lý Sơn from the start off An Vĩnh (last = the finish, back at the start). */
export const RACE = [
  [-12, 149],
  [94, 154],
  [258, 108],
  [292, -69],
  [163, -190],
  [13, -159],
  [-94, -154],
  [-231, -96],
  [-282, 67],
  [-130, 152],
  [-12, 149],
] as const;
const MARK_R = 18;

const CONTEST_EVERY = 45 * 60_000;
const CONTEST_LEN = 6 * 60_000;
const FISH_PTS: Partial<Record<ItemId, number>> = { fish: 1, snakehead: 2, catfish: 2, squid: 2, tuna: 5 };

const fmt = (ms: number) => {
  const s = ms / 1000;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};

export class Minigames {
  private pill: HTMLElement;
  private buoys: THREE.Object3D[] = [];
  private beam: THREE.Mesh;
  // race
  private race: { next: number; start: number } | null = null;
  private raceCd = 0;
  private best: number;
  // fishing contest
  private contestSlot = -1;
  private scores = new Map<string, { name: string; pts: number }>();
  private toldSoon = -1;
  private toldEnd = -1;
  // diving
  private bestDive: number;

  constructor(private h: GamesHost) {
    this.pill = document.createElement("div");
    this.pill.className = "game-pill";
    document.getElementById("ui")?.appendChild(this.pill);
    this.best = Number(prefGet("race_best") ?? 0) || 0;
    this.bestDive = Number(prefGet("dive_best") ?? 0) || 0;
    // a shaft of light over the mark to make for
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform float uTime;
        void main(){ float a = (1.0 - vUv.y) * (0.55 + 0.25 * sin(uTime * 3.0 + vUv.y * 8.0)); gl_FragColor = vec4(1.0, 0.78, 0.25, a); }`,
    });
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 60, 16, 1, true), mat);
    this.beam.visible = false;
    this.beam.renderOrder = 22;
    h.scene.add(this.beam);
    void this.placeBuoys();
  }

  private async placeBuoys() {
    for (let i = 0; i < RACE.length - 1; i++) {
      const m = await this.h.assets.instance("pirate/barrel.glb").catch(() => null);
      if (!m) continue;
      const box = new THREE.Box3().setFromObject(m);
      const s = 2.2 / Math.max(0.01, box.max.y - box.min.y);
      m.scale.setScalar(s);
      m.position.y = -box.min.y * s;
      const g = new THREE.Group();
      g.add(m);
      // a flag on the start buoy
      if (i === 0) {
        const f = await this.h.assets.instance("props/Banner_1.gltf").catch(() => null);
        if (f) {
          const fb = new THREE.Box3().setFromObject(f);
          const fs = 3 / Math.max(0.01, fb.max.y - fb.min.y);
          f.scale.setScalar(fs);
          f.position.y = 2.2 - fb.min.y * fs;
          g.add(f);
        }
      }
      g.position.set(RACE[i][0], 0, RACE[i][1]);
      this.h.scene.add(g);
      this.buoys[i] = g;
    }
  }

  private afloat() {
    return this.h.myBoat() ?? this.h.myRide();
  }

  // ------------------------------------------------------------------ frame

  update(dt: number) {
    const ms = this.h.now();
    const t = waveTime(ms);
    for (const b of this.buoys) {
      if (!b) continue;
      b.position.y = waveHeight(b.position.x, b.position.z, t) - 1.1;
      b.rotation.z = Math.sin(ms / 700 + b.position.x) * 0.08;
    }
    (this.beam.material as THREE.ShaderMaterial).uniforms.uTime.value = ms / 1000;
    const lines: string[] = [];
    this.updateRace(dt, ms, lines);
    this.updateContest(ms, lines);
    this.pill.innerHTML = lines.join("<br>");
    this.pill.classList.toggle("show", lines.length > 0);
  }

  private updateRace(dt: number, ms: number, lines: string[]) {
    this.raceCd -= dt;
    const boat = this.afloat();
    const me = boat?.group.position;
    const r = this.race;
    if (!r) {
      this.beam.visible = false;
      if (me && this.raceCd <= 0 && Math.hypot(me.x - RACE[0][0], me.z - RACE[0][1]) < MARK_R) {
        this.race = { next: 1, start: ms };
        this.h.audio.ping();
        this.h.hud()?.toast("🏁 The race is on! Round Lý Sơn through every buoy (follow the light). Go go go!");
        this.h.send({ t: "ev", k: "race_go" });
      } else if (me && Math.hypot(me.x - RACE[0][0], me.z - RACE[0][1]) < 120) lines.push(`🏁 Lý Sơn boat race: sail through the flagged buoy to start${this.best ? ` · your best ${fmt(this.best)}` : ""}`);
      return;
    }
    if (!me) {
      this.race = null;
      this.h.hud()?.toast("🏁 You left your boat: race abandoned.");
      return;
    }
    const [nx, nz] = RACE[r.next];
    this.beam.visible = true;
    this.beam.position.set(nx, 30, nz);
    const d = Math.hypot(me.x - nx, me.z - nz);
    lines.push(`🏁 ${fmt(ms - r.start)} · mark ${r.next}/${RACE.length - 1} · ${Math.round(d)} m`);
    if (d < MARK_R) {
      r.next++;
      this.h.audio.ping();
      if (r.next >= RACE.length) return this.finishRace(ms - r.start);
    }
    if (ms - r.start > 15 * 60_000) {
      this.race = null;
      this.h.hud()?.toast("🏁 Too slow: the race is called off.");
    }
  }

  private finishRace(time: number) {
    this.race = null;
    this.raceCd = 20;
    if (time < 60_000) {
      // nobody sails 2 km in under a minute
      this.h.hud()?.toast("🏁 Hm… the judges didn't see you round every buoy. No time given.");
      return;
    }
    const record = !this.best || time < this.best;
    if (record) {
      this.best = time;
      prefSet("race_best", String(time));
    }
    const prize = record ? 120 : 30;
    this.h.inv()?.add("coin", prize);
    this.h.audio.coin();
    this.h.hud()?.toast(`🏁 Finished in ${fmt(time)}!${record ? " A new personal record!" : ""} 🪙 +${prize}`);
    this.h.chat(`🏁 You finished the Lý Sơn race in ${fmt(time)}${record ? " (personal record!)" : ""}.`);
    this.h.send({ t: "ev", k: "race_done", a: [time, record ? 1 : 0] });
  }

  private contestState(ms: number) {
    const slot = Math.floor(ms / CONTEST_EVERY);
    const into = ms - slot * CONTEST_EVERY;
    return { slot, on: into < CONTEST_LEN, left: CONTEST_LEN - into, untilNext: CONTEST_EVERY - into };
  }

  private updateContest(ms: number, lines: string[]) {
    const c = this.contestState(ms);
    if (c.on) {
      if (this.contestSlot !== c.slot) {
        this.contestSlot = c.slot;
        this.scores.clear();
        this.h.audio.ping();
        this.h.hud()?.toast("🎣 The fishing contest has begun! Six minutes: every catch scores, tuna most. Best basket wins 🪙 150.");
      }
      const mine = this.scores.get(this.h.myId())?.pts ?? 0;
      const top = [...this.scores.values()].sort((a, b) => b.pts - a.pts).slice(0, 3);
      lines.push(`🎣 Fishing contest · ${Math.ceil(c.left / 1000)} s left · you: ${mine}${top.length ? ` · ${top.map((s) => `${s.name} ${s.pts}`).join(", ")}` : ""}`);
    } else {
      if (this.contestSlot === c.slot && this.toldEnd !== c.slot) {
        this.toldEnd = c.slot;
        this.endContest();
      }
      if (c.untilNext < 60_000 && this.toldSoon !== c.slot) {
        this.toldSoon = c.slot;
        this.h.hud()?.toast("🎣 The harbour master calls a fishing contest in one minute! Get your rod ready.");
      }
      if (c.untilNext < 60_000) lines.push(`🎣 Fishing contest in ${Math.ceil(c.untilNext / 1000)} s`);
    }
  }

  private endContest() {
    const all = [...this.scores.entries()].filter(([, s]) => s.pts > 0).sort((a, b) => b[1].pts - a[1].pts);
    if (!all.length) return;
    const top = all[0][1].pts;
    const winners = all.filter(([, s]) => s.pts === top);
    this.h.chat(`🎣 Contest over! ${all.map(([, s]) => `${s.name} ${s.pts}`).join(" · ")}`);
    if (winners.some(([id]) => id === this.h.myId())) {
      // the full purse needs rivals to beat
      const prize = all.length > 1 ? 150 : 40;
      this.h.inv()?.add("coin", prize);
      this.h.audio.coin();
      this.h.hud()?.toast(`🏆 You win the fishing contest with ${top} points!${all.length > 1 ? "" : " (No rivals this time: a small purse.)"} 🪙 +${prize}`);
    } else this.h.hud()?.toast(`🎣 ${winners.map(([, s]) => s.name).join(" & ")} wins the fishing contest with ${top} points.`);
  }

  /** A fish landed (any rod, anywhere). */
  caught(id: ItemId) {
    const c = this.contestState(this.h.now());
    if (!c.on) return;
    const pts = FISH_PTS[id] ?? 1;
    const me = this.h.myId();
    const s = this.scores.get(me) ?? { name: this.h.myName(), pts: 0 };
    s.pts += pts;
    this.scores.set(me, s);
    this.h.hud()?.pickup(`🎣 +${pts} contest point${pts > 1 ? "s" : ""} (${ITEMS[id].name})`);
    this.h.send({ t: "ev", k: "fishscore", a: [c.slot, s.pts] });
  }

  /** Into the sea from a height. */
  splash(drop: number, flung: boolean, flips: number, flop: boolean) {
    if (drop < 6 || flung || this.afloat()) return;
    const h = Math.round(drop);
    let score = Math.round(drop * 10 * (1 + 0.5 * flips));
    if (flop) score = Math.round(score * 0.3);
    const rec = score > this.bestDive;
    if (rec) {
      this.bestDive = score;
      prefSet("dive_best", String(score));
    }
    const what = flop ? "💥 BELLY FLOP!" : flips ? `🤸 ${flips} flip${flips > 1 ? "s" : ""}!` : "🏊 Clean dive!";
    this.h.hud()?.toast(`${what} ${h} m · ${score} points${rec ? " · personal best!" : ""}`);
    this.h.audio.splash(true);
    if (drop >= 8) this.h.send({ t: "ev", k: "dive", a: [score, h, flips, flop ? 1 : 0] });
  }

  onEvent(from: string, k: string, a: number[]) {
    const who = this.h.nameOf(from);
    if (k === "race_go") this.h.chat(`🏁 ${who} has started the Lý Sơn boat race!`);
    else if (k === "race_done") this.h.chat(`🏁 ${who} finished the Lý Sơn race in ${fmt(a[0] ?? 0)}${a[1] ? " (their best yet)" : ""}.${this.best ? ` Your best: ${fmt(this.best)}.` : ""}`);
    else if (k === "fishscore") {
      const [slot, pts] = a;
      if (slot === this.contestState(this.h.now()).slot && typeof pts === "number") this.scores.set(from, { name: who, pts });
    } else if (k === "dive") {
      const [score, h, flips, flop] = a;
      this.h.chat(flop ? `💥 ${who} belly-flopped from ${h} m!` : `🤸 ${who} dived ${h} m${flips ? ` with ${flips} flip${flips > 1 ? "s" : ""}` : ""}: ${score} points`);
    }
  }
}
