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
    // paddling
    let throttle = 0, turn = 0;
    if (input) {
      const ax = input.moveAxis();
      throttle = ax.y;
      turn = -ax.x;
    } else if (this.lashed !== null) throttle = this.lashed;
    this.throttle = throttle;
    this.turn = turn;
    // in the water: paddle; aground: push off with the paddle (weaker) so you can't get stranded
    const grip = wet > 0.2 ? 1 : 0.7;
    if (throttle !== 0 || turn !== 0) {
      const boost = input && (input.isDown("ShiftLeft") || input.pad.lb) ? s.boostMul : 1;
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
      fwd.y = 0;
      fwd.normalize();
      // paddled boats: everyone aboard rows, so a second (and third) paddler adds real speed
      const crew = this.paddled ? 1 + Math.min(2, this.passengers.length) * 0.4 : 1;
      const thrust = (throttle > 0 ? s.thrust * this.sailMul : s.reverse) * throttle * boost * grip * crew;
      b.addForce({ x: fwd.x * thrust, y: 0, z: fwd.z * thrust }, true);
      b.addTorque({ x: 0, y: turn * s.turnTorque * boost * grip, z: 0 }, true);
    }
    // keep upright-ish (self-righting, basket boats are stable when loaded)
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const k = s.uprightK ?? 260;
    const corr = new THREE.Vector3().crossVectors(up, new THREE.Vector3(0, 1, 0)).multiplyScalar(k);
    b.addTorque({ x: corr.x - ang.x * (k / 8.7), y: 0, z: corr.z - ang.z * (k / 8.7) }, true);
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
