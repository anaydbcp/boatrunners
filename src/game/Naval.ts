// Naval combat: cannonballs, hull damage, and pirate ships that fight back.
//
// - Cannonballs are simulated by everyone who sees them (a "fire" message carries origin + muzzle velocity). Hits
//   are decided by whoever has a stake: the driver of a boat reports pirate shot hitting it (hull message to the
//   server), the shooter reports their own shot hitting a pirate ship (to the wildlife host).
// - Pirate ships that turn on someone are simulated by the wildlife host ("hunters"): chase, come about to bring a
//   broadside to bear, fire, flee or strike their colours when beaten, and sink some minutes later. Everyone else
//   follows the host's snapshot rows (sent with the wildlife's, ids from HUNTER_ID).
// - When a pirate ship comes near your boat you get to choose: engage (she comes at you) or disengage (30%: she
//   chases you for two minutes anyway; there's a countdown at the top of the screen).
// - A struck ship can be boarded: her crew fights on the deck, the captain's chest is by the stern, and a galleon
//   can be sailed away as your own.
import * as THREE from "three";
import type { ClientMsg, Vec3 } from "../../shared/protocol";
import { CANNONBALL_DMG, CANNON_SPEED, PIRATE_CLASS, SHIP_STATS } from "../../shared/ships";
import { HARBOUR } from "../../shared/harbour";
import { ITEMS, type ItemId } from "../../shared/items";
import type { Boat } from "../boats/Boat";
import type { Input } from "../engine/input";
import { PIRATE_SHIPS, type Fleet } from "../world/Fleet";
import { waveHeight } from "../world/waves";
import { roughness } from "../world/seaState";
import type { GameAudio } from "./Audio";
import type { HarvestFx } from "./HarvestFx";
import type { Inventory } from "./Inventory";
import type { WildPlayer, Wildlife } from "./Wildlife";
import type { Hud } from "../ui/Hud";

/** Snapshot row ids for hunters (wildlife ids are far below). */
export const HUNTER_ID = 9000;
const G = 9.8;
/** No pirate comes for you this close to An Vĩnh. */
const SAFE_R = 420;
const CHASE_MS = 120_000;

type Mode = "fight" | "chase" | "flee" | "leave" | "struck" | "sinking" | "rest";
const MODES: Mode[] = ["fight", "chase", "flee", "leave", "struck", "sinking", "rest"];

interface Hunter {
  ship: number;
  cls: number;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  hp: number;
  maxHp: number;
  mode: Mode;
  target: string;
  /** seconds in the current mode */
  timer: number;
  /** port / starboard reload (s) */
  reload: [number, number];
  /** turn and run when badly hurt (decided once) */
  coward: boolean;
  /** chase mode: gives up at this time (ms) */
  until: number;
  /** come alongside from this side */
  approach: number;
  sink: number;
  /** puppet: the host's latest numbers */
  net: { x: number; z: number; yaw: number } | null;
  seen: number;
  /** seconds the target has been missing or out of reach (positions of far players arrive slowly) */
  lost: number;
}

interface Ball {
  p: THREE.Vector3;
  v: THREE.Vector3;
  /** pirate class + 1 (0 = a player's) */
  pirate: number;
  mine: boolean;
  life: number;
  mesh: THREE.Mesh;
}

interface Puff {
  s: THREE.Sprite;
  life: number;
  max: number;
  grow: number;
  rise: number;
}

export interface NavalGame {
  scene: THREE.Scene;
  fleet: () => Fleet | null;
  audio: GameAudio;
  hud: () => Hud | null;
  fx: () => HarvestFx | null;
  inv: () => Inventory | null;
  wildlife: () => Wildlife | null;
  heightAt: (x: number, z: number) => number;
  myId: () => string;
  isHost: () => boolean;
  send: (m: ClientMsg) => void;
  /** shared world clock (ms) */
  now: () => number;
  myBoat: () => Boat | null;
  myRide: () => Boat | null;
  /** walking the deck of the ship I'm aboard (her own frame), or null at the helm / seated / ashore */
  deck: () => { boat: Boat; x: number; z: number } | null;
  /** how stormy it is (0 … 1) */
  storm: () => number;
  boats: () => Map<string, Boat>;
  /** everyone (me first) */
  players: () => WildPlayer[];
  me: () => THREE.Vector3 | null;
  cam: () => { yaw: number; pitch: number } | null;
  hurtMe: (dmg: number, from: THREE.Vector3) => void;
  /** step off my boat onto (x, y, z) */
  leaveBoatTo: (p: THREE.Vector3) => void;
  /** climb into this boat at the oars */
  takeHelm: (b: Boat) => void;
  launchShip: (x: number, z: number, yaw: number) => void;
  /** a player's cannonball at `p`: does it hit something else out here (a ghost ship, a tentacle)? */
  ballHit?: (p: THREE.Vector3, mine: boolean) => boolean;
  /** extra roughness at (x, z) from the sea's perils (a typhoon) */
  seaExtra?: (x: number, z: number) => number;
}

/** Shot from the sea's perils rather than the pirate fleet (fire `pirate` codes; anyone may send these). */
export const GHOST_SHOT = 7;
/** Hull damage a pirate (or ghost) cannonball does. */
function shotDmg(code: number) {
  return code === GHOST_SHOT ? 11 : (PIRATE_CLASS[code - 1]?.dmg ?? 8);
}

const fmt = (n: number) => Math.round(n * 100) / 100;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Pirates are tougher the farther you are from An Vĩnh (1 at home, up to 1.8 in the far waters). */
function strength(x: number, z: number) {
  const d = Math.hypot(x - HARBOUR.x, z - HARBOUR.z0);
  return 1 + THREE.MathUtils.clamp((d - 500) / 1500, 0, 1) * 0.8;
}

function softDot(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.5, "rgba(255,255,255,0.55)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Naval {
  private hunters = new Map<number, Hunter>();
  private balls: Ball[] = [];
  private puffs: Puff[] = [];
  private ballGeo = new THREE.SphereGeometry(0.16, 10, 8);
  private ballMat = new THREE.MeshStandardMaterial({ color: 0x1d1d1f, roughness: 0.45, metalness: 0.6 });
  private ghostBallMat = new THREE.MeshStandardMaterial({ color: 0x9effd6, emissive: 0x3dffb0, emissiveIntensity: 1.6, transparent: true, opacity: 0.8 });
  private dot = softDot();
  /** last positions of players (host: to lead the target) */
  private lastPos = new Map<string, { x: number; z: number; t: number; vx: number; vz: number }>();
  // -- my side of things
  private alert: { ship: number; until: number } | null = null;
  private chase: { ship: number; until: number } | null = null;
  private cooldown = new Map<number, number>();
  private spotT = 0;
  private reload: Record<number, number> = { 1: 0, [-1]: 0 };
  private aimLine: THREE.InstancedMesh;
  private aimRing: THREE.Mesh;
  private speedHist: { t: number; v: number }[] = [];
  private bumpCd = 0;
  private patching = 0;
  /** swamping: hull points the sea has taken but not yet reported, and the warning showing */
  private swamp = { owed: 0, sendIn: 0, shown: "" };
  private seaEl: HTMLElement;
  private sprayT = 0;
  /** struck ships I've seen strike (ship → when, for loot keys) and looted */
  private struckSeen = new Map<number, number>();
  private looted = new Set<string>();
  private boardedFrom: string | null = null;
  /** the deck gun I'm crewing (E at it): the mouse lays it, left click fires, Space stands back */
  private manned: { boat: Boat; gun: [number, number, number] } | null = null;
  get manning() {
    return this.manned;
  }
  /** Stand back from the gun. */
  unman() {
    this.manned = null;
  }
  // -- UI
  private ui: HTMLElement;
  private alertEl: HTMLElement;
  private clockEl: HTMLElement;
  private hullEl: HTMLElement;
  private aimEl: HTMLElement;

  constructor(private g: NavalGame) {
    // the predicted arc: a trail of small glowing beads
    this.aimLine = new THREE.InstancedMesh(new THREE.SphereGeometry(0.16, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffe7a8, transparent: true, opacity: 0.9, depthWrite: false }), 60);
    this.aimLine.frustumCulled = false;
    this.aimLine.count = 0;
    // (see-through things are drawn after the sea, or the sea paints over them)
    this.aimLine.renderOrder = 20;
    this.aimLine.visible = false;
    this.aimRing = new THREE.Mesh(new THREE.RingGeometry(1.6, 2.1, 32), new THREE.MeshBasicMaterial({ color: 0xfff1c8, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide }));
    this.aimRing.rotation.x = -Math.PI / 2;
    this.aimRing.renderOrder = 20;
    this.aimRing.visible = false;
    g.scene.add(this.aimLine, this.aimRing);
    this.ui = document.createElement("div");
    this.ui.className = "naval";
    this.ui.innerHTML = `<div class="naval-alert"></div><div class="naval-clock"></div><div class="naval-sea"></div><div class="naval-aim"></div><div class="hull"><span class="hull-name"></span><div class="hull-bar"><div class="hull-fill"></div></div><span class="hull-num"></span></div>`;
    document.body.appendChild(this.ui);
    this.alertEl = this.ui.querySelector(".naval-alert")!;
    this.clockEl = this.ui.querySelector(".naval-clock")!;
    this.hullEl = this.ui.querySelector(".hull")!;
    this.aimEl = this.ui.querySelector(".naval-aim")!;
    this.seaEl = this.ui.querySelector(".naval-sea")!;
  }

  // ------------------------------------------------------------------ hunters (host sim + puppets)

  private shipName(i: number) {
    const s = this.g.fleet()?.ship(i);
    return s ? PIRATE_SHIPS[s.cls].name : "ship";
  }

  /** (host) ship `i` leaves her route and turns on player `target`. */
  private spawnHunter(i: number, target: string, mode: Mode): Hunter | null {
    const fleet = this.g.fleet();
    const s = fleet?.ship(i);
    if (!fleet || !s) return null;
    let h = this.hunters.get(i);
    if (h) {
      if (h.mode === "struck" || h.mode === "sinking" || h.mode === "rest") return null;
      h.target = target;
      this.setMode(h, mode);
      if (mode === "chase") h.until = this.g.now() + CHASE_MS;
      return h;
    }
    const [x, z, yaw] = fleet.routePose(i, this.g.now());
    const st = PIRATE_CLASS[s.cls];
    const maxHp = Math.round(st.hp * strength(x, z));
    h = { ship: i, cls: s.cls, x, z, yaw, speed: st.speed * 0.6, hp: maxHp, maxHp, mode, target, timer: 0, reload: [2 + Math.random() * 2, 2 + Math.random() * 2], coward: s.cls < 4 && Math.random() < 0.45, until: mode === "chase" ? this.g.now() + CHASE_MS : 0, approach: Math.random() < 0.5 ? 1 : -1, sink: 0, net: null, seen: performance.now(), lost: 0 };
    this.hunters.set(i, h);
    return h;
  }

  private setMode(h: Hunter, mode: Mode) {
    if (h.mode === mode) return;
    const prev = h.mode;
    h.mode = mode;
    h.timer = 0;
    this.onMode(h, prev);
  }

  /** Everyone: what a ship changing mode looks and sounds like from here. */
  private onMode(h: Hunter, prev: Mode) {
    const me = this.g.me();
    const near = me ? Math.hypot(h.x - me.x, h.z - me.z) < 400 : false;
    const name = this.shipName(h.ship);
    const fleet = this.g.fleet();
    if (h.mode === "struck") {
      this.struckSeen.set(h.ship, Date.now());
      fleet?.setChest(h.ship, true);
      fleet?.crewHidden.add(h.ship);
      if (near) {
        this.g.hud()?.toast(`🏳 The pirate ${name} strikes its colours! Pull alongside and board it (E) for the captain's chest.`);
        this.g.audio.coin();
      }
      if (this.chase?.ship === h.ship) this.endChase(null);
    } else if (h.mode === "sinking") {
      if (near) this.g.hud()?.toast(`The ${name} is going down!`);
    } else if (h.mode === "flee" && near) this.g.hud()?.toast(`The ${name} turns tail and runs!`);
    else if (h.mode === "leave" && prev === "chase" && this.chase?.ship === h.ship) this.endChase(`The pirate ${name} gives up the chase.`);
    if (h.mode === "rest" || h.mode === "sinking") {
      fleet?.setChest(h.ship, false);
      if (h.mode === "rest") fleet?.crewHidden.delete(h.ship);
    }
  }

  /** (host) a hit on ship `i` from player `by` (a patrol ship that's shot at turns to fight). */
  applyHit(i: number, dmg: number, by: string) {
    let h: Hunter | null | undefined = this.hunters.get(i);
    if (!h) h = this.spawnHunter(i, by, "fight");
    if (!h || h.mode === "struck" || h.mode === "sinking" || h.mode === "rest") return;
    if (h.mode === "chase" || h.mode === "leave") {
      h.target = by;
      this.setMode(h, "fight");
    }
    h.hp -= dmg;
    if (h.hp <= 0) {
      h.hp = 0;
      h.speed = 0; // dead in the water (her crew stays on her deck)
      this.setMode(h, "struck");
    } else if (h.coward && h.hp < h.maxHp * 0.3 && h.mode === "fight") this.setMode(h, "flee");
  }

  /** (host) someone asked a ship to fight them, chase them, or let them be. */
  onEngage(i: number, from: string, mode: "fight" | "chase" | "off") {
    if (mode === "off") {
      const h = this.hunters.get(i);
      if (!h) return;
      if (h.mode === "struck") this.retire(h); // taken as a prize
      else if (h.mode === "fight" || h.mode === "chase") this.setMode(h, "leave");
      return;
    }
    this.spawnHunter(i, from, mode);
  }

  /** (host) out of sight until her patrol picks up again. */
  private retire(h: Hunter) {
    this.setMode(h, "rest");
    h.hp = h.maxHp;
  }

  /** (host) rows for the snapshot: [id, x, z, yaw, mode, hp, maxHp]. */
  rows(): number[][] {
    return [...this.hunters.values()].map((h) => [HUNTER_ID + h.ship, fmt(h.x), fmt(h.z), fmt(h.yaw), MODES.indexOf(h.mode), Math.ceil(h.hp), h.maxHp]);
  }

  /** (puppet) the host's rows. */
  applyRows(rows: number[][]) {
    const fleet = this.g.fleet();
    for (const [id, x, z, yaw, m, hp, maxHp] of rows) {
      const i = id - HUNTER_ID;
      const s = fleet?.ship(i);
      if (!s) continue;
      let h = this.hunters.get(i);
      if (!h) {
        h = { ship: i, cls: s.cls, x, z, yaw, speed: 0, hp, maxHp, mode: MODES[m] ?? "fight", target: "", timer: 0, reload: [0, 0], coward: false, until: 0, approach: 1, sink: 0, net: null, seen: 0, lost: 0 };
        this.hunters.set(i, h);
        this.onMode(h, "fight");
      }
      h.net = { x, z, yaw };
      h.seen = performance.now();
      h.hp = hp;
      h.maxHp = maxHp;
      const mode = MODES[m] ?? h.mode;
      if (mode !== h.mode) this.setMode(h, mode);
    }
  }

  isHunter(id: number) {
    return id >= HUNTER_ID && id < HUNTER_ID + 256;
  }

  private targetOf(h: Hunter, players: WildPlayer[]) {
    return players.find((p) => p.id === h.target) ?? null;
  }

  /** (host) one hunter's brain. */
  private think(h: Hunter, dt: number, t: number, players: WildPlayer[]) {
    const st = PIRATE_CLASS[h.cls];
    h.timer += dt;
    h.reload[0] -= dt;
    h.reload[1] -= dt;
    const tp = this.targetOf(h, players);
    const nearest = players.reduce((b, p) => Math.min(b, Math.hypot(p.pos.x - h.x, p.pos.z - h.z)), Infinity);
    const far = !tp || Math.hypot(tp.pos.x - h.x, tp.pos.z - h.z) > 700;
    h.lost = far ? h.lost + dt : 0;
    if ((h.mode === "fight" || h.mode === "chase" || h.mode === "flee") && h.lost > 10) this.setMode(h, "leave");
    if (h.mode === "chase" && this.g.now() > h.until) this.setMode(h, "leave");
    let want = h.yaw, speed: number = st.speed;
    if (tp && (h.mode === "fight" || h.mode === "chase")) {
      const dx = tp.pos.x - h.x, dz = tp.pos.z - h.z, d = Math.hypot(dx, dz);
      const bearing = Math.atan2(dx, dz);
      if (d > 80) {
        want = bearing + h.approach * 0.3;
        speed = st.speed * 1.15;
      } else {
        // bring the broadside to bear: target abeam, closing in or standing off to ~45 m
        const a1 = bearing + Math.PI / 2, a2 = bearing - Math.PI / 2;
        const port = Math.abs(wrap(a1 - h.yaw)) < Math.abs(wrap(a2 - h.yaw));
        const close = THREE.MathUtils.clamp((d - 45) / 60, -0.5, 0.5);
        want = port ? a1 - close : a2 + close;
        speed = st.speed * 0.75;
      }
      if (d < 130) this.fireIfBearing(h, tp, d, t);
    } else if (h.mode === "flee" && tp) {
      want = Math.atan2(h.x - tp.pos.x, h.z - tp.pos.z);
      speed = st.speed * 1.1;
      if (Math.hypot(tp.pos.x - h.x, tp.pos.z - h.z) > 320) this.setMode(h, "leave");
    } else if (h.mode === "leave") {
      const p = players.reduce<WildPlayer | null>((b, p) => (!b || Math.hypot(p.pos.x - h.x, p.pos.z - h.z) < Math.hypot(b.pos.x - h.x, b.pos.z - h.z) ? p : b), null);
      if (p) want = Math.atan2(h.x - p.pos.x, h.z - p.pos.z);
      if (nearest > 450 || h.timer > 90) this.retire(h);
    } else if (h.mode === "struck") {
      speed = 0;
      if (h.timer > 240) this.setMode(h, "sinking");
    } else if (h.mode === "sinking") {
      speed = 0;
      h.sink = Math.min(1, h.timer / 10);
      if (h.sink >= 1) this.retire(h);
    } else if (h.mode === "rest") {
      speed = 0;
      // back on patrol once her route has her well out of everyone's sight
      if (h.timer > 300) {
        const [rx, rz] = this.g.fleet()!.routePose(h.ship, this.g.now());
        if (players.every((p) => Math.hypot(p.pos.x - rx, p.pos.z - rz) > 500)) this.hunters.delete(h.ship);
      }
      return;
    }
    this.steer(h, want, speed, dt);
  }

  /** Sail toward `want` (rad) at up to `speed`, turning away from shoals. */
  private steer(h: Hunter, want: number, speed: number, dt: number) {
    const probe = (a: number, d: number) => this.g.heightAt(h.x + Math.sin(a) * d, h.z + Math.cos(a) * d);
    if (speed > 0 && probe(want, 35) > -3) want += probe(want + 0.9, 35) < probe(want - 0.9, 35) ? 0.9 : -0.9;
    const turn = 0.42 - h.cls * 0.035;
    h.yaw = wrap(h.yaw + THREE.MathUtils.clamp(wrap(want - h.yaw), -turn * dt, turn * dt));
    h.speed += THREE.MathUtils.clamp(speed - h.speed, -2 * dt, 1.2 * dt);
    const nx = h.x + Math.sin(h.yaw) * h.speed * dt, nz = h.z + Math.cos(h.yaw) * h.speed * dt;
    if (this.g.heightAt(nx, nz) < -1.5) {
      h.x = nx;
      h.z = nz;
    } else h.speed = 0;
  }

  /** (host) a broadside when the target sits abeam and the guns on that side are loaded. */
  private fireIfBearing(h: Hunter, tp: WildPlayer, d: number, t: number) {
    const st = PIRATE_CLASS[h.cls];
    const tx = (tp.pos.x - h.x) / d, tz = (tp.pos.z - h.z) / d;
    // a ship's starboard (+x in her own frame) in world terms
    const sx = Math.cos(h.yaw), sz = -Math.sin(h.yaw);
    for (const [k, side] of [[0, -1], [1, 1]] as const) {
      if (h.reload[k] > 0 || (sx * tx + sz * tz) * side < 0.85) continue;
      h.reload[k] = st.reload * (0.85 + Math.random() * 0.3);
      const lp = this.lastPos.get(tp.id);
      for (let n = 0; n < st.guns; n++) window.setTimeout(() => this.pirateShot(h, side, n, tp, lp ?? null), n * 220 + Math.random() * 80);
    }
    void t;
  }

  /** (host) one pirate gun fires at `tp`, leading a moving target. */
  private pirateShot(h: Hunter, side: number, n: number, tp: WildPlayer, lp: { vx: number; vz: number } | null) {
    if (h.mode !== "fight" && h.mode !== "chase") return;
    const s = this.g.fleet()?.ship(h.ship);
    if (!s) return;
    const st = PIRATE_CLASS[h.cls];
    const along = (n - (st.guns - 1) / 2) * Math.min(2.4, (s.hz * 1.2) / st.guns);
    const local = new THREE.Vector3(s.cx + side * (s.hx + 0.3), s.deck + 0.7, s.cz + along);
    const o = s.obj.localToWorld(local);
    const v0 = CANNON_SPEED * 0.9;
    let ax = tp.pos.x, az = tp.pos.z;
    const D0 = Math.hypot(ax - o.x, az - o.z);
    if (lp) {
      const tof = D0 / (v0 * 0.95);
      ax += lp.vx * tof;
      az += lp.vz * tof;
    }
    const D = Math.hypot(ax - o.x, az - o.z);
    const k = (G * D) / (v0 * v0);
    // aim at the waterline a little short, plus the gunner's error (worse at range)
    const theta = 0.5 * Math.asin(Math.min(1, k)) + (Math.random() - 0.5) * 0.06 + 0.01;
    const yaw = Math.atan2(ax - o.x, az - o.z) + (Math.random() - 0.5) * (0.09 + D / 1500);
    const v = new THREE.Vector3(Math.sin(yaw) * Math.cos(theta), Math.sin(theta), Math.cos(yaw) * Math.cos(theta)).multiplyScalar(v0);
    this.fire(o, v, h.cls + 1, false);
  }

  // ------------------------------------------------------------------ cannonballs

  /** A gun goes off at `o` (sends it to everyone else unless it came from the network). */
  fire(o: THREE.Vector3, v: THREE.Vector3, pirate: number, mine: boolean, remote = false) {
    const mesh = new THREE.Mesh(this.ballGeo, pirate === GHOST_SHOT ? this.ghostBallMat : this.ballMat);
    mesh.position.copy(o);
    mesh.castShadow = true;
    this.g.scene.add(mesh);
    this.balls.push({ p: o.clone(), v: v.clone(), pirate, mine, life: 0, mesh });
    // smoke and a flash at the muzzle, a boom (duller far away)
    const dir = v.clone().normalize();
    this.puff(o.clone().addScaledVector(dir, 0.6), 0xffd28a, 1.2, 0.18, 0, 2.6);
    for (let i = 0; i < 4; i++) this.puff(o.clone().addScaledVector(dir, 0.8 + i * 0.7), 0xd9d4cc, 1.4 + i * 0.35, 1.6 + Math.random(), 0.5, 1.6);
    const me = this.g.me();
    const far = me ? Math.min(1, me.distanceTo(o) / 450) : 0;
    this.g.audio.boom(far);
    if (!remote) this.g.send({ t: "fire", o: [fmt(o.x), fmt(o.y), fmt(o.z)] as Vec3, v: [fmt(v.x), fmt(v.y), fmt(v.z)] as Vec3, ...(pirate ? { pirate } : {}) });
  }

  /** Someone else's shot (or a pirate's, from the host). */
  remoteFire(o: Vec3, v: Vec3, pirate?: number) {
    this.fire(new THREE.Vector3(...o), new THREE.Vector3(...v), pirate ?? 0, false, true);
  }

  puff(p: THREE.Vector3, color: number, size: number, life: number, rise: number, grow: number) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.dot, color, transparent: true, opacity: 0.9, depthWrite: false }));
    s.position.copy(p);
    s.scale.setScalar(size);
    s.renderOrder = 20;
    this.g.scene.add(s);
    this.puffs.push({ s, life, max: life, grow, rise });
  }

  splash(p: THREE.Vector3) {
    for (let i = 0; i < 6; i++) this.puff(p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.2, i * 0.5, (Math.random() - 0.5) * 1.2)), 0xf4f8fa, 1 + Math.random(), 0.9 + Math.random() * 0.5, 2.5 + i * 0.6, 1.4);
    this.g.fx()?.burst(p.clone().setY(p.y + 0.3), 0xe8f2f6, 10, 3.5);
    const me = this.g.me();
    if (me && me.distanceTo(p) < 120) this.g.audio.splash(true);
  }

  splinter(p: THREE.Vector3) {
    this.g.fx()?.burst(p, 0x7a5230, 16, 5);
    for (let i = 0; i < 3; i++) this.puff(p.clone().add(new THREE.Vector3(0, i * 0.4, 0)), 0x8e877c, 1.6, 1.2, 1, 1.8);
    const me = this.g.me();
    if (me && me.distanceTo(p) < 200) this.g.audio.crunch();
  }

  /** Is world point `p` inside pirate ship `i`'s hull? */
  private inShip(i: number, p: THREE.Vector3, pad = 0.3) {
    const s = this.g.fleet()?.ship(i);
    // (a ship the combat is steering counts even out of this player's sight: the host aims and keeps score far off)
    if (!s || (!s.obj.visible && !this.hunters.has(i))) return false;
    const l = s.obj.worldToLocal(p.clone());
    return Math.abs(l.x - s.cx) < s.hx + pad && Math.abs(l.z - s.cz) < s.hz + pad && l.y > -1.5 && l.y < s.deck + 2.2;
  }

  /** Is world point `p` inside boat `b`'s hull? */
  private inBoat(b: Boat, p: THREE.Vector3, pad = 0.25) {
    const l = b.group.worldToLocal(p.clone());
    const sp = b.spec;
    const [hx, hy, hz] = sp.box ?? [sp.radius, sp.halfHeight, sp.radius];
    return Math.abs(l.x) < hx + pad && Math.abs(l.z) < hz + pad && l.y > -0.6 && l.y < hy * 2 + 1.4;
  }

  private updateBalls(dt: number, t: number) {
    const fleet = this.g.fleet();
    const me = this.g.me();
    const mine = this.g.myBoat();
    const myId = this.g.myId();
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      b.life += dt;
      b.v.y -= G * dt;
      b.p.addScaledVector(b.v, dt);
      b.mesh.position.copy(b.p);
      let done = b.life > 12;
      if (!done && b.pirate) {
        // pirate shot: hits on my boat are mine to report; a hit on me in the open hurts
        const watch = [mine, ...[...this.g.boats().values()].filter((x) => x !== mine && x.owner === myId && !x.driver)].filter(Boolean) as Boat[];
        for (const boat of watch)
          if (this.inBoat(boat, b.p)) {
            const dmg = shotDmg(b.pirate) * (b.pirate === GHOST_SHOT ? 1 : strength(b.p.x, b.p.z));
            this.g.send({ t: "hull", id: boat.id, d: -Math.round(dmg * 10) / 10 });
            if (boat === mine) this.g.hud()?.hurtFlash();
            this.splinter(b.p);
            done = true;
            break;
          }
        if (!done && me && !this.g.myRide() && !mine && b.p.distanceTo(me.clone().setY(me.y + 0.9)) < 1.3) {
          this.g.hurtMe(18, b.p.clone());
          done = true;
        }
      }
      if (!done && !b.pirate && this.g.ballHit?.(b.p, b.mine)) {
        this.splinter(b.p);
        done = true;
      }
      if (!done && !b.pirate && fleet) {
        for (let k = 0; k < fleet.count; k++) {
          if (!this.inShip(k, b.p)) continue;
          this.splinter(b.p);
          if (b.mine) this.hitShip(k, CANNONBALL_DMG);
          done = true;
          break;
        }
      }
      if (!done && b.p.y < waveHeight(b.p.x, b.p.z, t)) {
        this.splash(b.p);
        done = true;
      } else if (!done && b.p.y < this.g.heightAt(b.p.x, b.p.z)) {
        this.g.fx()?.burst(b.p, 0x8a7a62, 10, 3);
        done = true;
      }
      if (done) {
        b.mesh.removeFromParent();
        this.balls.splice(i, 1);
      }
    }
  }

  /** My shot (or ram) connected with ship `k`: the host keeps score. */
  private hitShip(k: number, dmg: number) {
    const h = this.hunters.get(k);
    if (h && (h.mode === "struck" || h.mode === "sinking" || h.mode === "rest")) return;
    this.g.hud()?.pickup(`💥 Hit the ${this.shipName(k)}!`);
    if (this.g.isHost()) this.applyHit(k, dmg, this.g.myId());
    else this.g.send({ t: "hit", id: HUNTER_ID + k, dmg });
    // shooting at a pirate is as good as engaging her
    if (this.alert?.ship === k) this.closeAlert();
  }

  // ------------------------------------------------------------------ my ship: guns, bumps, patching

  private updateGuns(dt: number, t: number, input: Input) {
    this.reload[1] -= dt;
    this.reload[-1] -= dt;
    // crewing a deck gun (E at it): that gun. At the helm with empty hands: the whole broadside on the side you
    // look out over.
    const deck = this.g.deck();
    if (this.manned && (!deck || deck.boat !== this.manned.boat)) this.manned = null;
    const station = this.manned?.gun ?? null;
    const helm = deck ? null : this.g.myBoat();
    const boat = station ? deck!.boat : helm;
    const cam = this.g.cam();
    const guns = station ? [station] : boat?.spec.guns;
    const armed = !!(boat && guns?.length && cam);
    this.aimEl.classList.toggle("show", armed);
    if (!boat || !guns?.length || !cam) {
      this.aimLine.visible = this.aimRing.visible = false;
      return;
    }
    const q = boat.group.quaternion;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q).setY(0).normalize();
    const look = new THREE.Vector3(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw));
    const abeam = Math.abs(look.dot(right)) > 0.55;
    const aiming = !input.suspended && (!!station || (abeam && !this.g.inv()?.held));
    this.aimLine.visible = this.aimRing.visible = aiming;
    const side = station ? Math.sign(station[0]) : look.dot(right) >= 0 ? 1 : -1;
    const sideDir = right.clone().multiplyScalar(side);
    const yawOff = THREE.MathUtils.clamp(Math.atan2(sideDir.clone().cross(look).y, sideDir.dot(look)), -0.4, 0.4);
    const elev = THREE.MathUtils.clamp(cam.pitch + 0.32, -0.04, 0.55);
    const dir = sideDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), yawOff).multiplyScalar(Math.cos(elev)).setY(Math.sin(elev));
    const vel = boat.velocity();
    const ready = this.reload[side] <= 0;
    const balls = this.g.inv()?.count("cannonball") ?? 0;
    const what = station ? `${side > 0 ? "Starboard" : "Port"} gun` : `${side > 0 ? "Starboard" : "Port"} guns`;
    this.aimEl.textContent = station
      ? `${what} ${ready ? "ready" : "reloading…"} · left click — fire · right click — climb in and fire yourself · Space — stand back · ⚫ ${balls}`
      : aiming
        ? `${what} ${ready ? "ready" : "reloading…"} · left click — fire · ⚫ ${balls}`
        : `Empty hands, look out to port or starboard to lay the guns · ⚫ ${balls} cannonballs`;
    const mounts = guns.filter((g) => Math.sign(g[0]) === side);
    const muzzle = (g: [number, number, number]) => boat.group.localToWorld(new THREE.Vector3(g[0] + Math.sign(g[0]) * 0.5, g[1], g[2]));
    if (aiming) {
      // the arc from the middle gun on that side
      const mid = mounts.reduce((a, g) => a.add(muzzle(g)), new THREE.Vector3()).multiplyScalar(1 / mounts.length);
      const v = dir.clone().multiplyScalar(CANNON_SPEED).add(vel);
      const p = mid.clone();
      const m = new THREE.Matrix4();
      let n = 0;
      // a bead every 0.08 s of flight (beads grow a little with distance so the far end still reads)
      for (let step = 0; step < 240 && n < 60; step++) {
        if (step > 1 && p.y < waveHeight(p.x, p.z, t)) break;
        if (step % 4 === 0) this.aimLine.setMatrixAt(n++, m.makeScale(1 + step / 60, 1 + step / 60, 1 + step / 60).setPosition(p));
        p.addScaledVector(v, 0.02);
        v.y -= G * 0.02;
      }
      this.aimLine.count = n;
      this.aimLine.instanceMatrix.needsUpdate = true;
      this.aimRing.position.set(p.x, waveHeight(p.x, p.z, t) + 0.15, p.z);
      (this.aimRing.material as THREE.MeshBasicMaterial).color.set(ready ? 0xfff1c8 : 0x9a9488);
    }
    if (!aiming || !input.pressed("Mouse0")) return;
    if (!ready) return;
    const inv = this.g.inv();
    if (!inv || balls <= 0) {
      this.g.hud()?.toast("⚫ No cannonballs! Forge them at a smithing table (1 iron ingot → 4), or loot them from pirates.");
      return;
    }
    const n = Math.min(mounts.length, balls);
    inv.remove("cannonball", n);
    this.reload[side] = station ? 2.5 : 4; // (a gun crew of one is quicker than a whole broadside)
    mounts.slice(0, n).forEach((g, k) =>
      window.setTimeout(() => {
        const d = dir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), (Math.random() - 0.5) * 0.02);
        d.y += (Math.random() - 0.5) * 0.015;
        this.fire(muzzle(g), d.normalize().multiplyScalar(CANNON_SPEED).add(vel), 0, true);
      }, k * 160),
    );
    // the recoil heels her over a little
    const imp = sideDir.clone().multiplyScalar(-260 * n);
    if (boat.mode === "local") boat.body.applyImpulse({ x: imp.x, y: 0, z: imp.z }, true);
  }

  /** Sudden stops are collisions: rocks, docks, other hulls. Ramming a pirate hurts her more than you. */
  private updateBumps(dt: number) {
    const boat = this.g.myBoat();
    this.bumpCd -= dt;
    if (!boat) {
      this.speedHist = [];
      return;
    }
    const now = performance.now();
    this.speedHist.push({ t: now, v: boat.speed });
    while (this.speedHist.length > 2 && now - this.speedHist[0].t > 180) this.speedHist.shift();
    const before = Math.max(...this.speedHist.map((h) => h.v));
    const drop = before - boat.speed;
    if (drop < 2.6 || this.bumpCd > 0 || before < 3) return;
    this.bumpCd = 1.2;
    const dmg = Math.round((drop - 1.8) * 3.5);
    this.g.send({ t: "hull", id: boat.id, d: -dmg });
    this.splinter(boat.group.position.clone().add(new THREE.Vector3(0, 0.8, 0)));
    // rammed a pirate?
    const fleet = this.g.fleet();
    const bow = boat.group.localToWorld(new THREE.Vector3(0, 0.5, -(boat.spec.box?.[2] ?? boat.spec.radius) - 1.2));
    let rammed = false;
    for (let k = 0; fleet && k < fleet.count; k++)
      if (this.inShip(k, bow, 1.5)) {
        this.hitShip(k, Math.round(before * 5));
        rammed = true;
        break;
      }
    this.g.hud()?.toast(rammed ? `💥 You ram it! (−${dmg} hull)` : `💥 Crunch! Your hull takes a knock (−${dmg}).`);
  }

  /** R aboard a damaged boat: patch it with wood. */
  private updatePatch(dt: number, input: Input) {
    const boat = this.g.myBoat() ?? this.g.myRide();
    if (this.patching > 0) {
      this.patching -= dt;
      if (this.patching <= 0 && boat) {
        if (this.g.inv()?.remove("wood", 1)) {
          this.g.send({ t: "hull", id: boat.id, d: 12 });
          this.g.audio.chop();
          this.g.hud()?.pickup("🪵 Patched a hole (+12 hull)");
        }
      }
      return;
    }
    if (boat?.spec.deck) return this.sprayHoles(dt, boat);
    if (!boat || boat.hp >= boat.maxHp || input.suspended || !input.pressed("KeyR")) return;
    if ((this.g.inv()?.count("wood") ?? 0) < 1) return void this.g.hud()?.toast("You need 🪵 wood to patch the hull.");
    this.patching = 1.1;
    this.g.audio.chop();
  }

  /** The gun on deck you're standing at (within reach of its breech), if any. */
  private gunAt(d: { boat: Boat; x: number; z: number }): [number, number, number] | null {
    for (const g of d.boat.spec.guns ?? []) if (Math.hypot(d.x - (g[0] - Math.sign(g[0]) * 1.1), d.z - g[2]) < 1.5) return g;
    return null;
  }

  /** Where her hull is holed (deck-local, one hole per sixth of her hull points lost). */
  holes(b: Boat): THREE.Vector3[] {
    const d = b.spec.deck;
    if (!d || b.hp >= b.maxHp) return [];
    const n = Math.min(6, Math.ceil((1 - b.hp / b.maxHp) * 6 - 1e-3));
    const z0 = d.zs[0][0], z1 = d.zs[d.zs.length - 1][1];
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < n; i++) {
      const z = z0 + (z1 - z0) * (0.18 + 0.64 * ((i * 0.618) % 1));
      const [x] = b.clampDeck((i % 2 ? 1 : -1) * d.hx * 0.6, z);
      out.push(new THREE.Vector3(x, b.deckY(z) ?? 0, z));
    }
    return out;
  }

  private holeNear(d: { boat: Boat; x: number; z: number }) {
    return this.holes(d.boat).find((h) => Math.hypot(h.x - d.x, h.z - d.z) < 1.4) ?? null;
  }

  /** Sea spurting up through the holes in her deck. */
  private sprayHoles(dt: number, b: Boat) {
    this.sprayT -= dt;
    if (this.sprayT > 0) return;
    this.sprayT = 0.35;
    for (const h of this.holes(b)) {
      const w = b.group.localToWorld(h.clone().setY(h.y + 0.1));
      this.puff(w.add(new THREE.Vector3((Math.random() - 0.5) * 0.3, 0, (Math.random() - 0.5) * 0.3)), 0xeaf6fb, 0.35 + Math.random() * 0.25, 0.6, 1.6, 1.2);
    }
  }

  /** What E does where you stand on deck (guns, holes), for the prompt; null if nothing. */
  deckHint(): string | null {
    const d = this.g.deck();
    if (!d) return null;
    if (this.holeNear(d)) return `E — patch the hole (🪵 1 wood · ${Math.ceil(d.boat.hp)}/${d.boat.maxHp})`;
    if (this.gunAt(d) && !this.manned) return "E — man the gun";
    const n = this.holes(d.boat).length;
    return n ? `💦 Your hull is holed in ${n} place${n > 1 ? "s" : ""}: find the spray and patch with wood (E)` : null;
  }

  /** Too much sea for her: past her seaworthiness she ships water (slowly sinking), with a warning. */
  private updateSea(dt: number) {
    const boat = this.g.myBoat() ?? this.g.myRide();
    let msg = "";
    if (boat) {
      const p = boat.group.position;
      const rough = roughness(p.x, p.z) + this.g.storm() * 0.35 + (this.g.seaExtra?.(p.x, p.z) ?? 0);
      const st = SHIP_STATS[boat.spec.kind];
      const over = rough - st.sea;
      const name = st.name;
      if (over > 0) {
        msg = `🌊 The sea is too rough for a ${name}! You're shipping water: turn back toward the coast.`;
        // only her helmsman reports it (one account of the damage)
        if (this.g.myBoat() === boat) {
          this.swamp.owed += (over * 10 + 0.5) * dt;
          this.swamp.sendIn -= dt;
          if (this.swamp.sendIn <= 0) {
            this.swamp.sendIn = 2;
            const d = Math.round(this.swamp.owed * 10) / 10;
            if (d > 0) this.g.send({ t: "hull", id: boat.id, d: -d });
            this.swamp.owed = 0;
          }
        }
      } else if (over > -0.08) msg = `The swell is building. A ${name} won't take much more of this.`;
    }
    if (!msg) this.swamp.owed = 0;
    if (msg !== this.swamp.shown) {
      this.swamp.shown = msg;
      this.seaEl.textContent = msg;
      this.seaEl.classList.toggle("show", !!msg);
      this.seaEl.classList.toggle("bad", msg.startsWith("🌊"));
    }
  }

  private updateHull() {
    const boat = this.g.myBoat() ?? this.g.myRide();
    this.hullEl.classList.toggle("show", !!boat);
    if (!boat) return;
    const f = boat.hp / boat.maxHp;
    this.hullEl.querySelector<HTMLElement>(".hull-name")!.textContent = `⚓ ${SHIP_STATS[boat.spec.kind].name}`;
    this.hullEl.querySelector<HTMLElement>(".hull-fill")!.style.width = `${Math.max(0, f * 100)}%`;
    this.hullEl.querySelector<HTMLElement>(".hull-num")!.textContent = `${Math.ceil(boat.hp)}/${boat.maxHp}`;
    this.hullEl.classList.toggle("low", f < 0.3);
  }

  // ------------------------------------------------------------------ meeting pirates

  /** A free pirate ship comes near your boat out at sea: engage or disengage? */
  private updateSpotting(dt: number, input: Input) {
    const fleet = this.g.fleet();
    const me = this.g.me();
    const aboard = this.g.myBoat() ?? this.g.myRide();
    if (this.alert) {
      const left = Math.ceil((this.alert.until - performance.now()) / 1000);
      if (!input.suspended && input.pressed("KeyY")) return this.answer(true);
      if (!input.suspended && input.pressed("KeyN")) return this.answer(false);
      if (left <= 0 || !aboard) return this.answer(false);
      this.alertEl.querySelector<HTMLElement>(".left")!.textContent = `${left}s`;
      return;
    }
    if ((this.spotT -= dt) > 0 || !fleet || !me || !aboard || this.chase) return;
    this.spotT = 0.5;
    if (Math.hypot(me.x - HARBOUR.x, me.z - HARBOUR.z0) < SAFE_R) return;
    const nowMs = this.g.now();
    const range = 150 + (strength(me.x, me.z) - 1) * 110;
    for (let i = 0; i < fleet.count; i++) {
      if (this.hunters.has(i) || (this.cooldown.get(i) ?? 0) > Date.now()) continue;
      const s = fleet.ship(i)!;
      if (!s.obj.visible) continue;
      const [x, z] = fleet.routePose(i, nowMs);
      if (Math.hypot(x - me.x, z - me.z) > range) continue;
      this.cooldown.set(i, Date.now() + 240_000);
      this.alert = { ship: i, until: performance.now() + 15_000 };
      const unarmed = !(aboard.spec.guns?.length ?? 0);
      this.alertEl.innerHTML = `<div class="t">☠️ A pirate ${PIRATE_SHIPS[s.cls].name} is bearing down on you!</div>
        <div class="keys"><span><kbd>Y</kbd> Engage${unarmed ? " (you have no cannons!)" : ""}</span><span><kbd>N</kbd> Disengage</span><span class="left"></span></div>`;
      this.alertEl.classList.add("show");
      this.g.audio.ping();
      return;
    }
  }

  private closeAlert() {
    this.alert = null;
    this.alertEl.classList.remove("show");
  }

  private answer(engage: boolean) {
    const a = this.alert;
    if (!a) return;
    this.closeAlert();
    const name = this.shipName(a.ship);
    if (engage) {
      this.ask(a.ship, "fight");
      this.g.hud()?.toast(`⚔️ You turn to meet the ${name}. Empty your hands and look out over the side to lay the guns; left click fires.`);
      return;
    }
    if (Math.random() < 0.3) {
      this.ask(a.ship, "chase");
      this.chase = { ship: a.ship, until: performance.now() + CHASE_MS };
      this.g.hud()?.toast(`The ${name} gives chase! Outrun it for two minutes.`);
    } else this.g.hud()?.toast(`The ${name} sails on by.`);
  }

  private ask(ship: number, mode: "fight" | "chase" | "off") {
    if (this.g.isHost()) this.onEngage(ship, this.g.myId(), mode);
    else this.g.send({ t: "engage", ship, mode });
  }

  private endChase(msg: string | null) {
    this.chase = null;
    this.clockEl.classList.remove("show");
    if (msg) this.g.hud()?.toast(msg);
  }

  private updateClock() {
    const c = this.chase;
    if (!c) return;
    const left = Math.max(0, c.until - performance.now());
    if (left <= 0) {
      this.ask(c.ship, "off");
      return this.endChase(`You've shaken off the ${this.shipName(c.ship)}!`);
    }
    const s = Math.ceil(left / 1000);
    this.clockEl.textContent = `☠️ The ${this.shipName(c.ship)} is chasing you · ⏱ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    this.clockEl.classList.add("show");
  }

  // ------------------------------------------------------------------ boarding

  /** Deck height at (x, z) on a struck ship (for the deck crew and the player), or null. */
  deckAt = (x: number, z: number): number | null => {
    const fleet = this.g.fleet();
    if (!fleet) return null;
    for (const h of this.hunters.values()) {
      if (h.mode !== "struck") continue;
      const s = fleet.ship(h.ship);
      if (!s) continue;
      const l = s.obj.worldToLocal(new THREE.Vector3(x, s.obj.position.y + s.deck, z));
      if (Math.abs(l.x - s.cx) < s.hx * 0.85 && Math.abs(l.z - s.cz) < s.hz * 0.9) return s.obj.localToWorld(new THREE.Vector3(l.x, s.deck, l.z)).y;
    }
    return null;
  };

  /** The struck ship nearest `p` within `r`, if any. */
  private struckNear(p: THREE.Vector3, r: number) {
    const fleet = this.g.fleet();
    let best: Hunter | null = null, bd = r;
    for (const h of this.hunters.values()) {
      if (h.mode !== "struck" || !fleet?.ship(h.ship)) continue;
      const d = Math.hypot(h.x - p.x, h.z - p.z);
      if (d < bd) {
        bd = d;
        best = h;
      }
    }
    return best;
  }

  /** Put the deck crew on the struck ship nearest anyone (host) / me (others). */
  private updateDeckCrew(players: WildPlayer[]) {
    const wl = this.g.wildlife();
    const fleet = this.g.fleet();
    if (!wl || !fleet) return;
    let best: Hunter | null = null, bd = 260;
    for (const h of this.hunters.values()) {
      if (h.mode !== "struck") continue;
      const d = players.reduce((m, p) => Math.min(m, Math.hypot(p.pos.x - h.x, p.pos.z - h.z)), Infinity);
      if (d < bd) {
        bd = d;
        best = h;
      }
    }
    if (!best) return wl.setDeck(null);
    const s = fleet.ship(best.ship)!;
    const n = Math.min(4, PIRATE_SHIPS[best.cls].crew);
    const spots = Array.from({ length: n }, (_, k) => s.obj.localToWorld(new THREE.Vector3(s.cx + (k % 2 ? 0.45 : -0.45) * s.hx, s.deck, s.cz + s.hz * (0.55 - (1.1 * k) / Math.max(1, n - 1)))));
    wl.setDeck(best.ship, spots);
  }

  private chestOf(h: Hunter) {
    const s = this.g.fleet()?.ship(h.ship);
    return s?.chest ? s.chest.getWorldPosition(new THREE.Vector3()) : null;
  }

  private lootKey(h: Hunter) {
    return `${h.ship}@${this.struckSeen.get(h.ship) ?? 0}`;
  }

  /** What E does out here (null: nothing naval nearby). */
  prompt(): string | null {
    const me = this.g.me();
    if (!me) return null;
    const boat = this.g.myBoat();
    if (boat) {
      const h = this.struckNear(boat.group.position, 26);
      if (h && this.distToShip(h, boat.group.position) < 7) return `E — board the struck ${this.shipName(h.ship)}`;
      if (boat.spec.deck) return null;
      if (boat.hp < boat.maxHp) return `R — patch the hull (🪵 1 wood · ${Math.ceil(boat.hp)}/${boat.maxHp})`;
      return null;
    }
    if (this.g.myRide()) {
      const r = this.g.myRide()!;
      return r.hp < r.maxHp && !r.spec.deck ? `R — patch the hull (🪵 1 wood · ${Math.ceil(r.hp)}/${r.maxHp})` : null;
    }
    const h = this.struckNear(me, 30);
    if (!h || this.deckAt(me.x, me.z) === null) return null;
    const chest = this.chestOf(h);
    if (chest && me.distanceTo(chest) < 2.6) {
      if (!this.looted.has(this.lootKey(h))) return "E — open the captain's chest";
      if (h.cls === 4) return "E — take it as your own ship";
    }
    const back = this.boardedFrom ? this.g.boats().get(this.boardedFrom) : null;
    if (back && Math.hypot(back.group.position.x - me.x, back.group.position.z - me.z) < 20) return `E — climb back down into your ${SHIP_STATS[back.spec.kind].name}`;
    return null;
  }

  /** E: board, loot, take a prize, or climb back down. Returns true if it did something. */
  interact(): boolean {
    const me = this.g.me();
    if (!me) return false;
    const d = this.g.deck();
    const gun = d && !this.manned ? this.gunAt(d) : null;
    if (d && gun) {
      this.manned = { boat: d.boat, gun };
      // stand at the breech
      d.x = gun[0] - Math.sign(gun[0]) * 1.1;
      d.z = gun[2];
      this.g.audio.rustle();
      return true;
    }
    if (d && this.holeNear(d)) {
      if (!this.g.inv()?.remove("wood", 1)) {
        this.g.hud()?.toast("You need 🪵 wood to patch the hole.");
        return true;
      }
      this.g.send({ t: "hull", id: d.boat.id, d: 12 });
      d.boat.hp = Math.min(d.boat.maxHp, d.boat.hp + 12); // (the server's word follows)
      this.g.audio.chop();
      this.g.hud()?.pickup("🪵 Patched a hole (+12 hull)");
      return true;
    }
    const boat = this.g.myBoat();
    if (boat) {
      const h = this.struckNear(boat.group.position, 26);
      if (!h || this.distToShip(h, boat.group.position) >= 7) return false;
      const s = this.g.fleet()!.ship(h.ship)!;
      // climb over her rail on the side nearest your boat
      const l = s.obj.worldToLocal(boat.group.position.clone());
      const lx = THREE.MathUtils.clamp(l.x, s.cx - s.hx * 0.6, s.cx + s.hx * 0.6), lz = THREE.MathUtils.clamp(l.z, s.cz - s.hz * 0.6, s.cz + s.hz * 0.6);
      const p = s.obj.localToWorld(new THREE.Vector3(lx, s.deck + 0.6, lz));
      this.boardedFrom = boat.id;
      this.g.leaveBoatTo(p);
      this.g.hud()?.toast(this.g.wildlife()?.boardersAlive() ? "⚔️ You're aboard! Cut down the crew, then open the captain's chest by the stern." : "You're aboard. The captain's chest is by the stern.");
      return true;
    }
    if (this.g.myRide()) return false;
    const h = this.struckNear(me, 30);
    if (!h || this.deckAt(me.x, me.z) === null) return false;
    const chest = this.chestOf(h);
    if (chest && me.distanceTo(chest) < 2.6) {
      const key = this.lootKey(h);
      if (!this.looted.has(key)) {
        if (this.g.wildlife()?.boardersAlive()) {
          this.g.hud()?.toast("☠ The crew won't let you near the chest. Beat them first!");
          return true;
        }
        this.looted.add(key);
        this.lootChest(h);
        return true;
      }
      if (h.cls === 4) {
        this.ask(h.ship, "off");
        this.g.launchShip(h.x, h.z, h.yaw + Math.PI);
        this.g.hud()?.toast("☠️ The ship is yours! Climb aboard (E) and take the helm.");
        this.boardedFrom = null;
        return true;
      }
    }
    const back = this.boardedFrom ? this.g.boats().get(this.boardedFrom) : null;
    if (back && Math.hypot(back.group.position.x - me.x, back.group.position.z - me.z) < 20) {
      this.boardedFrom = null;
      this.g.takeHelm(back);
      return true;
    }
    return false;
  }

  private distToShip(h: Hunter, p: THREE.Vector3) {
    const s = this.g.fleet()?.ship(h.ship);
    if (!s) return Infinity;
    const l = s.obj.worldToLocal(p.clone());
    const dx = Math.max(0, Math.abs(l.x - s.cx) - s.hx), dz = Math.max(0, Math.abs(l.z - s.cz) - s.hz);
    return Math.hypot(dx, dz);
  }

  private lootChest(h: Hunter) {
    const inv = this.g.inv();
    if (!inv) return;
    const m = (1 + h.cls * 0.45) * strength(h.x, h.z);
    const r = (a: number, b: number) => Math.round((a + Math.random() * (b - a)) * m);
    const loot: [ItemId, number][] = [["coin", r(25, 55)], ["cannonball", r(4, 7)], ["iron_ingot", r(1, 2)], ["rope", r(1, 2)]];
    if (Math.random() < 0.15 + h.cls * 0.08) loot.push(["pearl", 1]);
    const got = loot.map(([id, n]) => (inv.add(id, n) ? `${ITEMS[id].icon} +${n}` : "")).filter(Boolean);
    this.g.audio.coin();
    this.g.hud()?.toast(`💰 The captain's chest! ${got.join(" ")}${h.cls === 4 ? " · It's seaworthy: E to take it as your own." : ""}`);
  }

  // ------------------------------------------------------------------ frame

  update(dt: number, t: number, input: Input) {
    const fleet = this.g.fleet();
    const players = this.g.players();
    const host = this.g.isHost();
    // player velocities (to lead moving targets)
    const now = performance.now();
    for (const p of players) {
      const l = this.lastPos.get(p.id);
      if (!l) this.lastPos.set(p.id, { x: p.pos.x, z: p.pos.z, t: now, vx: 0, vz: 0 });
      else if (now - l.t > 250) {
        const k = 1000 / (now - l.t);
        l.vx = l.vx * 0.5 + (p.pos.x - l.x) * k * 0.5;
        l.vz = l.vz * 0.5 + (p.pos.z - l.z) * k * 0.5;
        l.x = p.pos.x;
        l.z = p.pos.z;
        l.t = now;
      }
    }
    for (const h of [...this.hunters.values()]) {
      if (host) this.think(h, dt, t, players);
      else {
        if (now - h.seen > 6000) {
          this.hunters.delete(h.ship);
          fleet?.ctl.delete(h.ship);
          fleet?.crewHidden.delete(h.ship);
          fleet?.setChest(h.ship, false);
          continue;
        }
        if (h.net) {
          const k = 1 - Math.exp(-dt * 3);
          h.x += (h.net.x - h.x) * k;
          h.z += (h.net.z - h.z) * k;
          h.yaw = wrap(h.yaw + wrap(h.net.yaw - h.yaw) * k);
        }
        h.timer += dt;
        if (h.mode === "sinking") h.sink = Math.min(1, h.sink + dt / 10);
      }
      if (!this.hunters.has(h.ship)) {
        fleet?.ctl.delete(h.ship);
        fleet?.crewHidden.delete(h.ship);
        continue;
      }
      fleet?.ctl.set(h.ship, { x: h.x, z: h.z, yaw: h.yaw, mode: h.mode === "rest" ? "hidden" : h.mode === "struck" ? "struck" : h.mode === "sinking" ? "sinking" : "sail", sink: h.sink });
    }
    this.updateDeckCrew(host ? players : players.slice(0, 1));
    this.updateBalls(dt, t);
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const f = this.puffs[i];
      f.life -= dt;
      const k = 1 - f.life / f.max;
      f.s.scale.setScalar(f.s.scale.x + f.grow * dt);
      f.s.position.y += f.rise * dt;
      f.s.material.opacity = Math.max(0, 0.9 * (1 - k * k));
      if (f.life <= 0) {
        f.s.removeFromParent();
        f.s.material.dispose();
        this.puffs.splice(i, 1);
      }
    }
    this.updateGuns(dt, t, input);
    this.updateBumps(dt);
    this.updatePatch(dt, input);
    this.updateHull();
    this.updateSea(dt);
    this.updateSpotting(dt, input);
    this.updateClock();
  }

  /** A boat went down: the hull settles and slips under (just the look; the game handles who was aboard). */
  sinkFx(b: Boat) {
    const ghost = b.group.clone(true);
    this.g.scene.add(ghost);
    this.splash(ghost.position.clone());
    this.g.audio.crunch();
    const start = performance.now();
    const roll = (Math.random() < 0.5 ? -1 : 1) * 0.6;
    const y0 = ghost.position.y;
    const q0 = ghost.quaternion.clone();
    const step = () => {
      const k = (performance.now() - start) / 6000;
      if (k >= 1) return void ghost.removeFromParent();
      ghost.position.y = y0 - k * k * 6;
      ghost.quaternion.copy(q0).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(k * 0.5, 0, roll * k)));
      requestAnimationFrame(step);
    };
    step();
  }

  dispose() {
    this.ui.remove();
    this.aimLine.removeFromParent();
    this.aimRing.removeFromParent();
    for (const b of this.balls) b.mesh.removeFromParent();
    for (const p of this.puffs) p.s.removeFromParent();
  }
}
