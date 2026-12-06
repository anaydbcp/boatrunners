import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Input } from "../engine/input";
import type { BoatKind, BoatState, Quat, Vec3 } from "../../shared/protocol";
import { waveHeight, waveNormal } from "../world/waves";
import type { HeightSource } from "../world/HeightSource";
import { SnapshotBuffer } from "../net/interp";
import { rigSail } from "./KitBoats";
import { maxHull } from "../../shared/ships";

export interface BoatSpec {
  kind: BoatKind;
  label: string;
  radius: number; // hull radius / half-beam
  halfHeight: number;
  /** box hull half-extents (overrides the cylinder) */
  box?: [number, number, number];
  /** extra drag against sideways motion (keel) */
  lateralDrag?: number;
  density: number;
  buoyancyPoints: [number, number, number][]; // local
  buoyancyK: number; // N per metre of submersion per point
  pointDamping: number;
  dragLin: number;
  dragQuad: number;
  angDrag: number;
  thrust: number;
  reverse: number;
  turnTorque: number;
  boostMul: number;
  seat: [number, number, number]; // local rower feet position
  passengerSeats: [number, number, number][]; // local feet positions for riders
  /** Open hull footprint (local, a squarish ellipse) and gunwale height: the sea isn't drawn inside it (Water.setHulls). */
  waterMask?: {
    y: number;
    rx: number;
    rz: number;
    /** centre offset along the keel */ cz?: number;
    /** superellipse power: 2 round, higher squarer */ pow?: number;
    /** the hull's half-width at four points along the keel, bow to stern ([z, half-width], z ascending): for hulls an ellipse fits badly */
    profile?: readonly (readonly [number, number])[];
  };
  /** self-righting strength (heavier hulls need more) */
  uprightK?: number;
  /** cannon muzzles (local; x < 0 port, x > 0 starboard), each firing straight out to its side */
  guns?: [number, number, number][];
  /** a deck you can walk (local): half-width amidships (narrower toward bow and stern) and its heights by stretch of keel [z0, z1, y] */
  deck?: { hx: number; zs: [number, number, number][] };
  build(): THREE.Object3D;
}

export type BoatMode = "idle" | "local" | "remote";

/** Boats you paddle (the rest are sailed / steered from the helm). */
export const PADDLED = new Set<BoatKind>(["rowboat", "thung_chai"]);

/**
 * Oars: there's no "go forward" key, and no holding one down. Each press of A dips the port (left) oar for one
 * stroke, D the starboard (right) one, and a new stroke can't start until the last is out of the water: to go
 * straight you alternate A, D, A, D in rhythm; the same side again and again turns you (the bow swings away from
 * the side you pull). Press too early (mashing) and you fumble the oar, which costs time; both at once and the oars
 * clash. Hold S while you stroke to back water instead. Gamepad: left / right trigger, stick down.
 *
 * Each side of a hull has its benches: one rower per bench pulls her at full strength. A small boat is one bench, so
 * one person rows her well; a big ship rowed by her helmsman alone crawls (the helm and the sail are worth
 * HELM_PULL rowers), and everyone aboard who strokes too (passengers, same keys) adds their pull.
 */
export const BENCHES: Record<BoatKind, number> = { thung_chai: 1, rowboat: 1, sailboat: 1, junk: 2, sloop: 2, war_junk: 3 };
/** what the helmsman's own pull is worth on a decked ship (the sail does some of the work) */
export const HELM_PULL = 1.2;
/** seconds an oar is in the water (one stroke); the last QUEUE_T of it, a press waits and follows straight on */
export const STROKE_T = 0.55;
const QUEUE_T = 0.15;
/** a press this early fumbles the oar: the next stroke waits FUMBLE_T longer (up to FUMBLE_MAX) */
const FUMBLE_T = 0.2, FUMBLE_MAX = 0.6;
/** seconds to swing the oar forward again after a stroke (animation only) */
const RECOVER_T = 0.35;

export interface Oars {
  /** -1 backing water … 0 shipped … +1 pulling */
  port: number;
  stbd: number;
}

/** One stroke: side -1 port / +1 starboard, dir +1 pulling / -1 backing water. */
export interface StrokeCmd {
  side: -1 | 1;
  dir: -1 | 1;
}

/**
 * One rower's oars (mine, at the helm or crewing): turns key presses into strokes, one at a time. Call `press` with
 * each new press, `tick` every frame; both return a stroke that starts now (or null).
 */
export class Rower {
  /** seconds since my last stroke began */
  t = 99;
  side: -1 | 1 = 1;
  /** +1 pulling, -1 backing water (my last stroke) */
  dir: -1 | 1 = 1;
  private queued: StrokeCmd | null = null;
  private trig = { l: false, r: false };
  /** extra wait before the next stroke, from fumbling */
  private late = 0;
  /** performance.now() of my last fumble (for the gauge) */
  fumbledAt = -1e9;

  /** A press from the keys / triggers this frame (edges only: holding does nothing). "clash": both at once. */
  read(input: Input): StrokeCmd | "clash" | null {
    const back = input.isDown("KeyS") || input.isDown("ArrowDown") || input.pad.ly > 0.5;
    const l = input.pad.lt > 0.4, r = input.pad.rt > 0.4;
    const lEdge = l && !this.trig.l, rEdge = r && !this.trig.r;
    this.trig = { l, r };
    const port = input.pressed("KeyA") || input.pressed("ArrowLeft") || lEdge;
    const stbd = input.pressed("KeyD") || input.pressed("ArrowRight") || rEdge;
    if (!port && !stbd) return null;
    if (port && stbd) return "clash";
    return { side: port ? -1 : 1, dir: back ? -1 : 1 };
  }

  /** Start (or queue) a stroke; returns it if it starts now. Too early (or a clash) fumbles: no stroke, and a wait. */
  press(cmd: StrokeCmd | "clash"): StrokeCmd | null {
    const ready = STROKE_T + this.late;
    if (cmd === "clash" || this.t < ready - QUEUE_T) {
      this.queued = null;
      if (this.t < ready + 0.3) this.late = Math.min(FUMBLE_MAX, this.late + FUMBLE_T);
      this.fumbledAt = performance.now();
      return null;
    }
    if (this.t < ready) {
      this.queued = cmd;
      return null;
    }
    return this.begin(cmd);
  }

  tick(dt: number): StrokeCmd | null {
    this.t += dt;
    if (this.queued && this.t >= STROKE_T + this.late) {
      const q = this.queued;
      this.queued = null;
      return this.begin(q);
    }
    return null;
  }

  private begin(cmd: StrokeCmd) {
    this.t = 0;
    this.late = 0;
    this.side = cmd.side;
    this.dir = cmd.dir;
    return cmd;
  }

  /** for the paddle animation: 0…0.6 blade in the water, 0.6…1 swinging forward; null once at rest */
  get rigPhase(): number | null {
    if (this.t < STROKE_T) return (this.t / STROKE_T) * 0.6;
    if (this.t < STROKE_T + RECOVER_T) return 0.6 + ((this.t - STROKE_T) / RECOVER_T) * 0.4;
    return this.t < STROKE_T + RECOVER_T + 1.2 ? 1 : null;
  }

  reset() {
    this.t = 99;
    this.late = 0;
    this.queued = null;
  }
}

/** A side's rowers (in benches' worth) to how hard that side pulls: past a full bench, extra hands help less. */
function sidePower(rowers: number, benches: number) {
  const x = Math.abs(rowers) / benches;
  return Math.sign(rowers) * Math.min(1.8, x <= 1 ? x : 1 + (x - 1) * 0.6);
}

/** A physical boat. Driver simulates it (dynamic body); everyone else interpolates network snapshots. */
export class Boat {
  readonly id: string;
  readonly owner: string;
  driver: string | null;
  passengers: string[] = [];
  readonly group = new THREE.Group();
  readonly body: RAPIER.RigidBody;
  mode: BoatMode = "idle";
  private rest = { x: 0, y: 0, z: 0, yaw: 0 };
  private snaps = new SnapshotBuffer();
  private prevP = new THREE.Vector3();
  private prevQ = new THREE.Quaternion();
  private curP = new THREE.Vector3();
  private curQ = new THREE.Quaternion();
  throttle = 0;
  turn = 0;
  /** this step's rowers per side (helm + crew, in rowers) and the side power they make (for the oar gauge) */
  rowers: Oars = { port: 0, stbd: 0 };
  power: Oars = { port: 0, stbd: 0 };
  /** oars in the water: side, pulling (+1) or backing (-1), weight in rowers, seconds in */
  private strokes: { side: -1 | 1; dir: number; w: number; t: number }[] = [];
  /** when each crewmate's last stroke landed (they can't stroke faster than the oar allows) */
  private crewLast = new Map<string, number>();
  /** the helm lashed while her helmsman is away on deck: the throttle she holds (null = she drifts) */
  lashed: number | null = null;
  speed = 0;
  /** rolled over (bottom up): nobody can get in until she's righted */
  capsized = false;
  /** hull points (the server's count) */
  hp: number;
  readonly maxHp: number;

  constructor(
    state: BoatState,
    readonly spec: BoatSpec,
    private physics: Physics,
    private world: HeightSource,
  ) {
    this.id = state.id;
    this.owner = state.owner;
    this.driver = state.driver;
    this.passengers = state.passengers ?? [];
    this.maxHp = maxHull(spec.kind);
    this.hp = state.hp ?? this.maxHp;
    this.group.add(spec.build());
    this.group.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : 0));
    const [x, y, z] = state.p;
    const q = state.q;
    this.body = physics.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y, z).setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }).setAngularDamping(1.2).setCcdEnabled(true),
    );
    const shape = spec.box
      ? R.ColliderDesc.cuboid(spec.box[0], spec.box[1], spec.box[2]).setTranslation(0, spec.box[1], 0)
      : R.ColliderDesc.cylinder(spec.halfHeight, spec.radius).setTranslation(0, spec.halfHeight, 0);
    physics.world.createCollider(shape.setDensity(spec.density).setFriction(0.6), this.body);
    this.setRest(state.p, state.q);
    if (state.sail) this.setSail(true);
    this.curP.set(x, y, z);
    this.curQ.set(q[0], q[1], q[2], q[3]);
    this.prevP.copy(this.curP);
    this.prevQ.copy(this.curQ);
  }

  private setRest(p: Vec3, q: Quat) {
    const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(q[0], q[1], q[2], q[3]), "YXZ");
    this.rest = { x: p[0], y: p[1], z: p[2], yaw: e.y };
  }

  setMode(mode: BoatMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    if (mode === "local") {
      this.body.setBodyType(R.RigidBodyType.Dynamic, true);
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } else {
      this.body.setBodyType(R.RigidBodyType.KinematicPositionBased, true);
      if (mode === "idle") {
        const t = this.body.translation(), r = this.body.rotation();
        this.setRest([t.x, t.y, t.z], [r.x, r.y, r.z, r.w]);
      }
      this.snaps.clear();
    }
  }

  /** Network update for a boat someone else drives (or a resting transform). */
  /** a rigged sail: much faster going forward */
  sailMul = 1;
  /** rowed or paddled by hand (not sailed): passengers paddle too */
  get paddled() {
    return this.spec.kind === "rowboat" || this.spec.kind === "thung_chai";
  }
  setSail(on: boolean) {
    if (!on || this.sailMul > 1) return;
    this.sailMul = 1.75;
    this.group.add(rigSail());
  }

  applyNetwork(state: BoatState, now: number) {
    if (state.sail) this.setSail(true);
    this.driver = state.driver;
    this.passengers = state.passengers ?? [];
    this.hp = state.hp ?? this.maxHp;
    if (this.mode === "remote") this.snaps.push(now, state.p, state.q);
    else if (this.mode === "idle") this.setRest(state.p, state.q);
  }

  /** Fixed step. Only the local driver passes input. */
  step(dt: number, t: number, input: Input | null) {
    this.prevP.copy(this.curP);
    this.prevQ.copy(this.curQ);
    if (this.mode === "local") this.stepDynamic(dt, t, input);
    else if (this.mode === "idle") this.stepIdle(t);
    const tr = this.body.translation(), ro = this.body.rotation();
    this.curP.set(tr.x, tr.y, tr.z);
    this.curQ.set(ro.x, ro.y, ro.z, ro.w);
  }

  private stepIdle(t: number) {
    const { x, z, yaw } = this.rest;
    const surf = waveHeight(x, z, t);
    const ground = this.world.heightAt(x, z);
    const y = this.capsized ? Math.max(surf + (this.spec.box?.[1] ?? this.spec.halfHeight) * 1.2, ground) : Math.max(surf - 0.17, ground);
    const n = waveNormal(x, z, t);
    const tilt = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(n[0], n[1], n[2]));
    const q = tilt.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
    if (this.capsized) q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI));
    this.body.setNextKinematicTranslation({ x, y, z });
    this.body.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
  }

  private stepDynamic(dt: number, t: number, input: Input | null) {
    const s = this.spec;
    const b = this.body;
    b.resetForces(true);
    b.resetTorques(true);
    const pos = b.translation();
    const rot = b.rotation();
    const q = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w);
    const lin = b.linvel();
    const ang = b.angvel();
    const com = new THREE.Vector3(pos.x, pos.y, pos.z);
    let submerged = 0;
    const tmp = new THREE.Vector3();
    for (const lp of s.buoyancyPoints) {
      tmp.set(lp[0], lp[1], lp[2]).applyQuaternion(q).add(com);
      const depth = waveHeight(tmp.x, tmp.z, t) - tmp.y;
      if (depth <= 0) continue;
      submerged++;
      // point velocity = v + w x r
      const r = tmp.clone().sub(com);
      const vy = lin.y + (ang.z * r.x - ang.x * r.z);
      const f = s.buoyancyK * Math.min(depth, 0.7) - vy * s.pointDamping;
      b.addForceAtPoint({ x: 0, y: f, z: 0 }, { x: tmp.x, y: tmp.y, z: tmp.z }, true);
    }
    const wet = submerged / s.buoyancyPoints.length;
    // water drag on horizontal velocity
    const hv = Math.hypot(lin.x, lin.z);
    if (wet > 0) {
      const k = (s.dragLin + s.dragQuad * hv) * wet;
      b.addForce({ x: -lin.x * k, y: 0, z: -lin.z * k }, true);
      b.addTorque({ x: 0, y: -ang.y * s.angDrag * wet, z: 0 }, true);
    }
    this.speed = hv;
    if (wet > 0 && s.lateralDrag) {
      const f = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
      f.y = 0;
      f.normalize();
      const along = lin.x * f.x + lin.z * f.z;
      const lx = lin.x - f.x * along, lz = lin.z - f.z * along;
      b.addForce({ x: -lx * s.lateralDrag * wet, y: 0, z: -lz * s.lateralDrag * wet }, true);
    }
    // rowing: every oar in the water (the helmsman's strokes and the crew's), each pulling hardest mid-stroke
    let port = 0, stbd = 0;
    if (this.lashed !== null) port = stbd = this.lashed * (this.spec.deck ? HELM_PULL : 1) * 0.5;
    for (const k of this.strokes) {
      const f = k.dir * k.w * Math.sin(Math.PI * Math.min(1, k.t / STROKE_T));
      if (k.side < 0) port += f;
      else stbd += f;
      k.t += dt;
    }
    this.strokes = this.strokes.filter((k) => k.t < STROKE_T);
    const benches = BENCHES[s.kind] ?? 1;
    const P = sidePower(port, benches), S = sidePower(stbd, benches);
    this.rowers = { port, stbd };
    this.power = { port: P, stbd: S };
    // both sides pulling drive her ahead; one side more than the other swings the bow away from it. (A good rhythm,
    // alternating sides, averages about the old steady pull; a stroke alone is a surge and a swing of the bow.)
    const throttle = (P + S) * 1.4, turn = (S - P) * 1.15;
    this.throttle = throttle;
    this.turn = turn;
    // in the water: paddle; aground: push off with the paddle (weaker) so you can't get stranded
    const grip = wet > 0.2 ? 1 : 0.7;
    if (throttle !== 0 || turn !== 0) {
      const boost = input && (input.isDown("ShiftLeft") || input.pad.lb) ? s.boostMul : 1;
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
      fwd.y = 0;
      fwd.normalize();
      const thrust = (throttle > 0 ? s.thrust * this.sailMul : s.reverse) * throttle * boost * grip;
      b.addForce({ x: fwd.x * thrust, y: 0, z: fwd.z * thrust }, true);
      b.addTorque({ x: 0, y: turn * s.turnTorque * boost * grip, z: 0 }, true);
    }
    // keep upright-ish (self-righting, basket boats are stable when loaded)
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const k = s.uprightK ?? 260;
    const corr = new THREE.Vector3().crossVectors(up, new THREE.Vector3(0, 1, 0)).multiplyScalar(k);
    b.addTorque({ x: corr.x - ang.x * (k / 8.7), y: 0, z: corr.z - ang.z * (k / 8.7) }, true);
  }

  /** An oar goes in: `w` rowers' worth on `side` (the helmsman's own, or a crewmate's relayed to her). */
  addStroke(cmd: StrokeCmd, w: number) {
    this.strokes.push({ side: cmd.side < 0 ? -1 : 1, dir: cmd.dir < 0 ? -1 : 1, w, t: 0 });
  }

  /** Catching a crab: a fumbled oar snags the water, checking her way and knocking the bow round. */
  catchCrab(side: number) {
    if (this.mode !== "local") return;
    const v = this.body.linvel(), w = this.body.angvel();
    this.body.setLinvel({ x: v.x * 0.82, y: v.y, z: v.z * 0.82 }, true);
    this.body.setAngvel({ x: w.x, y: w.y + Math.sign(side) * -0.12, z: w.z }, true);
  }

  /** A crewmate's stroke (relayed from them): only from someone aboard, and no faster than an oar can go. */
  crewStroke(pid: string, side: number, dir: number) {
    if (!this.passengers.includes(pid)) return;
    const now = performance.now();
    if (now - (this.crewLast.get(pid) ?? 0) < STROKE_T * 800) return;
    this.crewLast.set(pid, now);
    this.addStroke({ side: side < 0 ? -1 : 1, dir: dir < 0 ? -1 : 1 }, 1);
  }

  /** Crewmates who've stroked in the last few seconds. */
  crewRowing(): number {
    const now = performance.now();
    let n = 0;
    for (const [pid, at] of this.crewLast) {
      if (!this.passengers.includes(pid) || now - at > 4000) this.crewLast.delete(pid);
      else n++;
    }
    return n;
  }

  /** Render-time update (interpolation + visuals). */
  update(alpha: number, renderNow: number) {
    if (this.mode === "remote") {
      const s = this.snaps.sample(renderNow - 120);
      if (s) {
        // (others estimate its speed from how far it moved since the last frame)
        const dt = (renderNow - this.lastRemoteAt) / 1000;
        if (dt > 0 && dt < 0.5) this.remoteVel.set((s.p[0] - this.group.position.x) / dt, 0, (s.p[2] - this.group.position.z) / dt).lerp(this.remoteVel, 0.8);
        this.lastRemoteAt = renderNow;
        this.body.setNextKinematicTranslation({ x: s.p[0], y: s.p[1], z: s.p[2] });
        this.body.setNextKinematicRotation({ x: s.q[0], y: s.q[1], z: s.q[2], w: s.q[3] });
        this.group.position.set(s.p[0], s.p[1], s.p[2]);
        this.group.quaternion.set(s.q[0], s.q[1], s.q[2], s.q[3]);
        return;
      }
    }
    this.group.position.lerpVectors(this.prevP, this.curP, alpha);
    this.group.quaternion.slerpQuaternions(this.prevQ, this.curQ, alpha);
  }

  /** World-space feet position for the rower (render-interpolated). */
  seatWorld(out = new THREE.Vector3()) {
    return out.set(...this.spec.seat).applyQuaternion(this.group.quaternion).add(this.group.position);
  }

  /** World-space feet position for passenger `pid` (their index in the passenger list picks the seat). */
  passengerSeatWorld(pid: string, out = new THREE.Vector3()) {
    const seats = this.spec.passengerSeats;
    const i = Math.max(0, this.passengers.indexOf(pid)) % Math.max(1, seats.length);
    return out.set(...(seats[i] ?? this.spec.seat)).applyQuaternion(this.group.quaternion).add(this.group.position);
  }

  /** Deck height at local z (null off the ends, or no walkable deck). */
  deckY(z: number): number | null {
    for (const [a, b, y] of this.spec.deck?.zs ?? []) if (z >= a && z <= b) return y;
    return null;
  }

  /** Keep a local deck position on her deck (inside the rails). */
  clampDeck(x: number, z: number): [number, number] {
    const d = this.spec.deck;
    if (!d) return [x, z];
    const z0 = d.zs[0][0] + 0.3, z1 = d.zs[d.zs.length - 1][1] - 0.3;
    const cz = THREE.MathUtils.clamp(z, z0, z1);
    const u = Math.abs(cz - (z0 + z1) / 2) / ((z1 - z0) / 2);
    const hw = d.hx * (u < 0.6 ? 1 : 1 - ((u - 0.6) / 0.4) * 0.6);
    return [THREE.MathUtils.clamp(x, -hw, hw), cz];
  }

  get passengerRoom() {
    return this.spec.passengerSeats.length - this.passengers.length;
  }

  /** Velocity (the driver's physics; others estimate from motion). */
  velocity(out = new THREE.Vector3()) {
    if (this.mode === "local") {
      const v = this.body.linvel();
      return out.set(v.x, v.y, v.z);
    }
    return out.copy(this.remoteVel);
  }
  private remoteVel = new THREE.Vector3();
  private lastRemoteAt = 0;

  get yaw() {
    return new THREE.Euler().setFromQuaternion(this.group.quaternion, "YXZ").y;
  }

  netState(): { p: Vec3; q: Quat } {
    const t = this.body.translation(), r = this.body.rotation();
    const f = (n: number) => Math.round(n * 1000) / 1000;
    return { p: [f(t.x), f(t.y), f(t.z)], q: [f(r.x), f(r.y), f(r.z), f(r.w)] };
  }

  dispose() {
    this.physics.world.removeRigidBody(this.body);
    this.group.removeFromParent();
  }
}
