// Strangers who need help: open events at sea that anyone nearby can join.
//
// Every 16 minutes (on the shared clock, so everyone has the same one in the same place) something happens:
// - A burning junk: her crew wave from the deck while fire takes hold. Come alongside and throw water (E) on
//   every fire before she burns to the waterline. Everyone who helped is paid.
// - Stranded sailors on a raft, waving. Pick them up (E, from a boat) and carry them home to An Vĩnh.
// - A merchant junk making for An Vĩnh, and a pirate raider who comes for her halfway. Sink the raider before he
//   catches her; everyone still with her when she makes harbour is paid.
// Progress is shared with "ev" (douse, rescue, raider_sunk, help_done); cannonballs are simulated by every
// client, so hits on the raider agree without any messages.
import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { ClientMsg } from "../../shared/protocol";
import { CANNON_SPEED } from "../../shared/ships";
import { ITEMS, type ItemId } from "../../shared/items";
import type { Assets } from "../assets/Assets";
import type { Boat } from "../boats/Boat";
import type { PlayerController } from "../player/PlayerController";
import type { Hud } from "../ui/Hud";
import { waveHeight, waveTime } from "../world/waves";
import type { GameAudio } from "./Audio";
import type { Inventory } from "./Inventory";
import type { Naval } from "./Naval";

export interface StrangersHost {
  scene: THREE.Scene;
  assets: Assets;
  audio: GameAudio;
  now(): number;
  myId(): string;
  player(): PlayerController | null;
  myBoat(): Boat | null;
  myRide(): Boat | null;
  hud(): Hud | null;
  inv(): Inventory | null;
  naval(): Naval | null;
  send(m: ClientMsg): void;
  nameOf(id: string): string;
  chat(text: string): void;
}

const SLOT_MS = 16 * 60_000;
const LIFE_MS = 9 * 60_000;
const HARBOUR = { x: -26, z: 140 };
/** open water around Lý Sơn */
const SPOTS: [number, number][] = [
  [150, 650], [-350, 620], [600, 450], [-650, 450], [750, -150], [-520, -620],
  [320, -680], [-800, -150], [50, -600], [900, 300], [-150, 800], [450, 850],
];
/** escort starts: a clear run in to An Vĩnh */
const ROUTES: [number, number][] = [[150, 650], [-350, 620], [900, 300], [-150, 800], [450, 850]];
const RAIDER_SHOT = 8;
const RAIDER_HP = 220;

type Kind = "fire" | "sailors" | "escort";

function hash(a: number, b: number) {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

interface Ship {
  obj: THREE.Group;
  hx: number;
  hz: number;
  deck: number;
  mixers: THREE.AnimationMixer[];
}

interface Ev {
  slot: number;
  kind: Kind;
  x: number;
  z: number;
  start: number;
  done: boolean;
  told: boolean;
  ship: Ship | null;
  // fire
  fires: { at: THREE.Vector3; hp: number }[];
  helped: boolean;
  light: THREE.PointLight | null;
  // sailors
  raft: THREE.Group | null;
  // escort
  raider: Ship | null;
  raiderHp: number;
  raiderSunk: boolean;
  sinkT: number;
  escorted: boolean;
  reload: number;
  route: { x0: number; z0: number; dur: number };
}

export class Strangers {
  private ev: Ev | null = null;
  private carrying = -1;
  private fxT = 0;
  private douseCd = 0;
  private cache = new Map<string, Promise<THREE.Object3D>>();

  constructor(private h: StrangersHost) {}

  // ------------------------------------------------------------------ schedule

  private eventFor(slot: number): Omit<Ev, "ship" | "raft" | "raider" | "light" | "fires"> {
    const r = hash(slot, 7.7);
    const kind: Kind = r < 0.36 ? "fire" : r < 0.68 ? "sailors" : "escort";
    const list = kind === "escort" ? ROUTES : SPOTS;
    const [x, z] = list[Math.floor(hash(slot, 3.1) * list.length) % list.length];
    const dur = (Math.hypot(x - HARBOUR.x, z - HARBOUR.z) / 4.2) * 1000;
    return { slot, kind, x, z, start: slot * SLOT_MS, done: false, told: false, helped: false, raiderHp: RAIDER_HP, raiderSunk: false, sinkT: 0, escorted: false, reload: 3, route: { x0: x, z0: z, dur } };
  }

  /** Where the merchant is (escort): 0 … 1 along her way in. */
  private merchantPose(e: Ev, ms: number) {
    const k = THREE.MathUtils.clamp((ms - e.start) / e.route.dur, 0, 1);
    const x = e.route.x0 + (HARBOUR.x - e.route.x0) * k, z = e.route.z0 + (HARBOUR.z - e.route.z0) * k;
    return { k, x, z, yaw: Math.atan2(HARBOUR.x - e.route.x0, HARBOUR.z - e.route.z0) };
  }

  /** The raider (escort): comes out at 25 %, alongside her at 80 %. */
  private raiderPose(e: Ev, ms: number) {
    const m = this.merchantPose(e, ms);
    const side = hash(e.slot, 9) < 0.5 ? 1 : -1;
    const f = THREE.MathUtils.clamp((m.k - 0.25) / 0.55, 0, 1);
    const off = 260 * (1 - f) + 14;
    const px = Math.cos(m.yaw) * side, pz = -Math.sin(m.yaw) * side; // to her side
    const ahead = 60 * (1 - f);
    const x = m.x + px * off + Math.sin(m.yaw) * ahead + Math.sin(ms / 7000) * 12 * (1 - f);
    const z = m.z + pz * off + Math.cos(m.yaw) * ahead + Math.cos(ms / 7000) * 12 * (1 - f);
    const yaw = Math.atan2(m.x - x, m.z - z);
    return { x, z, yaw: f >= 1 ? m.yaw : yaw, f, out: m.k >= 0.25 };
  }

  marks(): { x: number; z: number; icon: string }[] {
    const e = this.ev;
    if (!e || e.done) return [];
    if (e.kind === "escort") {
      const m = this.merchantPose(e, this.h.now());
      return [{ x: m.x, z: m.z, icon: "⛵" }];
    }
    return [{ x: e.x, z: e.z, icon: e.kind === "fire" ? "🔥" : "🆘" }];
  }

  // ------------------------------------------------------------------ models

  private model(path: string) {
    let p = this.cache.get(path);
    if (!p) {
      p = this.h.assets.instance(path);
      this.cache.set(path, p);
    }
    return p.then((o) => o.clone(true));
  }

  private async crew(path: string, clip: RegExp, n: number, at: (k: number) => THREE.Vector3, into: THREE.Object3D, mixers: THREE.AnimationMixer[], h = 1.7) {
    const g = await this.h.assets.gltf(path).catch(() => null);
    if (!g) return;
    for (let k = 0; k < n; k++) {
      const p = cloneSkinned(g.scene);
      const b = new THREE.Box3().setFromObject(p);
      p.scale.setScalar(h / Math.max(0.01, b.max.y - b.min.y));
      p.position.copy(at(k));
      p.rotation.y = Math.random() * Math.PI * 2;
      into.add(p);
      const mx = new THREE.AnimationMixer(p);
      const c = g.animations.find((a) => clip.test(a.name)) ?? g.animations[0];
      if (c) mx.clipAction(c).play();
      mx.update(Math.random() * 2);
      mixers.push(mx);
    }
  }

  private async ship(path: string, len: number, tint: number | null): Promise<Ship> {
    const m = await this.model(path);
    const inner = new THREE.Group();
    const box = new THREE.Box3().setFromObject(m);
    const c = box.getCenter(new THREE.Vector3());
    const s = len / Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
    m.position.set(-c.x, -box.min.y, -c.z);
    inner.add(m);
    inner.scale.setScalar(s);
    // the pirate kit's ships lie along x: turn them to face +z
    if (box.max.x - box.min.x > box.max.z - box.min.z) inner.rotation.y = Math.PI / 2;
    if (tint !== null)
      m.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const one = (mt: THREE.Material) => {
          const cl = (mt as THREE.MeshStandardMaterial).clone();
          cl.color?.lerp(new THREE.Color(tint), 0.5);
          return cl;
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(one) : one(mesh.material);
      });
    const obj = new THREE.Group();
    obj.add(inner);
    obj.updateMatrixWorld(true);
    const hb = new THREE.Box3().setFromObject(inner);
    this.h.scene.add(obj);
    return { obj, hx: (hb.max.x - hb.min.x) / 2, hz: (hb.max.z - hb.min.z) / 2, deck: (hb.max.y - hb.min.y) * 0.32, mixers: [] };
  }

  private async build(e: Ev) {
    if (e.kind === "fire") {
      const sh = await this.ship("pirate/small_ship.glb", 15, 0x3a2a20);
      if (this.ev !== e) return void sh.obj.removeFromParent();
      sh.obj.position.set(e.x, 0, e.z);
      sh.obj.rotation.y = hash(e.slot, 2) * Math.PI * 2;
      e.ship = sh;
      e.fires = [-0.55, -0.15, 0.25, 0.6].map((f, i) => ({ at: new THREE.Vector3((i % 2 ? 1 : -1) * sh.hx * 0.35, sh.deck + 0.3, f * sh.hz * 1.6), hp: 3 }));
      e.light = new THREE.PointLight(0xff7a2a, 30, 60, 1.5);
      e.light.position.set(0, sh.deck + 3, 0);
      sh.obj.add(e.light);
      await this.crew("pirate/captain.glb", /\|Wave\|/, 2, (k) => new THREE.Vector3(k ? 1 : -1, sh.deck, -sh.hz * 0.75), sh.obj, sh.mixers);
    } else if (e.kind === "sailors") {
      const raft = await this.model("pirate/raft.glb");
      if (this.ev !== e) return;
      const box = new THREE.Box3().setFromObject(raft);
      const s = 4.2 / Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
      raft.scale.setScalar(s);
      raft.position.y = -box.min.y * s;
      const g = new THREE.Group();
      g.add(raft);
      const top = (box.max.y - box.min.y) * s * 0.55;
      g.position.set(e.x, 0, e.z);
      this.h.scene.add(g);
      e.raft = g;
      const mixers: THREE.AnimationMixer[] = [];
      await this.crew("pirate/henry.glb", /\|Wave\|/, 1, () => new THREE.Vector3(-0.7, top, 0), g, mixers);
      await this.crew("pirate/anne.glb", /\|Wave\|/, 1, () => new THREE.Vector3(0.7, top, 0.3), g, mixers);
      g.userData.mixers = mixers;
    } else {
      const sh = await this.ship("pirate/ship.glb", 22, null);
      if (this.ev !== e) return void sh.obj.removeFromParent();
      e.ship = sh;
      await this.crew("pirate/captain.glb", /\|Idle\|/, 2, (k) => new THREE.Vector3(k ? 1.2 : -1.2, sh.deck, -sh.hz * 0.6 + k * 3), sh.obj, sh.mixers);
      const rd = await this.ship("pirate/small_ship.glb", 17, 0x2a1f1a);
      if (this.ev !== e) return void rd.obj.removeFromParent();
      e.raider = rd;
      rd.obj.visible = false;
      await this.crew("pirate/sharky.glb", /\|Sword\|/, 3, (k) => new THREE.Vector3((k - 1) * 1.2, rd.deck, (k - 1) * 2), rd.obj, rd.mixers);
    }
  }

  private clear(e: Ev) {
    e.ship?.obj.removeFromParent();
    e.raider?.obj.removeFromParent();
    e.raft?.removeFromParent();
  }

  // ------------------------------------------------------------------ frame

  update(dt: number) {
    const p = this.h.player();
    if (!p) return;
    const ms = this.h.now();
    const slot = Math.floor(ms / SLOT_MS);
    if (!this.ev || this.ev.slot !== slot) {
      if (this.ev) this.clear(this.ev);
      const base = this.eventFor(slot);
      this.ev = { ...base, ship: null, raft: null, raider: null, light: null, fires: [] };
      void this.build(this.ev);
    }
    const e = this.ev;
    const boat = this.h.myBoat() ?? this.h.myRide();
    const me = boat ? boat.group.position : p.pos;
    const t = waveTime(ms);
    const age = ms - e.start;
    this.douseCd -= dt;
    this.updateCarry(me, boat);
    if (e.done && !e.raiderSunk) return;
    if (age > (e.kind === "escort" ? e.route.dur + 30_000 : LIFE_MS)) {
      if (!e.done) this.fail(e, me);
      return;
    }
    const d = Math.hypot(me.x - e.x, me.z - e.z);
    if (!e.told && !e.done && (d < 1500 || (e.kind === "escort" && Math.hypot(me.x - HARBOUR.x, me.z - HARBOUR.z) < 400))) {
      e.told = true;
      this.h.audio.ping();
      const where = `${Math.round(d)} m ${dirName(e.x - me.x, e.z - me.z)}`;
      const msg =
        e.kind === "fire"
          ? `🔥 A junk is on fire ${where}! Her crew are waving for help: come alongside and throw water on the flames (E).`
          : e.kind === "sailors"
            ? `🆘 Sailors adrift on a raft ${where}! Pick them up (E, from a boat) and bring them home to An Vĩnh.`
            : `⛵ A merchant junk is making for An Vĩnh from ${where}, and there's talk of a raider. Sail out and escort her in!`;
      this.h.hud()?.toast(msg);
      this.h.chat(msg);
    }
    if (e.kind === "fire") this.updateFire(e, dt, t, ms, me);
    else if (e.kind === "sailors") this.updateRaft(e, dt, t, ms);
    else this.updateEscort(e, dt, t, ms, me);
  }

  private bob(o: THREE.Object3D, x: number, z: number, t: number, ms: number, sink = 0) {
    o.position.set(x, waveHeight(x, z, t) - 0.35 - sink, z);
    o.rotation.z = Math.sin(ms / 1300 + x) * 0.04;
    o.rotation.x = Math.sin(ms / 1700 + z) * 0.03;
  }

  private updateFire(e: Ev, dt: number, t: number, ms: number, me: THREE.Vector3) {
    const sh = e.ship;
    if (!sh) return;
    const burning = e.fires.filter((f) => f.hp > 0).length;
    // she settles as she burns
    const age = (ms - e.start) / LIFE_MS;
    this.bob(sh.obj, e.x, e.z, t, ms, age * 1.4);
    if (e.light) e.light.intensity = burning ? 18 + burning * 6 + Math.sin(ms / 60) * 6 : 0;
    const camD = Math.hypot(me.x - e.x, me.z - e.z);
    if (camD < 300) for (const m of sh.mixers) m.update(dt);
    this.fxT -= dt;
    if (this.fxT <= 0 && camD < 900) {
      this.fxT = 0.08;
      const n = this.h.naval();
      for (const f of e.fires) {
        if (f.hp <= 0) continue;
        const w = sh.obj.localToWorld(f.at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.6, 0, (Math.random() - 0.5) * 1.6)));
        n?.puff(w, Math.random() < 0.5 ? 0xff8a1e : 0xffc23a, 1 + Math.random() * 0.8 * f.hp, 0.6, 2.2, 0.6);
        if (Math.random() < 0.35) n?.puff(w.clone().setY(w.y + 2.5), 0x2b2522, 2.2 + Math.random(), 3.5, 2.6, 2.4);
      }
    }
  }

  private nearestFire(e: Ev, me: THREE.Vector3) {
    const sh = e.ship;
    if (!sh) return null;
    let best: { at: THREE.Vector3; hp: number; i: number } | null = null, bd = Infinity;
    e.fires.forEach((f, i) => {
      if (f.hp <= 0) return;
      const d = sh.obj.localToWorld(f.at.clone()).distanceTo(me);
      if (d < bd) {
        bd = d;
        best = { ...f, i };
      }
    });
    return best as { at: THREE.Vector3; hp: number; i: number } | null;
  }

  private douse(e: Ev, i: number, mine: boolean) {
    const f = e.fires[i];
    if (!f || f.hp <= 0) return;
    f.hp--;
    const sh = e.ship;
    if (sh) {
      const w = sh.obj.localToWorld(f.at.clone());
      for (let k = 0; k < 5; k++) this.h.naval()?.puff(w.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2, Math.random(), (Math.random() - 0.5) * 2)), 0xe8eef0, 1.6, 1.4, 1.8, 1.8);
    }
    if (mine) e.helped = true;
    if (e.fires.every((o) => o.hp <= 0)) {
      if (mine) this.h.send({ t: "ev", k: "help_done", a: [e.slot] });
      this.succeed(e);
    }
  }

  private updateRaft(e: Ev, dt: number, t: number, ms: number) {
    if (!e.raft) return;
    const x = e.x + Math.sin(ms / 20000) * 8, z = e.z + Math.cos(ms / 26000) * 8;
    this.bob(e.raft, x, z, t, ms, -0.2);
    for (const m of (e.raft.userData.mixers ?? []) as THREE.AnimationMixer[]) m.update(dt);
  }

  private updateCarry(me: THREE.Vector3, boat: Boat | null) {
    if (this.carrying < 0) return;
    if (!boat) return;
    if (Math.hypot(me.x - HARBOUR.x, me.z - HARBOUR.z) < 70) {
      this.carrying = -1;
      this.give([["coin", 140], ["rice", 3]], "🆘 You bring the sailors safe home to An Vĩnh. Their families thank you:");
      this.h.send({ t: "ev", k: "home" });
    }
  }

  private updateEscort(e: Ev, dt: number, t: number, ms: number, me: THREE.Vector3) {
    const sh = e.ship;
    if (!sh) return;
    const m = this.merchantPose(e, ms);
    this.bob(sh.obj, m.x, m.z, t, ms);
    sh.obj.rotation.y = m.yaw;
    const camD = Math.hypot(me.x - m.x, me.z - m.z);
    if (camD < 300) for (const mx of sh.mixers) mx.update(dt);
    if (camD < 220 && m.k > 0.2) e.escorted = true;
    const rd = e.raider;
    if (!rd) return;
    const r = this.raiderPose(e, ms);
    if (e.raiderSunk) {
      e.sinkT += dt;
      rd.obj.position.y -= dt * 0.8;
      rd.obj.rotation.z += dt * 0.12;
      if (e.sinkT > 10) rd.obj.visible = false;
    } else if (r.out) {
      if (!rd.obj.visible) {
        rd.obj.visible = true;
        if (camD < 1200) {
          this.h.hud()?.toast("🏴‍☠️ A pirate raider is closing on the merchant junk! Sink him before he's alongside!");
          this.h.audio.thunder(0.6);
        }
      }
      this.bob(rd.obj, r.x, r.z, t, ms);
      rd.obj.rotation.y = r.yaw;
      if (Math.hypot(me.x - r.x, me.z - r.z) < 300) for (const mx of rd.mixers) mx.update(dt);
      // he caught her
      if (r.f >= 1 && !e.done) {
        e.done = true;
        this.h.hud()?.toast("🏴‍☠️ The raider is alongside: the pirates plunder the merchant junk and are gone. Too late!");
        rd.obj.visible = false;
        return;
      }
      // his guns, at the ship I drive
      const b = this.h.myBoat();
      e.reload -= dt;
      const dd = b ? Math.hypot(b.group.position.x - r.x, b.group.position.z - r.z) : Infinity;
      if (b && dd < 140 && e.reload <= 0) {
        e.reload = 5 + Math.random() * 2;
        for (let n = 0; n < 2; n++) window.setTimeout(() => this.raiderShot(e, b, n), n * 300);
      }
    }
    if (m.k >= 1 && !e.done) {
      if (e.raiderSunk || !r.out) this.succeed(e);
    }
  }

  private raiderShot(e: Ev, b: Boat, n: number) {
    const rd = e.raider;
    if (!rd || e.raiderSunk || !rd.obj.visible) return;
    const local = rd.obj.worldToLocal(b.group.position.clone());
    const side = Math.sign(local.x) || 1;
    const o = rd.obj.localToWorld(new THREE.Vector3(side * (rd.hx + 0.4), rd.deck + 1, (n - 0.5) * 2.4));
    const tp = b.group.position;
    const D = Math.hypot(tp.x - o.x, tp.z - o.z);
    const v0 = CANNON_SPEED * 0.9;
    const theta = 0.5 * Math.asin(Math.min(1, (9.8 * D) / (v0 * v0))) + (Math.random() - 0.5) * 0.05;
    const yaw = Math.atan2(tp.x - o.x, tp.z - o.z) + (Math.random() - 0.5) * (0.08 + D / 1500);
    const v = new THREE.Vector3(Math.sin(yaw) * Math.cos(theta), Math.sin(theta), Math.cos(yaw) * Math.cos(theta)).multiplyScalar(v0);
    this.h.naval()?.fire(o, v, RAIDER_SHOT, false);
  }

  /** A cannonball reached p: did it hit the raider? (every client simulates every ball) */
  ballHit = (p: THREE.Vector3, mine: boolean): boolean => {
    const e = this.ev;
    const rd = e?.raider;
    if (!e || !rd || !rd.obj.visible || e.raiderSunk) return false;
    const l = rd.obj.worldToLocal(p.clone());
    if (Math.abs(l.x) > rd.hx + 0.4 || Math.abs(l.z) > rd.hz + 0.4 || l.y < -2 || l.y > rd.deck + 4) return false;
    e.raiderHp -= 22;
    this.h.naval()?.splinter(p.clone());
    if (mine) this.h.hud()?.pickup(`💥 Hit the raider! (${Math.max(0, Math.ceil((e.raiderHp / RAIDER_HP) * 100))}%)`);
    if (e.raiderHp <= 0) {
      if (mine) this.h.send({ t: "ev", k: "raider_sunk", a: [e.slot] });
      this.raiderDown(e);
    }
    return true;
  };

  private raiderDown(e: Ev) {
    if (e.raiderSunk) return;
    e.raiderSunk = true;
    e.raiderHp = 0;
    const me = this.h.player()?.pos;
    const rp = e.raider?.obj.position;
    if (me && rp && me.distanceTo(rp) < 1500) {
      this.h.hud()?.toast("🏴‍☠️ The raider is going down! Now see the merchant safe into An Vĩnh.");
      this.h.audio.boom(0.2);
    }
  }

  private succeed(e: Ev) {
    if (e.done) return;
    e.done = true;
    if (e.kind === "fire") {
      if (e.light) e.light.intensity = 0;
      if (e.helped) this.give([["coin", 90 + Math.floor(Math.random() * 40)], ["rope", 2], ["paper", 2]], "🔥 The last fire hisses out. Her captain presses a purse on you:");
      else this.h.chat("🔥 The burning junk's fires are out: someone saved her.");
    } else if (e.kind === "escort") {
      if (e.escorted) this.give([["coin", 170], ["garlic", 3], ["iron_ingot", 1]], "⛵ The merchant junk makes An Vĩnh safe. Her master pays her escort:");
      else this.h.chat("⛵ The merchant junk made An Vĩnh harbour safely.");
    }
  }

  private fail(e: Ev, me: THREE.Vector3) {
    e.done = true;
    if (Math.hypot(me.x - e.x, me.z - e.z) > 1500) return;
    if (e.kind === "fire") this.h.hud()?.toast("🔥 The junk burns down to the waterline and sinks…");
    else if (e.kind === "sailors") this.h.hud()?.toast("🆘 The raft has drifted out of sight. Nobody came for them…");
    if (e.kind === "fire" && e.ship) e.ship.obj.visible = false;
    if (e.kind === "sailors") e.raft?.removeFromParent();
  }

  // ------------------------------------------------------------------ E

  prompt(): string | null {
    const e = this.ev;
    const p = this.h.player();
    if (!e || !p || e.done) return null;
    const boat = this.h.myBoat() ?? this.h.myRide();
    const me = boat ? boat.group.position : p.pos;
    if (e.kind === "fire") {
      const f = this.nearestFire(e, me);
      const left = e.fires.filter((o) => o.hp > 0).length;
      if (f && e.ship && e.ship.obj.localToWorld(f.at.clone()).distanceTo(me) < (boat ? 28 : 12)) return `E — throw water on the fire (${left} burning)`;
    } else if (e.kind === "sailors" && e.raft && boat && this.carrying < 0) {
      if (e.raft.position.distanceTo(me) < 14) return "E — haul the sailors aboard";
    }
    return null;
  }

  interact(): boolean {
    const e = this.ev;
    const p = this.h.player();
    if (!e || !p || e.done || !this.prompt()) return false;
    const boat = this.h.myBoat() ?? this.h.myRide();
    const me = boat ? boat.group.position : p.pos;
    if (e.kind === "fire") {
      if (this.douseCd > 0) return true;
      this.douseCd = 0.7;
      const f = this.nearestFire(e, me);
      if (!f) return true;
      this.h.audio.splash();
      this.h.send({ t: "ev", k: "douse", a: [e.slot, f.i] });
      this.douse(e, f.i, true);
      return true;
    }
    if (e.kind === "sailors") {
      e.done = true;
      e.raft?.removeFromParent();
      this.carrying = e.slot;
      this.h.send({ t: "ev", k: "rescue", a: [e.slot] });
      this.h.audio.ping();
      this.h.hud()?.toast("🆘 You haul the sailors aboard, half-drowned and grateful. Take them home to An Vĩnh!");
      return true;
    }
    return false;
  }

  onEvent(from: string, k: string, a: number[]) {
    const e = this.ev;
    const who = this.h.nameOf(from);
    if (k === "home") return this.h.chat(`🆘 ${who} brought the stranded sailors home to An Vĩnh.`);
    if (!e || a[0] !== e.slot) return;
    if (k === "douse") this.douse(e, a[1] ?? -1, false);
    else if (k === "help_done") this.succeed(e);
    else if (k === "raider_sunk") this.raiderDown(e);
    else if (k === "rescue" && !e.done) {
      e.done = true;
      e.raft?.removeFromParent();
      this.h.chat(`🆘 ${who} picked up the stranded sailors.`);
    }
  }

  private give(items: [ItemId, number][], msg: string) {
    const inv = this.h.inv();
    if (!inv) return;
    const got = items.map(([id, n]) => (inv.add(id, n) ? `${ITEMS[id].icon} +${n}` : "")).filter(Boolean);
    this.h.audio.coin();
    this.h.hud()?.toast(`${msg} ${got.join(" ")}`);
  }

  /** dev: put an event of this kind at (x, z), starting now (or `ago` ms ago) */
  debugForce(kind: Kind, x: number, z: number, ago = 0) {
    if (this.ev) this.clear(this.ev);
    const ms = this.h.now();
    const base = this.eventFor(Math.floor(ms / SLOT_MS));
    const dur = (Math.hypot(x - HARBOUR.x, z - HARBOUR.z) / 4.2) * 1000;
    this.ev = { ...base, kind, x, z, start: ms - ago, route: { x0: x, z0: z, dur }, ship: null, raft: null, raider: null, light: null, fires: [] };
    void this.build(this.ev);
  }

  /** dev: the current event */
  debug() {
    const e = this.ev;
    return e && { kind: e.kind, x: e.x, z: e.z, done: e.done, fires: e.fires.map((f) => f.hp), raiderHp: e.raiderHp, slot: e.slot };
  }
}

const dirName = (dx: number, dz: number) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round((Math.atan2(dx, -dz) / (Math.PI * 2)) * 8 + 8) % 8];
