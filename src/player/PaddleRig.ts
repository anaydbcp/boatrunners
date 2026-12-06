// A single-bladed paddle held at the chest of a seated character, stroked procedurally. My own: each stroke (A left,
// D right) is drawn exactly as it happens. Others': forward paddling alternates sides, steering paddles on the side
// that turns the bow. The side eases across
// the body, so switching quickly between A and D swings the paddle over smoothly instead of snapping.
import * as THREE from "three";

/** Character-local hand position (the root's origin is at the seat, character faces -z). */
const HANDS = new THREE.Vector3(0, 0.78, -0.32);
const STROKE = 1.15; // seconds per stroke

export class PaddleRig {
  readonly obj = new THREE.Group();
  private side = 1; // -1 left … +1 right (smoothed)
  private sideTarget = 1;
  private phase = 0;
  private active = 0; // 0 resting across the lap … 1 stroking (smoothed)

  constructor() {
    const wood = new THREE.MeshStandardMaterial({ color: 0x8a5a32, roughness: 0.85 });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 1.7, 7), wood);
    shaft.position.y = -0.25; // from +0.6 (grip) to -1.1
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.04, 0.04), wood);
    grip.position.y = 0.6;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.5, 0.025), wood);
    blade.position.y = -0.92;
    this.obj.add(shaft, grip, blade);
    this.obj.position.copy(HANDS);
    this.obj.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : 0));
    this.obj.name = "paddle";
  }

  /**
   * @param throttle forward (+) / back (-) input, @param turn +1 turning left (A) … -1 right (D)
   */
  update(dt: number, throttle: number, turn: number, stroke?: { side: number; dir: number; phase: number | null }) {
    const working = stroke ? stroke.phase !== null : Math.abs(throttle) > 0.1 || Math.abs(turn) > 0.1;
    this.active += ((working ? 1 : 0) - this.active) * (1 - Math.exp(-dt * 5));
    if (stroke) {
      // my own oars: the blade follows each stroke exactly, on the side I pulled
      if (stroke.phase !== null) this.phase = stroke.phase;
      this.sideTarget = stroke.side < 0 ? -1 : 1;
    } else if (working) {
      const before = this.phase;
      this.phase = (this.phase + dt / STROKE) % 1;
      const wrapped = this.phase < before;
      // turning: stay on the side that swings the bow round; straight ahead: switch sides every stroke
      if (Math.abs(turn) > 0.1) this.sideTarget = turn > 0 ? 1 : -1;
      else if (wrapped) this.sideTarget = -this.sideTarget;
    }
    this.side += (this.sideTarget - this.side) * (1 - Math.exp(-dt * 7));
    const back = (stroke ? stroke.dir < 0 : throttle < -0.1 && Math.abs(turn) < 0.1) ? -1 : 1; // backing water: sweep the other way
    // stroke: 0–0.6 blade in the water sweeping aft, 0.6–1 lifted and carried forward again
    const p = this.phase;
    const pull = p < 0.6 ? p / 0.6 : 1 - (p - 0.6) / 0.4;
    const ease = pull * pull * (3 - 2 * pull);
    const sweep = (0.55 - ease * 1.1) * back; // + blade forward, - blade aft
    const inWater = p < 0.6 ? 1 : 0.4 + 0.6 * Math.abs(Math.cos(((p - 0.6) / 0.4) * Math.PI));
    const roll = this.side * (0.35 + 0.35 * inWater);
    // resting: laid across the lap, blade to the side
    const a = this.active;
    this.obj.rotation.set(sweep * a, 0, roll * a + (1 - a) * this.side * (Math.PI / 2 - 0.15), "XYZ");
    this.obj.position.set(HANDS.x + this.side * 0.08 * a, HANDS.y - 0.08 * a * inWater - (1 - a) * 0.3, HANDS.z);
  }
}
