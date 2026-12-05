// First-person hands: your forearms and whatever you're holding, drawn in their own pass over the world (so they
// never clip into walls). The map and compass are physical: raise them (left click) and you read the parchment in your hands,
// with the compass beside it, its red needle swinging to north.
import * as THREE from "three";
import type { Assets } from "../assets/Assets";
import type { ItemId } from "../../shared/items";
import { itemModel } from "./ItemModels";
import type { ArmParts } from "../player/FirstPersonArms";

type Pose = { pos: THREE.Vector3; rot: THREE.Euler };
const P = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): Pose => ({ pos: new THREE.Vector3(x, y, z), rot: new THREE.Euler(rx, ry, rz) });

/** Right hand poses: lowered (carrying) and raised (in use). */
const HOLD: Partial<Record<ItemId, { down: Pose; up?: Pose }>> = {
  // (item +y leans forward and in toward the centre, so the blade / head stays in view)
  sword: { down: P(0.25, -0.2, -0.44, -0.8, 0, 0.42) },
  axe: { down: P(0.26, -0.2, -0.42, -0.88, 0, 0.47) },
  pickaxe: { down: P(0.31, -0.29, -0.5, -0.72, 0, 0.16) }, // low and out to the side, head edge-on: it doesn't fill the view
  hammer: { down: P(0.25, -0.19, -0.42, -0.85, 0, 0.42) },
  sickle: { down: P(0.23, -0.19, -0.42, -0.5, 0.4, -0.2) },
  spear: { down: P(0.26, -0.22, -0.4, -1.2, 0, -0.05) },
  fishing_rod: { down: P(0.22, -0.2, -0.36, -1.0, 0, -0.12) },
  bamboo_rod: { down: P(0.22, -0.2, -0.36, -1.0, 0, -0.12) },
  lantern: { down: P(0.2, -0.17, -0.45, 0, 0, 0) },
  binoculars: { down: P(0.2, -0.19, -0.42, -0.2, 0, 0), up: P(0, -0.02, -0.16, 0, 0, 0) },
  map: { down: P(0.26, -0.22, -0.42, -1.2, 0.5, 0.3), up: P(0.2, -0.21, -0.46, -0.25, 0, 0) },
  compass: { down: P(0.2, -0.19, -0.42, 0.25, 0, 0), up: P(0.02, -0.128, -0.322, 0.95, 0, 0) },
  basket_boat: { down: P(0.24, -0.22, -0.5, 0.3, 0.4, 0) },
};
/**
 * Turn about the handle so the business end faces away from you, the way you'd hold it: the kit's blades and heads
 * stick out along their model's x (edge-on to the view, i.e. held sideways).
 */
const TWIST: Partial<Record<ItemId, number>> = { sword: Math.PI / 2, axe: -Math.PI / 2, pickaxe: Math.PI / 2 };
/**
 * Keyframed first-person moves: [t, x, y, z, rx, ry, rz] offsets added to the hand's pose (camera space, metres /
 * radians). Each segment eases in and out, so the short segments (the strikes) read as fast, heavy blows.
 */
type Key = [number, number, number, number, number, number, number];
const MOVES: Record<string, { keys: Key[]; impact?: number }> = {
  // axe / pickaxe / hammer: haul it back over the shoulder, then drive it down and through
  chop: {
    keys: [
      [0, 0, 0, 0, 0, 0, 0],
      [0.34, 0.03, 0.03, 0.04, 0.28, 0, -0.2],
      [0.42, 0.035, 0.035, 0.045, 0.32, 0, -0.24],
      [0.56, -0.07, -0.05, -0.08, -0.6, 0, 0.12],
      [0.68, -0.065, -0.045, -0.075, -0.55, 0, 0.1],
      [1, 0, 0, 0, 0, 0, 0],
    ],
    impact: 0.56,
  },
  // sword: a diagonal slash from high right to low left (mirrored every other swing)
  slash: {
    keys: [
      [0, 0, 0, 0, 0, 0, 0],
      [0.28, 0.05, 0.05, 0.03, 0.3, -0.25, -0.65],
      [0.36, 0.055, 0.055, 0.03, 0.32, -0.27, -0.7],
      [0.55, -0.13, -0.05, -0.07, -0.45, 0.3, 0.55],
      [0.66, -0.12, -0.045, -0.065, -0.42, 0.28, 0.52],
      [1, 0, 0, 0, 0, 0, 0],
    ],
    impact: 0.5,
  },
  // spear: draw back, then lunge
  thrust: {
    keys: [
      [0, 0, 0, 0, 0, 0, 0],
      [0.32, 0.02, 0.02, 0.16, 0.12, 0, 0],
      [0.47, -0.02, 0.03, -0.34, -0.08, 0, 0],
      [0.6, -0.02, 0.03, -0.32, -0.08, 0, 0],
      [1, 0, 0, 0, 0, 0, 0],
    ],
    impact: 0.47,
  },
  // sickle: a low sweep through the rice
  sweep: {
    keys: [
      [0, 0, 0, 0, 0, 0, 0],
      [0.3, 0.14, -0.02, 0.04, -0.2, 1.0, 0.35],
      [0.58, -0.28, -0.08, -0.08, -0.35, -1.0, -0.4],
      [1, 0, 0, 0, 0, 0, 0],
    ],
  },
  // rod: flick it back, then cast forward
  cast: {
    keys: [
      [0, 0, 0, 0, 0, 0, 0],
      [0.35, 0, 0.1, 0.1, 0.75, 0, 0],
      [0.55, 0, 0.02, -0.12, -0.55, 0, 0],
      [1, 0, 0, 0, 0, 0, 0],
    ],
  },
  // bare hand: reach down, grab, pull it back
  grab: {
    keys: [
      [0, 0, 0, 0, 0, 0, 0],
      [0.38, -0.12, -0.14, -0.16, -0.7, 0.3, 0.2],
      [0.55, -0.12, -0.16, -0.16, -0.8, 0.3, 0.2],
      [0.75, 0.02, -0.04, 0.04, 0.15, 0, 0],
      [1, 0, 0, 0, 0, 0, 0],
    ],
  },
};
/**
 * Each swing in a flurry comes from a different angle: the whole move is turned about the line of sight (`roll`,
 * radians) and mirrored (`m`), and a thrust aims a little off centre (`x`, `y`). A pause starts the cycle over.
 */
type Variant = { m: number; roll: number; x: number; y: number };
const VARIANTS: Record<string, Variant[]> = {
  // a diagonal cut, its backhand, a flat sweep, a steep rising cut, a near-overhead chop
  slash: [
    { m: 1, roll: 0, x: 0, y: 0 },
    { m: -1, roll: 0, x: 0, y: 0 },
    { m: 1, roll: -0.75, x: 0, y: 0 },
    { m: -1, roll: 0.95, x: 0, y: 0 },
    { m: 1, roll: 0.55, x: 0, y: 0.01 },
  ],
  // straight in, high and to the left, low and to the right, then a twisting jab
  thrust: [
    { m: 1, roll: 0, x: 0, y: 0 },
    { m: 1, roll: 0.3, x: -0.05, y: 0.04 },
    { m: 1, roll: -0.25, x: 0.045, y: -0.03 },
    { m: 1, roll: 0.6, x: -0.015, y: 0.015 },
  ],
  chop: [
    { m: 1, roll: 0, x: 0, y: 0 },
    { m: 1, roll: -0.2, x: 0.01, y: 0 },
    { m: 1, roll: 0.18, x: -0.01, y: 0 },
  ],
};
const Z_AXIS = new THREE.Vector3(0, 0, 1);
function moveFor(id: ItemId | null, hand: boolean): string {
  if (hand || !id) return "grab";
  if (id === "sword") return "slash";
  if (id === "spear") return "thrust";
  if (id === "sickle") return "sweep";
  if (id === "fishing_rod" || id === "bamboo_rod") return "cast";
  return "chop";
}
const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
function sample(keys: Key[], t: number): Key {
  let i = 1;
  while (i < keys.length - 1 && keys[i][0] < t) i++;
  const a = keys[i - 1], b = keys[i];
  const k = ease(Math.min(1, Math.max(0, (t - a[0]) / Math.max(1e-6, b[0] - a[0]))));
  return a.map((v, j) => v + (b[j] - v) * k) as Key;
}

const DEFAULT_HOLD: { down: Pose; up?: Pose } = { down: P(0.24, -0.3, -0.4, -0.3, 0.3, 0) };

function arm(skin: THREE.Material, sleeve: THREE.Material) {
  // forearm pointing back toward the bottom edge of the screen, hand at the origin
  const g = new THREE.Group();
  // the forearm runs back and down out of the bottom of the view
  const dir = new THREE.Vector3(0, -0.55, 1).normalize();
  const tilt = Math.atan2(dir.z, dir.y); // rotate the cylinder's +y onto `dir`
  const fore = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.4, 10), sleeve);
  fore.rotation.x = tilt;
  fore.position.copy(dir).multiplyScalar(0.25);
  const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.036, 0.09, 10), skin);
  wrist.rotation.x = tilt;
  wrist.position.copy(dir).multiplyScalar(0.05);
  const hand = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.045, 0.09), skin);
  hand.position.set(0, 0, -0.02);
  const thumb = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.022, 0.05), skin);
  thumb.position.set(-0.04, 0.012, -0.02);
  thumb.rotation.y = 0.5;
  g.add(fore, wrist, hand, thumb);
  return g;
}

export class ViewModel {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(55, 1, 0.01, 10);
  private right = new THREE.Group();
  private left = new THREE.Group();
  private rightArm: THREE.Object3D;
  private leftArm: THREE.Object3D;
  /** the character's own forearms (they hinge at the wrist; see placeFore) */
  private rightParts: ArmParts | null = null;
  private leftParts: ArmParts | null = null;
  private rightItem: THREE.Object3D | null = null;
  private leftItem: THREE.Object3D | null = null;
  private heldId: ItemId | null = null;
  private loading: ItemId | null = null;
  private compassObj: THREE.Object3D | null = null;
  private raiseT = 0;
  private bob = 0;
  private needle = 0;
  private hemi = new THREE.HemisphereLight(0xfff4e0, 0x6a5a48, 1.6);
  private key = new THREE.DirectionalLight(0xfff0d8, 1.6);
  /** in use (map / compass / binoculars held up) */
  raised = false;
  visible = true;
  /** the live map texture (set by the game) */
  mapTexture: THREE.Texture | null = null;

  constructor(private assets: Assets) {
    const skin = new THREE.MeshStandardMaterial({ color: 0xd9a47c, roughness: 0.8 });
    const sleeve = new THREE.MeshStandardMaterial({ color: 0x6b5a45, roughness: 0.9 });
    this.rightArm = arm(skin, sleeve);
    this.leftArm = arm(skin, sleeve);
    this.right.add(this.rightArm);
    this.left.add(this.leftArm);
    this.scene.add(this.right, this.left, this.hemi, this.key);
    this.key.position.set(0.5, 1, 0.6);
  }

  /** Use your character's own arms (baked from its model) instead of the stand-in ones. */
  setArms(right: ArmParts | null, left: ArmParts | null) {
    const use = (parts: ArmParts | null, group: THREE.Group, old: THREE.Object3D, prev: ArmParts | null) => {
      if (!parts) return old;
      old.removeFromParent();
      prev?.mesh.removeFromParent();
      prev?.fore.removeFromParent();
      // the hand bone rides with the held item; the forearm bone is posed every frame (placeFore)
      group.add(parts.hand);
      parts.fore.matrixAutoUpdate = false;
      this.scene.add(parts.mesh, parts.fore);
      return parts.hand;
    };
    this.rightArm = use(right, this.right, this.rightArm, this.rightParts);
    if (right) this.rightParts = right;
    this.leftArm = use(left, this.left, this.leftArm, this.leftParts);
    if (left) this.leftParts = left;
  }

  /**
   * The forearm follows the hand to the wrist, then angles back toward an elbow below and outside the view, so the
   * arm bends at the wrist (and, out of sight, the elbow) instead of swinging rigidly with the tool.
   */
  private placeFore(parts: ArmParts | null, hand: THREE.Group, side: 1 | -1) {
    if (!parts) return;
    hand.updateMatrix();
    const wrist = parts.wrist.clone().applyMatrix4(hand.matrix);
    const cur = parts.axis.clone().applyQuaternion(hand.quaternion);
    const elbow = new THREE.Vector3(wrist.x * 0.6 + 0.2 * side, -0.62, 0.06);
    const want = cur.clone().lerp(elbow.sub(wrist).normalize(), 0.75).normalize();
    // forearm bone: rotate (grip-space) points about the wrist, then carry the wrist to where the hand put it
    const rot = new THREE.Quaternion().setFromUnitVectors(cur, want).multiply(hand.quaternion);
    parts.fore.matrix
      .makeTranslation(wrist)
      .multiply(new THREE.Matrix4().makeRotationFromQuaternion(rot))
      .multiply(new THREE.Matrix4().makeTranslation(parts.wrist.clone().negate()));
    parts.mesh.visible = hand.visible;
  }

  /** The player owns a compass: it comes out in the left hand alongside a raised map. */
  async setCompassOwned(owned: boolean) {
    if (owned && !this.compassObj) this.compassObj = await itemModel(this.assets, "compass");
    if (!owned) this.compassObj = null;
  }

  async setHeld(id: ItemId | null) {
    // (an empty hand must still clear: `loading` is null when nothing is loading)
    if (id === this.heldId || (id !== null && id === this.loading)) return;
    this.loading = id;
    const obj = id ? await itemModel(this.assets, id) : null;
    if (this.loading !== id) return; // switched again meanwhile
    this.loading = null;
    if (this.rightItem) this.rightItem.removeFromParent();
    this.rightItem = obj;
    if (id !== this.heldId) this.equipT = 0;
    this.heldId = id;
    this.raised = false;
    this.raiseT = 0;
    this.baseScale = obj?.scale.x ?? 1;
    if (obj) {
      obj.rotation.y += TWIST[id!] ?? 0;
      this.right.add(obj);
    }
  }

  get held() {
    return this.heldId;
  }

  /**
   * @param speed horizontal speed (walk bob), @param swing 0..1 attack/chop progress, @param camYaw for the needle
   */
  private lastSwing = 0;
  /** 0 → 1 as a newly picked item comes up into view */
  private equipT = 1;
  /** the held model's own scale (the item builders size kit props by scaling them) */
  private baseScale = 1;
  /** which swing of the flurry this is, the angle it's cut at, and when the last swing was still going */
  private combo = 0;
  private variant: Variant = { m: 1, roll: 0, x: 0, y: 0 };
  private lastSwingEnd = -9;
  private shake = 0;
  /** called the moment a blow lands (for a camera kick) */
  onImpact: (move: string) => void = () => {};

  update(dt: number, aspect: number, speed: number, swing: number, camYaw: number, light: number, t: number, hand = false) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.hemi.intensity = 0.5 + 1.3 * light;
    this.key.intensity = 0.4 + 1.4 * light;
    const id = this.heldId;
    const h = (id && HOLD[id]) || DEFAULT_HOLD;
    const canRaise = !!h.up;
    this.raiseT += ((this.raised && canRaise ? 1 : 0) - this.raiseT) * (1 - Math.exp(-dt * 9));
    const k = this.raiseT;
    this.bob += dt * (2 + speed * 2.2);
    const amp = Math.min(1, speed / 4) * (1 - k * 0.8);
    const bobX = Math.sin(this.bob) * 0.012 * amp, bobY = Math.abs(Math.cos(this.bob)) * 0.016 * amp + Math.sin(t * 1.3) * 0.002;

    // right hand: lerp lowered → raised, plus the swing arc
    const down = h.down, up = h.up ?? h.down;
    this.right.position.lerpVectors(down.pos, up.pos, k).add(new THREE.Vector3(bobX, -bobY, 0));
    const q = new THREE.Quaternion().setFromEuler(down.rot).slerp(new THREE.Quaternion().setFromEuler(up.rot), k);
    if (swing > 0) {
      const name = moveFor(id, hand);
      const mv = MOVES[name];
      // a new swing: the next angle in the flurry (or the first again after a pause), with a touch of jitter
      if (this.lastSwing === 0 || swing < this.lastSwing) {
        const vs = VARIANTS[name];
        this.combo = t - this.lastSwingEnd < 0.6 ? this.combo + 1 : 0;
        const v = vs ? vs[this.combo % vs.length] : { m: 1, roll: 0, x: 0, y: 0 };
        this.variant = { ...v, roll: v.roll + (vs ? (Math.random() - 0.5) * 0.18 : 0) };
      }
      const v = this.variant;
      const [, x, y, z, rx, ry, rz] = sample(mv.keys, swing);
      const m = v.m;
      // the move's own turn, carried round the line of sight by the variant's roll (so the cut's plane tilts)
      const roll = new THREE.Quaternion().setFromAxisAngle(Z_AXIS, v.roll);
      const off = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry * m, rz * m));
      off.premultiply(roll).multiply(roll.clone().invert());
      q.premultiply(off);
      const env = Math.sin(Math.PI * swing);
      const ox = x * m, cr = Math.cos(v.roll), sr = Math.sin(v.roll);
      this.right.position.add(new THREE.Vector3(ox * cr - y * sr + v.x * env, ox * sr + y * cr + v.y * env, z));
      this.lastSwingEnd = t;
      // the blow lands: a jolt through the arm (and the camera, via onImpact)
      if (mv.impact !== undefined && this.lastSwing < mv.impact && swing >= mv.impact) {
        this.shake = 1;
        this.onImpact(name);
      }
    }
    this.lastSwing = swing > 0 ? swing : 0;
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt * 9);
      this.right.position.add(new THREE.Vector3((Math.random() - 0.5) * 0.012 * this.shake, (Math.random() - 0.5) * 0.012 * this.shake, 0));
    }
    // switching items: the hand dips out of view and comes back up with the new one
    if (this.equipT < 1) {
      this.equipT = Math.min(1, this.equipT + dt * 4.5);
      const e = 1 - this.equipT * this.equipT * (3 - 2 * this.equipT);
      this.right.position.y -= e * 0.28;
      this.right.position.z += e * 0.06;
      q.premultiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-e * 0.7, 0, 0)));
    }
    this.right.quaternion.copy(q);
    this.right.visible = !!id || swing > 0;
    this.placeFore(this.rightParts, this.right, 1);
    // a lowered map is folded small at your side; it opens out as you raise it
    // (relative to the model's own size: overwriting its scale made kit props like the pickaxe twice as big)
    if (this.rightItem) this.rightItem.scale.setScalar(this.baseScale * (id === "map" ? 0.3 + 0.7 * k : 1));

    // the map is held in both hands; the compass (if you have one) comes up in the left beside it
    const mapUp = id === "map" && k > 0.05;
    const compassUp = id === "compass" && k > 0.05;
    let wantLeft: THREE.Object3D | null = null;
    if (mapUp && this.compassObj) wantLeft = this.compassObj;
    if (this.leftItem !== wantLeft) {
      this.leftItem?.removeFromParent();
      this.leftItem = wantLeft;
      if (wantLeft) this.left.add(wantLeft);
    }
    if (mapUp) {
      this.left.position.set(-0.29 + bobX, -0.1 - bobY - (1 - k) * 0.3, -0.38);
      this.left.rotation.set(1.05, 0.3, 0.1);
    } else {
      this.left.position.set(-0.3, -0.48, -0.36);
      this.left.rotation.set(-0.2, 0, 0);
    }
    this.left.visible = mapUp;
    this.placeFore(this.leftParts, this.left, -1);

    // the map sheet shows the live map
    if (id === "map" && this.rightItem) {
      const sheet = this.rightItem.getObjectByName("sheet") as THREE.Mesh | undefined;
      const mat = sheet?.material as THREE.MeshStandardMaterial | undefined;
      if (mat && this.mapTexture && mat.map !== this.mapTexture) {
        mat.map = this.mapTexture;
        mat.color.set(0xffffff);
        mat.needsUpdate = true;
      }
    }
    // compass needles: red tip to world north, with a little damped wobble
    let dn = -camYaw - this.needle;
    dn = Math.atan2(Math.sin(dn), Math.cos(dn));
    this.needle += dn * (1 - Math.exp(-dt * 5)) + Math.sin(t * 3.1) * 0.004;
    for (const o of [this.rightItem, this.leftItem]) {
      const n = o?.getObjectByName("needle");
      if (!n) continue;
      // only the needle swings (in the compass's own plane, however it's tilted); the case and its face stay put
      n.rotation.y = this.needle;
    }
    void compassUp;
  }

  render(renderer: THREE.WebGLRenderer) {
    if (!this.visible || (!this.heldId && !this.right.visible)) return;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = auto;
  }
}
