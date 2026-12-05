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
import type { HarvestFx } from "./HarvestFx";
import type { Inventory } from "./Inventory";
import type { Naval } from "./Naval";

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
  naval(): Naval | null;
  fx(): HarvestFx | null;
  /** A small question with buttons (frees the mouse; the chosen button hands it back). False if a menu is in the way. */
  ask(title: string, body: string, actions: { label: string; primary?: boolean; run: () => void }[]): boolean;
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
/** Metres off the line between two marks before the race is called off. */
const OFF_COURSE = 260;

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
  /** The light over a mark you just rounded, flaring out and fading. */
  private flash: THREE.Mesh;
  private flashT = -1;
  /** 0→1 as the shaft over the next mark rises out of the sea. */
  private beamIn = 1;
  /** Seconds since each buoy was last rounded (its pop) or became the mark to make for (its hop); -1 = at rest. */
  private popT: number[] = [];
  private hopT: number[] = [];
  // race
  private race: { next: number; start: number; last: number } | null = null;
  /** The race question is up, or was answered: don't ask again until you've sailed away from the start and back. */
  private asking = false;
  private held = false;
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
      uniforms: { uTime: { value: 0 }, uA: { value: 1 }, uWhite: { value: 0 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform float uTime; uniform float uA; uniform float uWhite;
        void main(){ float a = (1.0 - vUv.y) * (0.55 + 0.25 * sin(uTime * 3.0 + vUv.y * 8.0)); gl_FragColor = vec4(mix(vec3(1.0, 0.78, 0.25), vec3(1.0, 0.97, 0.85), uWhite), a * uA); }`,
    });
    // (the cylinder's base sits at the group origin, so scaling y grows it up out of the sea)
    const geo = new THREE.CylinderGeometry(2.2, 2.2, 60, 16, 1, true).translate(0, 30, 0);
    this.beam = new THREE.Mesh(geo, mat);
    this.beam.visible = false;
    this.beam.renderOrder = 22;
    h.scene.add(this.beam);
    this.flash = new THREE.Mesh(geo, mat.clone());
    this.flash.visible = false;
    this.flash.renderOrder = 23;
    h.scene.add(this.flash);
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
    this.buoys.forEach((b, i) => {
      if (!b) return;
      b.position.y = waveHeight(b.position.x, b.position.z, t) - 1.1;
      b.rotation.z = Math.sin(ms / 700 + b.position.x) * 0.08;
      // rounded: it bounces up out of the water, swells and settles; the next mark hops to say "this way"
      let lift = 0, sc = 1;
      const p = this.popT[i] ?? -1;
      if (p >= 0) {
        const k = p / 1.1;
        if (k >= 1) this.popT[i] = -1;
        else {
          this.popT[i] = p + dt;
          lift += Math.sin(Math.PI * Math.min(1, k * 1.6)) * 1.6 * (1 - k);
          sc += Math.sin(Math.PI * Math.min(1, k * 2.2)) * 0.45 * (1 - k) - Math.sin(Math.PI * Math.min(1, Math.max(0, k * 2.2 - 1))) * 0.12;
        }
      }
      const hp = this.hopT[i] ?? -1;
      if (hp >= 0) {
        const k = hp / 0.9;
        if (k >= 1) this.hopT[i] = -1;
        else {
          this.hopT[i] = hp + dt;
          lift += Math.abs(Math.sin(Math.PI * 2 * k)) * 0.8 * (1 - k);
          sc += Math.sin(Math.PI * k) * 0.18;
        }
      }
      b.position.y += lift;
      b.scale.setScalar(sc);
    });
    (this.beam.material as THREE.ShaderMaterial).uniforms.uTime.value = ms / 1000;
    this.animBeams(dt, ms);
    const lines: string[] = [];
    this.updateRace(dt, ms, lines);
    this.updateContest(ms, lines);
    this.pill.innerHTML = lines.join("<br>");
    this.pill.classList.toggle("show", lines.length > 0);
  }

  /** The shaft over the next mark rising in; the one over the mark just rounded flaring out. */
  private animBeams(dt: number, ms: number) {
    if (this.beamIn < 1) this.beamIn = Math.min(1, this.beamIn + dt / 0.7);
    const k = this.beamIn;
    const ease = 1 - Math.pow(1 - k, 3);
    this.beam.scale.set(1 - 0.4 * (1 - ease), Math.max(0.001, ease), 1 - 0.4 * (1 - ease));
    const bu = (this.beam.material as THREE.ShaderMaterial).uniforms;
    bu.uA.value = 0.35 + 0.65 * ease;
    bu.uWhite.value = (1 - k) * 0.8;
    if (this.flashT < 0) return;
    this.flashT += dt;
    const f = this.flashT / 0.9;
    if (f >= 1) {
      this.flashT = -1;
      this.flash.visible = false;
      return;
    }
    const fu = (this.flash.material as THREE.ShaderMaterial).uniforms;
    fu.uTime.value = ms / 1000;
    fu.uA.value = (1 - f) * (1 - f) * 1.6;
    fu.uWhite.value = 1 - f * 0.6;
    const w = 1 + f * 2.6;
    this.flash.scale.set(w, 1 + f * 0.35, w);
  }

  /** Is a race on (for the pause menu's "Quit the race")? */
  get racing() {
    return !!this.race;
  }

  /** Stop the race where it stands: the light, the timer and the markers all go back to rest. */
  quitRace(why = "🏁 You quit the race.") {
    if (!this.race) return;
    this.race = null;
    this.held = true;
    this.beam.visible = false;
    this.beamIn = 1;
    this.h.hud()?.toast(why);
  }

  private startRace() {
    this.asking = false;
    this.held = true;
    const me = this.afloat()?.group.position;
    if (!me || this.race || Math.hypot(me.x - RACE[0][0], me.z - RACE[0][1]) > MARK_R * 3) return;
    const ms = this.h.now();
    this.race = { next: 1, start: ms, last: ms };
    this.markFx(0, 0);
    this.h.hud()?.toast("🏁 The race is on! Round Lý Sơn through every buoy (follow the light). Go go go!");
    this.h.send({ t: "ev", k: "race_go" });
  }

  /** Rounded mark `i` (the `n`th of the course): it pops with spray and sparkle, a chime, and the light moves on. */
  private markFx(i: number, n: number) {
    const b = this.buoys[i];
    const [x, z] = RACE[i];
    const y = b ? b.position.y + 1.1 : 0;
    if (b) this.popT[i] = 0;
    const at = new THREE.Vector3(x, y + 0.4, z);
    const nv = this.h.naval();
    nv?.splash(at);
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2;
      nv?.puff(at.clone().add(new THREE.Vector3(Math.cos(a) * 1.4, 1 + Math.random() * 1.5, Math.sin(a) * 1.4)), 0xffd86b, 0.5 + Math.random() * 0.35, 0.9 + Math.random() * 0.4, 3 + Math.random() * 2, 0.6);
    }
    this.h.fx()?.burst(at.clone().setY(at.y + 1.6), 0xffc93c, 22, 6);
    this.h.fx()?.burst(at.clone().setY(at.y + 1.6), 0xfff4d6, 10, 5);
    this.h.audio.chime(n);
    // the old light flares out where you passed; the new one rises over the next mark
    if (this.beam.visible || n === 0) {
      this.flash.position.set(x, y - 1, z);
      this.flash.scale.setScalar(1);
      this.flash.visible = true;
      this.flashT = 0;
    }
    const r = this.race;
    if (r && r.next < RACE.length) {
      const j = r.next % (RACE.length - 1);
      this.hopT[j] = 0;
      this.beamIn = 0;
    }
  }

  private updateRace(_dt: number, ms: number, lines: string[]) {
    const boat = this.afloat();
    const me = boat?.group.position;
    const r = this.race;
    if (!r) {
      this.beam.visible = false;
      const d0 = me ? Math.hypot(me.x - RACE[0][0], me.z - RACE[0][1]) : Infinity;
      // sailed well clear of the start: you'll be asked again next time you come through
      if (d0 > MARK_R * 2.5 && !this.asking) this.held = false;
      if (me && d0 < MARK_R && !this.held && !this.asking) {
        const ok = this.h.ask(
          "🏁 Lý Sơn boat race",
          `Start the Lý Sơn boat race? Round the island through every buoy in order (follow the light) and finish back here.${this.best ? ` Your best: ${fmt(this.best)}.` : ""} You can quit any time from the pause menu.`,
          [
            { label: "Start", primary: true, run: () => this.startRace() },
            { label: "Not now", run: () => ((this.asking = false), (this.held = true)) },
          ],
        );
        if (ok) this.asking = true;
      } else if (me && d0 < 120) lines.push(`🏁 Lý Sơn boat race: sail to the flagged buoy to start${this.best ? ` · your best ${fmt(this.best)}` : ""}`);
      return;
    }
    if (!me) return this.quitRace("🏁 You left your boat: race abandoned.");
    const [nx, nz] = RACE[r.next];
    this.beam.visible = true;
    this.beam.position.set(nx, -2, nz);
    const d = Math.hypot(me.x - nx, me.z - nz);
    // how far off the line from the last mark to the next: wander too far and the judges give up on you
    const [px, pz] = RACE[r.next - 1];
    const sx = nx - px, sz = nz - pz;
    const u = Math.max(0, Math.min(1, ((me.x - px) * sx + (me.z - pz) * sz) / (sx * sx + sz * sz)));
    const off = Math.hypot(me.x - (px + sx * u), me.z - (pz + sz * u));
    if (off > OFF_COURSE) return this.quitRace("🏁 You strayed too far off the course: race abandoned.");
    lines.push(`🏁 ${fmt(ms - r.start)} · mark ${r.next}/${RACE.length - 1} · ${Math.round(d)} m`);
    if (off > OFF_COURSE * 0.6) lines.push(`⚠️ Off course! Turn back toward the light (${Math.round(OFF_COURSE - off)} m before the race is called off)`);
    if (d < MARK_R) {
      const i = r.next % (RACE.length - 1);
      const split = ms - r.last;
      r.last = ms;
      r.next++;
      this.markFx(i, r.next - 1);
      if (r.next >= RACE.length) return this.finishRace(ms - r.start);
      this.h.hud()?.pickup(`🏁 Mark ${r.next - 1}/${RACE.length - 1} · ${fmt(ms - r.start)} <small>(+${fmt(split)})</small>`);
    }
    if (ms - r.start > 15 * 60_000) this.quitRace("🏁 Too slow: the race is called off.");
  }

  private finishRace(time: number) {
    this.race = null;
    this.held = true;
    this.beam.visible = false;
    this.beamIn = 1;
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
