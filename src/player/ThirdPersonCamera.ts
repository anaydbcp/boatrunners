import * as THREE from "three";
import type { Input } from "../engine/input";
import type { HeightSource } from "../world/HeightSource";

export type CameraMode = "first" | "third";

/**
 * Player camera. Third person: orbit camera following a target; mouse (pointer lock) / right stick to orbit, wheel
 * to zoom. First person: eyes at head height looking along the same yaw/pitch, with a gentle head-bob.
 */
export class ThirdPersonCamera {
  mode: CameraMode = "third";
  private bob = 0;
  yaw = Math.PI; // camera heading: 0 = looking north (-z)
  pitch = -0.28;
  distance = 6;
  minDist = 2.5;
  maxDist = 16;
  private target = new THREE.Vector3();
  private smoothedTarget = new THREE.Vector3();
  private first = true;
  private curDist = 6;
  sensitivity = 0.0024;
  invertY = false;
  /**
   * Distance along `dir` from `from` at which the view is blocked by world geometry (houses, dock, trees, boats),
   * or null if clear. Supplied by the game so the camera stays decoupled from physics.
   */
  occlusion: ((from: THREE.Vector3, dir: THREE.Vector3, maxDist: number) => number | null) | null = null;
  /** 0..1 shake (a blow landing, a boss's slam); it dies away by itself. Add with `kick`. */
  private trauma = 0;
  kick(amount: number) {
    this.trauma = Math.min(1, this.trauma + amount);
  }
  /** A brief jitter of the view's aim, by the square of the trauma (small knocks barely register, big ones jolt). */
  private applyShake(dt: number) {
    if (this.trauma <= 0) return;
    const s = this.trauma * this.trauma * 0.045;
    this.camera.rotateX((Math.random() - 0.5) * s);
    this.camera.rotateY((Math.random() - 0.5) * s);
    this.camera.rotateZ((Math.random() - 0.5) * s * 0.6);
    this.trauma = Math.max(0, this.trauma - dt * 2.8);
  }
  /** The sea surface (third person keeps the camera above it, e.g. while swimming). */
  waterAt: ((x: number, z: number) => number) | null = null;

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private world: HeightSource,
  ) {}

  /**
   * @param height camera target height above `focus` in third person
   * @param eye eye height above `focus` in first person
   * @param speed ground speed (m/s), drives the first-person head-bob
   */
  update(dt: number, input: Input, focus: THREE.Vector3, height = 1.55, eye = 1.62, speed = 0) {
    const fp = this.mode === "first";
    if (!input.suspended) {
      // mouse look is applied 1:1 the frame it arrives (no easing: any smoothing reads as lag)
      const lx = input.mouseDX * this.sensitivity;
      const ly = input.mouseDY * this.sensitivity * (this.invertY ? -1 : 1);
      this.yaw -= lx + input.pad.rx * dt * 2.6;
      this.pitch -= ly + input.pad.ry * dt * 2.0 * (this.invertY ? -1 : 1);
      // first person: in TP, pitch < 0 looks down at the player; in FP the same sign looks down from the eyes
      this.pitch = THREE.MathUtils.clamp(this.pitch, fp ? -1.45 : -1.25, fp ? 1.45 : 0.6);
      if (!fp) this.distance = THREE.MathUtils.clamp(this.distance + input.wheel * 0.8, this.minDist, this.maxDist);
    }
    if (fp) {
      // eyes: follow the body closely (a little vertical smoothing for steps), bob while walking
      this.target.set(focus.x, focus.y + eye, focus.z);
      if (this.first) {
        this.smoothedTarget.copy(this.target);
        this.first = false;
      }
      this.smoothedTarget.x = this.target.x;
      this.smoothedTarget.z = this.target.z;
      this.smoothedTarget.y += (this.target.y - this.smoothedTarget.y) * (1 - Math.exp(-dt * 20));
      // a gentle head-bob (a strong one, with side-to-side sway, is a big cause of motion sickness)
      this.bob += dt * Math.min(speed, 8) * 1.9;
      const amp = Math.min(speed, 8) * 0.003;
      const cp = Math.cos(this.pitch);
      const look = new THREE.Vector3(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
      const pos = this.smoothedTarget.clone();
      pos.y += Math.sin(this.bob * 2) * amp;
      pos.addScaledVector(new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw)), Math.sin(this.bob) * amp * 0.25);
      this.camera.position.copy(pos);
      this.camera.lookAt(pos.clone().add(look));
      this.applyShake(dt);
      this.curDist = 0;
      return;
    }
    this.target.set(focus.x, focus.y + height, focus.z);
    if (this.first) {
      this.smoothedTarget.copy(this.target);
      this.first = false;
    }
    this.smoothedTarget.lerp(this.target, 1 - Math.exp(-dt * 14));
    const cp = Math.cos(this.pitch);
    const dir = new THREE.Vector3(Math.sin(this.yaw) * cp, -Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    // dir points from target back to camera (camera looks along -dir)
    let dist = this.distance;
    // pull in if terrain blocks the view
    for (let s = 0.5; s <= dist; s += 0.5) {
      const p = this.smoothedTarget.clone().addScaledVector(dir, s);
      if (p.y < this.world.heightAt(p.x, p.z) + 0.35) {
        dist = Math.max(0.8, s - 0.5);
        break;
      }
    }
    // pull in in front of walls/roofs/trees; snap in fast so we never see through, ease back out slowly
    const hit = this.occlusion?.(this.smoothedTarget, dir, dist);
    if (hit != null) dist = Math.max(0.6, Math.min(dist, hit - 0.25));
    if (this.first || dist < this.curDist) this.curDist = THREE.MathUtils.lerp(this.curDist, dist, 1 - Math.exp(-dt * 30));
    else this.curDist = THREE.MathUtils.lerp(this.curDist, dist, 1 - Math.exp(-dt * 4));
    if (this.curDist > dist) this.curDist = Math.min(this.curDist, dist + 0.05);
    const pos = this.smoothedTarget.clone().addScaledVector(dir, this.curDist);
    const gh = Math.max(this.world.heightAt(pos.x, pos.z), this.waterAt?.(pos.x, pos.z) ?? -Infinity) + 0.35;
    if (pos.y < gh) pos.y = gh;
    this.camera.position.copy(pos);
    this.camera.lookAt(this.smoothedTarget);
    this.applyShake(dt);
  }

  /** Heading the player should treat as "forward" (yaw of the view direction). */
  get heading() {
    return this.yaw + Math.PI;
  }
}
