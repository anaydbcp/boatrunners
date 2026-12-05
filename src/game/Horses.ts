// Stables and rented horses. A few mainland villages have a stable (composed from Medieval Village MegaKit pieces,
// with a stable master and a horse for hire standing in its stall). E at the stable rents the horse; E at your
// horse mounts it; WASD rides (W/S speed up and rein in, A/D turn), Shift gallops, the mouse looks around, Space
// gets down. The horse goes as far as you ride it, but leave it standing too far behind, or strike it, and it dies.
// Horses are local to this player (not networked yet): others see you sitting as you ride by.
import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { Assets } from "../assets/Assets";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Input } from "../engine/input";
import type { ItemId } from "../../shared/items";
import { StaticBatch } from "../world/Builder";
import { mainlandHeight, roadDist, TOWN, VILLAGES } from "../world/mainland";
import { SETTLEMENTS } from "../world/town";
import type { PlayerController } from "../player/PlayerController";
import type { ThirdPersonCamera } from "../player/ThirdPersonCamera";
import type { Hud } from "../ui/Hud";
import type { Inventory } from "./Inventory";
import type { Npcs } from "./Npcs";
import type { GameAudio } from "./Audio";
import type { Mark } from "./TownLife";

export const HORSE_FARE = 20;
/** Leave your horse standing further than this and it's gone. */
const LEASH = 80;
const WARN = 55;
const SADDLE = 1.02; // seat height above the ground (where the sitting rider's origin goes)
const SPEED = { walk: 3.2, trot: 6.8, gallop: 13.5, back: 1.8 };
const STRIKE = new Set<ItemId>(["sword", "spear", "axe", "pickaxe", "hammer", "sickle"]);

interface Stable {
  id: string;
  name: string;
  x: number;
  z: number;
  yaw: number;
  built: boolean;
  group: THREE.Group | null;
  /** the horse for hire in the stall (hidden while it's out with you) */
  display: Horse | null;
  master: boolean;
}

interface Horse {
  root: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  current: string;
  pos: THREE.Vector3;
  yaw: number;
  speed: number;
  vy: number;
  dead: number; // seconds since it died (0 = alive)
}

export interface HorseCtx {
  scene: THREE.Scene;
  physics: Physics;
  assets: Assets;
  audio: GameAudio;
  hud: () => Hud | null;
  inv: () => Inventory | null;
  player: () => PlayerController | null;
  cam: () => ThirdPersonCamera | null;
  npcs: () => Npcs | null;
  heightAt: (x: number, z: number) => number;
  /** in a boat, riding along, on a deck …: can't mount now */
  busy: () => boolean;
}

/** A point in a stable's own frame (open front = +z) in world space. */
function local(s: { x: number; z: number; yaw: number }, lx: number, lz: number) {
  const c = Math.cos(s.yaw), n = Math.sin(s.yaw);
  return { x: s.x + lx * c + lz * n, z: s.z - lx * n + lz * c };
}

/** Pick a level, clear spot for a stable at the edge of each horse-keeping settlement. */
function stableSites(): Omit<Stable, "built" | "group" | "display" | "master">[] {
  const want = [
    { id: "qn", name: "Quảng Ngãi", x: TOWN.x, z: TOWN.z, tries: [[-64, -19, 0], [-64, 19, Math.PI], [70, 30, -Math.PI / 2]] },
    ...VILLAGES.filter((v) => v.kind === "farming").map((v) => ({ id: v.id, name: v.name, x: v.x, z: v.z, tries: [[30, 34, Math.PI], [-30, -34, 0], [34, -32, 0], [-52, 0, Math.PI / 2]] })),
    { id: "cd", name: VILLAGES[0].name, x: VILLAGES[0].x, z: VILLAGES[0].z, tries: [[0, -40, 0], [-38, 8, Math.PI / 2], [30, -28, -Math.PI / 4], [-30, -28, Math.PI / 4]] },
  ];
  const out: Omit<Stable, "built" | "group" | "display" | "master">[] = [];
  for (const w of want) {
    const others = SETTLEMENTS.find((s) => s.id === w.id)?.structures() ?? [];
    for (const [ox, oz, yaw] of w.tries) {
      const x = w.x + ox, z = w.z + oz;
      let lo = Infinity, hi = -Infinity;
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1.6; j += 0.65) {
          const p = local({ x, z, yaw }, i * 4.5, j * 4.5);
          const h = mainlandHeight(p.x, p.z);
          lo = Math.min(lo, h);
          hi = Math.max(hi, h);
        }
      if (lo < 0.9 || hi - lo > 0.7) continue;
      if (roadDist(x, z) < 7) continue;
      if (others.some((s) => Math.hypot(s.x - x, s.z - z) < 10)) continue;
      out.push({ id: `stable_${w.id}`, name: w.name, x, z, yaw });
      break;
    }
  }
  return out;
}

/** Kit pieces for a stable, in its local frame: a timber barn open at the front, stalls, feed, a paddock fence. */
const STABLE_PIECES: [string, number, number, number, number][] = [
  ["medieval/Wall_Plaster_WoodGrid", -2, 0, -3, Math.PI],
  ["medieval/Wall_Plaster_WoodGrid", 0, 0, -3, Math.PI],
  ["medieval/Wall_Plaster_WoodGrid", 2, 0, -3, Math.PI],
  ["medieval/Wall_Plaster_Straight", -3, 0, -2, -Math.PI / 2],
  ["medieval/Wall_Plaster_Straight", -3, 0, 0, -Math.PI / 2],
  ["medieval/Wall_Plaster_Straight", 3, 0, -2, Math.PI / 2],
  ["medieval/Wall_Plaster_Straight", 3, 0, 0, Math.PI / 2],
  ["medieval/Corner_Exterior_Wood", 3, 0, -3, 0],
  ["medieval/Corner_Exterior_Wood", -3, 0, -3, Math.PI / 2],
  ["medieval/Corner_Exterior_Wood", -3, 0, 3, Math.PI],
  ["medieval/Corner_Exterior_Wood", 3, 0, 3, -Math.PI / 2],
  ["medieval/Corner_Exterior_Wood", -3, 0, 1, Math.PI],
  ["medieval/Corner_Exterior_Wood", 3, 0, 1, -Math.PI / 2],
  ["medieval/Roof_RoundTiles_6x6", 0, 3, 0, 0],
  ["medieval/Roof_Front_Brick6", 0, 3, 3, 0],
  ["medieval/Roof_Front_Brick6", 0, 3, -3, Math.PI],
  ["medieval/Floor_WoodDark", -2, 0.01, -2, 0],
  ["medieval/Floor_WoodDark", 0, 0.01, -2, 0],
  ["medieval/Floor_WoodDark", 2, 0.01, -2, 0],
  // stall partitions
  ["medieval/Prop_WoodenFence_Single", -1.05, 0, -1.6, Math.PI / 2],
  ["medieval/Prop_WoodenFence_Single", 1.05, 0, -1.6, Math.PI / 2],
  // feed and tack
  ["props/FarmCrate_Carrot", -2.2, 0, -2.5, 0.2],
  ["props/Bag", -2.4, 0, -0.9, 0.5],
  ["props/Bucket_Wooden_1", 0.5, 0, -2.6, 0],
  ["props/Barrel", 2.3, 0, -2.4, 0.3],
  ["props/Bag", 2.4, 0, -1.4, 2.0],
  ["props/Peg_Rack", 0, 1.7, -2.8, 0],
  ["props/Lantern_Wall", -2.9, 1.9, 1.1, Math.PI / 2],
  // the paddock in front
  ["medieval/Prop_WoodenFence_Single", -4.1, 0, 4.1, Math.PI / 2],
  ["medieval/Prop_WoodenFence_Single", -4.1, 0, 6.2, Math.PI / 2],
  ["medieval/Prop_WoodenFence_Single", 4.1, 0, 4.1, Math.PI / 2],
  ["medieval/Prop_WoodenFence_Single", 4.1, 0, 6.2, Math.PI / 2],
  ["medieval/Prop_WoodenFence_Single", -3.1, 0, 7.25, 0],
  ["medieval/Prop_WoodenFence_Single", 3.1, 0, 7.25, 0],
  ["props/FarmCrate_Empty", -3.4, 0, 3.6, 0.4],
  ["medieval/Prop_Wagon", 6.4, 0, 1.6, 0.15],
];

export class Horses {
  private stables: Stable[] = stableSites().map((s) => ({ ...s, built: false, group: null, display: null, master: false }));
  private template: { obj: THREE.Group; clips: Map<string, THREE.AnimationClip>; } | null = null;
  private loading: Promise<void> | null = null;
  /** your rented horse */
  private mine: Horse | null = null;
  private home: Stable | null = null;
  riding = false;
  private warned = false;
  private collider: RAPIER.Collider | null = null;
  private kcc: RAPIER.KinematicCharacterController | null = null;
  private hoofT = 0;
  private bodies: ReturnType<Physics["world"]["createRigidBody"]>[] = [];

  constructor(private ctx: HorseCtx) {}

  /** Stables, for the map markers (TownLife). */
  marks(): Mark[] {
    return this.stables.filter((s) => s.built).map((s) => {
      const p = local(s, 2.2, 4.4);
      return { x: p.x, y: this.ctx.heightAt(p.x, p.z) + 2.6, z: p.z, icon: "🐎", label: this.mine ? "Stables · return horse" : `Stables · rent a horse 🪙 ${HORSE_FARE}` };
    });
  }

  private load() {
    this.loading ??= new FBXLoader()
      .loadAsync(`${import.meta.env.BASE_URL}assets/q/animals/Horse.fbx`)
      .then((g) => {
        // FBX is in centimetres: scale to a horse about 1.6 m at the withers
        g.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(g);
        const h = box.max.y - box.min.y || 1;
        g.scale.multiplyScalar(2.05 / h);
        g.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.castShadow = true;
          m.frustumCulled = false;
          const tint = (mat: THREE.Material) => {
            const c = mat.clone() as THREE.MeshPhongMaterial;
            if ("shininess" in c) c.shininess = 4;
            return c;
          };
          m.material = Array.isArray(m.material) ? m.material.map(tint) : tint(m.material);
        });
        this.template = { obj: g, clips: new Map(g.animations.map((a) => [a.name.replace(/^.*\|/, ""), a])) };
      })
      .catch((e) => console.warn("[horses] model failed", e));
    return this.loading;
  }

  private spawnHorse(x: number, z: number, yaw: number): Horse | null {
    const t = this.template;
    if (!t) return null;
    const obj = cloneSkinned(t.obj) as THREE.Group;
    const root = new THREE.Group();
    root.add(obj);
    this.ctx.scene.add(root);
    const mixer = new THREE.AnimationMixer(obj);
    const actions = new Map([...t.clips].map(([n, c]) => [n, mixer.clipAction(c)]));
    const h: Horse = { root, mixer, actions, current: "", pos: new THREE.Vector3(x, this.ctx.heightAt(x, z), z), yaw, speed: 0, vy: 0, dead: 0 };
    this.play(h, "Idle");
    this.place(h);
    return h;
  }

  private play(h: Horse, name: string, rate = 1) {
    const a = h.actions.get(name) ?? h.actions.get("Idle");
    if (!a) return;
    a.timeScale = rate;
    if (h.current === name) return;
    const prev = h.actions.get(h.current);
    if (name === "Death") {
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
    }
    a.reset().fadeIn(0.25).play();
    prev?.fadeOut(0.25);
    h.current = name;
  }

  private place(h: Horse) {
    h.root.position.copy(h.pos);
    h.root.rotation.y = h.yaw;
  }

  private removeHorse(h: Horse) {
    h.root.removeFromParent();
    h.mixer.stopAllAction();
  }

  // ------------------------------------------------------------------ stables
  private async buildStable(s: Stable) {
    s.built = true;
    const base = Math.min(...[[0, 0], [-3, -3], [3, -3], [-3, 3], [3, 3]].map(([a, b]) => {
      const p = local(s, a, b);
      return this.ctx.heightAt(p.x, p.z);
    }));
    const m = new THREE.Matrix4().compose(new THREE.Vector3(s.x, base, s.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw), new THREE.Vector3(1, 1, 1));
    const batch = new StaticBatch(this.ctx.assets);
    for (const [path, x, y, z, yaw] of STABLE_PIECES) batch.add(path, new THREE.Vector3(x, y, z), yaw, 1, m);
    const g = await batch.build(`stable:${s.id}`);
    this.ctx.scene.add(g);
    s.group = g;
    // walls and the wagon are solid
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw);
    const body = this.ctx.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    for (const [cx, cy, cz, hx, hy, hz] of [[0, 1.5, -3, 3, 1.5, 0.2], [-3, 1.5, -1, 0.2, 1.5, 2], [3, 1.5, -1, 0.2, 1.5, 2], [6.4, 0.7, 0.4, 1, 0.7, 2], [0, 3.15, 0, 3, 0.15, 3]] as const) {
      const c = new THREE.Vector3(cx, cy, cz).applyMatrix4(m);
      this.ctx.physics.world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(c.x, c.y, c.z).setRotation(q), body);
    }
    this.bodies.push(body);
    if (!s.master) {
      s.master = true;
      const p = local(s, 2.2, 4.4);
      void this.ctx.npcs()?.addSeller(`Ông Mã · ${s.name}`, new THREE.Vector3(p.x, this.ctx.heightAt(p.x, p.z), p.z), s.yaw + Math.PI, "ranger_m", [4, 3, 1]);
    }
    await this.load();
    this.restock(s);
  }

  /** Put a horse for hire back in the stable's stall. */
  private restock(s: Stable) {
    if (s.display || !this.template || this.home === s) return;
    const p = local(s, 0, -0.6);
    s.display = this.spawnHorse(p.x, p.z, s.yaw);
  }

  private nearStable(p: THREE.Vector3, r = 4.5): Stable | null {
    for (const s of this.stables) {
      if (!s.built) continue;
      const m = local(s, 2.2, 4.4), stall = local(s, 0, 0.5);
      if (Math.hypot(m.x - p.x, m.z - p.z) < r || Math.hypot(stall.x - p.x, stall.z - p.z) < r) return s;
    }
    return null;
  }

  // ------------------------------------------------------------------ interaction
  private nearMine(p: THREE.Vector3) {
    const h = this.mine;
    return h && !h.dead && Math.hypot(h.pos.x - p.x, h.pos.z - p.z) < 2.8 ? h : null;
  }

  prompt(): string | null {
    const p = this.ctx.player();
    if (!p) return null;
    if (this.riding) {
      const s = this.nearStable(p.pos, 6);
      return s && s === this.home ? "E — hand the horse back · Space — get down" : "W/S — ride · A/D — turn · Shift — gallop · Space — get down";
    }
    if (this.ctx.busy()) return null;
    if (this.nearMine(p.pos)) return "E — mount your horse";
    const s = this.nearStable(p.pos);
    if (!s) return null;
    if (this.mine) return s === this.home ? "E — hand the horse back to the stable" : null;
    return `E — rent a horse (🪙 ${HORSE_FARE})`;
  }

  /** E: rent at a stable, mount your horse, hand it back. Returns true if it did something. */
  interact(): boolean {
    const p = this.ctx.player();
    if (!p) return false;
    const hud = this.ctx.hud();
    if (this.riding) {
      const s = this.nearStable(p.pos, 6);
      if (s && s === this.home) {
        this.dismount();
        this.returnHorse("You hand the reins back to the stable master.");
      }
      return true; // E does nothing else from the saddle
    }
    if (this.ctx.busy()) return false;
    if (this.nearMine(p.pos)) {
      this.mount();
      return true;
    }
    const s = this.nearStable(p.pos);
    if (!s) return false;
    if (this.mine) {
      if (s !== this.home) return false;
      this.returnHorse("You hand the horse back to the stable master.");
      return true;
    }
    if (!this.template || !s.display) {
      hud?.toast("The horse is being brushed down… try again in a moment.");
      return true;
    }
    if (!this.ctx.inv()?.remove("coin", HORSE_FARE)) {
      hud?.toast(`Ông Mã wants 🪙 ${HORSE_FARE} to hire a horse.`);
      return true;
    }
    this.ctx.audio.coin();
    // the horse from the stall is yours: it steps out into the paddock
    const h = s.display;
    s.display = null;
    const out = local(s, -0.6, 4.6);
    h.pos.set(out.x, this.ctx.heightAt(out.x, out.z), out.z);
    h.yaw = s.yaw;
    this.place(h);
    this.mine = h;
    this.home = s;
    this.warned = false;
    hud?.toast(`🐎 A horse is yours to ride. E to mount · WASD ride · Shift gallop · Space get down. Don't leave it more than ${LEASH} m behind!`);
    return true;
  }

  private mount() {
    const p = this.ctx.player()!;
    const h = this.mine!;
    this.riding = true;
    p.mode = "boat"; // the controller stands still; we carry the rider
    p.setCollisionEnabled(false);
    const cam = this.ctx.cam();
    if (cam) cam.distance = Math.max(cam.distance, 7);
    h.speed = 0;
    h.vy = 0;
    const w = this.ctx.physics.world;
    this.collider ??= w.createCollider(R.ColliderDesc.ball(0.55).setTranslation(h.pos.x, h.pos.y + 0.75, h.pos.z));
    this.collider.setTranslation({ x: h.pos.x, y: h.pos.y + 0.75, z: h.pos.z });
    this.collider.setEnabled(true);
    if (!this.kcc) {
      this.kcc = w.createCharacterController(0.05);
      this.kcc.setUp({ x: 0, y: 1, z: 0 });
      this.kcc.setMaxSlopeClimbAngle((42 * Math.PI) / 180);
      this.kcc.enableAutostep(0.5, 0.3, false);
      this.kcc.enableSnapToGround(0.6);
    }
  }

  /** Get down beside the horse (Space; also on respawn, or when it dies under you). */
  dismount() {
    if (!this.riding) return;
    this.riding = false;
    this.collider?.setEnabled(false);
    const p = this.ctx.player();
    const h = this.mine;
    if (!p) return;
    p.mode = "walk";
    p.setCollisionEnabled(true);
    const cam = this.ctx.cam();
    if (cam) cam.distance = Math.min(cam.distance, 6);
    if (h) {
      // step off on the left side
      const sx = h.pos.x - Math.cos(h.yaw) * 1.3, sz = h.pos.z + Math.sin(h.yaw) * 1.3;
      p.teleport(sx, Math.max(this.ctx.heightAt(sx, sz), h.pos.y) + 0.15, sz);
      h.speed = 0;
    }
  }

  private returnHorse(msg: string) {
    const h = this.mine, s = this.home;
    if (h) this.removeHorse(h);
    this.mine = null;
    this.home = null;
    this.ctx.hud()?.toast(msg);
    if (s) this.restock(s);
  }

  private kill(msg: string) {
    const h = this.mine;
    if (!h || h.dead) return;
    if (this.riding) this.dismount();
    h.dead = 0.001;
    h.speed = 0;
    this.play(h, "Death");
    this.ctx.hud()?.toast(msg);
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number, input: Input) {
    const p = this.ctx.player();
    if (!p) return;
    // stables come up as you approach their village
    for (const s of this.stables) if (!s.built && Math.hypot(s.x - p.pos.x, s.z - p.pos.z) < 420) void this.buildStable(s);
    for (const s of this.stables) {
      if (s.group) s.group.visible = Math.hypot(s.x - p.pos.x, s.z - p.pos.z) < 900;
      const d = s.display;
      if (!d) continue;
      const near = Math.hypot(d.pos.x - p.pos.x, d.pos.z - p.pos.z) < 140;
      d.root.visible = near;
      if (near) d.mixer.update(dt);
    }
    const h = this.mine;
    if (!h) return;
    if (h.dead) {
      h.dead += dt;
      h.mixer.update(dt);
      if (h.dead > 6) {
        const s = this.home;
        this.removeHorse(h);
        this.mine = null;
        this.home = null;
        if (s) this.restock(s);
      }
      return;
    }
    if (this.riding) {
      if (p.mode !== "boat") {
        // something else took over the player (a respawn, a fling …): you've come off
        this.riding = false;
        this.collider?.setEnabled(false);
      } else {
        if (!input.suspended && (input.pressed("Space") || input.padPressed.a)) this.dismount();
        else this.ride(dt, input, h, p);
      }
    }
    if (!this.riding) {
      h.speed = 0;
      h.pos.y = this.ctx.heightAt(h.pos.x, h.pos.z);
      const d = Math.hypot(h.pos.x - p.pos.x, h.pos.z - p.pos.z);
      if (d > LEASH) return this.kill("💀 You left your horse too far behind. It has died.");
      if (d > WARN && !this.warned) {
        this.warned = true;
        this.ctx.hud()?.toast(`🐎 Your horse is restless. Don't wander more than ${LEASH} m from it.`);
      } else if (d < WARN - 10) this.warned = false;
      // strike it and it dies
      const held = this.ctx.inv()?.held;
      if (held && STRIKE.has(held) && !input.suspended && input.pressed("Mouse0") && d < 2.8) {
        const cam = this.ctx.cam();
        const fx = cam ? -Math.sin(cam.yaw) : 0, fz = cam ? -Math.cos(cam.yaw) : 0;
        const dx = (h.pos.x - p.pos.x) / (d || 1), dz = (h.pos.z - p.pos.z) / (d || 1);
        if (!cam || fx * dx + fz * dz > 0.4) return this.kill("💀 You struck your horse… it collapses and dies.");
      }
      this.play(h, "Idle");
    }
    this.place(h);
    h.mixer.update(dt);
    h.root.visible = Math.hypot(h.pos.x - p.pos.x, h.pos.z - p.pos.z) < 160;
  }

  /** WASD on horseback: W/S urge on and rein in, A/D turn, Shift gallops. */
  private ride(dt: number, input: Input, h: Horse, p: PlayerController) {
    const ax = input.suspended ? { x: 0, y: 0 } : input.moveAxis();
    const gallop = input.isDown("ShiftLeft") || input.isDown("ShiftRight") || input.pad.lb;
    const want = ax.y > 0.1 ? (gallop ? SPEED.gallop : SPEED.trot) * ax.y : ax.y < -0.1 ? -SPEED.back : 0;
    const accel = want > h.speed ? (gallop ? 6 : 4) : 9;
    h.speed += THREE.MathUtils.clamp(want - h.speed, -accel * dt, accel * dt);
    const turn = h.speed > 9 ? 1.5 : 2.3;
    h.yaw -= ax.x * turn * dt * (h.speed < -0.1 ? -1 : 1);
    // move with collisions (walls, fences, rocks) and refuse to wade into deep water
    const fx = Math.sin(h.yaw), fz = Math.cos(h.yaw);
    let dx = fx * h.speed * dt, dz = fz * h.speed * dt;
    const ahead = this.ctx.heightAt(h.pos.x + fx * 1.6 * Math.sign(h.speed || 1), h.pos.z + fz * 1.6 * Math.sign(h.speed || 1));
    if (ahead < -0.7 && Math.abs(h.speed) > 0.1) {
      dx = dz = 0;
      h.speed *= 0.5;
    }
    h.vy = Math.max(-25, h.vy - 22 * dt);
    const c = this.collider!;
    c.setTranslation({ x: h.pos.x, y: h.pos.y + 0.75, z: h.pos.z });
    this.kcc!.computeColliderMovement(c, { x: dx, y: h.vy * dt, z: dz });
    const mv = this.kcc!.computedMovement();
    if (this.kcc!.computedGrounded() && h.vy < 0) h.vy = 0;
    h.pos.x += mv.x;
    h.pos.z += mv.z;
    h.pos.y += mv.y;
    const gh = this.ctx.heightAt(h.pos.x, h.pos.z);
    if (h.pos.y < gh - 0.05) {
      h.pos.y = gh;
      h.vy = 0;
    }
    // a blocked horse stops instead of running on the spot
    if (dt > 0 && Math.abs(h.speed) > 1 && Math.hypot(mv.x, mv.z) < Math.abs(h.speed) * dt * 0.25) h.speed *= 0.8;
    c.setTranslation({ x: h.pos.x, y: h.pos.y + 0.75, z: h.pos.z });
    const s = Math.abs(h.speed);
    if (s < 0.3) this.play(h, "Idle");
    else if (s < 4.2) this.play(h, h.actions.has("WalkSlow") ? "WalkSlow" : "Walk", Math.max(0.5, s / 3));
    else if (s < 9) this.play(h, "Walk", s / 5);
    else this.play(h, "Run", s / 12);
    // hooves
    this.hoofT -= dt * s;
    if (s > 0.5 && this.hoofT <= 0) {
      this.hoofT = s > 9 ? 2.6 : 1.6;
      this.ctx.audio.footstep("wood", s > 9 ? 0.9 : 0.6);
    }
    // the rider sits in the saddle
    const seat = new THREE.Vector3(fx * 0.42, SADDLE, fz * 0.42).add(h.pos);
    p.pos.copy(seat);
    p.renderPos.copy(seat);
    p.yaw = h.yaw + Math.PI;
    p.anim = "sit";
    p.speed = 0;
    p.body.setNextKinematicTranslation({ x: seat.x, y: seat.y + 0.85, z: seat.z });
  }

  /** Back on the title screen: send any horse home. */
  reset() {
    if (this.riding) this.dismount();
    if (this.mine) {
      const s = this.home;
      this.removeHorse(this.mine);
      this.mine = null;
      this.home = null;
      if (s) this.restock(s);
    }
  }
}
