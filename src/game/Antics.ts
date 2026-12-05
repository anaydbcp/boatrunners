// Doing stupid things with friends: physics chaos and harmless pranks.
//
// - Climb into a deck gun and fire yourself across the sea (Q at a gun station). You tumble head over heels
//   (others see it too) and come down with a splash, or a thump and a moment to get your breath back.
// - Small open boats capsize: rammed hard, sucked into a whirlpool's eye, or rolled by a typhoon sea. Whoever was
//   in her goes flying; anyone can heave her upright again (E beside her).
// - Ram another player's boat and she's shoved aside (a small one goes over).
// - Shove a friend (Q): off the dock, off a cliff, into the sea.
// - Cut the mooring line of someone else's boat (Q beside her): she drifts off on the current for a while.
// - Borrow a friend's boat: they're told who has it.
//
// Every prank is told to the player on the receiving end ("ev"), whose own client does the physics (each player
// simulates their own body and the boat they drive).
import * as THREE from "three";
import type { ClientMsg } from "../../shared/protocol";
import { CANNON_SPEED, SHIP_STATS } from "../../shared/ships";
import type { Boat } from "../boats/Boat";
import type { Input } from "../engine/input";
import type { PlayerController } from "../player/PlayerController";
import { waveHeight } from "../world/waves";
import type { GameAudio } from "./Audio";
import type { Naval } from "./Naval";
import type { Hud } from "../ui/Hud";

export interface AnticsHost {
  audio: GameAudio;
  myId(): string;
  /** wave time now */
  waveT(): number;
  player(): PlayerController | null;
  boats(): Map<string, Boat>;
  myBoat(): Boat | null;
  myRide(): Boat | null;
  deck(): { boat: Boat; x: number; z: number } | null;
  cam(): { yaw: number; pitch: number } | null;
  naval(): Naval | null;
  hud(): Hud | null;
  send(m: ClientMsg): void;
  nameOf(id: string): string;
  /** is this player in the world right now */
  online(id: string): boolean;
  /** other players on foot near me: id, position */
  others(): { id: string; pos: THREE.Vector3; seated: boolean }[];
  /** get off whatever boat I'm on (no teleport) */
  leaveBoat(): void;
  /** how hard a typhoon blows here (0 … 1) */
  storm(x: number, z: number): number;
}

/** Boats small enough to capsize. */
const TIPPY = new Set(["rowboat", "thung_chai", "sailboat"]);
const DRIFT_S = 25;

export class Antics {
  private drifting = new Map<string, { until: number; push: { x: number; z: number }; send: number }>();
  private rammed = new Map<string, number>();
  private qCd = 0;

  constructor(private h: AnticsHost) {}

  // ------------------------------------------------------------------ queries for the game

  isDrifting(id: string) {
    return this.drifting.has(id);
  }

  /** A deck gun I'm standing at (on a ship's deck), if any. */
  private gunAt(): { boat: Boat; gun: [number, number, number] } | null {
    const d = this.h.deck();
    if (!d) return null;
    for (const g of d.boat.spec.guns ?? []) if (Math.hypot(d.x - (g[0] - Math.sign(g[0]) * 1.1), d.z - g[2]) < 1.5) return { boat: d.boat, gun: g };
    return null;
  }

  /** The player on foot in front of me, close enough to shove. */
  private shoveTarget() {
    const p = this.h.player();
    const cam = this.h.cam();
    if (!p || !cam || p.mode !== "walk" || this.h.myBoat() || this.h.myRide()) return null;
    const fwd = new THREE.Vector3(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw));
    let best: { id: string; pos: THREE.Vector3 } | null = null, bd = 2.4;
    for (const o of this.h.others()) {
      if (o.seated) continue;
      const to = o.pos.clone().sub(p.pos);
      if (Math.abs(to.y) > 1.6) continue;
      to.y = 0;
      const d = to.length();
      if (d < bd && (d < 0.6 || to.normalize().dot(fwd) > 0.4)) {
        bd = d;
        best = o;
      }
    }
    return best;
  }

  /** Someone else's boat lying unattended within reach. */
  private mooredNear() {
    const p = this.h.player();
    if (!p || this.h.myBoat() || this.h.myRide()) return null;
    for (const b of this.h.boats().values()) {
      if (b.owner === this.h.myId() || !this.h.online(b.owner) || b.driver || b.passengers.length || b.capsized || this.drifting.has(b.id)) continue;
      const l = b.group.worldToLocal(p.pos.clone());
      const [hx, , hz] = b.spec.box ?? [b.spec.radius, b.spec.halfHeight, b.spec.radius];
      if (Math.hypot(Math.max(0, Math.abs(l.x) - hx), Math.max(0, Math.abs(l.z) - hz)) < 2.6) return b;
    }
    return null;
  }

  /** A capsized boat beside me. */
  private capsizedNear() {
    const p = this.h.player();
    if (!p || this.h.myBoat() || this.h.myRide()) return null;
    for (const b of this.h.boats().values()) if (b.capsized && b.group.position.distanceTo(p.pos) < 4.5) return b;
    return null;
  }

  /** What Q does here (shown with the other prompts), or null. */
  qHint(): string | null {
    if (this.gunAt()) return "Q — climb into the cannon and fire yourself";
    const t = this.shoveTarget();
    if (t) return `Q — shove ${this.h.nameOf(t.id)}`;
    const b = this.mooredNear();
    if (b) return `Q — cut the mooring line of ${this.h.nameOf(b.owner)}'s ${b.spec.label} (prank)`;
    return null;
  }

  /** E beside a capsized boat. */
  prompt(): string | null {
    const b = this.capsizedNear();
    return b ? `E — heave the ${b.spec.label} upright` : null;
  }

  interact(): boolean {
    const b = this.capsizedNear();
    if (!b) return false;
    this.right(b);
    this.h.send({ t: "ev", k: "right", s: b.id });
    this.h.audio.splash(true);
    this.h.hud()?.toast(`You heave the ${b.spec.label} back over. She's upright!`);
    return true;
  }

  // ------------------------------------------------------------------ frame

  update(dt: number, input: Input) {
    this.qCd -= dt;
    if (!input.suspended && input.pressed("KeyQ") && this.qCd <= 0) {
      this.qCd = 0.6;
      this.doQ();
    }
    this.updateDrift(dt);
    this.updateRams();
    // a typhoon's seas roll small boats over
    const b = this.h.myBoat();
    if (b && TIPPY.has(b.spec.kind)) {
      const p = b.group.position;
      const k = this.h.storm(p.x, p.z);
      if (k > 0.55 && Math.random() < dt * 0.05 * k) this.capsizeMine(b, "A huge sea rolls your boat right over!");
    }
  }

  private doQ() {
    const gun = this.gunAt();
    if (gun) return this.fireMyself(gun.boat, gun.gun);
    const t = this.shoveTarget();
    if (t) {
      const p = this.h.player()!;
      const d = t.pos.clone().sub(p.pos).setY(0);
      if (d.lengthSq() < 0.01) d.set(-Math.sin(this.h.cam()!.yaw), 0, -Math.cos(this.h.cam()!.yaw));
      d.normalize();
      this.h.send({ t: "ev", k: "shove", a: [Math.round(d.x * 100) / 100, Math.round(d.z * 100) / 100], to: t.id });
      this.h.audio.rustle();
      this.h.hud()?.pickup(`💨 You shove ${this.h.nameOf(t.id)}!`);
      return;
    }
    const b = this.mooredNear();
    if (b) return this.cutLine(b);
  }

  /** Into the cannon, and away. */
  private fireMyself(boat: Boat, g: [number, number, number]) {
    const p = this.h.player();
    const cam = this.h.cam();
    if (!p || !cam) return;
    const side = Math.sign(g[0]) || 1;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(boat.group.quaternion).setY(0).normalize().multiplyScalar(side);
    const look = new THREE.Vector3(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw));
    const yawOff = THREE.MathUtils.clamp(Math.atan2(right.clone().cross(look).y, right.dot(look)), -0.5, 0.5);
    const elev = THREE.MathUtils.clamp(cam.pitch + 0.75, 0.45, 1.1);
    const dir = right.applyAxisAngle(new THREE.Vector3(0, 1, 0), yawOff).multiplyScalar(Math.cos(elev)).setY(Math.sin(elev));
    const muzzle = boat.group.localToWorld(new THREE.Vector3(g[0] + side * 1.2, g[1] + 0.3, g[2]));
    const vel = boat.velocity();
    this.h.leaveBoat();
    p.teleport(muzzle.x, muzzle.y, muzzle.z);
    const v = dir.multiplyScalar(CANNON_SPEED * 0.6 + 8).add(vel);
    p.launch(v.x, v.y, v.z);
    this.boomAt(muzzle, dir);
    this.h.send({ t: "ev", k: "human_cannon", a: [muzzle.x, muzzle.y, muzzle.z, dir.x, dir.y, dir.z].map((n) => Math.round(n * 100) / 100) });
    this.h.hud()?.toast("💥 WHEEEE!");
  }

  private boomAt(o: THREE.Vector3, dir: THREE.Vector3) {
    const n = this.h.naval();
    n?.puff(o.clone().addScaledVector(dir, 0.6), 0xffd28a, 1.4, 0.18, 0, 2.6);
    for (let i = 0; i < 4; i++) n?.puff(o.clone().addScaledVector(dir, 0.8 + i * 0.7), 0xd9d4cc, 1.5 + i * 0.35, 1.6 + Math.random(), 0.5, 1.6);
    const me = this.h.player()?.pos;
    this.h.audio.boom(me ? Math.min(1, me.distanceTo(o) / 450) : 0);
  }

  // ------------------------------------------------------------------ capsizing

  /** My boat goes over: I'm thrown out, everyone's told. */
  capsizeMine(b: Boat, why: string) {
    if (b.capsized || !TIPPY.has(b.spec.kind)) return;
    const p = this.h.player();
    this.h.leaveBoat();
    b.capsized = true;
    this.h.send({ t: "ev", k: "capsize", s: b.id });
    this.throwClear(b, p);
    this.h.audio.splash(true);
    this.h.hud()?.toast(`🙃 ${why} Swim to her and heave her upright (E).`);
  }

  /** Thrown out of a boat that's going over. */
  private throwClear(b: Boat, p: PlayerController | null) {
    if (!p) return;
    const side = new THREE.Vector3(Math.random() < 0.5 ? 1 : -1, 0, 0).applyQuaternion(b.group.quaternion).setY(0).normalize();
    const at = b.group.position.clone().addScaledVector(side, 1.2);
    p.teleport(at.x, Math.max(at.y + 0.6, waveHeight(at.x, at.z, this.h.waveT()) + 0.5), at.z);
    p.launch(side.x * 5, 5.5, side.z * 5);
  }

  private right(b: Boat) {
    b.capsized = false;
  }

  /** Ramming: my bow into someone else's hull at speed. */
  private updateRams() {
    const b = this.h.myBoat();
    if (!b || b.speed < 3.2) return;
    const [, , hz] = b.spec.box ?? [b.spec.radius, b.spec.halfHeight, b.spec.radius];
    const bow = b.group.localToWorld(new THREE.Vector3(0, 0.4, -hz - 0.6));
    const now = performance.now();
    for (const o of this.h.boats().values()) {
      if (o === b || (this.rammed.get(o.id) ?? 0) > now) continue;
      const l = o.group.worldToLocal(bow.clone());
      const [ox, oy, oz] = o.spec.box ?? [o.spec.radius, o.spec.halfHeight, o.spec.radius];
      if (Math.abs(l.x) > ox + 0.6 || Math.abs(l.z) > oz + 0.6 || l.y < -1 || l.y > oy * 2 + 1.5) continue;
      this.rammed.set(o.id, now + 2500);
      const dir = b.velocity().setY(0).normalize();
      const sp = Math.round(b.speed * 10) / 10;
      const myMass = SHIP_STATS[b.spec.kind].hp, theirs = SHIP_STATS[o.spec.kind].hp;
      // a big hull bowls a small one over; a small one just bounces off a big one
      const tips = TIPPY.has(o.spec.kind) && sp > 4 && myMass >= theirs * 0.8;
      if (o.driver) this.h.send({ t: "ev", k: "ram", a: [dir.x, dir.z, sp, tips ? 1 : 0].map((n) => Math.round(n * 100) / 100), s: o.id, to: o.driver });
      else if (tips) {
        // nobody aboard: over she goes
        o.capsized = true;
        this.h.send({ t: "ev", k: "capsize", s: o.id });
      }
      for (const pid of o.passengers) this.h.send({ t: "ev", k: "rammed", a: [tips ? 1 : 0], s: o.id, to: pid });
      this.h.hud()?.pickup(`💥 You ram ${o.owner === this.h.myId() ? "your own" : `${this.h.nameOf(o.owner)}'s`} ${o.spec.label}!${tips ? " Over she goes!" : ""}`);
      return;
    }
  }

  // ------------------------------------------------------------------ cutting a line

  private cutLine(b: Boat) {
    const p = this.h.player()!;
    // shoved off: away from where you stand, out toward open water
    const away = b.group.position.clone().sub(p.pos).setY(0).normalize();
    this.drifting.set(b.id, { until: performance.now() + DRIFT_S * 1000, push: { x: away.x, z: away.z }, send: 0 });
    this.h.send({ t: "board", id: b.id });
    this.h.send({ t: "ev", k: "cut", s: b.spec.label, to: b.owner });
    this.h.audio.chop();
    this.h.hud()?.toast(`✂️ You cut the line and shove ${this.h.nameOf(b.owner)}'s ${b.spec.label} off. She drifts away… 😈`);
  }

  private updateDrift(dt: number) {
    const now = performance.now();
    for (const [id, d] of this.drifting) {
      const b = this.h.boats().get(id);
      const mine = b && b.driver === this.h.myId();
      if (!b || (b.driver && !mine) || now > d.until || this.h.myBoat()) {
        if (mine && b) {
          const st = b.netState();
          this.h.send({ t: "unboard", id: b.id, p: st.p, q: st.q });
          b.setMode("idle");
        }
        this.drifting.delete(id);
        continue;
      }
      if (!mine || b.mode !== "local") continue;
      // a shove off for the first few seconds, then the current carries her
      const left = (d.until - now) / 1000;
      const k = left > DRIFT_S - 3 ? 2.4 : 0.3;
      b.body.applyImpulse({ x: d.push.x * b.spec.thrust * k * dt, y: 0, z: d.push.z * b.spec.thrust * k * dt }, true);
      d.send -= dt;
      if (d.send <= 0) {
        d.send = 0.1;
        const st = b.netState();
        this.h.send({ t: "boat", id: b.id, p: st.p, q: st.q });
      }
    }
  }

  /** I'm about to drive a boat: tell her owner if she isn't mine. */
  borrowed(b: Boat) {
    if (b.owner !== this.h.myId()) this.h.send({ t: "ev", k: "borrow", s: b.spec.label, to: b.owner });
  }

  // ------------------------------------------------------------------ the other end

  onEvent(from: string, k: string, a: number[], s: string | undefined) {
    const who = this.h.nameOf(from);
    const p = this.h.player();
    const hud = this.h.hud();
    switch (k) {
      case "shove": {
        if (!p || this.h.myBoat() || this.h.myRide() || p.mode === "boat") return;
        const [dx = 0, dz = 0] = a;
        p.launch(dx * 8.5, p.mode === "swim" ? 2 : 6, dz * 8.5);
        hud?.toast(`💨 ${who} shoved you!`);
        this.h.audio.rustle();
        return;
      }
      case "cut":
        hud?.toast(`😈 ${who} cut your ${s ?? "boat"}'s mooring line! She's drifting off… (Recall her from the pause menu, or row after her.)`);
        return;
      case "borrow":
        hud?.toast(`🙃 ${who} has borrowed your ${s ?? "boat"}!`);
        return;
      case "ram": {
        const b = s ? this.h.boats().get(s) : null;
        const mine = this.h.myBoat();
        if (!b || b !== mine) return;
        const [dx = 0, dz = 0, sp = 0, tips = 0] = a;
        if (tips) return this.capsizeMine(b, `${who} rammed you and over you go!`);
        if (b.mode === "local") b.body.applyImpulse({ x: dx * sp * b.spec.thrust * 0.12, y: 0, z: dz * sp * b.spec.thrust * 0.12 }, true);
        this.h.send({ t: "hull", id: b.id, d: -Math.round(sp * 1.5) });
        hud?.toast(`💥 ${who} rammed you!`);
        return;
      }
      case "rammed": {
        const b = s ? this.h.boats().get(s) : null;
        if (!b || this.h.myRide() !== b) return;
        if (a[0]) {
          this.h.leaveBoat();
          this.throwClear(b, p);
          hud?.toast(`🙃 ${who} rammed the boat and you're thrown in!`);
        } else hud?.toast(`💥 ${who} rammed the boat you're in!`);
        return;
      }
      case "capsize": {
        const b = s ? this.h.boats().get(s) : null;
        if (!b) return;
        b.capsized = true;
        if (this.h.myRide() === b) {
          this.h.leaveBoat();
          this.throwClear(b, p);
          hud?.toast("🙃 The boat goes over and you're in the sea!");
        }
        return;
      }
      case "right": {
        const b = s ? this.h.boats().get(s) : null;
        if (b) this.right(b);
        return;
      }
      case "human_cannon": {
        const [x, y, z, dx, dy, dz] = a;
        if ([x, y, z, dx, dy, dz].some((n) => n === undefined)) return;
        this.boomAt(new THREE.Vector3(x, y, z), new THREE.Vector3(dx, dy, dz));
        return;
      }
    }
  }
}
