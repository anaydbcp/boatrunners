// First-person hands: your forearms and whatever you're holding, drawn in their own pass over the world (so they
// never clip into walls). The map and compass are physical: raise them (E) and you read the parchment in your hands,
// with the compass beside it, its red needle swinging to north.
import * as THREE from "three";
import type { Assets } from "../assets/Assets";
import type { ItemId } from "../../shared/items";
import { itemModel } from "./ItemModels";

type Pose = { pos: THREE.Vector3; rot: THREE.Euler };
const P = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): Pose => ({ pos: new THREE.Vector3(x, y, z), rot: new THREE.Euler(rx, ry, rz) });

/** Right hand poses: lowered (carrying) and raised (in use). */
const HOLD: Partial<Record<ItemId, { down: Pose; up?: Pose }>> = {
  sword: { down: P(0.24, -0.2, -0.46, -0.75, 0.2, -0.3) },
  axe: { down: P(0.24, -0.2, -0.44, -0.85, 0.25, -0.3) },
  pickaxe: { down: P(0.24, -0.2, -0.44, -0.85, 0.25, -0.3) },
  hammer: { down: P(0.23, -0.19, -0.42, -0.7, 0.25, -0.25) },
  sickle: { down: P(0.23, -0.19, -0.42, -0.5, 0.4, -0.2) },
  spear: { down: P(0.26, -0.22, -0.4, -1.2, 0, -0.05) },
  fishing_rod: { down: P(0.22, -0.2, -0.36, -1.0, 0, -0.12) },
  bamboo_rod: { down: P(0.22, -0.2, -0.36, -1.0, 0, -0.12) },
  lantern: { down: P(0.2, -0.17, -0.45, 0, 0, 0) },
  binoculars: { down: P(0.2, -0.19, -0.42, -0.2, 0, 0), up: P(0, -0.02, -0.16, 0, 0, 0) },
  map: { down: P(0.26, -0.22, -0.42, -1.2, 0.5, 0.3), up: P(0.2, -0.21, -0.46, -0.25, 0, 0) },
  compass: { down: P(0.2, -0.19, -0.42, 0.25, 0, 0), up: P(0.02, -0.11, -0.3, 0.95, 0, 0) },
  basket_boat: { down: P(0.24, -0.22, -0.5, 0.3, 0.4, 0) },
};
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
    this.right.add(arm(skin, sleeve));
    this.left.add(arm(skin, sleeve));
    this.scene.add(this.right, this.left, this.hemi, this.key);
    this.key.position.set(0.5, 1, 0.6);
  }

  /** The player owns a compass: it comes out in the left hand alongside a raised map. */
  async setCompassOwned(owned: boolean) {
    if (owned && !this.compassObj) this.compassObj = await itemModel(this.assets, "compass");
    if (!owned) this.compassObj = null;
  }

  async setHeld(id: ItemId | null) {
    if (id === this.heldId || id === this.loading) return;
    this.loading = id;
    const obj = id ? await itemModel(this.assets, id) : null;
    if (this.loading !== id) return; // switched again meanwhile
    this.loading = null;
    if (this.rightItem) this.rightItem.removeFromParent();
    this.rightItem = obj;
    this.heldId = id;
    this.raised = false;
    this.raiseT = 0;
    if (obj) this.right.add(obj);
  }

  get held() {
    return this.heldId;
  }

  /**
   * @param speed horizontal speed (walk bob), @param swing 0..1 attack/chop progress, @param camYaw for the needle
   */
  update(dt: number, aspect: number, speed: number, swing: number, camYaw: number, light: number, t: number) {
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
      const s = Math.sin(swing * Math.PI);
      q.premultiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.1 * s, 0.25 * s, 0.3 * s)));
      this.right.position.add(new THREE.Vector3(-0.08 * s, 0.06 * s, -0.08 * s));
    }
    this.right.quaternion.copy(q);
    this.right.visible = !!id || swing > 0;
    // a lowered map is folded small at your side; it opens out as you raise it
    if (this.rightItem) this.rightItem.scale.setScalar(id === "map" ? 0.3 + 0.7 * k : 1);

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
      // the compass may be tilted toward you: the needle turns in the compass's own plane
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
