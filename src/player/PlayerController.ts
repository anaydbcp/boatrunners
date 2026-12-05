import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Input } from "../engine/input";
import type { AnimState } from "../../shared/protocol";
import { waveHeight } from "../world/waves";
import type { HeightSource } from "../world/HeightSource";

export type MoveMode = "walk" | "swim" | "boat";

const HALF = 0.5; // capsule half height (cylinder part)
const RADIUS = 0.35;
const CENTER = HALF + RADIUS; // feet -> capsule centre
const WALK = 4.2, SPRINT = 7.4, SWIM = 2.4, SWIM_FAST = 3.6;
const GRAVITY = -22;
const JUMP_V = 7.2;
/** sprinting (on land or in the water) burns stamina: ~6 s from full; it comes back after a short breather */
const STAMINA_DRAIN = 1 / 6, STAMINA_REGEN = 1 / 4, STAMINA_DELAY = 0.7;
/**
 * C: a dodge, a quick low slide the way you're moving (or straight back if you're standing still). It surges and
 * eases out smoothly, and for most of it nothing can hit you.
 */
const SLIDE_T = 0.5, SLIDE_V = 12, SLIDE_COST = 0.12, SLIDE_CD = 0.25, DODGE_SAFE = 0.38;

/** Third-person kinematic character: walk / sprint / jump / swim (at the surface); boat mode handled by Boat. */
export class PlayerController {
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  private kcc: RAPIER.KinematicCharacterController;
  mode: MoveMode = "walk";
  /** feet position */
  readonly pos = new THREE.Vector3();
  private prevPos = new THREE.Vector3();
  readonly renderPos = new THREE.Vector3();
  yaw = 0; // facing
  vy = 0;
  grounded = false;
  speed = 0;
  /** seconds since last on the ground (to ignore tiny hops over steps and slope changes) */
  private airTime = 0;
  private jumped = false;
  anim: AnimState = "idle";
  /** flung through the air (horizontal m/s), tumbling with no control until you land or hit the water */
  fling: { x: number; z: number } | null = null;
  private flingT = 0;
  /** seconds left lying winded after a hard landing */
  dazed = 0;
  /** the height you were flung from / fell from, and how far you dropped (for cliff dives) */
  airTop = -Infinity;
  /** called once when a fall or fling ends in the water: drop height (m), flips turned, still mid-flip (a flop) */
  onSplash: ((drop: number, flung: boolean, flips: number, flop: boolean) => void) | null = null;
  /** Surface of still inland water at (x, z) (castle moats), or null where there is none. */
  stillWater: ((x: number, z: number) => number | null) | null = null;
  /** somersaults turned in this fall (Space in mid-air), and time left in the current one */
  flips = 0;
  private flipT = 0;
  /** 0 … 1: sprint fuel. Run dry and you're winded until it's back to WINDED_OK. */
  stamina = 1;
  winded = false;
  private restT = 0;
  /** sliding (C while running): seconds left, and the direction you're sliding in */
  slideT = 0;
  /** In the safe part of a dodge: blows and bites miss. */
  get dodging() {
    return this.slideT > SLIDE_T - DODGE_SAFE;
  }
  private slideDir = { x: 0, z: 0 };
  private slideCd = 0;
  /** 0 … 1: too tired to keep your head up (drowning, see Game.updateDrowning): you sink and bob under */
  sinking = 0;
  private sinkPhase = 0;
  /** 0 … 1: how far the body is down (sliding), for the camera's eye height */
  crouch = 0;

  constructor(
    private physics: Physics,
    private world: HeightSource,
  ) {
    const w = physics.world;
    this.body = w.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 10, 0));
    this.collider = w.createCollider(R.ColliderDesc.capsule(HALF, RADIUS).setFriction(0), this.body);
    this.kcc = w.createCharacterController(0.03);
    this.kcc.setUp({ x: 0, y: 1, z: 0 });
    this.kcc.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.kcc.setMinSlopeSlideAngle((40 * Math.PI) / 180);
    this.kcc.enableAutostep(0.45, 0.25, false);
    this.kcc.enableSnapToGround(0.4);
    this.kcc.setApplyImpulsesToDynamicBodies(true);
  }

  /** Throw the player: velocity (m/s). */
  launch(vx: number, vy: number, vz: number) {
    if (this.mode === "boat") return;
    this.mode = "walk";
    this.vy = vy;
    this.fling = { x: vx, z: vz };
    this.flingT = 0;
    this.grounded = false;
    this.jumped = true;
    this.airTop = this.pos.y;
  }

  teleport(x: number, y: number, z: number) {
    this.pos.set(x, y, z);
    this.prevPos.copy(this.pos);
    this.renderPos.copy(this.pos);
    this.body.setTranslation({ x, y: y + CENTER, z }, true);
    this.body.setNextKinematicTranslation({ x, y: y + CENTER, z });
    this.vy = 0;
  }

  setCollisionEnabled(on: boolean) {
    this.collider.setEnabled(on);
  }

  /** Fixed-step update. camYaw = camera heading (radians, 0 = looking -z/north). */
  step(dt: number, input: Input, camYaw: number, t: number) {
    if (this.mode === "boat") {
      // sitting in a boat is a rest: get your breath back
      if ((this.restT += dt) > STAMINA_DELAY) this.stamina = Math.min(1, this.stamina + STAMINA_REGEN * dt);
      if (this.winded && this.stamina >= 0.35) this.winded = false;
      return;
    }
    this.prevPos.copy(this.pos);
    const ax = input.moveAxis();
    const wantSprint = input.isDown("ShiftLeft") || input.isDown("ShiftRight") || input.pad.lb;
    if (this.winded && this.stamina >= 0.35) this.winded = false;
    const sprint = wantSprint && !this.winded && this.stamina > 0;
    // camera-relative wish direction (forward = -z rotated by camYaw)
    const sin = Math.sin(camYaw), cos = Math.cos(camYaw);
    const wx = ax.x * cos - ax.y * sin;
    const wz = -ax.x * sin - ax.y * cos;
    const wlen = Math.hypot(wx, wz);

    // the sea, or still water inland (a castle moat) where there is some
    const surface = Math.max(waveHeight(this.pos.x, this.pos.z, t), this.stillWater?.(this.pos.x, this.pos.z) ?? -Infinity);
    const ground = this.world.heightAt(this.pos.x, this.pos.z);
    const waterDepth = surface - ground;

    // mode switching
    const wasAir = this.mode === "walk" && !this.grounded;
    if (this.mode === "walk" && waterDepth > 1.35 && this.pos.y < surface - 1.05) {
      this.mode = "swim";
      // into the water from on high (a dive, a shove off the dock, a cannon)
      if (wasAir && this.airTop > -Infinity) this.onSplash?.(this.airTop - surface, !!this.fling, this.flips, this.flipT > 0.15);
      this.fling = null;
      this.flips = 0;
      this.flipT = 0;
      this.airTop = -Infinity;
    } else if (this.mode === "swim" && (waterDepth < 1.2 || (this.grounded && this.pos.y > surface - 1.0))) this.mode = "walk";
    if (this.dazed > 0) this.dazed -= dt;
    const stunned = !!this.fling || this.dazed > 0;

    let dx = 0, dy = 0, dz = 0;
    if (this.mode === "walk" && this.fling) {
      // flying: no control, a little air drag
      this.flingT += dt;
      dx = this.fling.x * dt;
      dz = this.fling.z * dt;
      const drag = Math.max(0, 1 - dt * 0.12);
      this.fling.x *= drag;
      this.fling.z *= drag;
      this.vy += GRAVITY * dt;
      dy = this.vy * dt;
    } else if (this.mode === "walk") {
      // a somersault off a cliff (Space in mid-air, once you're properly falling)
      if (this.flipT > 0) this.flipT -= dt;
      if (!this.grounded && !stunned && this.airTime > 0.3 && this.flipT <= 0 && (input.pressed("Space") || input.padPressed.a)) {
        this.flipT = 0.7;
        this.flips++;
      }
      // C: dodge (from a standstill too: then it's a hop back, away from where you're looking)
      this.slideCd -= dt;
      if (this.grounded && !stunned && this.slideT <= 0 && this.slideCd <= 0 && input.pressed("KeyC") && this.stamina >= SLIDE_COST) {
        this.slideT = SLIDE_T;
        this.slideCd = SLIDE_T + SLIDE_CD;
        this.slideDir = wlen > 0.05 ? { x: wx / wlen, z: wz / wlen } : { x: sin, z: cos };
        this.stamina -= SLIDE_COST;
        this.restT = 0;
      }
      if (this.slideT > 0) {
        this.slideT -= dt;
        // the dodge goes where you aimed it (a dodge you could steer would just follow the blow); its speed
        // surges in over the first moment and eases out smoothly into a walk, so it never jerks
        const f = Math.max(0, this.slideT / SLIDE_T); // 1 → 0
        const rise = Math.min(1, (1 - f) / 0.12);
        const ease = f * f * (3 - 2 * f);
        const spd = stunned ? 0 : (WALK + (SLIDE_V - WALK) * ease) * (0.55 + 0.45 * rise);
        dx = this.slideDir.x * spd * dt;
        dz = this.slideDir.z * spd * dt;
      } else {
        const spd = stunned ? 0 : sprint ? SPRINT : WALK;
        dx = wx * spd * dt;
        dz = wz * spd * dt;
      }
      if (this.grounded && !stunned) {
        this.vy = Math.max(this.vy, -2);
        // hold Space to keep hopping (each landing jumps again)
        if (input.isDown("Space") || input.pad.a) {
          this.vy = JUMP_V;
          this.jumped = true;
          this.slideT = 0;
        }
      }
      this.vy += GRAVITY * dt;
      dy = this.vy * dt;
    } else {
      this.slideT = 0;
      const spd = sprint ? SWIM_FAST : SWIM;
      dx = wx * spd * dt;
      dz = wz * spd * dt;
      // head just above water (or, worn out, slipping under it and fighting back up)
      this.sinkPhase += dt * 2.3;
      const floatY = surface - 1.3 - this.sinking * (0.2 + 0.16 * Math.sin(this.sinkPhase) + 0.08 * Math.sin(this.sinkPhase * 2.7));
      // swimming into a bank no higher than your chest above the water (a moat wall, a rocky ledge): haul out onto it
      if (wlen > 0.1) {
        const lx = this.pos.x + (wx / wlen) * 1.4, lz = this.pos.z + (wz / wlen) * 1.4;
        const lh = this.world.heightAt(lx, lz);
        if (lh > surface - 0.6 && lh < surface + 1.3) {
          // land on top of the bank, not halfway up its face: the highest ground within a few steps (chest height max)
          let bx = lx, bz = lz, bh = lh;
          for (let d = 1.7; d <= 3.8; d += 0.3) {
            const qx = this.pos.x + (wx / wlen) * d, qz = this.pos.z + (wz / wlen) * d;
            const qh = this.world.heightAt(qx, qz);
            if (qh >= surface + 1.3) break;
            if (qh > bh + 0.02) [bx, bz, bh] = [qx, qz, qh];
          }
          this.teleport(bx, bh + 0.05, bz);
          this.mode = "walk";
          return;
        }
      }
      if ((input.isDown("Space") || input.pad.a) && this.sinking < 0.5) this.vy = Math.min(3, (floatY + 0.35 - this.pos.y) * 4 + 1);
      else this.vy = THREE.MathUtils.clamp((floatY - this.pos.y) * 3, -2.5, 2.5);
      dy = this.vy * dt;
    }

    const desired = { x: dx, y: dy, z: dz };
    this.kcc.computeColliderMovement(this.collider, desired);
    const mv = this.kcc.computedMovement();
    this.grounded = this.kcc.computedGrounded();
    if (this.grounded && this.vy < 0) this.vy = 0;
    const cur = this.body.translation();
    const next = { x: cur.x + mv.x, y: cur.y + mv.y, z: cur.z + mv.z };
    // never sink below terrain if colliders aren't ready yet
    const gh = this.world.heightAt(next.x, next.z);
    if (next.y - CENTER < gh - 0.05) {
      next.y = gh + CENTER;
      this.grounded = true;
      this.vy = Math.max(0, this.vy);
    }
    this.body.setNextKinematicTranslation(next);
    this.pos.set(next.x, next.y - CENTER, next.z);
    // a fling ends where you land (winded for a moment)
    if (this.fling && this.flingT > 0.2 && this.grounded) {
      this.fling = null;
      this.dazed = 0.9;
      this.airTop = -Infinity;
    }
    // track how high a fall started (cliff dives score on it)
    if (this.mode === "walk") {
      if (this.grounded && !this.fling) {
        this.airTop = -Infinity;
        this.flips = 0;
        this.flipT = 0;
      }
      else if (this.airTop === -Infinity && this.vy <= 0) this.airTop = this.pos.y;
    }

    // facing
    if (wlen > 0.05 && !stunned) {
      const target = Math.atan2(-wx, -wz);
      let d = target - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * Math.min(1, dt * 12);
    }
    this.speed = (Math.hypot(mv.x, mv.z) / dt) || 0;
    // (a dodge survives a bump or a step down; it ends if you really leave the ground)
    if (this.mode !== "walk" || (!this.grounded && this.airTime > 0.2)) this.slideT = Math.min(this.slideT, 0);
    // duck down quickly into a dodge, rise back up gently (the first-person view follows this)
    const duck = this.slideT > 0 ? 1 : 0;
    this.crouch += (duck - this.crouch) * Math.min(1, dt * (duck > this.crouch ? 16 : 7));
    // stamina: sprinting while actually moving burns it; resting (a moment after) brings it back
    if (sprint && wlen > 0.05 && this.slideT <= 0) {
      this.stamina = Math.max(0, this.stamina - STAMINA_DRAIN * dt);
      this.restT = 0;
      if (this.stamina <= 0) this.winded = true;
    } else if ((this.restT += dt) > STAMINA_DELAY) this.stamina = Math.min(1, this.stamina + STAMINA_REGEN * dt);


    // animation state (brief air time from stepping off a kerb or a bump keeps the ground pose)
    this.airTime = this.grounded ? 0 : this.airTime + dt;
    if (this.grounded && this.vy <= 0) this.jumped = false;
    const airborne = this.mode === "walk" && !this.grounded && (this.jumped || this.airTime > 0.18);
    if (this.fling || this.dazed > 0.35 || this.flipT > 0) this.anim = "tumble";
    else if (this.slideT > 0) this.anim = "sit"; // (seated pose, skidding along the ground)
    else if (this.mode === "swim") this.anim = this.speed > 0.4 ? "swim" : "swim_idle";
    else if (airborne) this.anim = this.vy > 0 && this.jumped ? "jump" : "fall";
    else if (this.speed > 5.6) this.anim = "run";
    else if (this.speed > 0.4) this.anim = "walk";
    else this.anim = "idle";
  }

  interpolate(alpha: number) {
    this.renderPos.lerpVectors(this.prevPos, this.pos, alpha);
  }
}
