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
export const BREATH_MAX = 20; // seconds underwater

/** Third-person kinematic character: walk / sprint / jump / swim / dive; boat mode handled by Boat. */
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
  breath = BREATH_MAX;
  anim: AnimState = "idle";
  diving = false;
  onDrown?: () => void;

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
    if (this.mode === "boat") return;
    this.prevPos.copy(this.pos);
    const ax = input.moveAxis();
    const sprint = input.isDown("ShiftLeft") || input.isDown("ShiftRight") || input.pad.lb;
    // camera-relative wish direction (forward = -z rotated by camYaw)
    const sin = Math.sin(camYaw), cos = Math.cos(camYaw);
    const wx = ax.x * cos - ax.y * sin;
    const wz = -ax.x * sin - ax.y * cos;
    const wlen = Math.hypot(wx, wz);

    const surface = waveHeight(this.pos.x, this.pos.z, t);
    const ground = this.world.heightAt(this.pos.x, this.pos.z);
    const waterDepth = surface - ground;

    // mode switching
    if (this.mode === "walk" && waterDepth > 1.35 && this.pos.y < surface - 1.05) this.mode = "swim";
    else if (this.mode === "swim" && (waterDepth < 1.2 || (this.grounded && this.pos.y > surface - 1.0))) this.mode = "walk";

    let dx = 0, dy = 0, dz = 0;
    if (this.mode === "walk") {
      const spd = sprint ? SPRINT : WALK;
      dx = wx * spd * dt;
      dz = wz * spd * dt;
      if (this.grounded) {
        this.vy = Math.max(this.vy, -2);
        if (input.pressed("Space") || input.padPressed.a) this.vy = JUMP_V;
      }
      this.vy += GRAVITY * dt;
      dy = this.vy * dt;
      this.diving = false;
    } else {
      const spd = sprint ? SWIM_FAST : SWIM;
      dx = wx * spd * dt;
      dz = wz * spd * dt;
      this.diving = input.isDown("KeyC") || input.isDown("ControlLeft") || input.pad.b;
      const floatY = surface - 1.3; // head just above water
      if (this.diving) this.vy = -2.2;
      else if (input.isDown("Space") || input.pad.a) this.vy = Math.min(3, (floatY + 0.35 - this.pos.y) * 4 + 1);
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

    // facing
    if (wlen > 0.05) {
      const target = Math.atan2(-wx, -wz);
      let d = target - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * Math.min(1, dt * 12);
    }
    this.speed = (Math.hypot(mv.x, mv.z) / dt) || 0;

    // breath / drowning
    const headY = this.pos.y + 1.65;
    if (headY < surface - 0.05) {
      this.breath -= dt;
      if (this.breath <= 0) {
        this.breath = BREATH_MAX;
        this.onDrown?.();
      }
    } else this.breath = Math.min(BREATH_MAX, this.breath + dt * 5);

    // animation state
    if (this.mode === "swim") this.anim = this.speed > 0.4 ? "swim" : "swim_idle";
    else if (!this.grounded) this.anim = this.vy > 0 ? "jump" : "fall";
    else if (this.speed > 5) this.anim = "run";
    else if (this.speed > 0.4) this.anim = "walk";
    else this.anim = "idle";
    if (!this.grounded && this.mode === "walk" && this.vy < 0 && this.vy > -4) this.anim = "idle";
  }

  interpolate(alpha: number) {
    this.renderPos.lerpVectors(this.prevPos, this.pos, alpha);
  }
}
