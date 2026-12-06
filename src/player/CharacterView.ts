import * as THREE from "three";
import { DYE_COLORS, HAIR_COLORS, SKIN_TONES, type AnimState, type LookStyle } from "../../shared/protocol";
import type { CharacterAsset } from "../assets/Assets";
import { PaddleRig } from "./PaddleRig";

/** Animated Quaternius villager. AnimState names map to clip keys from characters.json. */
export class CharacterView {
  readonly root = new THREE.Group();
  /** the body hangs from its middle so a tumble spins it head over heels */
  private pivot = new THREE.Group();
  private spin = 0;
  private mixer: THREE.AnimationMixer | null = null;
  private actions: Record<string, THREE.AnimationAction> = {};
  private current: string | null = null;
  private landTimer = 0;
  anim: AnimState = "idle";
  /** set once by the game: builds an item's model (so characters can hold things) */
  static itemLoader: ((id: string) => Promise<THREE.Object3D>) | null = null;
  private heldId: string | null = null;
  private heldWant: string | null = null;
  private heldObj: THREE.Object3D | null = null;

  /** Put item `id` in this character's right hand (null: empty-handed). */
  setHeld(id: string | null) {
    if (id === this.heldWant) return;
    this.heldWant = id;
    if (!id) {
      this.heldObj?.removeFromParent();
      this.heldObj = null;
      this.heldId = null;
      return;
    }
    const hand = this.root.getObjectByName("hand_r");
    if (!hand || !CharacterView.itemLoader) return;
    void CharacterView.itemLoader(id).then((o) => {
      if (this.heldWant !== id) return;
      this.heldObj?.removeFromParent();
      // the hand bone may carry the rig's scale: undo it so the item keeps its real size
      this.root.updateMatrixWorld(true);
      const s = hand.getWorldScale(new THREE.Vector3()).x / this.root.getWorldScale(new THREE.Vector3()).x;
      const holder = new THREE.Group();
      holder.add(o);
      holder.scale.setScalar(1 / (s || 1));
      // item length (+y) out of the fist, pointing forward-down like a carried tool
      holder.rotation.set(Math.PI / 2, 0, 0);
      holder.position.set(0, 0.06 / (s || 1), 0);
      hand.add(holder);
      this.heldObj = holder;
      this.heldId = id;
    });
  }

  constructor(charAsset: CharacterAsset | null, style?: LookStyle) {
    if (charAsset) {
      const c = charAsset.create();
      if (style && style.some((n) => n > 0)) CharacterView.applyStyle(c.root, style);
      this.pivot.position.y = 0.9;
      c.root.position.y = -0.9;
      this.pivot.add(c.root);
      this.root.add(this.pivot);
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

  /** Tint this character's hair / outfit / skin (materials are cloned so other characters are unaffected). */
  private static applyStyle(root: THREE.Object3D, [hair, dye, skin]: LookStyle) {
    const clones = new Map<THREE.Material, THREE.Material>();
    const tint = (m: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial => {
      const n = m.name;
      let col: string | null = null;
      if (/^MI_Hair/.test(n) && hair > 0) col = HAIR_COLORS[hair];
      else if (/^MI_(Peasant|Ranger)/.test(n) && dye > 0) col = DYE_COLORS[dye];
      else if (/^MI_(Superhero|Regular)/.test(n) && skin > 0) col = SKIN_TONES[skin];
      if (!col) return m;
      let c = clones.get(m) as THREE.MeshStandardMaterial | undefined;
      if (!c) {
        c = m.clone();
        c.color.set(col);
        clones.set(m, c);
      }
      return c;
    };
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => tint(m as THREE.MeshStandardMaterial)) : tint(mesh.material as THREE.MeshStandardMaterial);
    });
  }

  /**
   * A soft gold outline (an inverted hull: each skinned mesh drawn again, back faces only, pushed out along its
   * normals), so other players stand out from the villagers.
   */
  addOutline(color = 0xffd98a, width = 0.016) {
    const meshes: THREE.SkinnedMesh[] = [];
    this.root.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh && !m.userData.outline) meshes.push(m);
    });
    for (const m of meshes) {
      const scale = m.getWorldScale(new THREE.Vector3()).x / (this.root.getWorldScale(new THREE.Vector3()).x || 1) || 1;
      const mat = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide, transparent: true, opacity: 0.85, depthWrite: false });
      mat.onBeforeCompile = (sh) => {
        sh.vertexShader = sh.vertexShader.replace(
          "#include <skinning_vertex>",
          `#include <skinning_vertex>\n  transformed += normalize(objectNormal) * ${(width / scale).toFixed(5)};`,
        );
      };
      const o = new THREE.SkinnedMesh(m.geometry, mat);
      o.userData.outline = true;
      o.bind(m.skeleton, m.bindMatrix);
      o.position.copy(m.position);
      o.quaternion.copy(m.quaternion);
      o.scale.copy(m.scale);
      o.frustumCulled = false;
      o.castShadow = false;
      o.renderOrder = -1;
      m.parent!.add(o);
    }
  }

  private static FALLBACK: Record<string, string[]> = {
    idle: ["idle"],
    // the game's walk speed (4.2 m/s) is a jog; Shift-sprint uses the sprint clip
    walk: ["run", "walk"],
    run: ["sprint", "run", "walk"],
    stroll: ["walk", "run"],
    land: ["land", "idle"],
    jump: ["jump", "fall", "idle"],
    fall: ["fall", "jump", "idle"],
    swim: ["swim", "swim_idle", "walk"],
    swim_idle: ["swim_idle", "swim", "idle"],
    sit: ["sit", "row", "idle"],
    paddle: ["row", "sit", "idle"],
    chop: ["chop", "interact", "idle"],
    gather: ["pickup", "interact", "idle"],
    fish: ["fish", "idle"],
    wave: ["wave", "idle"],
    dance: ["dance", "idle"],
    talk: ["talk", "idle"],
    attack: ["punch", "chop", "idle"],
  };

  private play(name: string, fade = 0.2) {
    const key = (CharacterView.FALLBACK[name] ?? [name]).find((k) => this.actions[k]);
    if (!key || key === this.current) return;
    const next = this.actions[key];
    const prev = this.current ? this.actions[this.current] : null;
    next.reset();
    next.timeScale = 1;
    if (key === "jump" || key === "land" || key === "wave") {
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = true;
    }
    // keep the foot cycle in step when blending between walk / jog / sprint
    const loco = ["walk", "run", "sprint"];
    if (prev && loco.includes(key) && this.current && loco.includes(this.current))
      next.time = (prev.time / prev.getClip().duration) * next.getClip().duration;
    next.setEffectiveWeight(1).fadeIn(fade).play();
    prev?.fadeOut(fade);
    this.current = key;
  }

  /**
   * Drive the character from a gameplay state + horizontal ground speed (m/s). Locomotion picks walk / jog / sprint
   * by speed and scales playback so the feet don't skate; landing from a fall plays a short recovery.
   */
  setAnim(a: AnimState, speed?: number) {
    const prev = this.anim;
    this.anim = a;
    // flung through the air (a cannon, a shove, a capsize): flail in the fall pose, spinning
    if (a === "tumble") {
      this.landTimer = 0;
      this.play(this.actions.fall ? "fall" : "jump", 0.1);
      return;
    }
    // a swing of a tool or weapon is an upper-body move: the legs keep walking / standing underneath it
    if (a === "attack") {
      if (prev !== "attack") this.swing();
      a = (speed ?? 0) > 0.5 ? "walk" : "idle";
    }
    if ((prev === "fall" || prev === "jump") && (a === "idle" || a === "walk") && (speed ?? 0) < 3 && this.actions.land) {
      this.landTimer = 0.32;
      this.play("land", 0.08);
      return;
    }
    if (this.landTimer > 0 && (a === "idle" || a === "walk") && (speed ?? 0) < 3) return;
    this.landTimer = 0;
    if (speed !== undefined && (a === "walk" || a === "run")) {
      // clip reference speeds (m/s) for the Universal Animation Library walk / jog / sprint loops
      // with a little hysteresis, so a speed hovering at a threshold doesn't flick between gaits every frame
      const cur = this.current, h = 0.35;
      const t1 = 2.4 + (cur === "walk" ? h : cur === "run" ? -h : 0);
      const t2 = 5.6 + (cur === "run" ? h : cur === "sprint" ? -h : 0);
      const [clip, ref, lo, hi] = speed < t1 ? ["stroll", 1.5, 0.6, 1.5] : speed < t2 ? ["walk", 3.9, 0.75, 1.35] : ["run", 6.6, 0.85, 1.3];
      this.play(clip as string, 0.25);
      const act = this.current ? this.actions[this.current] : null;
      if (act) act.timeScale = THREE.MathUtils.clamp(speed / (ref as number), lo as number, hi as number);
      return;
    }
    this.play(a, a === "jump" ? 0.1 : 0.2);
  }

  private paddle: PaddleRig | null = null;
  /**
   * Paddling a small boat: show a paddle stroking with the inputs (null: put it away). The empty-handed rowing pose
   * goes with it, so a held tool is hidden while paddling.
   */
  setPaddle(input: { throttle: number; turn: number; stroke?: { side: number; dir: number; phase: number | null } } | null, dt: number) {
    if (!input) {
      if (this.paddle) {
        this.paddle.obj.removeFromParent();
        this.paddle = null;
        if (this.heldObj) this.heldObj.visible = true;
      }
      return;
    }
    if (!this.paddle) {
      this.paddle = new PaddleRig();
      this.root.add(this.paddle.obj);
    }
    if (this.heldObj) this.heldObj.visible = false;
    this.paddle.update(dt, input.throttle, input.turn, input.stroke);
  }

  /** how long one swing lasts (s); the game sets it per tool, remote players use the default */
  swingDuration = 0.55;
  private upper: THREE.AnimationAction | null | undefined;
  private swingLeft = 0;
  private swingFading = false;

  /**
   * One swing: the clip's tracks from the spine up (so it never fights the legs), restarted each time, stretched to
   * the swing's length, and blended in at a heavy weight so it all but replaces the arms' locomotion pose.
   */
  swing() {
    if (this.upper === undefined) {
      const src = this.actions.chop?.getClip();
      if (!src || !this.mixer) this.upper = null;
      else {
        const legs = /^(root|pelvis|thigh|calf|foot|ball)/;
        const clip = new THREE.AnimationClip("swing_upper", src.duration, src.tracks.filter((t) => !legs.test(t.name.split(".")[0])));
        this.upper = this.mixer.clipAction(clip);
        this.upper.setLoop(THREE.LoopOnce, 1);
      }
    }
    const a = this.upper;
    if (!a) return;
    a.reset();
    a.timeScale = a.getClip().duration / Math.max(0.2, this.swingDuration);
    a.setEffectiveWeight(20);
    a.fadeIn(0.06);
    a.play();
    this.swingLeft = this.swingDuration;
    this.swingFading = false;
  }

  update(dt: number) {
    if (this.landTimer > 0) this.landTimer -= dt;
    if (this.anim === "tumble") this.spin += dt * 9;
    else if (this.spin !== 0) {
      // come upright the short way round
      const r = Math.atan2(Math.sin(this.spin), Math.cos(this.spin));
      this.spin = Math.abs(r) < 0.05 ? 0 : r * Math.max(0, 1 - dt * 10);
    }
    this.pivot.rotation.x = this.spin;
    this.pivot.rotation.z = this.anim === "tumble" ? Math.sin(this.spin * 0.6) * 0.8 : 0;
    if (this.swingLeft > 0) {
      this.swingLeft -= dt;
      if (this.swingLeft < 0.1 && !this.swingFading && this.upper) {
        this.upper.fadeOut(0.1);
        this.swingFading = true;
      }
    }
    this.mixer?.update(dt);
  }

  dispose() {
    this.mixer?.stopAllAction();
    this.root.removeFromParent();
  }
}
