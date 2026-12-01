import * as THREE from "three";
import type { AnimState } from "../../shared/protocol";
import type { CharacterAsset } from "../assets/Assets";

/** Animated Quaternius villager. AnimState names map to clip keys from characters.json. */
export class CharacterView {
  readonly root = new THREE.Group();
  private mixer: THREE.AnimationMixer | null = null;
  private actions: Record<string, THREE.AnimationAction> = {};
  private current: string | null = null;
  anim: AnimState = "idle";

  constructor(charAsset: CharacterAsset | null) {
    if (charAsset) {
      const c = charAsset.create();
      this.root.add(c.root);
      this.mixer = c.mixer;
      this.actions = c.actions;
      this.play("idle");
    } else {
      // load failure only: neutral capsule so the player is never invisible
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.1, 4, 8), new THREE.MeshStandardMaterial({ color: 0x9a8a78 }));
      m.position.y = 0.85;
      m.castShadow = true;
      this.root.add(m);
    }
  }

  private static FALLBACK: Record<string, string[]> = {
    idle: ["idle"],
    // the game's walk speed (4.2 m/s) is a jog; Shift-sprint uses the sprint clip
    walk: ["run", "walk"],
    run: ["sprint", "run", "walk"],
    jump: ["jump", "fall", "idle"],
    fall: ["fall", "jump", "idle"],
    swim: ["swim", "swim_idle", "walk"],
    swim_idle: ["swim_idle", "swim", "idle"],
    sit: ["sit", "row", "idle"],
    paddle: ["row", "sit", "idle"],
  };

  private play(name: string) {
    const key = (CharacterView.FALLBACK[name] ?? [name]).find((k) => this.actions[k]);
    if (!key || key === this.current) return;
    const next = this.actions[key];
    const prev = this.current ? this.actions[this.current] : null;
    next.reset();
    if (key === "jump") {
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = true;
    }
    next.setEffectiveWeight(1).fadeIn(0.2).play();
    prev?.fadeOut(0.2);
    this.current = key;
  }

  setAnim(a: AnimState) {
    this.anim = a;
    this.play(a);
  }

  update(dt: number) {
    this.mixer?.update(dt);
  }

  dispose() {
    this.mixer?.stopAllAction();
    this.root.removeFromParent();
  }
}
