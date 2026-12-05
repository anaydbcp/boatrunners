// Wildlife (client-side, per player): water buffalo grazing the meadows, wild boars in the forest groves and on
// Hòn Tre that charge if you get close (more so at night), and sharks circling the deep water that go for
// swimmers. Boars and sharks can be fought with a spear or sword and drop meat, hides and teeth.
// Models: Quaternius "Farm Animals" + "Fish Pack" (CC0), loaded as animated FBX.
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { ItemId } from "../../shared/items";
import { BIOME, PLACES } from "../world/island";
import { mulberry32 } from "../world/noise";
import type { Terrain } from "../world/Terrain";
import { waveHeight } from "../world/waves";
import { builtUp, coastX } from "../world/mainland";
import { mainlandSample } from "../world/MainlandNature";
import { BOSS_CASTLES, PIRATE_ISLE } from "../world/mainland";
import { bossSpot, guardSpotsOf, toWorld } from "../world/castleLayout";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { CharacterView } from "../player/CharacterView";
import { addGlow, assignRing, MAX_ATTACKERS, RECOVER_SECS, STRIKE_SECS, swordClipTime, WEDGE, type Glow } from "./PirateTactics";
import { damageNumber, type CombatFx, type LaneFx, type RingFx } from "./CombatFx";
import { BLOOD_RED, ICHOR } from "./BloodFx";

/** What a blow struck: where it stands, whether it fell, its size (for where the wound is), how it bleeds. */
export interface StrikeResult {
  pos: THREE.Vector3;
  kill: boolean;
  scale: number;
  blood: number;
  /** the ground under it (null: in the water) */
  ground: number | null;
  /** how big a pool it leaves */
  big: number;
}

type Kind = "boar" | "buffalo" | "shark" | "egret" | "pirate" | "skeleton" | "warlord";
const NAMES: Record<Kind, string> = { boar: "wild boar", buffalo: "buffalo", shark: "shark", egret: "egret", pirate: "pirate", skeleton: "drowned crewman", warlord: "warlord" };
const coins = (a: number, b: number): [ItemId, number][] => [["coin", a + Math.floor(Math.random() * (b - a + 1))]];

interface Template {
  obj: THREE.Object3D;
  clips: Map<string, THREE.AnimationClip>;
}

interface Animal {
  id: number;
  kind: Kind;
  /** latest state from the host (puppet mode) */
  net: { x: number; z: number; yaw: number; anim: number; hp: number } | null;
  obj: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  current: string;
  home: THREE.Vector3;
  pos: THREE.Vector3;
  yaw: number;
  hp: number;
  target: THREE.Vector3 | null;
  wait: number;
  cooldown: number;
  angry: number; // seconds left of chasing after being hit
  dead: number; // seconds since death (0 = alive)
  rnd: () => number;
  /** egrets: height above ground while flying off (0 = standing) */
  fly: number;
  /** pirates: seconds left of the sword-swing animation */
  attackT: number;
  /** part of the raiding party (only around during a raid) */
  raider?: boolean;
  raidId?: number;
  /** one of the crew fighting on a crippled pirate ship's deck (deck = which ship, -1 = not in play) */
  boarder?: boolean;
  deck?: number;
  // --- fighting (pirates and the drowned crew; see PirateTactics) ---
  /** attack phase: 0 none, 1 winding up, 2 striking / recovering; seconds into it */
  atk: number;
  atkT: number;
  /** holds one of the few "turns" to swing at its prey */
  token: boolean;
  /** seconds holding a turn without swinging (gives it up if it can't reach) */
  tokenT: number;
  /** the player it's after (id), its angle on the ring round them, and how long it's been engaged */
  prey: string | null;
  ring: number;
  ringTmp: number;
  engagedT: number;
  /** 0 bold, 1 flanker, 2 hangs back (the captain) */
  role: number;
  /** reeling from a blow; can't be staggered again until poise runs out */
  stagger: number;
  poise: number;
  /** knockback velocity (m/s), hit flash and hit-stop (s) */
  kbx: number;
  kbz: number;
  flash: number;
  freeze: number;
  glow: Glow | null;
  /** raiders: place in the landing party, wading ashore toward this spot, riding in the boat at this height */
  slot: number;
  wade: THREE.Vector3 | null;
  rideY: number | null;
  /** carried at night (raiders) */
  lantern: THREE.Object3D | null;  /** going round an obstacle: which way (+1 / -1, 0 = not) */
  detour: number;
  // --- the castle lords' signature moves (see "bosses" below) ---
  /** which lord: Hắc Long the pirate warlord, or the Drowned General */
  boss?: "hl" | "dg";
  /** the special move under way (SP_*; 0 = none), seconds into it, how many more times it goes (enraged: twice) */
  sp: number;
  spT: number;
  spN: number;
  /** seconds until the next special is allowed */
  spCd: number;
  /** what of this move has already struck (or missed) the local player (bit per blow) */
  spHits: number;
  /** where the move started (a charge's lane, a leap's take-off) and where a leap comes down */
  spFrom: THREE.Vector3;
  spTo: THREE.Vector3;
  /** height off the ground (mid-leap) and sunk into the mist (mid-blink) */
  lift: number;
  hidden: boolean;
  /** below half health: faster, and his moves come twice */
  enraged: boolean;
  /** the local player has been warned about him */
  introduced: boolean;
  lane: LaneFx | null;
  rings: BossRing[];
}

/** A shockwave rolling out from a lord's blow: a wall of fire or water you can only slide through. */
interface BossRing {
  x: number;
  y: number;
  z: number;
  age: number;
  speed: number;
  max: number;
  dmg: number;
  color: number;
  hit: boolean;
  fx: RingFx | null;
}

const STATS: Record<Kind, { hp: number; speed: number; chase: number; reach: number; dmg: number; drops: () => [ItemId, number][] }> = {
  boar: { hp: 60, speed: 1.6, chase: 5.3, reach: 1.5, dmg: 12, drops: () => [["meat", 1 + (Math.random() < 0.5 ? 1 : 0)], ["hide", 1]] },
  buffalo: { hp: 9999, speed: 0.9, chase: 0, reach: 0, dmg: 0, drops: () => [] },
  shark: { hp: 80, speed: 2.2, chase: 4.6, reach: 2.0, dmg: 20, drops: () => [["shark_tooth", 1]] },
  egret: { hp: 9999, speed: 0.45, chase: 0, reach: 0, dmg: 0, drops: () => [] },
  pirate: { hp: 110, speed: 1.6, chase: 4.6, reach: 1.75, dmg: 14, drops: () => coins(10, 25) },
  skeleton: { hp: 80, speed: 1.4, chase: 3.9, reach: 1.7, dmg: 11, drops: () => [...coins(4, 10), ...(Math.random() < 0.3 ? ([["shark_tooth", 1]] as [ItemId, number][]) : [])] },
  // a boss castle's lord (see game/Castles.ts and the bosses section below): huge, hits like a falling beam
  warlord: { hp: 900, speed: 1.3, chase: 4.1, reach: 2.6, dmg: 26, drops: () => [...coins(120, 200), ["pearl", 2], ["iron_ingot", 2]] },
};

/** A little white egret (cò trắng), built from primitives: body, S-necked head, yellow bill, black legs, wings. */
function makeEgret(): THREE.Object3D {
  const white = new THREE.MeshStandardMaterial({ color: 0xf4f4ee, roughness: 0.8 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1d1d1d, roughness: 0.9 });
  const bill = new THREE.MeshStandardMaterial({ color: 0xe8b828, roughness: 0.6 });
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), white);
  body.scale.set(0.8, 0.75, 1.5);
  body.position.set(0, 0.55, 0);
  g.add(body);
  const neck = new THREE.Group();
  neck.name = "neck";
  neck.position.set(0, 0.62, 0.17);
  const n1 = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.3, 6), white);
  n1.position.set(0, 0.13, 0.04);
  n1.rotation.x = 0.35;
  neck.add(n1);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), white);
  head.position.set(0, 0.29, 0.07);
  neck.add(head);
  const b = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.16, 6), bill);
  b.rotation.x = Math.PI / 2;
  b.position.set(0, 0.28, 0.17);
  neck.add(b);
  g.add(neck);
  for (const sx of [-0.05, 0.05]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.42, 4), dark);
    leg.position.set(sx, 0.22, -0.02);
    g.add(leg);
  }
  for (const side of [-1, 1]) {
    const w = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.015, 0.2), white);
    w.geometry.translate((side * 0.42) / 2, 0, 0);
    w.position.set(side * 0.08, 0.6, -0.02);
    w.name = side < 0 ? "wingL" : "wingR";
    w.visible = false;
    g.add(w);
  }
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.18, 6), white);
  tail.rotation.x = -Math.PI / 2 - 0.3;
  tail.position.set(0, 0.55, -0.27);
  g.add(tail);
  g.traverse((o) => ((o as THREE.Mesh).castShadow = true));
  g.scale.setScalar(1.5);
  return g;
}

/**
 * FBX meshes come with a draw group for every run of faces that changes material (dozens per animal, so dozens of
 * draw calls each). Re-order the index so each material is one contiguous group.
 */
function consolidateGroups(geo: THREE.BufferGeometry) {
  if (geo.groups.length <= 1) return;
  const src = geo.index ? (geo.index.array as ArrayLike<number>) : null;
  const byMat = new Map<number, number[]>();
  for (const g of geo.groups) {
    const arr = byMat.get(g.materialIndex ?? 0) ?? [];
    for (let i = g.start; i < g.start + g.count; i++) arr.push(src ? src[i] : i);
    byMat.set(g.materialIndex ?? 0, arr);
  }
  const idx: number[] = [];
  geo.clearGroups();
  for (const [mi, arr] of byMat) {
    geo.addGroup(idx.length, arr.length, mi);
    for (const v of arr) idx.push(v);
  }
  geo.setIndex(idx);
}

export interface WildlifeEvents {
  /** an animal hit the local player (`what` hit you, e.g. "pirate") */
  hurt: (dmg: number, from: THREE.Vector3, what?: string) => void;
  /** (host) an animal hit another player */
  hurtOther: (to: string, dmg: number, from: THREE.Vector3) => void;
  /** (puppet) you struck animal `id`: tell the host */
  sendHit: (id: number, dmg: number) => void;
  /** (host) animal `id` died to player `by`; drops are given to `by` */
  killed: (id: number, by: string, items: [ItemId, number][], what: string) => void;
  /** combat sounds at `pos`: a pirate winds up / swings, your blow lands on flesh (killing blow: "kill"), a lord's moves */
  sfx?: (what: CombatSound, pos: THREE.Vector3) => void;
  /** a line for the player (a lord sighted, enraged): a toast, or `big` across the screen */
  announce?: (text: string, big?: boolean) => void;
}

/** The raid as the animals see it (see RaidDirector). */
export interface WildRaid {
  id: number;
  /** the town they're after, and where they step out onto dry land */
  land: [number, number];
  dry: [number, number];
  /** the landing boat (y: its waterline) while it's in the water */
  boat: { x: number; z: number; yaw: number; y: number } | null;
  /** the boat has grounded: everyone out */
  ashore: boolean;
}

/** A player the animals can see. */
export interface WildPlayer {
  id: string;
  pos: THREE.Vector3;
  swimming: boolean;
  /** can be attacked (on foot or swimming, not in a boat or a menu) */
  exposed: boolean;
}

const ANIM_IDLE = 0, ANIM_MOVE = 1, ANIM_RUN = 2, ANIM_WINDUP = 3, ANIM_STRIKE = 4, ANIM_STAGGER = 5;
/** A lord's special move in the snapshot: ANIM_SP + move * 2 + (repeats left & 1), so a repeat reads as a new start. */
const ANIM_SP = 10;

// ---------------------------------------------------------------- the castle lords' signature moves
// Both lords have attacks that can't be outrun or walked out of in time: the way through is the slide (C), whose
// first moment nothing can touch you. Every move is telegraphed (a roar, a glowing lane, a raised blade, a ghostly
// rise), and each ends in a recovery where he stands open. Below half health they come faster and twice.
// Each client plays the move out from the host's start signal and judges only whether it catches its own player,
// so what you see is what hits you.
const SP_CHARGE = 1, SP_SLAM = 2, SP_WAVE = 3, SP_BLINK = 4;
/** Hắc Long's charge: aims (tracking you), locks, roars down a glowing lane, then stands blown. */
const CH_AIM = 0.5, CH_WIND = 0.75, CH_DASH = 0.72, CH_END = 2.15, CH_SPEED = 15, CH_HALF = 1.9, CH_DMG = 28;
/** Hắc Long's leap: crouches, flies at you, lands with a blow and a ring of fire (two, enraged). */
const SL_JUMP = 0.5, SL_LAND = 1.2, SL_RING2 = 0.6, SL_END = 3.0, SL_HIT_R = 2.8, SL_DMG = 30, SL_HEIGHT = 3.4;
const FIRE_RING = { speed: 9, max: 16, dmg: 22, color: 0xff5a1a };
/** The Drowned General's tide: his blade slams down and waves roll out, one after another (two; three enraged). */
const WV_FIRST = 0.95, WV_GAP = 0.95, WV_TAIL = 1.3;
const WAVE_RING = { speed: 8, max: 15, dmg: 20, color: 0x2fe0c0 };
/** The Drowned General's blink: sinks into mist, rises behind you, a quick cut (the cue to slide). */
const BL_HIDE = 0.4, BL_SHOW = 1.1, BL_STRIKE = 1.55, BL_END = 2.3, BL_REACH = 3.2, BL_DMG = 30;
export type CombatSound = "windup" | "swing" | "hit" | "kill" | "roar" | "slam" | "wave" | "vanish" | "appear";
const BOSS_NAME = { hl: "Hắc Long", dg: "The Drowned General" } as const;
/** Headings to try (radians off the way it wants to go) when something's in the way. */
const DETOUR = [0.6, 1.2, 1.75, 2.4];
const isCrew = (k: Kind) => k === "pirate" || k === "skeleton" || k === "warlord";
/** Wind-up length (s) by who's swinging: long enough to see coming and step back from. */
function windupOf(a: { kind: Kind; raider?: boolean; boarder?: boolean }) {
  return a.kind === "warlord" ? 0.8 : a.kind === "skeleton" ? 0.85 : a.raider ? 0.75 : a.boarder ? 0.7 : 0.65;
}
const RIM_PIRATE = new THREE.Color(1.0, 0.45, 0.18), RIM_DROWNED = new THREE.Color(0.35, 1.0, 0.62), RIM_WINDUP = new THREE.Color(1.0, 0.16, 0.05);

/** A pirate look on one of the villager characters (public/assets/q/character): outfit dye, hair and skin colours. */
interface CrewLook {
  base: "villager_m" | "villager_f" | "fisher_m" | "fisher_f" | "ranger_m" | "ranger_f";
  dye: string;
  hair: string;
  skin?: string;
  /** a ghostly sheen (the drowned crew) */
  glow?: string;
  sword?: boolean;
}
const PIRATE_LOOKS: CrewLook[] = [
  { base: "ranger_m", dye: "#6e1c1c", hair: "#1a1410", skin: "#c99a74", sword: true }, // the bosun, hooded in red
  { base: "fisher_m", dye: "#34343c", hair: "#16110e", skin: "#a8774f", sword: true }, // bearded, in black
  { base: "villager_f", dye: "#2a3a5e", hair: "#120e0c", skin: "#d1a27a", sword: true }, // navy coat
  { base: "ranger_f", dye: "#2b2522", hair: "#2a1a12", skin: "#b5835c", sword: true }, // black hood
  { base: "villager_m", dye: "#5c2a1e", hair: "#0f0c0a", skin: "#8f5e3c", sword: true }, // rust red
  { base: "fisher_f", dye: "#1f4a48", hair: "#3a2214", skin: "#c4916a", sword: true }, // sea green
];
/** The drowned crew that haunts the pirates' beach (the "skeleton" kind): grey-green and glowing faintly. */
const DROWNED_LOOKS: CrewLook[] = [
  { base: "fisher_m", dye: "#5d6b63", hair: "#6f7f72", skin: "#93ad9a", glow: "#2f6b4a", sword: true },
  { base: "villager_m", dye: "#4e5a55", hair: "#5d6d61", skin: "#8aa592", glow: "#2f6b4a", sword: true },
];
/** The boss castles' lords (seed parity picks: even = Hắc Long the pirate warlord, odd = the drowned general). */
const WARLORD_LOOKS: CrewLook[] = [
  { base: "ranger_m", dye: "#8c1010", hair: "#0a0806", skin: "#b07a52", glow: "#5a1a00", sword: true },
  { base: "fisher_m", dye: "#2f4a3e", hair: "#a8c4b0", skin: "#7fa58c", glow: "#1f8a50", sword: true },
];
/** Wildlife's pirate clip names -> the villager clips (Universal Animation Library). */
const CREW_CLIPS: Record<string, string> = { Idle: "idle", Walk: "walk", Run: "run", Sprint: "sprint", Sword: "chop", Death: "death", HitReact: "hit" };

const crewGltf = new Map<string, Promise<{ scene: THREE.Object3D; animations: THREE.AnimationClip[] }>>();
async function villagerCrew(look: CrewLook): Promise<Template> {
  let p = crewGltf.get(look.base);
  if (!p) crewGltf.set(look.base, (p = new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}assets/q/character/${look.base}.glb`)));
  const g = await p;
  const obj = cloneSkinned(g.scene);
  // dye: the same material slots the player's look tints (MI_Peasant / MI_Ranger outfit, MI_Hair, MI_Superhero skin)
  const tinted = new Map<THREE.Material, THREE.Material>();
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = true;
    m.frustumCulled = false;
    const tint = (mat: THREE.Material) => {
      let c = tinted.get(mat) as THREE.MeshStandardMaterial | undefined;
      if (c) return c;
      c = mat.clone() as THREE.MeshStandardMaterial;
      const n = mat.name;
      if (/^MI_Hair/.test(n)) c.color.set(look.hair);
      else if (/^MI_(Peasant|Ranger)/.test(n)) c.color.set(look.dye);
      else if (/^MI_(Superhero|Regular)/.test(n) && look.skin) c.color.set(look.skin);
      if (look.glow && c.emissive) {
        c.emissive.set(look.glow);
        c.emissiveIntensity = 0.35;
      }
      tinted.set(mat, c);
      return c;
    };
    m.material = Array.isArray(m.material) ? m.material.map(tint) : tint(m.material);
  });
  if (look.sword && CharacterView.itemLoader) {
    const hand = obj.getObjectByName("hand_r");
    if (hand) {
      const sword = await CharacterView.itemLoader("sword");
      obj.updateMatrixWorld(true);
      const s = hand.getWorldScale(new THREE.Vector3()).x || 1;
      const holder = new THREE.Group();
      holder.add(sword);
      holder.scale.setScalar(1 / s);
      holder.rotation.set(Math.PI / 2, 0, 0); // as a player holds it (CharacterView.setHeld)
      holder.position.set(0, 0.06 / s, 0);
      hand.add(holder);
    }
  }
  const byName = new Map(g.animations.map((a) => [a.name, a]));
  const clips = new Map<string, THREE.AnimationClip>();
  for (const [k, v] of Object.entries(CREW_CLIPS)) {
    const c = byName.get(v);
    if (c) clips.set(k, c);
  }
  return { obj, clips };
}

export class Wildlife {
  private templates = new Map<Kind, Template>();
  /** several looks for one kind (the pirate crew) */
  private variants = new Map<Kind, Template[]>();
  private list: Animal[] = [];
  /** host: this client simulates the animals and broadcasts them; puppet: it shows the host's snapshots */
  host = true;
  private tmp = new THREE.Vector3();
  /** sparks, mist, shockwaves (set by the game) */
  fx: CombatFx | null = null;
  /** Walkable surfaces that aren't terrain (a crippled ship's deck): height there, or null. */
  groundAt: (x: number, z: number) => number | null = () => null;

  constructor(
    private scene: THREE.Scene,
    private terrain: Terrain,
    private ev: WildlifeEvents,
  ) {}

  async load() {
    const L = new FBXLoader();
    const base = `${import.meta.env.BASE_URL}assets/q/animals/`;
    // FBX is authored in centimetres; recolour the farm pig into a wild boar and the cow into a water buffalo
    const prep = async (kind: Kind, file: string, scale: number, colors: Record<string, string>) => {
      const g = await L.loadAsync(base + file);
      g.scale.setScalar(scale);
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.castShadow = true;
        m.frustumCulled = false;
        consolidateGroups(m.geometry);
        const tint = (mat: THREE.Material) => {
          const c = mat.clone() as THREE.MeshPhongMaterial;
          const col = colors[mat.name];
          if (col && c.color) c.color.set(col);
          if ("shininess" in c) c.shininess = 4;
          return c;
        };
        m.material = Array.isArray(m.material) ? m.material.map(tint) : tint(m.material);
      });
      this.templates.set(kind, { obj: g, clips: new Map(g.animations.map((a) => [a.name.replace(/^.*\|/, ""), a])) });
    };
    await Promise.all([
      prep("boar", "Pig.fbx", 0.0013, { "Material.003": "#5b3a28", Material: "#24160d" }),
      prep("buffalo", "Cow.fbx", 0.0027, { White: "#4a4a52", Black: "#1f1f24", Pink: "#3b3030" }),
      prep("shark", "Shark.fbx", 0.0021, {}),
    ]).catch((e) => console.warn("[wildlife] models failed", e));
    this.templates.set("egret", { obj: makeEgret(), clips: new Map() });
    // the pirate crew: the villagers' own Quaternius characters (Universal base bodies + Fantasy outfits, Universal
    // Animation Library), dyed in pirate colours and armed with a sword, so pirates look like people of this world
    try {
      const [pirates, drowned] = await Promise.all([Promise.all(PIRATE_LOOKS.map((l) => villagerCrew(l))), Promise.all(DROWNED_LOOKS.map((l) => villagerCrew(l)))]);
      this.variants.set("pirate", pirates);
      this.templates.set("pirate", pirates[0]);
      this.variants.set("skeleton", drowned);
      this.templates.set("skeleton", drowned[0]);
      // the boss castles' lords: a crimson-and-gold pirate warlord and a drowned general, half as big again
      const lords = await Promise.all(WARLORD_LOOKS.map((l) => villagerCrew(l)));
      for (const t of lords) t.obj.scale.multiplyScalar(1.45);
      this.variants.set("warlord", lords);
      this.templates.set("warlord", lords[0]);
    } catch (e) {
      console.warn("[wildlife] pirate crew failed", e);
    }
    this.spawnAll();
  }

  private spawn(kind: Kind, x: number, z: number, seed: number) {
    const vs = this.variants.get(kind);
    const t = vs ? vs[seed % vs.length] : this.templates.get(kind);
    if (!t) return;
    const obj = cloneSkinned(t.obj);
    const root = new THREE.Group();
    root.add(obj);
    this.scene.add(root);
    const mixer = new THREE.AnimationMixer(obj);
    const actions = new Map([...t.clips].map(([n, c]) => [n, mixer.clipAction(c)]));
    const rnd = mulberry32(seed);
    const a: Animal = {
      id: this.list.length, net: null, kind, obj: root, mixer, actions, current: "", home: new THREE.Vector3(x, 0, z), pos: new THREE.Vector3(x, 0, z), yaw: rnd() * 6.28, hp: STATS[kind].hp, target: null, wait: rnd() * 3, cooldown: 0, angry: 0, dead: 0, rnd, fly: 0, attackT: 0,
      atk: 0, atkT: 0, token: false, tokenT: 0, prey: null, ring: 0, ringTmp: 0, engagedT: 0, role: seed % 3 === 0 ? 2 : seed % 3 === 1 ? 1 : 0, stagger: 0, poise: 0, kbx: 0, kbz: 0, flash: 0, freeze: 0,
      // pirates get their own materials with a rim light (to tell them from villagers, and flash when struck)
      glow: isCrew(kind) ? addGlow(obj) : null,
      slot: 0, wade: null, rideY: null, lantern: null, detour: 0,
      sp: 0, spT: 0, spN: 0, spCd: 0, spHits: 0, spFrom: new THREE.Vector3(), spTo: new THREE.Vector3(), lift: 0, hidden: false, enraged: false, introduced: false, lane: null, rings: [],
    };
    this.play(a, kind === "shark" ? "Swim" : "Idle");
    this.list.push(a);
  }

  /** Deterministic spots: boars in groves and bamboo, buffalo in open meadows, sharks in deep water. */
  private spawnAll() {
    const T = this.terrain;
    const rnd = mulberry32(777);
    const want: Record<Kind, number> = { boar: 36, buffalo: 9, shark: 7, egret: 0, pirate: 0, skeleton: 0, warlord: 0 };
    // (boars keep well away from the villages and hamlets)
    const homesteads = [PLACES.village, PLACES.anHai, PLACES.be];
    const got: Record<Kind, number> = { boar: 0, buffalo: 0, shark: 0, egret: 0, pirate: 0, skeleton: 0, warlord: 0 };
    for (let tries = 0; tries < 20000; tries++) {
      const x = -480 + rnd() * 960, z = -480 + rnd() * 960;
      const h = T.heightAt(x, z), b = T.biomeAt(x, z);
      let kind: Kind | null = null;
      if ((b === BIOME.FOREST || b === BIOME.BAMBOO || (b === BIOME.GRASS && rnd() < 0.25)) && h > 1.5 && homesteads.every((v) => Math.hypot(v.x - x, v.z - z) > 70)) kind = "boar";
      else if (b === BIOME.GRASS && h > 2 && T.slopeAt(x, z) < 0.3 && T.coastAt(x, z) > 25) kind = "buffalo";
      else if (h < -9 && T.coastAt(x, z) > -160) kind = "shark";
      if (!kind || got[kind] >= want[kind]) continue;
      if (this.list.some((a) => Math.hypot(a.home.x - x, a.home.z - z) < (kind === "boar" && a.kind === "boar" ? 20 : 30))) continue;
      got[kind]++;
      this.spawn(kind, x, z, tries + 1);
    }
    console.info(`[wildlife] ${got.boar} boars, ${got.buffalo} buffalo, ${got.shark} sharks`);
    this.spawnMainland();
  }

  /** The mainland: buffalo in the paddies, boars in the forests, egrets along the rivers and lagoons. */
  private spawnMainland() {
    const rnd = mulberry32(4242);
    const want: Record<Kind, number> = { boar: 34, buffalo: 16, shark: 0, egret: 22, pirate: 0, skeleton: 0, warlord: 0 };
    const got: Record<Kind, number> = { boar: 0, buffalo: 0, shark: 0, egret: 0, pirate: 0, skeleton: 0, warlord: 0 };
    const start = this.list.length;
    for (let tries = 0; tries < 6000; tries++) {
      const x = -3000 + rnd() * 1950, z = -2200 + rnd() * 4400;
      const p = mainlandSample(x, z);
      if (p.h < 0.4) continue;
      let kind: Kind | null = null;
      if (p.b === BIOME.FIELD) kind = "buffalo";
      else if ((p.b === BIOME.FOREST || (p.b === BIOME.GRASS && rnd() < 0.3)) && p.slope < 0.5 && !builtUp(x, z, 60)) kind = "boar";
      else if (p.coast < 14 && p.coast > 1 && (p.b === BIOME.GRASS || p.b === BIOME.SAND || p.b === BIOME.BAMBOO) && x < coastX(z) - 40) kind = "egret";
      if (!kind || got[kind] >= want[kind]) continue;
      const gap = kind === "egret" ? 25 : kind === "boar" ? 32 : 45;
      if (this.list.slice(start).some((a) => a.kind === kind && Math.hypot(a.home.x - x, a.home.z - z) < gap)) continue;
      got[kind]++;
      this.spawn(kind, x, z, 90000 + tries);
      // buffalo and egrets keep company: a second one close by
      if ((kind === "buffalo" || kind === "egret") && got[kind] < want[kind]) {
        got[kind]++;
        this.spawn(kind, x + 3 + rnd() * 3, z + rnd() * 4 - 2, 190000 + tries);
      }
    }
    console.info(`[wildlife] mainland: ${got.boar} boars, ${got.buffalo} buffalo, ${got.egret} egrets`);
    this.spawnGarrison();
    this.spawnCastles();
  }

  /** The pirate garrison on Đảo Hải Tặc: a crew in the fortress yard and on the gate, skeletons on the beach. */
  private spawnGarrison() {
    const f = PIRATE_ISLE.fort;
    const yard: [number, number][] = [[0, 0], [-8, 4], [8, 5], [-12, -6], [12, -5], [-4, 14], [4, 16], [0, 26]];
    yard.forEach(([dx, dz], i) => this.spawn("pirate", f.x + dx, f.z + 6 + dz, 300000 + i));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI + 0.3;
      this.spawn("skeleton", PIRATE_ISLE.x + Math.cos(a) * 110, PIRATE_ISLE.z + Math.sin(a) * 60 + 60, 310000 + i);
    }
    // the crew of a crippled pirate ship, fighting on her deck (out of sight until a ship strikes her colours)
    for (let i = 0; i < 6; i++) {
      this.spawn("pirate", f.x, f.z - 44, 330000 + i);
      const a = this.list[this.list.length - 1];
      a.boarder = true;
      a.deck = -1;
      a.obj.visible = false;
    }
    // the raiding party (kept out of sight until a raid): the captain hangs back, two flank, the rest go straight in
    for (let i = 0; i < 5; i++) {
      this.spawn("pirate", f.x, f.z - 40, 320000 + i);
      const a = this.list[this.list.length - 1];
      a.raider = true;
      a.raidId = -1;
      a.obj.visible = false;
      a.slot = i;
      a.role = i === 0 ? 2 : i % 2 ? 1 : 0;
      // a lantern in the off hand, lit at night (the same lantern players carry)
      const hand = a.obj.getObjectByName("hand_l");
      if (hand && CharacterView.itemLoader)
        void CharacterView.itemLoader("lantern").then((m) => {
          a.obj.updateMatrixWorld(true);
          const sc = hand.getWorldScale(new THREE.Vector3()).x || 1;
          const holder = new THREE.Group();
          holder.add(m);
          holder.scale.setScalar(1 / sc);
          holder.rotation.set(Math.PI / 2, 0, 0);
          holder.position.set(0, 0.06 / sc, 0);
          holder.visible = false;
          hand.add(holder);
          a.lantern = holder;
        });
    }
  }

  /**
   * The boss castles' garrisons (world/castleLayout.ts): guards about the courts and the gate, and the warlord
   * before his hall. Spawned in a fixed order with the rest, so ids match on every client.
   */
  private spawnCastles() {
    BOSS_CASTLES.forEach((c, ci) => {
      const crew: Kind = c.id === "sh" ? "skeleton" : "pirate";
      guardSpotsOf(c).forEach((g, i) => {
        const w = toWorld(c, g.x, g.z);
        this.spawn(crew, w.x, w.z, 350000 + ci * 100 + i);
      });
      const b = toWorld(c, bossSpot(c).x, bossSpot(c).z);
      this.spawn("warlord", b.x, b.z, 360000 + ci * 2 + (c.id === "sh" ? 1 : 0));
      const lord = this.list[this.list.length - 1];
      if (lord?.kind === "warlord") {
        lord.boss = c.id === "sh" ? "dg" : "hl";
        lord.role = 0; // (a lord leads from the front)
      }
    });
  }

  /** The castle lords, for their health bars: where they are and how they're doing. */
  warlords(): { pos: THREE.Vector3; hp: number; max: number; dead: boolean }[] {
    return this.list.filter((a) => a.kind === "warlord").map((a) => ({ pos: a.pos, hp: a.hp, max: STATS.warlord.hp, dead: a.dead > 0 }));
  }

  /** The crew models (for the pirate ships' decks). */
  crewTemplates(): Template[] {
    return [...(this.variants.get("pirate") ?? []), ...(this.variants.get("skeleton") ?? []).slice(0, 1)];
  }

  /**
   * Put the deck crew on ship `id`'s deck at `spots` (null: nobody's fighting on a deck). Calling again for the
   * same ship keeps them as they are.
   */
  setDeck(id: number | null, spots: THREE.Vector3[] = []) {
    const crew = this.list.filter((a) => a.boarder);
    crew.forEach((a, k) => {
      if (id === null || k >= spots.length) {
        a.deck = -1;
        a.obj.visible = false;
        return;
      }
      if (a.deck === id) return;
      a.deck = id;
      a.pos.copy(spots[k]);
      a.home.copy(spots[k]);
      a.hp = STATS.pirate.hp;
      a.dead = 0;
      a.obj.rotation.z = 0;
      a.angry = 400;
      a.target = null;
      this.play(a, "Idle");
    });
  }
  /** How many of the deck crew are still standing. */
  boardersAlive() {
    return this.list.filter((a) => a.boarder && a.deck !== -1 && !a.dead).length;
  }

  /** How many of the raiding party are still fighting. */
  raidersAlive() {
    return this.list.filter((a) => a.raider && !a.dead && a.raidId !== -1).length;
  }

  /** Is anyone of the garrison still standing near `p`? */
  guarded(p: THREE.Vector3, r: number) {
    return this.list.some((a) => isCrew(a.kind) && !a.dead && !(a.raider && a.raidId === -1) && !(a.boarder && a.deck === -1) && Math.hypot(a.pos.x - p.x, a.pos.z - p.z) < r);
  }

  private play(a: Animal, name: string, timeScale = 1, fade = 0.25) {
    const act = a.actions.get(name) ?? a.actions.get("Idle") ?? a.actions.get("Swim");
    if (!act) return;
    act.timeScale = timeScale;
    if (a.current === name) return;
    const prev = a.actions.get(a.current);
    act.reset().fadeIn(fade).play();
    if (name === "Death") {
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = true;
    }
    prev?.fadeOut(0.25);
    a.current = name;
  }

  /**
   * Strike from `from` toward `dir` (horizontal unit vector) as player `by`. The host applies damage directly;
   * others send the hit to the host (and show a stagger right away). Returns true if something was hit.
   */
  attack(from: THREE.Vector3, dir: THREE.Vector3, range: number, dmg: number, by: string, arc = 0.45, crit = false): StrikeResult | null {
    // one blow lands on one foe: the nearest one in front of you (within `arc`: the cosine of how far off line)
    let best: Animal | null = null, bd = Infinity, bx = 0, bz = 0;
    for (const a of this.list) {
      if (a.dead || a.hidden || a.kind === "buffalo" || a.kind === "egret" || (a.raider && a.raidId === -1) || (a.boarder && a.deck === -1) || a.rideY !== null) continue;
      const dx = a.pos.x - from.x, dz = a.pos.z - from.z;
      const d = Math.hypot(dx, dz);
      const big = a.kind === "warlord" ? 0.6 : 0; // (a lord is half as big again: easier to reach)
      if (d > range + (a.kind === "shark" ? 1.2 : 0.6) + big || Math.abs(a.pos.y - a.lift - from.y) > 3) continue;
      if (d > 0.3 && (dx * dir.x + dz * dir.z) / d < arc) continue;
      if (d < bd) {
        bd = d;
        best = a;
        bx = dx;
        bz = dz;
      }
    }
    if (!best) return null;
    // knocked back, a flash, and a beat's freeze (hit-stop) so the blow reads (a lord barely budges, and not at
    // all mid-move)
    const n = 1 / Math.max(bd, 0.01), kb = best.kind === "warlord" ? (best.sp ? 0 : 1.2) : 5;
    best.kbx = bx * n * kb;
    best.kbz = bz * n * kb;
    best.flash = 0.13;
    if (!best.sp) best.freeze = crit ? 0.13 : 0.075;
    const kill = best.hp - dmg <= 0;
    damageNumber(this.scene, best.pos, dmg, kill ? "kill" : crit ? "crit" : "hit");
    this.ev.sfx?.(kill ? "kill" : "hit", best.pos);
    if (this.host) this.applyHit(best.id, dmg, by);
    else {
      this.ev.sendHit(best.id, dmg);
      if (isCrew(best.kind)) this.staggerLocal(best);
    }
    const drowned = best.kind === "skeleton" || best.boss === "dg";
    return {
      pos: best.pos,
      kill,
      scale: best.kind === "warlord" ? 1.45 : best.kind === "shark" ? 0.3 : best.kind === "boar" ? 0.45 : 1,
      blood: drowned ? ICHOR : BLOOD_RED,
      ground: best.kind === "shark" ? null : best.pos.y,
      big: best.kind === "warlord" ? 1.8 : best.kind === "boar" ? 0.9 : best.kind === "buffalo" ? 2 : 1.3,
    };
  }

  /** A pirate reels from a blow (unless it's still steadying itself from the last one): its wind-up is broken. */
  private staggerLocal(a: Animal) {
    if (a.poise > 0 || a.sp) return; // (a lord can't be knocked out of a special)
    a.stagger = 0.42;
    a.poise = a.boss ? 3.5 : 1.7;
    if (a.atk === 1) a.atk = 0;
    if (this.host) {
      a.token = false;
      a.cooldown = Math.max(a.cooldown, 0.7);
    }
  }

  /** What (living, hostile) is right by `p`, by name (who just hit you, when the host tells you you've been hit). */
  whatNear(p: THREE.Vector3): string | undefined {
    let best: Animal | null = null, bd = 5;
    for (const a of this.list) {
      if (a.dead || STATS[a.kind].dmg <= 0 || (a.raider && a.raidId === -1) || (a.boarder && a.deck === -1)) continue;
      const d = Math.hypot(a.pos.x - p.x, a.pos.z - p.z);
      if (d < bd) {
        bd = d;
        best = a;
      }
    }
    return best ? NAMES[best.kind] : undefined;
  }

  /** Kinds of (living) animals within `r` m of `p` (for the journal). */
  kindsNear(p: THREE.Vector3, r: number): string[] {
    return [...new Set(this.list.filter((a) => !a.dead && Math.hypot(a.pos.x - p.x, a.pos.z - p.z) < r).map((a) => a.kind))];
  }

  /** What killing animal `id` gives (for a non-host player who landed the killing blow). */
  dropsFor(id: number): [[ItemId, number][], string] {
    const a = this.list[id];
    if (!a) return [[], "animal"];
    return [STATS[a.kind].drops(), NAMES[a.kind]];
  }

  /** (host) damage from player `by` (local or relayed). */
  applyHit(id: number, dmg: number, by: string) {
    const a = this.list[id];
    if (!a || a.dead || a.kind === "buffalo" || a.kind === "egret") return;
    a.hp -= dmg;
    a.angry = 25;
    if (a.hp <= 0) {
      a.dead = 0.001;
      a.atk = 0;
      a.token = false;
      if (a.boss) this.endSpecial(a, true);
      this.play(a, "Death", 1, 0.12);
      this.ev.killed(id, by, STATS[a.kind].drops(), NAMES[a.kind]);
    } else if (isCrew(a.kind)) {
      this.staggerLocal(a);
      a.flash = Math.max(a.flash, 0.1);
    }
  }

  /** (host) compact state for everyone else: [id, x, z, yaw, anim, hp] for animals near any player. */
  snapshot(players: WildPlayer[]): number[][] {
    const f = (n: number) => Math.round(n * 100) / 100;
    return this.list
      .filter((a) => players.some((p) => Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z) < 200))
      .slice(0, 64)
      .map((a) => [a.id, f(a.pos.x), f(a.pos.z), f(a.yaw), a.kind === "egret" ? (a.fly > 0.3 ? ANIM_RUN : a.target ? ANIM_MOVE : ANIM_IDLE) : a.sp ? ANIM_SP + a.sp * 2 + (a.spN & 1) : a.atk === 1 ? ANIM_WINDUP : a.atk === 2 ? ANIM_STRIKE : a.stagger > 0 ? ANIM_STAGGER : a.current === "Idle" || a.current === "Death" ? ANIM_IDLE : a.current === "Run" || (a.actions.get(a.current)?.timeScale ?? 1) > 1.3 ? ANIM_RUN : ANIM_MOVE, Math.max(0, Math.round(a.hp))]);
  }

  /** (puppet) apply the host's snapshot. */
  applySnapshot(rows: number[][]) {
    for (const [id, x, z, yaw, anim, hp] of rows) {
      const a = this.list[id];
      if (!a) continue;
      // a swing starting or landing (the crew play it out themselves, see update)
      const was = a.net?.anim;
      if (isCrew(a.kind) && anim !== was) {
        if (anim >= ANIM_SP && a.boss) this.beginSpecial(a, (anim - ANIM_SP) >> 1);
        else if (anim === ANIM_WINDUP) {
          a.atk = 1;
          a.atkT = 0;
          this.ev.sfx?.("windup", a.pos);
        } else if (anim === ANIM_STRIKE && a.atk !== 2) {
          a.atk = 2;
          a.atkT = 0;
          this.ev.sfx?.("swing", a.pos);
        }
      }
      a.net = { x, z, yaw, anim, hp };
      if (hp <= 0 && !a.dead) {
        a.dead = 0.001;
        if (a.boss) this.endSpecial(a, true);
        this.play(a, "Death");
      } else if (hp > 0 && a.dead) {
        a.dead = 0;
        a.obj.rotation.z = 0;
        a.pos.set(x, a.pos.y, z);
      }
      a.hp = hp;
    }
  }

  /** pirates fighting this frame (for keeping them apart), and who's after whom */
  private activeCrew: Animal[] = [];
  private fightGroups = new Map<string, Animal[]>();
  private ringTimer = 0;
  /** the raiding party's leader (first one standing ashore), and whether they've reached the town */
  private leader: Animal | null = null;
  private raidArrived = false;
  private tmpC = new THREE.Color();
  /** Keeps a pirate out of buildings (set by the game: the village's house footprints). */
  pushOut: ((p: THREE.Vector3) => void) | null = null;
  /** Something solid (a building, a wall) at standing height on the ground at (x, y, z)? (set by the game) */
  solidAt: ((x: number, y: number, z: number) => boolean) | null = null;

  /**
   * @param players everyone the animals can see (local player first)
   * @param me where the local player is (what's drawn)
   * @param raid the raid going on (see RaidDirector): the landing boat while it rows in, where the party lands
   */
  update(dt: number, players: WildPlayer[], me: THREE.Vector3, night: number, t: number, raid: WildRaid | null = null) {
    if (this.host) this.planFights(dt, players);
    this.activeCrew.length = 0;
    this.leader = null;
    if (raid)
      for (const a of this.list)
        if (a.raider && a.raidId === raid.id && !a.dead && a.rideY === null && !a.wade) {
          this.leader = a;
          break;
        }
    for (const a of this.list) {
      if (a.raider) {
        if (!raid) {
          a.obj.visible = false;
          a.raidId = -1;
          a.rideY = null;
          continue;
        }
        if (a.raidId !== raid.id) this.joinRaid(a, raid);
        this.rideRaid(a, raid);
      }
      if (a.boarder && a.deck === -1) {
        a.obj.visible = false;
        continue;
      }
      const near = Math.hypot(a.pos.x - me.x, a.pos.z - me.z) < 180;
      const active = this.host ? players.some((p) => Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z) < 180) : near;
      a.obj.visible = near && !(a.dead > 4) && !a.hidden;
      if (a.lantern) a.lantern.visible = night > 0.35;
      if (!active) continue;
      const s = STATS[a.kind];
      this.updateGlow(a, dt, night);
      if (a.boss) this.bossWatch(a, me);
      if (a.dead) {
        a.dead += dt;
        if (a.kind !== "buffalo" && !a.actions.has("Death")) a.obj.rotation.z = Math.min(Math.PI / 2, a.dead * 4); // tip over
        if (this.host && a.dead > 120 && !a.boarder && !a.raider) {
          // a new one wanders in
          a.dead = 0;
          a.hp = s.hp;
          a.pos.copy(a.home);
          a.obj.rotation.z = 0;
          a.angry = 0;
          this.play(a, a.kind === "shark" ? "Swim" : "Idle");
        }
        a.mixer.update(dt);
        this.place(a, t);
        continue;
      }
      if (a.rideY !== null) {
        // standing in the landing boat as it rows in
        this.play(a, "Idle");
        a.mixer.update(dt);
        this.place(a, t);
        continue;
      }
      if (!this.host) {
        // follow the host's snapshots smoothly
        if (a.boss) this.bossLocal(a, dt, players[0]);
        if (a.net) {
          const k = 1 - Math.exp(-dt * 8);
          // (mid-charge a lord runs his own lane here; mid-blink he reappears where the host put him)
          if (!(a.sp === SP_CHARGE && a.spT >= CH_WIND && a.spT < CH_WIND + CH_DASH)) {
            a.pos.x += (a.net.x - a.pos.x) * k;
            a.pos.z += (a.net.z - a.pos.z) * k;
          }
          if (a.hidden) a.pos.set(a.net.x, a.pos.y, a.net.z);
          let dy = a.net.yaw - a.yaw;
          dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          a.yaw += dy * k;
          const run = a.net.anim === ANIM_RUN, move = a.net.anim !== ANIM_IDLE;
          if (a.kind === "egret") {
            a.fly = run ? Math.min(7, a.fly + dt * 3) : Math.max(0, a.fly - dt * 2);
            this.poseEgret(a, move, t);
          } else if (a.kind === "shark") this.play(a, "Swim", run ? 1.8 : 1);
          else if (a.kind === "boar") this.play(a, move ? "Jump" : "Idle", run ? 1.6 : 1.1);
          else if (isCrew(a.kind)) {
            // the host says when a swing starts and lands (applySnapshot); play it out here
            if (a.atk) {
              a.atkT += dt;
              if ((a.atk === 2 && a.atkT > STRIKE_SECS + RECOVER_SECS) || (a.atk === 1 && a.atkT > windupOf(a) + 0.6)) a.atk = 0;
            }
            a.stagger = a.net.anim === ANIM_STAGGER ? 0.1 : Math.max(0, a.stagger - dt);
            if (a.sp) this.animateBoss(a);
            else this.animateCrew(a, run ? 4 : move ? 1.6 : 0);
          } else this.play(a, move ? "WalkSlow" : "Idle");
        }
        if (a.freeze > 0) a.freeze -= dt;
        else a.mixer.update(dt);
        this.place(a, t);
        continue;
      }
      if (a.kind === "egret") {
        this.updateEgret(a, dt, players, t);
        continue;
      }
      if (isCrew(a.kind)) {
        this.activeCrew.push(a);
        this.updateFighter(a, dt, players, t, raid);
        continue;
      }
      a.cooldown -= dt;
      a.angry = Math.max(0, a.angry - dt);
      // pick the closest player this animal would go after
      let prey: WildPlayer | null = null, pd = Infinity;
      for (const p of players) {
        if (!p.exposed || s.chase <= 0) continue;
        const d = Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z);
        const wants = a.kind === "boar" ? d < (night > 0.5 ? 13 : 8) || (a.angry > 0 && d < 30) : p.swimming && d < 26;
        if (wants && d < pd) {
          pd = d;
          prey = p;
        }
      }
      if (a.kind === "boar" && a.hp < s.hp * 0.25) prey = null; // wounded: run off
      let speed = 0;
      let threat: WildPlayer | null = null, td = Infinity;
      for (const p of players) {
        const d = Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z);
        if (d < td) {
          td = d;
          threat = p;
        }
      }
      if (prey) {
        a.target = this.tmp.set(prey.pos.x, 0, prey.pos.z).clone();
        speed = s.chase;
        if (pd < s.reach && a.cooldown <= 0) {
          a.cooldown = a.kind === "shark" ? 1.6 : 1.2;
          a.attackT = 0.7;
          if (prey === players[0]) this.ev.hurt(s.dmg, a.pos.clone(), NAMES[a.kind]);
          else this.ev.hurtOther(prey.id, s.dmg, a.pos.clone());
        }
        if (pd < s.reach * 0.8) speed = 0;
      } else if (a.angry === 0 && a.hp < s.hp && a.kind === "boar" && td < 15 && threat) {
        // flee straight away from the nearest player
        a.target = a.pos.clone().add(this.tmp.set(a.pos.x - threat.pos.x, 0, a.pos.z - threat.pos.z).setLength(12));
        speed = s.chase;
      } else if (!a.target) {
        a.wait -= dt;
        if (a.wait <= 0) {
          const r = a.kind === "shark" ? 22 : 14;
          const ang = a.rnd() * 6.28;
          a.target = new THREE.Vector3(a.home.x + Math.cos(ang) * r * a.rnd(), 0, a.home.z + Math.sin(ang) * r * a.rnd());
        }
      } else speed = s.speed;
      if (a.target && speed > 0) {
        const dx = a.target.x - a.pos.x, dz = a.target.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.6) {
          a.target = null;
          a.wait = 2 + a.rnd() * 7;
        } else {
          const nx = a.pos.x + (dx / d) * Math.min(d, speed * dt), nz = a.pos.z + (dz / d) * Math.min(d, speed * dt);
          // land animals stay on land, sharks stay in deep-ish water
          const hn = this.terrain.heightAt(nx, nz);
          const ok = a.kind === "shark" ? hn < -2.5 : hn > 0.3 && !this.solidAt?.(nx, this.groundAt(nx, nz) ?? hn, nz);
          if (ok) {
            a.pos.x = nx;
            a.pos.z = nz;
          } else a.target = null;
          const want = Math.atan2(dx, dz); // FBX animals face +z
          let dy = want - a.yaw;
          dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          a.yaw += dy * Math.min(1, dt * 5);
        }
      }
      a.attackT = Math.max(0, a.attackT - dt);
      if (a.kind === "shark") this.play(a, "Swim", speed > 3 ? 1.8 : 1);
      else if (a.kind === "boar") this.play(a, speed > 0 ? "Jump" : "Idle", speed > 3 ? 1.6 : 1.1); // a bounding gallop
      else this.play(a, speed > 0 ? "WalkSlow" : "Idle");
      a.mixer.update(dt);
      this.place(a, t);
    }
    if (this.host) this.separate(players);
  }

  // ------------------------------------------------------------------ pirates: raids and fighting

  /** A new raid: the party is fresh, and either about to row in or (joining late) already ashore. */
  private joinRaid(a: Animal, raid: WildRaid) {
    a.raidId = raid.id;
    a.hp = STATS[a.kind].hp;
    a.dead = 0;
    a.obj.rotation.z = 0;
    a.angry = 0;
    a.atk = 0;
    a.token = false;
    a.prey = null;
    a.stagger = 0;
    a.kbx = a.kbz = 0;
    a.wade = null;
    a.rideY = null;
    a.target = null;
    this.raidArrived = false;
    this.play(a, "Idle");
    // where they'll spread out to plunder once they reach the town (up the beach from where they land)
    const [x, z] = this.wedgeAt(raid.dry, raid.land, a.slot);
    a.home.set(x, 0, z);
    if (raid.ashore) a.pos.set(x, 0, z);
  }

  /** A spot in the wedge (place `k`) led from just inland of `at`, heading toward `to` (all of it on dry land). */
  private wedgeAt(at: [number, number], to: [number, number], k: number): [number, number] {
    const h = Math.atan2(to[0] - at[0], to[1] - at[1]);
    const o = WEDGE[k % WEDGE.length];
    const lead = 5; // (the wedge trails behind its point: start it far enough up the beach)
    return [at[0] + Math.cos(h) * o[0] + Math.sin(h) * (o[1] + lead), at[1] - Math.sin(h) * o[0] + Math.cos(h) * (o[1] + lead)];
  }

  /** In the landing boat while it rows in (two by two along the hull); out and wading ashore when it grounds. */
  private rideRaid(a: Animal, raid: WildRaid) {
    const b = raid.boat;
    if (!raid.ashore && b) {
      const along = 1.5 - Math.floor(a.slot / 2) * 1.2, side = a.slot === 4 ? 0 : a.slot % 2 ? 0.42 : -0.42;
      a.pos.set(b.x + Math.sin(b.yaw) * along + Math.cos(b.yaw) * side, 0, b.z + Math.cos(b.yaw) * along - Math.sin(b.yaw) * side);
      a.yaw = b.yaw;
      a.rideY = b.y + 0.22;
      return;
    }
    if (a.rideY !== null) {
      a.rideY = null;
      if (this.host && !a.dead) {
        const [x, z] = this.wedgeAt(raid.dry, raid.land, a.slot);
        a.wade = new THREE.Vector3(x, 0, z);
      }
    }
  }

  /** (host) Who's after whom: spread each pack round its prey, and hand out the turns to swing. */
  private planFights(dt: number, players: WildPlayer[]) {
    for (const g of this.fightGroups.values()) g.length = 0;
    for (const a of this.list) {
      if (!isCrew(a.kind) || a.dead || !a.prey || a.rideY !== null) continue;
      let g = this.fightGroups.get(a.prey);
      if (!g) this.fightGroups.set(a.prey, (g = []));
      g.push(a);
    }
    this.ringTimer -= dt;
    const reRing = this.ringTimer <= 0;
    if (reRing) this.ringTimer = 0.35;
    for (const [id, g] of this.fightGroups) {
      if (!g.length) continue;
      let p: WildPlayer | null = null;
      for (const q of players) if (q.id === id) p = q;
      if (!p) continue;
      if (reRing) assignRing(g, p.pos.x, p.pos.z);
      let held = 0;
      for (const a of g) if (a.token) held++;
      const max = Math.min(MAX_ATTACKERS, g.length);
      while (held < max) {
        // the turn goes to whoever's closest and ready (the captain waits unless the pack is thin)
        let best: Animal | null = null, bd = Infinity;
        for (const a of g) {
          if (a.token || a.cooldown > 0 || a.stagger > 0 || a.wade) continue;
          if (a.role === 2 && g.length > 2 && a.engagedT < 12) continue;
          const d = Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z);
          if (d < bd) {
            bd = d;
            best = a;
          }
        }
        if (!best) break;
        best.token = true;
        best.tokenT = 0;
        // a second attacker comes in a beat behind the first, so the blows don't land together
        if (held > 0) best.cooldown = 0.45 + best.rnd() * 0.5;
        held++;
      }
    }
  }

  /** (host) One pirate's turn: wade ashore, march, circle its prey waiting for a turn, or wind up and swing. */
  private updateFighter(a: Animal, dt: number, players: WildPlayer[], t: number, raid: WildRaid | null) {
    const s = STATS[a.kind];
    a.cooldown -= dt;
    a.angry = Math.max(0, a.angry - dt);
    a.poise -= dt;
    if (a.boss) {
      a.spCd -= dt;
      this.bossLocal(a, dt, players[0]);
    }
    if (a.freeze > 0) {
      // hit-stop: hold the pose for a beat
      a.freeze -= dt;
      this.place(a, t);
      return;
    }
    this.knockback(a, dt);
    if (a.wade) {
      // splashing ashore from the boat
      if (this.stepToward(a, a.wade.x, a.wade.z, 3.4, dt, null, true) === 1) a.wade = null;
      this.animateCrew(a, 3.4);
      a.mixer.update(dt);
      this.place(a, t);
      return;
    }
    // the closest player this one would go after
    let prey: WildPlayer | null = null, pd = Infinity;
    for (const p of players) {
      if (!p.exposed) continue;
      const d = Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z);
      if (Math.abs(p.pos.y - a.pos.y) > 9) continue; // (up a cliff, or high on a ship's deck)
      const wants = a.kind === "pirate" ? d < (a.raider ? 30 : 24) || (a.angry > 0 && d < 45) : d < (this.lastNight > 0.5 ? 30 : 16) || (a.angry > 0 && d < 40);
      if (wants && d < pd) {
        pd = d;
        prey = p;
      }
    }
    if (a.prey !== (prey?.id ?? null)) {
      a.token = false;
      a.engagedT = 0;
      if (a.boss && !a.prey) a.spCd = Math.max(a.spCd, 1.6); // (a moment to size you up first)
    }
    a.prey = prey?.id ?? null;
    let speed = 0;
    if (a.stagger > 0) a.stagger -= dt;
    else if (a.sp) this.bossHost(a, dt, prey, pd);
    else if (a.atk) this.swing(a, dt, prey, pd, players);
    else if (!prey) {
      a.token = false;
      speed = this.roam(a, dt, raid);
    } else {
      a.engagedT += dt;
      const dx = prey.pos.x - a.pos.x, dz = prey.pos.z - a.pos.z;
      const face = Math.atan2(dx, dz);
      if (a.boss && a.spCd <= 0 && pd < 15 && Math.abs(prey.pos.y - a.pos.y) < 2.5) this.startSpecial(a, pd);
      else if (a.token) {
        // close in from its own side of the ring (so attackers come at you from different directions)
        a.tokenT += dt;
        if (pd > s.reach * 0.85) {
          const k = pd > 5 ? 0 : s.reach * 0.8;
          speed = s.chase;
          if (this.stepToward(a, prey.pos.x + Math.sin(a.ring) * k, prey.pos.z + Math.cos(a.ring) * k, speed, dt, pd < 4 ? face : null) === 2) speed = 0;
        } else this.turnTo(a, face, dt, 8);
        if (pd < s.reach + 0.15 && Math.cos(face - a.yaw) > 0.8 && a.cooldown <= 0) {
          a.atk = 1;
          a.atkT = 0;
          a.tokenT = 0;
          this.ev.sfx?.("windup", a.pos);
        } else if (a.tokenT > 5) {
          // can't get at them: let someone else try
          a.token = false;
          a.cooldown = 1;
        }
      } else {
        // waiting for a turn: a spot on the ring round the prey, facing them, blade ready
        const R = a.role === 2 && a.engagedT < 12 ? 6.5 : 3.7 + (a.id % 3) * 0.35;
        const gx = prey.pos.x + Math.sin(a.ring) * R, gz = prey.pos.z + Math.cos(a.ring) * R;
        const gd = Math.hypot(gx - a.pos.x, gz - a.pos.z);
        if (gd > 0.4) {
          // backing off is slow (you can corner one), getting round you is quick
          const away = (gx - a.pos.x) * dx + (gz - a.pos.z) * dz < 0;
          speed = away ? 1.3 : gd > 4 ? s.chase : 2;
          if (this.stepToward(a, gx, gz, speed, dt, face) === 2) speed = 0;
        } else this.turnTo(a, face, dt, 6);
      }
    }
    if (a.sp) this.animateBoss(a);
    else this.animateCrew(a, speed);
    a.mixer.update(dt);
    this.place(a, t);
  }
  private lastNight = 0;

  /** The swing itself: wind-up (tracking the prey only slowly), the blow (lands only if they're still there), recovery. */
  private swing(a: Animal, dt: number, prey: WildPlayer | null, pd: number, players: WildPlayer[]) {
    const s = STATS[a.kind];
    const W = windupOf(a);
    a.atkT += dt;
    if (a.atk === 1) {
      if (prey) {
        this.turnTo(a, Math.atan2(prey.pos.x - a.pos.x, prey.pos.z - a.pos.z), dt, 2.2);
        if (pd > s.reach * 0.7) this.stepToward(a, a.pos.x + Math.sin(a.yaw), a.pos.z + Math.cos(a.yaw), 0.7, dt, a.yaw);
      }
      if (a.atkT < W) return;
      a.atk = 2;
      a.atkT = 0;
      // a short lunge with the blow
      const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
      this.stepToward(a, a.pos.x + fx * 0.35, a.pos.z + fz * 0.35, 20, 1, a.yaw);
      this.ev.sfx?.("swing", a.pos);
      const dmg = Math.round(s.dmg * (a.raider ? 0.75 : a.boarder ? 0.7 : 1));
      for (const p of players) {
        if (!p.exposed || Math.abs(p.pos.y - a.pos.y) > 2.2) continue;
        const dx = p.pos.x - a.pos.x, dz = p.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > s.reach + 0.3 || (d > 0.25 && (dx * fx + dz * fz) / d < 0.55)) continue;
        if (p === players[0]) this.ev.hurt(dmg, a.pos.clone(), NAMES[a.kind]);
        else this.ev.hurtOther(p.id, dmg, a.pos.clone());
        break; // one blow, one body
      }
    } else if (a.atkT >= STRIKE_SECS + RECOVER_SECS) {
      a.atk = 0;
      a.token = false;
      a.tokenT = 0;
      a.cooldown = 1 + a.rnd() * 0.9;
    }
  }

  // ------------------------------------------------------------------ bosses: the castle lords' special moves

  /** (host) Pick a signature move for the lord to open with now, `pd` metres from his prey. */
  private startSpecial(a: Animal, pd: number) {
    let sp: number;
    if (a.boss === "hl") sp = pd > 5.5 && a.rnd() < 0.6 ? SP_CHARGE : SP_SLAM;
    else sp = pd > 5.5 && a.rnd() < 0.6 ? SP_BLINK : SP_WAVE;
    a.spN = a.enraged && (sp === SP_CHARGE || sp === SP_BLINK) ? 2 : 1;
    a.atk = 0;
    a.token = false;
    this.beginSpecial(a, sp);
  }

  /** A special starts (host: just picked; others: the host's snapshot says so): reset it and sound it. */
  private beginSpecial(a: Animal, sp: number) {
    this.endSpecial(a);
    a.sp = sp;
    a.spT = 0;
    a.spHits = 0;
    a.spFrom.copy(a.pos);
    a.spTo.copy(a.pos);
    if (sp === SP_CHARGE || sp === SP_SLAM) this.ev.sfx?.("roar", a.pos);
    else if (sp === SP_WAVE) this.ev.sfx?.("windup", a.pos);
    else this.ev.sfx?.("vanish", a.pos);
    if (sp === SP_CHARGE) this.fx?.mist(a.pos, 0xff4010, 10, 0.8, 0.6);
  }

  /** Stop the move (and with `all`, the shockwaves still rolling out too: he's dead). */
  private endSpecial(a: Animal, all = false) {
    a.sp = 0;
    a.lift = 0;
    a.hidden = false;
    a.lane?.dispose();
    a.lane = null;
    if (all) {
      for (const r of a.rings) r.fx?.dispose();
      a.rings.length = 0;
    }
  }

  /** How long the current special lasts. */
  private spEnd(a: Animal) {
    if (a.sp === SP_CHARGE) return CH_END;
    if (a.sp === SP_SLAM) return SL_END + (a.enraged ? SL_RING2 : 0);
    if (a.sp === SP_WAVE) return WV_FIRST + WV_GAP * (this.waveCount(a) - 1) + WV_TAIL;
    return BL_END;
  }
  private waveCount(a: Animal) {
    return a.enraged ? 3 : 2;
  }

  /** Has the move just passed time `at` this frame? */
  private crossed(a: Animal, dt: number, at: number) {
    return a.spT >= at && a.spT - dt < at;
  }

  /**
   * (every client) Play the special out: its telegraphs, its sounds, its shockwaves, and whether it catches the
   * local player `me` (who's hurt through the usual path, where a slide's dodge saves them).
   */
  private bossLocal(a: Animal, dt: number, me: WildPlayer | undefined) {
    this.updateRings(a, dt, me);
    if (!a.sp || a.dead) return;
    a.spT += dt;
    const t = a.spT;
    const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
    const meD = me && me.exposed && Math.abs(me.pos.y - a.pos.y) < 2.4 ? Math.hypot(me.pos.x - a.pos.x, me.pos.z - a.pos.z) : Infinity;
    const strike = (bit: number, dmg: number) => {
      if (a.spHits & bit) return;
      a.spHits |= bit;
      this.ev.hurt(dmg, a.pos.clone(), NAMES[a.kind]);
    };
    if (a.sp === SP_CHARGE) {
      const len = CH_SPEED * CH_DASH + 1.5;
      if (t < CH_WIND) {
        // the lane glows in as he aims, then brightens and pulses once he's locked on
        if (!a.lane) a.lane = this.fx?.lane(0xff3010) ?? null;
        const lock = t > CH_AIM;
        a.lane?.set(a.pos.x, a.pos.y, a.pos.z, a.yaw, len, CH_HALF * 2, lock ? 0.75 + 0.25 * Math.sin(t * 40) : (t / CH_AIM) * 0.45);
        if (lock) a.spFrom.copy(a.pos);
      } else if (t < CH_WIND + CH_DASH) {
        if (this.crossed(a, dt, CH_WIND)) this.ev.sfx?.("swing", a.pos);
        a.lane?.set(a.spFrom.x, a.spFrom.y, a.spFrom.z, a.yaw, len, CH_HALF * 2, 0.5 * (1 - (t - CH_WIND) / CH_DASH));
        // down the lane (both host and others run it, so it lands where it's drawn)
        if (!(a.spHits & 8)) {
          const nx = a.pos.x + fx * CH_SPEED * dt, nz = a.pos.z + fz * CH_SPEED * dt;
          if (this.canStand(a, nx, nz)) {
            a.pos.x = nx;
            a.pos.z = nz;
          } else a.spHits |= 8; // (ran into a wall: stops dead)
        }
        if (Math.random() < 0.7) this.fx?.sparks(new THREE.Vector3(a.pos.x, a.pos.y + 0.1, a.pos.z), 0xff8a3a, 2, 3);
        if (meD < CH_HALF) strike(1, CH_DMG);
      } else if (a.lane) {
        a.lane.dispose();
        a.lane = null;
      }
    } else if (a.sp === SP_SLAM) {
      if (this.crossed(a, dt, SL_JUMP)) this.ev.sfx?.("swing", a.pos);
      if (t >= SL_JUMP && t < SL_LAND) {
        const f = (t - SL_JUMP) / (SL_LAND - SL_JUMP);
        a.lift = 4 * SL_HEIGHT * f * (1 - f);
      } else a.lift = 0;
      if (this.crossed(a, dt, SL_LAND)) {
        if (!this.host && a.net) a.pos.set(a.net.x, a.pos.y, a.net.z);
        this.ev.sfx?.("slam", a.pos);
        this.fx?.sparks(new THREE.Vector3(a.pos.x, a.pos.y + 0.2, a.pos.z), 0xff7a2a, 40, 9);
        this.fx?.mist(a.pos, 0x803010, 18, 2.2, 0.8);
        this.addRing(a, FIRE_RING, SL_HIT_R);
        if (meD < SL_HIT_R) strike(1, SL_DMG);
      }
      if (a.enraged && this.crossed(a, dt, SL_LAND + SL_RING2)) {
        this.ev.sfx?.("slam", a.pos);
        this.addRing(a, FIRE_RING);
      }
    } else if (a.sp === SP_WAVE) {
      for (let k = 0; k < this.waveCount(a); k++) {
        const at = WV_FIRST + WV_GAP * k;
        if (this.crossed(a, dt, at)) {
          this.ev.sfx?.("wave", a.pos);
          this.fx?.mist(a.pos, 0x2fe0c0, 16, 1.6, 2.2);
          this.addRing(a, WAVE_RING, 2.2);
          if (meD < 2.2) strike(1 << (k + 1), WAVE_RING.dmg);
        }
        // the blade rising again for the next one
        if (k > 0 && this.crossed(a, dt, at - 0.4)) this.ev.sfx?.("windup", a.pos);
      }
    } else if (a.sp === SP_BLINK) {
      if (this.crossed(a, dt, BL_HIDE)) {
        this.fx?.mist(a.pos, 0x3fe0a0, 34, 1.2, 1.8);
        a.hidden = true;
      }
      if (this.crossed(a, dt, BL_SHOW)) {
        if (!this.host && a.net) a.pos.set(a.net.x, a.pos.y, a.net.z);
        a.hidden = false;
        this.fx?.mist(a.pos, 0x3fe0a0, 34, 1.2, 1.8);
        this.ev.sfx?.("appear", a.pos);
        this.ev.sfx?.("windup", a.pos);
      }
      if (this.crossed(a, dt, BL_STRIKE)) {
        this.ev.sfx?.("swing", a.pos);
        if (me && meD < BL_REACH) {
          const dx = me.pos.x - a.pos.x, dz = me.pos.z - a.pos.z;
          if (meD < 0.3 || (dx * fx + dz * fz) / meD > -0.1) strike(1, BL_DMG);
        }
      }
    }
    if (t >= this.spEnd(a)) {
      if (this.host && a.spN > 1) {
        // enraged: straight into it again
        a.spN--;
        this.beginSpecial(a, a.sp);
      } else {
        this.endSpecial(a);
        if (this.host) a.spCd = a.enraged ? 2.2 + a.rnd() * 1.2 : 3.6 + a.rnd() * 1.6;
      }
    }
  }

  /** (host) The lord's own movement through a special: turning to aim, the leap's flight, the blink's jump. */
  private bossHost(a: Animal, dt: number, prey: WildPlayer | null, pd: number) {
    const t = a.spT;
    const face = prey ? Math.atan2(prey.pos.x - a.pos.x, prey.pos.z - a.pos.z) : a.yaw;
    if (a.sp === SP_CHARGE) {
      if (t < CH_AIM) this.turnTo(a, face, dt, a.enraged ? 9 : 6);
    } else if (a.sp === SP_SLAM) {
      if (t < SL_JUMP) {
        this.turnTo(a, face, dt, 6);
        // where he'll come down: on you, as you stand at take-off (no further than he can leap)
        a.spFrom.copy(a.pos);
        if (prey) {
          const k = Math.min(1, 9 / Math.max(pd, 0.01));
          const tx = a.pos.x + (prey.pos.x - a.pos.x) * k, tz = a.pos.z + (prey.pos.z - a.pos.z) * k;
          if (this.canStand(a, tx, tz)) a.spTo.set(tx, 0, tz);
          else a.spTo.copy(a.pos);
        }
      } else if (t < SL_LAND) {
        const f = (t - SL_JUMP) / (SL_LAND - SL_JUMP);
        a.pos.x = a.spFrom.x + (a.spTo.x - a.spFrom.x) * f;
        a.pos.z = a.spFrom.z + (a.spTo.z - a.spFrom.z) * f;
      } else if (t - dt < SL_LAND) {
        a.pos.x = a.spTo.x;
        a.pos.z = a.spTo.z;
      }
    } else if (a.sp === SP_WAVE) {
      if (t < WV_FIRST) this.turnTo(a, face, dt, 3);
    } else if (a.sp === SP_BLINK) {
      if (a.hidden && !(a.spHits & 16) && prey) {
        a.spHits |= 16; // (once)
        // rise on the far side of you (or beside you, if that's a wall), facing you
        const dx = prey.pos.x - a.pos.x, dz = prey.pos.z - a.pos.z;
        const d = Math.max(0.01, Math.hypot(dx, dz));
        const spots: [number, number][] = [
          [dx / d, dz / d],
          [-dz / d, dx / d],
          [dz / d, -dx / d],
        ];
        for (const [ux, uz] of spots) {
          const x = prey.pos.x + ux * 2.4, z = prey.pos.z + uz * 2.4;
          if (this.canStand(a, x, z)) {
            a.pos.x = x;
            a.pos.z = z;
            break;
          }
        }
        a.yaw = Math.atan2(prey.pos.x - a.pos.x, prey.pos.z - a.pos.z);
      } else if (!a.hidden && t > BL_SHOW && t < BL_STRIKE) this.turnTo(a, face, dt, 2.5);
    }
  }

  /**
   * A shockwave rolls out from where the lord stands, starting `from` metres out (whoever's inside that took the
   * blow itself, and isn't hit twice).
   */
  private addRing(a: Animal, k: { speed: number; max: number; dmg: number; color: number }, from = 0) {
    const speed = a.enraged ? k.speed * 1.12 : k.speed;
    a.rings.push({ x: a.pos.x, y: a.pos.y, z: a.pos.z, age: from / speed, speed, max: k.max, dmg: k.dmg, color: k.color, hit: false, fx: this.fx?.ring(k.color) ?? null });
  }

  /** The shockwaves grow; one that sweeps over the local player (whatever they're doing but sliding) hurts. */
  private updateRings(a: Animal, dt: number, me: WildPlayer | undefined) {
    if (!a.rings.length) return;
    let w = 0;
    for (const r of a.rings) {
      const r0 = r.age * r.speed;
      r.age += dt;
      const r1 = r.age * r.speed;
      if (r1 > r.max) {
        r.fx?.dispose();
        continue;
      }
      a.rings[w++] = r;
      const fade = 1 - r1 / r.max;
      r.fx?.set(r.x, r.y, r.z, r1, 0.9 * Math.sqrt(fade));
      this.fx?.spray(r.x, r.y, r.z, r1, r.color, 3);
      if (!r.hit && me && me.exposed && Math.abs(me.pos.y - r.y) < 2.3) {
        const d = Math.hypot(me.pos.x - r.x, me.pos.z - r.z);
        if (d > r0 - 0.3 && d <= r1 + 0.3) {
          r.hit = true;
          this.ev.hurt(r.dmg, new THREE.Vector3(r.x, r.y, r.z), NAMES.warlord);
        }
      }
    }
    a.rings.length = w;
  }

  /** The lord's pose through a special (his sword clip posed by hand, as for a pirate's swing). */
  private animateBoss(a: Animal) {
    const t = a.spT;
    const pose = (clip: number) => {
      this.play(a, "Sword", 0, 0.08);
      const act = a.actions.get("Sword");
      if (act) act.time = clip;
    };
    if (a.sp === SP_CHARGE) {
      if (t < CH_WIND) pose(swordClipTime(1, t, CH_WIND));
      else if (t < CH_WIND + CH_DASH) this.play(a, "Sprint", 1.7, 0.06);
      else pose(swordClipTime(2, t - CH_WIND - CH_DASH, 0));
    } else if (a.sp === SP_SLAM) {
      if (t < SL_LAND) pose(swordClipTime(1, t, SL_LAND * 0.8));
      else pose(swordClipTime(2, t - SL_LAND, 0));
    } else if (a.sp === SP_WAVE) {
      if (t < WV_FIRST) return pose(swordClipTime(1, t, WV_FIRST));
      const k = Math.min(this.waveCount(a) - 1, Math.floor((t - WV_FIRST) / WV_GAP));
      const local = t - (WV_FIRST + WV_GAP * k);
      const more = k < this.waveCount(a) - 1;
      if (local < 0.35 || !more) pose(swordClipTime(2, local, 0));
      else pose(swordClipTime(1, local - 0.35, WV_GAP - 0.35));
    } else if (a.sp === SP_BLINK) {
      if (t < BL_SHOW) this.play(a, "HitReact", 0.6, 0.1);
      else if (t < BL_STRIKE) pose(swordClipTime(1, t - BL_SHOW, BL_STRIKE - BL_SHOW));
      else pose(swordClipTime(2, t - BL_STRIKE, 0));
    }
  }

  /** How hard the lord's rim flares red through a special's wind-up (0..1). */
  private spGlow(a: Animal) {
    const t = a.spT;
    const ramp = (t0: number, t1: number) => (t >= t0 && t < t1 ? (t - t0) / (t1 - t0) : 0);
    if (a.sp === SP_CHARGE) return t < CH_WIND + CH_DASH ? Math.min(1, t / CH_WIND) : 0;
    if (a.sp === SP_SLAM) return t < SL_LAND ? Math.min(1, t / SL_LAND) : 0;
    if (a.sp === SP_WAVE) {
      let w = ramp(0, WV_FIRST);
      for (let k = 1; k < this.waveCount(a); k++) w = Math.max(w, ramp(WV_FIRST + WV_GAP * k - 0.45, WV_FIRST + WV_GAP * k));
      return w;
    }
    return ramp(BL_SHOW, BL_STRIKE);
  }

  /** (every client) Warn the local player when they first come near a lord, and when he's enraged. */
  private bossWatch(a: Animal, me: THREE.Vector3) {
    const b = a.boss!;
    if (a.dead || a.hp >= STATS.warlord.hp) {
      a.enraged = false;
      if (a.dead) a.introduced = false;
    }
    if (a.dead) return;
    const d = Math.hypot(a.pos.x - me.x, a.pos.z - me.z);
    if (!a.introduced && d < 26) {
      a.introduced = true;
      this.ev.announce?.(`☠ ${BOSS_NAME[b]}`, true);
      this.ev.announce?.(
        b === "hl"
          ? "Hắc Long's charges and rings of fire can't be outrun. Slide (C) through them at the last moment, then hit back while he catches his breath."
          : "The Drowned General sinks into the mist and rises behind you, and his tide rolls out in rings. Slide (C) through them, then strike.",
      );
    }
    if (!a.enraged && a.hp < STATS.warlord.hp / 2) {
      a.enraged = true;
      if (d < 45) {
        this.ev.announce?.(b === "hl" ? "Hắc Long is enraged!" : "The Drowned General is enraged!", true);
        this.fx?.mist(a.pos, b === "hl" ? 0xff3010 : 0x2fe0c0, 30, 1.4, 2);
        this.ev.sfx?.("roar", a.pos);
      }
    }
  }

  /** No one to fight: the landing party marches on the town in a wedge, then plunders; others go about their posts. */
  private roam(a: Animal, dt: number, raid: WildRaid | null): number {
    const L = this.leader;
    if (a.raider && raid && L && !this.raidArrived) {
      if (a === L) {
        if (Math.hypot(raid.land[0] - a.pos.x, raid.land[1] - a.pos.z) < 6) {
          this.raidArrived = true;
          return 0;
        }
        return this.stepToward(a, raid.land[0], raid.land[1], 2.4, dt, null) === 2 ? ((this.raidArrived = true), 0) : 2.4;
      }
      const o = WEDGE[a.slot % WEDGE.length], h = L.yaw;
      const gx = L.pos.x + Math.cos(h) * o[0] + Math.sin(h) * o[1], gz = L.pos.z - Math.sin(h) * o[0] + Math.cos(h) * o[1];
      const gd = Math.hypot(gx - a.pos.x, gz - a.pos.z);
      if (gd < 0.4) {
        this.turnTo(a, h, dt, 4);
        return 0;
      }
      const sp = gd > 2 ? 3.6 : 2.4;
      return this.stepToward(a, gx, gz, sp, dt, gd < 1.5 ? h : null) === 2 ? 0 : sp;
    }
    // wander about home (raiders: the town they're plundering)
    if (!a.target) {
      a.wait -= dt;
      if (a.wait <= 0) {
        const far = Math.hypot(a.home.x - a.pos.x, a.home.z - a.pos.z) > 16;
        const ang = a.rnd() * 6.28, r = far ? 0 : 10 * a.rnd();
        a.target = new THREE.Vector3(a.home.x + Math.cos(ang) * r, 0, a.home.z + Math.sin(ang) * r);
      }
      return 0;
    }
    const sp = STATS[a.kind].speed;
    const r = this.stepToward(a, a.target.x, a.target.z, sp, dt, null);
    if (r) {
      a.target = null;
      a.wait = 2 + a.rnd() * 6;
      return 0;
    }
    return sp;
  }

  /** Can this one stand at (x, z)? (on land, or a deck; deck hands only on their deck) */
  private canStand(a: Animal, x: number, z: number) {
    const deck = this.groundAt(x, z);
    if (a.boarder) return deck !== null;
    if (deck === null && this.terrain.heightAt(x, z) <= 0.3) return false;
    // walls, closed doors, furniture, castle walls: walk round them, not through
    return !this.solidAt?.(x, deck ?? this.terrain.heightAt(x, z), z);
  }

  /**
   * Walk toward (gx, gz) at `speed`, sliding along whatever's in the way (water's edge, a house), turning to `face`
   * (or the way it's going). 0 = on the way, 1 = arrived, 2 = blocked.
   */
  private stepToward(a: Animal, gx: number, gz: number, speed: number, dt: number, face: number | null, wading = false): 0 | 1 | 2 {
    const dx = gx - a.pos.x, dz = gz - a.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.35) {
      if (face !== null) this.turnTo(a, face, dt, 6);
      return 1;
    }
    const st = Math.min(d, speed * dt);
    const nx = a.pos.x + (dx / d) * st, nz = a.pos.z + (dz / d) * st;
    let moved = true, heading = Math.atan2(dx, dz);
    // (one that's somehow ended up in the shallows can always walk out)
    if (wading || this.canStand(a, nx, nz) || (!a.boarder && !this.canStand(a, a.pos.x, a.pos.z))) {
      a.pos.x = nx;
      a.pos.z = nz;
      a.detour = 0;
    } else {
      // something's in the way (water, a wall): feel round it, keeping to the side we last went round by
      moved = false;
      const side = a.detour || (a.rnd() < 0.5 ? 1 : -1);
      for (const k of DETOUR) {
        const h = heading + side * k;
        const tx = a.pos.x + Math.sin(h) * st, tz = a.pos.z + Math.cos(h) * st;
        if (this.canStand(a, tx, tz)) {
          a.pos.x = tx;
          a.pos.z = tz;
          a.detour = side;
          heading = h;
          moved = true;
          break;
        }
      }
      if (!moved) a.detour = -side;
    }
    if (moved && !a.boarder) this.pushOut?.(a.pos);
    this.turnTo(a, face ?? heading, dt, 6);
    return moved ? 0 : 2;
  }

  private turnTo(a: Animal, want: number, dt: number, rate: number) {
    let dy = want - a.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    a.yaw += dy * Math.min(1, dt * rate);
  }

  /** Thrown back by a blow (eases off quickly; never into the sea or through a wall). */
  private knockback(a: Animal, dt: number) {
    if (Math.abs(a.kbx) + Math.abs(a.kbz) < 0.05) return;
    const nx = a.pos.x + a.kbx * dt, nz = a.pos.z + a.kbz * dt;
    if (this.canStand(a, nx, nz)) {
      a.pos.x = nx;
      a.pos.z = nz;
      if (!a.boarder) this.pushOut?.(a.pos);
    }
    const k = Math.exp(-dt * 9);
    a.kbx *= k;
    a.kbz *= k;
  }

  /** The crew's animation: the sword swing posed by hand (so the wind-up holds), reeling, or getting about. */
  private animateCrew(a: Animal, speed: number) {
    if (a.atk) {
      this.play(a, "Sword", 0, 0.08);
      const act = a.actions.get("Sword");
      if (act) act.time = swordClipTime(a.atk, a.atkT, windupOf(a));
    } else if (a.stagger > 0) this.play(a, "HitReact", 1.2, 0.06);
    else this.play(a, speed > 3 ? "Run" : speed > 0.2 ? "Walk" : "Idle");
  }

  /** (host) Pirates don't stand inside each other, or inside you. */
  private separate(players: WildPlayer[]) {
    const c = this.activeCrew;
    for (let i = 0; i < c.length; i++) {
      const a = c[i];
      if (a.dead || a.rideY !== null) continue;
      for (let j = i + 1; j < c.length; j++) {
        const b = c[j];
        if (b.dead || b.rideY !== null) continue;
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.9 * 0.9 || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), push = (0.9 - d) / 2 / d;
        if (this.canStand(a, a.pos.x - dx * push, a.pos.z - dz * push)) {
          a.pos.x -= dx * push;
          a.pos.z -= dz * push;
        }
        if (this.canStand(b, b.pos.x + dx * push, b.pos.z + dz * push)) {
          b.pos.x += dx * push;
          b.pos.z += dz * push;
        }
      }
      for (const p of players) {
        const dx = a.pos.x - p.pos.x, dz = a.pos.z - p.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.75 * 0.75 || d2 < 1e-6 || Math.abs(p.pos.y - a.pos.y) > 1.5) continue;
        const d = Math.sqrt(d2), push = (0.75 - d) / d;
        if (this.canStand(a, a.pos.x + dx * push, a.pos.z + dz * push)) {
          a.pos.x += dx * push;
          a.pos.z += dz * push;
        }
      }
    }
  }

  /** The rim light (brighter at night, flaring red through a wind-up) and the white flash of a blow. */
  private updateGlow(a: Animal, dt: number, night: number) {
    this.lastNight = night;
    if (a.flash > 0) a.flash -= dt;
    const g = a.glow;
    if (!g) return;
    const drowned = a.kind === "skeleton" || a.boss === "dg";
    const k = drowned ? 0.3 + 0.35 * night : 0.18 + 0.3 * night;
    let w = 0;
    if (!a.dead && a.sp) w = this.spGlow(a);
    else if (!a.dead && a.atk === 1) w = Math.min(1, a.atkT / windupOf(a));
    else if (!a.dead && a.atk === 2 && a.atkT < STRIKE_SECS) w = 1;
    g.rim.value.copy(drowned ? RIM_DROWNED : RIM_PIRATE).multiplyScalar(k).lerp(this.tmpC.copy(RIM_WINDUP).multiplyScalar(2.4), w * w);
    const f = Math.max(0, a.flash) / 0.13;
    g.flash.value.setRGB(f * 0.85, f * 0.7, f * 0.55);
  }

  /** (host) egrets pick about the shallows, and take off when someone comes close, landing again further along. */
  private updateEgret(a: Animal, dt: number, players: WildPlayer[], t: number) {
    let near: WildPlayer | null = null, nd = Infinity;
    for (const p of players) {
      const d = Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z);
      if (d < nd) {
        nd = d;
        near = p;
      }
    }
    const flying = a.fly > 0 || a.cooldown > 0;
    if (near && nd < 9 && !flying) {
      // take off: away from the person, along the water
      const away = this.tmp.set(a.pos.x - near.pos.x, 0, a.pos.z - near.pos.z).setLength(35 + a.rnd() * 25);
      a.target = a.pos.clone().add(away);
      a.cooldown = 6;
    }
    a.cooldown = Math.max(0, a.cooldown - dt);
    let speed = 0;
    if (a.cooldown > 0 && a.target) {
      speed = 7;
      a.fly = Math.min(7, a.fly + dt * 3.5);
    } else {
      a.fly = Math.max(0, a.fly - dt * 3);
      if (a.fly === 0) {
        if (!a.target) {
          a.wait -= dt;
          if (a.wait <= 0) {
            const ang = a.rnd() * 6.28;
            a.target = new THREE.Vector3(a.pos.x + Math.cos(ang) * 4, 0, a.pos.z + Math.sin(ang) * 4);
          }
        } else speed = STATS.egret.speed;
      } else speed = 4; // gliding down
    }
    if (a.target && speed > 0) {
      const dx = a.target.x - a.pos.x, dz = a.target.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.4) {
        a.target = null;
        a.wait = 3 + a.rnd() * 8;
      } else {
        const nx = a.pos.x + (dx / d) * Math.min(d, speed * dt), nz = a.pos.z + (dz / d) * Math.min(d, speed * dt);
        if (a.fly > 0.5 || this.terrain.heightAt(nx, nz) > 0.1) {
          a.pos.x = nx;
          a.pos.z = nz;
        } else a.target = null;
        let dy = Math.atan2(dx, dz) - a.yaw;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        a.yaw += dy * Math.min(1, dt * 6);
      }
    }
    // remember where it landed so it doesn't fly back home every time
    if (a.fly === 0 && a.cooldown === 0) a.home.copy(a.pos);
    this.poseEgret(a, speed > 0, t);
    this.place(a, t);
  }

  private poseEgret(a: Animal, moving: boolean, t: number) {
    const o = a.obj.children[0];
    const neck = o.getObjectByName("neck");
    const wl = o.getObjectByName("wingL"), wr = o.getObjectByName("wingR");
    const up = a.fly > 0.05;
    if (wl && wr) {
      wl.visible = wr.visible = up;
      const flap = Math.sin(t * 9 + a.id) * 0.7;
      wl.rotation.z = flap;
      wr.rotation.z = -flap;
    }
    // pecking at the shallows when standing; neck pulled in while flying
    if (neck) neck.rotation.x = up ? -0.5 : moving ? 0.15 : Math.max(0, Math.sin(t * 0.9 + a.id * 1.7)) * 1.1;
  }

  private place(a: Animal, t: number) {
    const deck = isCrew(a.kind) ? this.groundAt(a.pos.x, a.pos.z) : null;
    const y = deck ?? (a.kind === "shark" ? waveHeight(a.pos.x, a.pos.z, t) - 0.75 : Math.max(this.terrain.heightAt(a.pos.x, a.pos.z), a.kind === "egret" ? -0.05 : -99) + a.fly);
    a.pos.y = y;
    a.obj.position.copy(a.pos);
    a.obj.position.y += a.lift;
    a.obj.rotation.y = a.yaw;
  }

  dispose() {
    for (const a of this.list) a.obj.removeFromParent();
    this.list = [];
  }
}
