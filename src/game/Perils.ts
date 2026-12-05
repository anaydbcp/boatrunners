// The sea's perils, out where the pirates aren't the only danger:
//
// - Typhoons: now and then one tracks across the sea from the east (a pure function of the shared clock, so
//   everyone sees the same storm). Inside it the sea runs huge, the wind shoves your ship round the eye, lightning
//   strikes masts, and small boats are swamped.
// - Whirlpools: three spots in the strait that spin up for a few minutes at a time, dragging boats in and grinding
//   their hulls at the centre. Crowd on sail (Shift) to break free.
// - Ghost ships: after dark, pale ships of the drowned sail their circles far out, firing spectral shot at anyone
//   who comes near. Sink one (everyone who sees the cannonballs keeps the same count) for her cursed cargo.
// - The kraken: in its deep-water lairs it rises round a passing ship, tentacles slamming the deck and dragging
//   her to a stop. Shoot or cut every tentacle (cannon, spear, sword from the deck) and it slinks back down.
//
// Who reports what: the driver of a boat reports damage to her (hull messages), as everywhere else. A kraken
// attack is started by the driver's client and told to everyone ("ev"); melee hits on tentacles are told too
// (cannonballs everyone simulates anyway).
import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { ClientMsg } from "../../shared/protocol";
import { CANNON_SPEED } from "../../shared/ships";
import { ITEMS, type ItemId } from "../../shared/items";
import type { Assets } from "../assets/Assets";
import type { Boat } from "../boats/Boat";
import { waveHeight } from "../world/waves";
import type { GameAudio } from "./Audio";
import type { HarvestFx } from "./HarvestFx";
import type { Inventory } from "./Inventory";
import { GHOST_SHOT, type Naval } from "./Naval";
import type { Hud } from "../ui/Hud";

export interface PerilsHost {
  scene: THREE.Scene;
  assets: Assets;
  audio: GameAudio;
  /** shared world clock (ms) */
  now(): number;
  /** which night it is (changes at noon) */
  nightKey(): number;
  night(): number;
  myId(): string;
  me(): THREE.Vector3 | null;
  swimming(): boolean;
  /** the boat I'm driving / riding in */
  myBoat(): Boat | null;
  myRide(): Boat | null;
  boats(): Map<string, Boat>;
  naval(): Naval | null;
  hud(): Hud | null;
  fx(): HarvestFx | null;
  inv(): Inventory | null;
  send(m: ClientMsg): void;
  lightning(delay: number): void;
  hurtMe(dmg: number, from: THREE.Vector3): void;
  /** a boat I drive got flipped (small boats in a whirlpool's eye) */
  capsize?(b: Boat): void;
}

const ss = THREE.MathUtils.smoothstep;
function hash(a: number, b: number) {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return s - Math.floor(s);
}
const dirName = (dx: number, dz: number) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((Math.atan2(dx, -dz) / (Math.PI * 2)) * 8 + 8)) % 8];

function softDot(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.45, "rgba(255,255,255,0.7)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ------------------------------------------------------------------ typhoons

const TY_SLOT = 40 * 60_000;
const TY_LIFE = 22 * 60_000;
/** radius of the eye wall (m); its weather reaches about twice that */
export const TY_R = 330;

export interface Typhoon {
  id: number;
  x: number;
  z: number;
  /** heading (m/s) */
  vx: number;
  vz: number;
  /** 0 … 1 as it builds and blows itself out */
  power: number;
}

/** The typhoon at shared time `ms`, if one is out (about two slots in three; it crosses from the open sea in the
 * east to die on the mainland coast). */
export function typhoonAt(ms: number): Typhoon | null {
  const i = Math.floor(ms / TY_SLOT);
  if (hash(i, 3.1) < 0.35) return null;
  const start = i * TY_SLOT + hash(i, 7.7) * (TY_SLOT - TY_LIFE);
  const f = (ms - start) / TY_LIFE;
  if (f < 0 || f > 1) return null;
  const z0 = -2600 + hash(i, 1.3) * 4200, z1 = z0 + (hash(i, 2.9) - 0.5) * 1600;
  const x0 = 3600, x1 = -1000;
  return { id: i, x: x0 + (x1 - x0) * f, z: z0 + (z1 - z0) * f, vx: (x1 - x0) / (TY_LIFE / 1000), vz: (z1 - z0) / (TY_LIFE / 1000), power: ss(f, 0, 0.08) * (1 - ss(f, 0.88, 1)) };
}

/** How hard the typhoon blows at (x, z): 0 … 1. */
export function typhoonK(ty: Typhoon | null, x: number, z: number) {
  if (!ty) return 0;
  return ty.power * (1 - ss(Math.hypot(x - ty.x, z - ty.z), TY_R * 0.6, TY_R * 2.2));
}

// ------------------------------------------------------------------ whirlpools

export const WHIRLPOOLS = [
  { name: "Vực Xoáy", x: 700, z: -900 },
  { name: "Mắt Rồng", x: -500, z: 700 },
  { name: "Cửa Tử", x: -1000, z: -1300 },
];
const WP_R = 50, WP_CORE = 9, WP_CYCLE = 12 * 60_000, WP_ON = 7 * 60_000;
/** How strongly whirlpool `i` is spinning at shared time `ms` (0 … 1). */
export function whirlPower(i: number, ms: number) {
  const f = (((ms + i * 4 * 60_000) % WP_CYCLE) + WP_CYCLE) % WP_CYCLE;
  if (f > WP_ON) return 0;
  return ss(f, 0, 30_000) * (1 - ss(f, WP_ON - 30_000, WP_ON));
}

// ------------------------------------------------------------------ ghost ships

const GHOST_ROUTES = [
  { cx: 900, cz: -200, r: 380, speed: 5 },
  { cx: 500, cz: 1700, r: 550, speed: 5.5 },
  { cx: 400, cz: -2600, r: 450, speed: 5 },
];
const GHOST_HP = 380;
const GHOST_RANGE = 140;

interface Ghost {
  obj: THREE.Group;
  mats: THREE.MeshStandardMaterial[];
  mixers: THREE.AnimationMixer[];
  light: THREE.PointLight;
  /** hull box in her own frame (bow +z) */
  cx: number;
  cz: number;
  hx: number;
  hz: number;
  deck: number;
  hp: number;
  night: number;
  myHits: number;
  /** sinking: seconds since she broke up (null afloat) */
  sinking: number | null;
  down: boolean;
  reload: number;
  told: number;
  pose: { x: number; z: number; yaw: number };
}

// ------------------------------------------------------------------ the kraken

export const LAIRS = [
  { x: 2300, z: -300 },
  { x: 1100, z: 2300 },
  { x: -200, z: -3100 },
];
const LAIR_R = 280;
const TENT_HP = 55;

interface Tentacle {
  obj: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  idle: THREE.AnimationAction | null;
  attack: THREE.AnimationAction | null;
  /** boat-local ring spot (y unused) */
  at: THREE.Vector3;
  hp: number;
  rise: number;
  dead: number;
  slamAt: number;
}

interface Kraken {
  boatId: string;
  lair: number;
  tents: Tentacle[];
  t: number;
  nextSlam: number;
  done: boolean;
  /** who drives her (simulates the slams) */
  local: boolean;
}

export class Perils {
  private dot = softDot();
  private ty: Typhoon | null = null;
  private tyGroup = new THREE.Group();
  private tySprites: { s: THREE.Sprite; a: number; r: number; y: number; spin: number }[] = [];
  private tyTold = -1;
  private tyNear = false;
  private strikeT = 0;
  // whirlpools
  private whirls: { mesh: THREE.Mesh; u: { uTime: { value: number }; uPower: { value: number } } }[] = [];
  private whirlOwed = 0;
  private whirlSend = 0;
  private whirlTold = 0;
  private mistT = 0;
  // ghosts
  private ghosts: (Ghost | null)[] = GHOST_ROUTES.map(() => null);
  private ghostLoading = false;
  // kraken
  private tentGltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] } | null = null;
  private tentScale = 1;
  private krakens = new Map<string, Kraken>();
  private lairCd = new Map<number, number>();
  private inLair = 0;
  // ui
  private warnEl: HTMLElement;
  private warnText = "";
  /** which warning is up ("" none), when it was put up, and whether it stays until it no longer applies */
  private warnKind = "";
  private warnAt = 0;

  constructor(private h: PerilsHost) {
    h.scene.add(this.tyGroup);
    this.tyGroup.visible = false;
    // the cloud wall: dark, heaped cloud wheeling round the eye (the sprites ignore the fog so it looms from afar)
    for (let i = 0; i < 150; i++) {
      const curtain = i >= 110; // grey sheets of rain hanging from the cloud
      const dark = curtain ? 0.32 + Math.random() * 0.1 : 0.14 + Math.random() * 0.16;
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.dot, color: new THREE.Color(dark, dark * 1.05, dark * 1.15), transparent: true, opacity: 0.9, depthWrite: false, fog: false }));
      const size = curtain ? 110 + Math.random() * 60 : 170 + Math.random() * 190;
      if (curtain) s.scale.set(size, 260, 1);
      else s.scale.set(size, size * 0.65, 1);
      this.tyGroup.add(s);
      this.tySprites.push({ s, a: Math.random() * Math.PI * 2, r: TY_R * (curtain ? 0.8 + Math.random() * 0.5 : 0.7 + Math.random() * 0.8), y: curtain ? 90 : 60 + Math.random() * 190, spin: 0.012 + Math.random() * 0.01 });
    }
    // whirlpools: a spiral of foam laid on the sea
    for (const w of WHIRLPOOLS) {
      const u = { uTime: { value: 0 }, uPower: { value: 0 } };
      const mat = new THREE.ShaderMaterial({
        uniforms: u,
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */ `
          uniform float uTime; uniform float uPower; varying vec2 vP;
          void main(){
            float r = length(vP) / ${WP_R.toFixed(1)};
            if (r > 1.0) discard;
            float a = atan(vP.y, vP.x);
            float arms = sin(a * 4.0 + log(r + 0.02) * 7.0 + uTime * 2.4);
            float foam = smoothstep(0.15, 0.85, arms) * (1.0 - smoothstep(0.75, 1.0, r));
            float trough = (1.0 - smoothstep(-0.6, 0.3, arms)) * (1.0 - r);
            float eye = 1.0 - smoothstep(0.0, 0.22, r);
            vec3 col = mix(vec3(0.03, 0.17, 0.26), vec3(0.93, 0.98, 1.0), foam);
            col = mix(col, vec3(0.01, 0.04, 0.07), eye);
            float alpha = max(max(foam * 0.9, trough * 0.55), eye * 0.92) * uPower * smoothstep(1.0, 0.8, r);
            gl_FragColor = vec4(col, alpha);
          }`,
      });
      const mesh = new THREE.Mesh(new THREE.CircleGeometry(WP_R, 64), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 19;
      mesh.position.set(w.x, 0, w.z);
      mesh.visible = false;
      h.scene.add(mesh);
      this.whirls.push({ mesh, u });
    }
    this.warnEl = document.createElement("div");
    this.warnEl.className = "peril-warn";
    document.body.appendChild(this.warnEl);
    void this.loadKraken();
  }

  // ================================================================== shared queries

  /** Storm strength the typhoon adds where the camera is (for rain, sky and sea). */
  stormAt(x: number, z: number) {
    return typhoonK(this.ty, x, z);
  }

  /** Extra roughness at (x, z) (small boats swamp in a typhoon). */
  seaExtra = (x: number, z: number) => typhoonK(this.ty, x, z) * 0.55;

  /** Things to mark on charts: the typhoon, whirlpools that are spinning, the kraken's lairs you've met. */
  marks(): { x: number; z: number; icon: string }[] {
    const out: { x: number; z: number; icon: string }[] = [];
    if (this.ty && this.ty.power > 0.1) out.push({ x: this.ty.x, z: this.ty.z, icon: "🌀" });
    const ms = this.h.now();
    WHIRLPOOLS.forEach((w, i) => whirlPower(i, ms) > 0.2 && out.push({ x: w.x, z: w.z, icon: "🌊" }));
    return out;
  }

  // ================================================================== frame

  update(dt: number, t: number) {
    const ms = this.h.now();
    const me = this.h.me();
    this.updateTyphoon(dt, ms, me);
    this.updateWhirlpools(dt, t, ms, me);
    this.updateGhosts(dt, t, ms, me);
    this.updateKraken(dt, t, me);
    this.updateWarn(me, ms);
  }

  private aboard() {
    return this.h.myBoat() ?? this.h.myRide();
  }

  /** Push my boat (only the driver simulates her). */
  private shove(b: Boat, fx: number, fz: number, dt: number) {
    if (b.mode !== "local") return;
    b.body.applyImpulse({ x: fx * dt, y: 0, z: fz * dt }, true);
  }

  private hullHit(b: Boat, dmg: number) {
    this.h.send({ t: "hull", id: b.id, d: -Math.round(dmg * 10) / 10 });
  }

  // ------------------------------------------------------------------ typhoon

  private updateTyphoon(dt: number, ms: number, me: THREE.Vector3 | null) {
    const ty = (this.ty = this.debugTyphoon ?? typhoonAt(ms));
    const cam = me ?? new THREE.Vector3();
    const far = !ty || Math.hypot(ty.x - cam.x, ty.z - cam.z) > 5000;
    this.tyGroup.visible = !far && !!ty && ty.power > 0.02;
    if (ty && this.tyGroup.visible) {
      for (const c of this.tySprites) {
        c.a += c.spin * dt * 6;
        c.s.position.set(ty.x + Math.cos(c.a) * c.r, c.y, ty.z + Math.sin(c.a) * c.r);
        c.s.material.opacity = (c.y === 90 ? 0.45 : 0.9) * ty.power;
      }
    }
    if (!ty || !me) return;
    const d = Math.hypot(me.x - ty.x, me.z - ty.z);
    if (ty.id !== this.tyTold && d < TY_R * 2.2 + 1500 && ty.power > 0.3) {
      this.tyTold = ty.id;
      this.h.hud()?.toast(`🌀 A typhoon is churning in from the ${dirName(ty.x - me.x, ty.z - me.z)}! Its seas will swamp small boats. Run for shelter or ride it out in a big ship.`);
      this.h.audio.thunder(2);
    }
    const k = typhoonK(ty, me.x, me.z);
    this.tyNear = k > 0.05;
    if (k <= 0.05) return;
    // the wind wheels round the eye (anticlockwise) and drags you toward it
    const b = this.h.myBoat();
    if (b && d > 1) {
      const nx = (me.x - ty.x) / d, nz = (me.z - ty.z) / d;
      const F = b.spec.thrust * 0.5 * k;
      this.shove(b, (-nz * 0.9 - nx * 0.25) * F, (nx * 0.9 - nz * 0.25) * F, dt);
    }
    // lightning: some strike the sea, some find a mast
    this.strikeT -= dt;
    if (k > 0.4 && this.strikeT <= 0 && Math.random() < dt * 0.35 * k) {
      this.strikeT = 3;
      this.h.lightning(0.2 + Math.random() * 0.8);
      const boat = this.h.myBoat();
      if (boat && Math.random() < 0.35 * k) {
        const top = boat.group.localToWorld(new THREE.Vector3(0, (boat.spec.box?.[1] ?? 1) * 2 + 4, 0));
        this.h.naval()?.splinter(top);
        this.h.fx()?.burst(top, 0xfff3b0, 18, 6);
        this.hullHit(boat, 14);
        this.h.hud()?.toast("⚡ Lightning strikes your mast! (−14 hull)");
      }
    }
  }

  // ------------------------------------------------------------------ whirlpools

  private updateWhirlpools(dt: number, t: number, ms: number, me: THREE.Vector3 | null) {
    let owed = 0;
    WHIRLPOOLS.forEach((w, i) => {
      const k = whirlPower(i, ms);
      const wh = this.whirls[i];
      const camD = me ? Math.hypot(me.x - w.x, me.z - w.z) : Infinity;
      wh.mesh.visible = k > 0.01 && camD < 900;
      if (!wh.mesh.visible) return;
      wh.u.uTime.value = ms / 1000;
      wh.u.uPower.value = k;
      wh.mesh.position.y = waveHeight(w.x, w.z, t) + 0.25;
      // spray thrown up round the rim
      // a churning ring of white water and spray (it reads from far off, even when the spiral is edge-on)
      this.mistT -= dt;
      if (this.mistT <= 0 && camD < 600) {
        this.mistT = 0.05 / Math.max(0.2, k);
        const a = Math.random() * Math.PI * 2, eye = Math.random() < 0.15;
        const r = eye ? WP_CORE * Math.random() : WP_R * (0.45 + Math.random() * 0.5);
        const y = wh.mesh.position.y + (eye ? 0.5 : 0.1);
        this.h.naval()?.puff(new THREE.Vector3(w.x + Math.cos(a) * r, y, w.z + Math.sin(a) * r), eye ? 0xcfe3ea : 0xf4fbfd, eye ? 3.5 : 2 + Math.random() * 2, eye ? 2.5 : 1.4, eye ? 2.5 : 0.8, 1.6);
      }
      if (!me || camD > WP_R || k < 0.05) return;
      const pull = Math.pow(1 - camD / WP_R, 0.6) * k;
      const nx = (w.x - me.x) / Math.max(1, camD), nz = (w.z - me.z) / Math.max(1, camD);
      const b = this.h.myBoat();
      if (b) {
        // the water itself spirals in (anticlockwise seen from above, faster toward the eye): drag her with it
        const vt = 7 * pull, vi = 3.2 * pull;
        const wx = -nz * vt + nx * vi, wz = nx * vt + nz * vi;
        const v = b.mode === "local" ? b.body.linvel() : { x: 0, z: 0 };
        const F = b.spec.thrust * 0.2;
        this.shove(b, (wx - v.x) * F, (wz - v.z) * F, dt);
        if (b.mode === "local") b.body.applyTorqueImpulse({ x: 0, y: b.spec.turnTorque * 0.6 * pull * dt, z: 0 }, true);
        if (camD < WP_CORE + 3) {
          owed += 9 * k * dt;
          if (b.spec.deck === undefined && b.spec.kind !== "sailboat" && Math.random() < dt * 0.5) this.h.capsize?.(b);
        }
        if (performance.now() - this.whirlTold > 30_000) {
          this.whirlTold = performance.now();
          this.h.hud()?.toast(`🌀 The ${w.name} whirlpool has you! Crowd on sail (Shift) and steer straight out!`);
        }
      } else if (this.h.swimming()) {
        // swimmers are spun about and pulled under at the eye
        this.swimPull = { x: (nx * 0.6 - nz) * 2.6 * pull, z: (nz * 0.6 + nx) * 2.6 * pull };
        if (camD < WP_CORE) this.h.hurtMe(8 * dt * k, new THREE.Vector3(w.x, 0, w.z));
      }
    });
    if (owed > 0) {
      this.whirlOwed += owed;
      this.whirlSend -= dt;
      const b = this.h.myBoat();
      if (b && this.whirlSend <= 0) {
        this.whirlSend = 1;
        this.hullHit(b, this.whirlOwed);
        this.h.naval()?.splinter(b.group.position.clone().setY(b.group.position.y + 0.6));
        this.whirlOwed = 0;
      }
    } else this.whirlOwed = 0;
  }

  /** (testing) a typhoon parked here instead of the forecast's */
  debugTyphoon: Typhoon | null = null;

  /** The whirlpool's pull on a swimmer this frame (m/s), read once by the game. */
  swimPull: { x: number; z: number } | null = null;

  // ------------------------------------------------------------------ ghost ships

  private ghostPose(i: number, ms: number) {
    const r = GHOST_ROUTES[i];
    const a = ((ms / 1000) * r.speed) / r.r + i * 2;
    return { x: r.cx + Math.cos(a) * r.r, z: r.cz + Math.sin(a) * r.r, yaw: Math.atan2(-Math.sin(a), Math.cos(a)) };
  }

  private async loadGhost(i: number) {
    const a = this.h.assets;
    const ship = await a.instance("pirate/ship.glb");
    const skel = await a.gltf("pirate/skeleton.glb").catch(() => null);
    const g = new THREE.Group();
    const inner = new THREE.Group();
    const box = new THREE.Box3().setFromObject(ship);
    const c = box.getCenter(new THREE.Vector3());
    ship.position.set(-c.x, 0, -c.z);
    inner.add(ship);
    inner.scale.setScalar(1.5);
    inner.rotation.y = Math.PI / 2;
    g.add(inner);
    g.updateMatrixWorld(true);
    const hull = new THREE.Box3().setFromObject(inner);
    const mats: THREE.MeshStandardMaterial[] = [];
    const swap = new Map<THREE.Material, THREE.MeshStandardMaterial>();
    const green = new THREE.Color(0x8dffd2);
    const ghostly = (m: THREE.Material) => {
      let gm = swap.get(m);
      if (!gm) {
        const src = m as THREE.MeshStandardMaterial;
        gm = new THREE.MeshStandardMaterial({ color: (src.color?.clone() ?? new THREE.Color(0xffffff)).lerp(green, 0.65), map: src.map ?? null, emissive: 0x6dffc4, emissiveMap: src.map ?? null, emissiveIntensity: 0.75, transparent: true, opacity: 0.6, roughness: 1, side: src.side ?? THREE.FrontSide });
        swap.set(m, gm);
        mats.push(gm);
      }
      return gm;
    };
    const mixers: THREE.AnimationMixer[] = [];
    if (skel) {
      const len = hull.max.z - hull.min.z;
      for (let k = 0; k < 4; k++) {
        const p = cloneSkinned(skel.scene);
        const pb = new THREE.Box3().setFromObject(p);
        p.scale.setScalar(1.8 / Math.max(0.01, pb.max.y - pb.min.y));
        p.position.set((k % 2 ? 1 : -1) * 1.2, hull.min.y + (hull.max.y - hull.min.y) * 0.3, hull.min.z + len * (0.3 + 0.13 * k));
        p.rotation.y = k * 1.7;
        g.add(p);
        const mx = new THREE.AnimationMixer(p);
        const idle = skel.animations.find((cl) => /Idle$/.test(cl.name)) ?? skel.animations[0];
        if (idle) mx.clipAction(idle).play();
        mx.update(Math.random() * 2);
        mixers.push(mx);
      }
    }
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.material = Array.isArray(m.material) ? m.material.map(ghostly) : ghostly(m.material);
      m.castShadow = false;
      m.renderOrder = 20; // see-through: drawn after the sea, or the sea paints over her
    });
    const light = new THREE.PointLight(0x5effc0, 0, 70, 1.4);
    light.position.set(0, hull.max.y * 0.5, 0);
    g.add(light);
    g.visible = false;
    this.h.scene.add(g);
    const len = hull.max.z - hull.min.z, beam = hull.max.x - hull.min.x;
    this.ghosts[i] = {
      obj: g, mats, mixers, light,
      cx: (hull.min.x + hull.max.x) / 2, cz: (hull.min.z + hull.max.z) / 2, hx: beam * 0.42, hz: len * 0.46,
      deck: hull.min.y + (hull.max.y - hull.min.y) * 0.3,
      hp: GHOST_HP, night: -1, myHits: 0, sinking: null, down: false, reload: 3, told: -1, pose: { x: 0, z: 0, yaw: 0 },
    };
  }

  private updateGhosts(dt: number, t: number, ms: number, me: THREE.Vector3 | null) {
    const night = this.h.night();
    const alpha = ss(night, 0.45, 0.75);
    const key = this.h.nightKey();
    if (alpha > 0 && !this.ghostLoading && this.ghosts.some((g) => !g) && me) {
      this.ghostLoading = true;
      void Promise.all(GHOST_ROUTES.map((_, i) => (this.ghosts[i] ? null : this.loadGhost(i)))).finally(() => (this.ghostLoading = false));
    }
    this.ghosts.forEach((g, i) => {
      if (!g) return;
      if (g.night !== key) {
        // a new night: she sails again, whole
        g.night = key;
        g.hp = GHOST_HP;
        g.myHits = 0;
        g.sinking = null;
        g.down = false;
      }
      const p = (g.pose = this.ghostPose(i, ms));
      const camD = me ? Math.hypot(me.x - p.x, me.z - p.z) : Infinity;
      g.obj.visible = alpha > 0.01 && !g.down && camD < 1600;
      if (!g.obj.visible) return;
      let y = waveHeight(p.x, p.z, t) - 1.7 + Math.sin(ms / 900) * 0.25;
      let roll = Math.sin(ms / 1300 + i) * 0.04;
      let a = alpha;
      if (g.sinking !== null) {
        g.sinking += dt;
        const s = g.sinking / 8;
        y -= s * s * 10;
        roll += s * 0.5;
        a *= 1 - s;
        if (Math.random() < dt * 8) this.h.naval()?.puff(new THREE.Vector3(p.x + (Math.random() - 0.5) * 10, y + 4, p.z + (Math.random() - 0.5) * 16), 0x7dffc8, 3, 2, 2.5, 2);
        if (g.sinking >= 8) g.down = true;
      }
      g.obj.position.set(p.x, y, p.z);
      g.obj.rotation.set(Math.sin(ms / 1100) * 0.03, p.yaw, roll, "YXZ");
      g.obj.updateMatrixWorld(true);
      for (const m of g.mats) m.opacity = 0.6 * a;
      g.light.intensity = 40 * a;
      if (camD < 260) for (const m of g.mixers) m.update(dt);
      if (g.sinking !== null || !me) return;
      if (camD < 420 && g.told !== key) {
        g.told = key;
        this.h.hud()?.toast("👻 A ghost ship glides out of the dark, crewed by the drowned… Its shot is cold as the grave. Sink it for its cursed cargo!");
        this.h.audio.thunder(0.3);
      }
      // her guns: only at the ship I'm driving (each driver's own client does the shooting at them)
      const b = this.h.myBoat();
      g.reload -= dt;
      if (b && camD < GHOST_RANGE && g.reload <= 0 && alpha > 0.5) {
        g.reload = 6.5 + Math.random() * 2;
        const local = g.obj.worldToLocal(b.group.position.clone());
        const side = Math.sign(local.x - g.cx) || 1;
        for (let n = 0; n < 3; n++) window.setTimeout(() => this.ghostShot(g, side, n, b), n * 260);
      }
    });
  }

  private ghostShot(g: Ghost, side: number, n: number, b: Boat) {
    if (g.sinking !== null || !g.obj.visible) return;
    const o = g.obj.localToWorld(new THREE.Vector3(g.cx + side * (g.hx + 0.4), g.deck + 1, g.cz + (n - 1) * 2.4));
    const tp = b.group.position;
    const D = Math.hypot(tp.x - o.x, tp.z - o.z);
    const v0 = CANNON_SPEED * 0.9;
    const theta = 0.5 * Math.asin(Math.min(1, (9.8 * D) / (v0 * v0))) + (Math.random() - 0.5) * 0.05;
    const yaw = Math.atan2(tp.x - o.x, tp.z - o.z) + (Math.random() - 0.5) * (0.07 + D / 1600);
    const v = new THREE.Vector3(Math.sin(yaw) * Math.cos(theta), Math.sin(theta), Math.cos(yaw) * Math.cos(theta)).multiplyScalar(v0);
    this.h.naval()?.fire(o, v, GHOST_SHOT, false);
  }

  /** A ghost ship broke up (told by whoever sank her). */
  private ghostSunk(i: number, night: number) {
    const g = this.ghosts[i];
    if (!g || g.night !== night || g.sinking !== null || g.down) return;
    g.hp = 0;
    g.sinking = 0;
    const me = this.h.me();
    if (me && Math.hypot(me.x - g.pose.x, me.z - g.pose.z) < 600) this.h.hud()?.toast("👻 The ghost ship shrieks and comes apart in green mist!");
    if (g.myHits > 0) {
      const r = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
      this.give([["coin", r(110, 190)], ["pearl", r(1, 2)], ["cannonball", r(4, 8)], ["iron_ingot", r(1, 3)]], "👻 Cursed cargo washes up around your hull!");
    }
  }

  // ------------------------------------------------------------------ the kraken

  private async loadKraken() {
    const g = await this.h.assets.gltf("pirate/tentacle.glb").catch(() => null);
    if (!g) return;
    this.tentGltf = g;
    const b = new THREE.Box3().setFromObject(g.scene);
    this.tentScale = 7.5 / Math.max(0.01, b.max.y - b.min.y);
  }

  private makeTentacle(at: THREE.Vector3): Tentacle | null {
    const g = this.tentGltf;
    if (!g) return null;
    const inner = cloneSkinned(g.scene);
    inner.scale.setScalar(this.tentScale * (0.85 + Math.random() * 0.3));
    inner.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.frustumCulled = false;
      }
    });
    const obj = new THREE.Group();
    obj.add(inner);
    this.h.scene.add(obj);
    const mixer = new THREE.AnimationMixer(inner);
    const clip = (re: RegExp) => g.animations.find((c) => re.test(c.name)) ?? null;
    const idleC = clip(/Tentacle_Idle/), atkC = clip(/Tentacle_Attack\|/) ?? clip(/Attack/);
    const idle = idleC ? mixer.clipAction(idleC) : null;
    const attack = atkC ? mixer.clipAction(atkC) : null;
    if (attack) {
      attack.setLoop(THREE.LoopOnce, 1);
      attack.clampWhenFinished = false;
    }
    idle?.play();
    mixer.update(Math.random() * 3);
    return { obj, mixer, idle, attack, at, hp: TENT_HP, rise: 0, dead: 0, slamAt: 0 };
  }

  /** The kraken rises round boat `id` (lair `lair`). */
  private startKraken(id: string, lair: number, local: boolean) {
    const b = this.h.boats().get(id);
    if (!b || this.krakens.has(id) || !this.tentGltf) return;
    const [hx, , hz] = b.spec.box ?? [b.spec.radius, b.spec.halfHeight, b.spec.radius];
    const tents: Tentacle[] = [];
    for (let k = 0; k < 6; k++) {
      const side = k % 2 ? 1 : -1;
      const z = (Math.floor(k / 2) - 1) * hz * 0.6;
      const t = this.makeTentacle(new THREE.Vector3(side * (hx + 2.2), 0, z));
      if (t) tents.push(t);
    }
    this.krakens.set(id, { boatId: id, lair, tents, t: 0, nextSlam: 3, done: false, local });
    this.lairCd.set(lair, Date.now() + 15 * 60_000);
    const aboard = this.aboard();
    if (aboard?.id === id) this.h.hud()?.toast("🐙 KRAKEN! Tentacles burst from the sea around your ship! Shoot them or cut them from the deck (spear, sword)!");
    this.h.audio.splash(true);
    this.h.audio.thunder(0.1);
  }

  private endKraken(k: Kraken, beaten: boolean) {
    if (k.done) return;
    k.done = true;
    for (const t of k.tents) t.hp = Math.min(t.hp, 0);
    const me = this.h.me();
    const b = this.h.boats().get(k.boatId);
    const near = !!(me && b && b.group.position.distanceTo(me) < 90);
    if (beaten && near) {
      const r = (a: number, c: number) => a + Math.floor(Math.random() * (c - a + 1));
      this.give([["coin", r(160, 260)], ["pearl", r(2, 3)], ["rope", r(2, 4)]], "🐙 The kraken lets go and sinks back into the black water! Something glitters in the foam:");
    } else if (near) this.h.hud()?.toast("🐙 The tentacles slide back under. You've escaped the kraken… for now.");
  }

  private updateKraken(dt: number, t: number, me: THREE.Vector3 | null) {
    // a new attack? (my ship, deep in a lair, now and then)
    const b = this.h.myBoat();
    if (b && me && !this.krakens.has(b.id) && this.tentGltf) {
      const lair = LAIRS.findIndex((l) => Math.hypot(l.x - me.x, l.z - me.z) < LAIR_R);
      if (lair >= 0 && (this.lairCd.get(lair) ?? 0) < Date.now()) {
        this.inLair += dt;
        if (this.inLair > 5 && Math.random() < dt * 0.2) {
          this.inLair = 0;
          this.startKraken(b.id, lair, true);
          this.h.send({ t: "ev", k: "kraken", a: [lair], s: b.id });
        }
      } else this.inLair = 0;
    }
    for (const [id, k] of this.krakens) {
      const boat = this.h.boats().get(id);
      k.t += dt;
      if (!boat) {
        this.disposeKraken(k);
        this.krakens.delete(id);
        continue;
      }
      const live = k.tents.filter((x) => x.hp > 0);
      if (!k.done) {
        const l = LAIRS[k.lair];
        if (!live.length) {
          this.endKraken(k, true);
          if (k.local) this.h.send({ t: "ev", k: "kraken_end", a: [1], s: id });
        } else if (k.local && Math.hypot(boat.group.position.x - l.x, boat.group.position.z - l.z) > LAIR_R + 160) {
          this.endKraken(k, false);
          this.h.send({ t: "ev", k: "kraken_end", a: [0], s: id });
        }
      }
      // the driver: tentacles slam the deck and hold her back
      if (k.local && !k.done && boat.mode === "local") {
        const v = boat.body.linvel();
        const hold = Math.max(0, 1 - dt * 0.22 * live.length);
        boat.body.setLinvel({ x: v.x * hold, y: v.y, z: v.z * hold }, true);
        k.nextSlam -= dt;
        if (k.nextSlam <= 0 && live.length) {
          k.nextSlam = 3.5 + Math.random() * 2.5;
          const tt = live[Math.floor(Math.random() * live.length)];
          this.slam(tt, boat, true);
          this.h.send({ t: "ev", k: "slam", a: [k.tents.indexOf(tt)], s: id });
        }
      }
      let alive = false;
      for (const tt of k.tents) {
        if (tt.hp > 0 && !k.done) tt.rise = Math.min(1, tt.rise + dt / 1.8);
        else {
          tt.dead += dt;
          tt.rise = Math.max(0, tt.rise - dt / 1.6);
        }
        if (tt.rise > 0) alive = true;
        const w = boat.group.localToWorld(tt.at.clone());
        const sy = waveHeight(w.x, w.z, t);
        tt.obj.position.set(w.x, sy - 0.6 - (1 - tt.rise) * 9, w.z);
        // face the ship
        const c = boat.group.position;
        tt.obj.rotation.set(0, Math.atan2(c.x - w.x, c.z - w.z), 0);
        tt.obj.visible = tt.rise > 0.01;
        tt.mixer.update(dt);
        if (tt.slamAt > 0 && performance.now() > tt.slamAt) {
          tt.slamAt = 0;
          const hitAt = boat.group.localToWorld(new THREE.Vector3(tt.at.x * 0.35, (boat.spec.box?.[1] ?? 0.5) * 2, tt.at.z));
          this.h.naval()?.splinter(hitAt);
          this.h.audio.crunch();
          if (k.local && boat.mode === "local") {
            this.hullHit(boat, 11);
            boat.body.applyImpulse({ x: 0, y: -boat.spec.thrust * 0.12, z: 0 }, true);
          }
        }
      }
      if (k.done && !alive) {
        this.disposeKraken(k);
        this.krakens.delete(id);
      }
    }
  }

  private slam(tt: Tentacle, boat: Boat, local: boolean) {
    if (tt.attack) {
      tt.attack.reset().play();
      tt.idle?.crossFadeTo(tt.attack, 0.15, false);
      window.setTimeout(() => {
        tt.attack?.crossFadeTo(tt.idle!, 0.3, false);
        tt.idle?.reset().play();
      }, (tt.attack.getClip().duration || 1.2) * 1000);
    }
    tt.slamAt = performance.now() + 550;
    void boat;
    void local;
  }

  private hurtTentacle(k: Kraken, tt: Tentacle, dmg: number) {
    if (tt.hp <= 0 || k.done) return;
    tt.hp -= dmg;
    const p = tt.obj.position.clone().setY(tt.obj.position.y + 3);
    this.h.fx()?.burst(p, 0x5a2d6a, 10, 4);
    if (tt.hp <= 0) {
      for (let i = 0; i < 5; i++) this.h.naval()?.puff(p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2, -i * 0.6, (Math.random() - 0.5) * 2)), 0x1a1030, 2.5, 2, 0.5, 2.2);
      this.h.audio.splash(true);
      const left = k.tents.filter((x) => x.hp > 0).length;
      const aboard = this.aboard();
      if (aboard?.id === k.boatId && left) this.h.hud()?.pickup(`🐙 Severed a tentacle! ${left} left`);
    }
  }

  private disposeKraken(k: Kraken) {
    for (const t of k.tents) {
      t.mixer.stopAllAction();
      t.obj.removeFromParent();
    }
  }

  /** Spear / sword swung from `pos` along `dir`: does it hit a tentacle? */
  melee(pos: THREE.Vector3, dir: THREE.Vector3, range: number, dmg: number): boolean {
    for (const k of this.krakens.values())
      for (let i = 0; i < k.tents.length; i++) {
        const tt = k.tents[i];
        if (tt.hp <= 0 || tt.rise < 0.6) continue;
        const to = tt.obj.position.clone().sub(pos).setY(0);
        const d = to.length();
        if (d > range + 2.2 || (d > 1 && to.normalize().dot(dir) < 0.3)) continue;
        this.hurtTentacle(k, tt, dmg);
        this.h.send({ t: "ev", k: "kraken_hit", a: [i, dmg], s: k.boatId });
        return true;
      }
    return false;
  }

  /** A player's cannonball at `p` (everyone simulates every shot, so everyone agrees on the count). */
  ballHit = (p: THREE.Vector3, mine: boolean): boolean => {
    for (const k of this.krakens.values())
      for (const tt of k.tents) {
        if (tt.hp <= 0 || tt.rise < 0.6) continue;
        const base = tt.obj.position;
        if (Math.hypot(p.x - base.x, p.z - base.z) < 2.4 && p.y > base.y - 1 && p.y < base.y + 8) {
          this.hurtTentacle(k, tt, 22);
          return true;
        }
      }
    for (let i = 0; i < this.ghosts.length; i++) {
      const g = this.ghosts[i];
      if (!g || !g.obj.visible || g.sinking !== null) continue;
      const l = g.obj.worldToLocal(p.clone());
      if (Math.abs(l.x - g.cx) > g.hx + 0.3 || Math.abs(l.z - g.cz) > g.hz + 0.3 || l.y < -2 || l.y > g.deck + 3) continue;
      g.hp -= 22;
      if (mine) {
        g.myHits++;
        this.h.hud()?.pickup(`💥 Hit the ghost ship! (${Math.max(0, Math.ceil((g.hp / GHOST_HP) * 100))}%)`);
      }
      if (g.hp <= 0) {
        if (mine) this.h.send({ t: "ev", k: "ghost_sunk", a: [i, g.night] });
        this.ghostSunk(i, g.night);
      }
      return true;
    }
    return false;
  };

  /** Someone else's word about a peril. */
  onEvent(from: string, k: string, a: number[], s: string | undefined) {
    void from;
    if (k === "kraken" && s) this.startKraken(s, a[0] ?? 0, false);
    else if (k === "kraken_end" && s) {
      const kr = this.krakens.get(s);
      if (kr) this.endKraken(kr, a[0] === 1);
    } else if (k === "kraken_hit" && s) {
      const kr = this.krakens.get(s);
      const tt = kr?.tents[a[0] ?? -1];
      if (kr && tt) this.hurtTentacle(kr, tt, a[1] ?? 0);
    } else if (k === "slam" && s) {
      const kr = this.krakens.get(s);
      const tt = kr?.tents[a[0] ?? -1];
      const b = this.h.boats().get(s);
      if (kr && tt && b) this.slam(tt, b, false);
    } else if (k === "ghost_sunk") this.ghostSunk(a[0] ?? -1, a[1] ?? -1);
  }

  // ------------------------------------------------------------------ helpers

  private give(items: [ItemId, number][], msg: string) {
    const inv = this.h.inv();
    if (!inv) return;
    const got = items.map(([id, n]) => (inv.add(id, n) ? `${ITEMS[id].icon} +${n}` : "")).filter(Boolean);
    this.h.audio.coin();
    this.h.hud()?.toast(`${msg} ${got.join(" ")}`);
  }

  /**
   * The banner under the compass. Real danger (in the eye, caught in a whirlpool) stays up while it lasts; news
   * (typhoon winds, a typhoon on the horizon, a whirlpool ahead) shows for a few seconds when it first applies.
   */
  private updateWarn(me: THREE.Vector3 | null, ms: number) {
    let msg = "", kind = "", sticky = false;
    const ty = this.ty;
    if (me && ty && ty.power > 0.2) {
      const d = Math.hypot(me.x - ty.x, me.z - ty.z);
      if (this.tyNear && d < TY_R * 0.9) [msg, kind, sticky] = ["🌀 In the typhoon! The wind is wheeling you round the eye: steer hard out of it.", "eye", true];
      else if (this.tyNear) [msg, kind] = ["🌀 Typhoon winds! Heavy seas and lightning.", "winds"];
      else if (d < TY_R * 2.2 + 1400 && this.aboard()) [msg, kind] = [`🌀 Typhoon ${((d - TY_R) / 1000).toFixed(1)} km to the ${dirName(ty.x - me.x, ty.z - me.z)}, moving ${dirName(ty.vx, ty.vz)}`, "far"];
    }
    if (!msg && me && this.aboard()) {
      const i = WHIRLPOOLS.findIndex((w, i) => whirlPower(i, ms) > 0.2 && Math.hypot(me.x - w.x, me.z - w.z) < WP_R * 3);
      if (i >= 0) {
        const w = WHIRLPOOLS[i];
        if (Math.hypot(me.x - w.x, me.z - w.z) < WP_R) [msg, kind, sticky] = [`🌀 Caught in the ${w.name} whirlpool! Crowd on sail (Shift) and steer straight out!`, `wc${i}`, true];
        else [msg, kind] = [`🌊 The ${w.name} whirlpool is spinning just ahead. Keep clear!`, `wn${i}`];
      }
    }
    const now = performance.now();
    if (kind !== this.warnKind) {
      this.warnKind = kind;
      this.warnAt = now;
    }
    // news fades after 6 s and comes back only once something changes
    if (msg && !sticky && now - this.warnAt > 6000) msg = "";
    if (msg !== this.warnText) {
      if (msg) this.warnEl.textContent = msg; // (keep the old text while it fades out)
      this.warnText = msg;
      this.warnEl.classList.toggle("show", !!msg);
    }
  }

  dispose() {
    this.tyGroup.removeFromParent();
    for (const w of this.whirls) w.mesh.removeFromParent();
    for (const g of this.ghosts) g?.obj.removeFromParent();
    for (const k of this.krakens.values()) this.disposeKraken(k);
    this.warnEl.remove();
  }
}
