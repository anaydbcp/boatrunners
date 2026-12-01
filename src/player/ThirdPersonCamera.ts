import * as THREE from "three";
import type { Input } from "../engine/input";
import type { HeightSource } from "../world/HeightSource";

/** Orbit camera following a target; mouse (pointer lock) / right stick to orbit, wheel to zoom. */
export class ThirdPersonCamera {
  yaw = Math.PI; // camera heading: 0 = looking north (-z)
  pitch = -0.28;
  distance = 6;
  minDist = 2.5;
  maxDist = 16;
  private target = new THREE.Vector3();
  private smoothedTarget = new THREE.Vector3();
  private first = true;
  sensitivity = 0.0024;

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private world: HeightSource,
  ) {}

  update(dt: number, input: Input, focus: THREE.Vector3, height = 1.55) {
    if (!input.suspended) {
      this.yaw -= input.mouseDX * this.sensitivity + input.pad.rx * dt * 2.6;
      this.pitch -= input.mouseDY * this.sensitivity + input.pad.ry * dt * 2.0;
      this.pitch = THREE.MathUtils.clamp(this.pitch, -1.25, 0.6);
      this.distance = THREE.MathUtils.clamp(this.distance + input.wheel * 0.8, this.minDist, this.maxDist);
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
    const pos = this.smoothedTarget.clone().addScaledVector(dir, dist);
    const gh = this.world.heightAt(pos.x, pos.z) + 0.35;
    if (pos.y < gh) pos.y = gh;
    this.camera.position.copy(pos);
    this.camera.lookAt(this.smoothedTarget);
  }

  /** Heading the player should treat as "forward" (yaw of the view direction). */
  get heading() {
    return this.yaw + Math.PI;
  }
}
