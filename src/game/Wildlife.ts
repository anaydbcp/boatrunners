// Wildlife (client-side, per player): water buffalo grazing the meadows, wild boars in the forest groves and on
// Hòn Tre that charge if you get close (more so at night), and sharks circling the deep water that go for
// swimmers. Boars and sharks can be fought with a spear or sword and drop meat, hides and teeth.
// Models: Quaternius "Farm Animals" + "Fish Pack" (CC0), loaded as animated FBX.
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { ItemId } from "../../shared/items";
import { BIOME } from "../world/island";
import { mulberry32 } from "../world/noise";
import type { Terrain } from "../world/Terrain";
import { waveHeight } from "../world/waves";
import { coastX } from "../world/mainland";
import { mainlandSample } from "../world/MainlandNature";
import { PIRATE_ISLE } from "../world/mainland";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { CharacterView } from "../player/CharacterView";

type Kind = "boar" | "buffalo" | "shark" | "egret" | "pirate" | "skeleton";
const NAMES: Record<Kind, string> = { boar: "wild boar", buffalo: "buffalo", shark: "shark", egret: "egret", pirate: "pirate", skeleton: "drowned crewman" };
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
}

const STATS: Record<Kind, { hp: number; speed: number; chase: number; reach: number; dmg: number; drops: () => [ItemId, number][] }> = {
  boar: { hp: 60, speed: 1.6, chase: 5.3, reach: 1.5, dmg: 12, drops: () => [["meat", 1 + (Math.random() < 0.5 ? 1 : 0)], ["hide", 1]] },
  buffalo: { hp: 9999, speed: 0.9, chase: 0, reach: 0, dmg: 0, drops: () => [] },
  shark: { hp: 80, speed: 2.2, chase: 4.6, reach: 2.0, dmg: 20, drops: () => [["shark_tooth", 1]] },
  egret: { hp: 9999, speed: 0.45, chase: 0, reach: 0, dmg: 0, drops: () => [] },
  pirate: { hp: 110, speed: 1.6, chase: 4.6, reach: 1.9, dmg: 14, drops: () => coins(10, 25) },
  skeleton: { hp: 80, speed: 1.4, chase: 3.9, reach: 1.8, dmg: 11, drops: () => [...coins(4, 10), ...(Math.random() < 0.3 ? ([["shark_tooth", 1]] as [ItemId, number][]) : [])] },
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
  /** an animal hit the local player */
  hurt: (dmg: number, from: THREE.Vector3) => void;
  /** (host) an animal hit another player */
  hurtOther: (to: string, dmg: number, from: THREE.Vector3) => void;
  /** (puppet) you struck animal `id`: tell the host */
  sendHit: (id: number, dmg: number) => void;
  /** (host) animal `id` died to player `by`; drops are given to `by` */
  killed: (id: number, by: string, items: [ItemId, number][], what: string) => void;
}

/** A player the animals can see. */
export interface WildPlayer {
  id: string;
  pos: THREE.Vector3;
  swimming: boolean;
  /** can be attacked (on foot or swimming, not in a boat or a menu) */
  exposed: boolean;
}

const ANIM_IDLE = 0, ANIM_MOVE = 1, ANIM_RUN = 2;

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
/** Wildlife's pirate clip names -> the villager clips (Universal Animation Library). */
const CREW_CLIPS: Record<string, string> = { Idle: "idle", Walk: "walk", Run: "run", Sword: "chop", Death: "death", HitReact: "hit" };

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
    const a: Animal = { id: this.list.length, net: null, kind, obj: root, mixer, actions, current: "", home: new THREE.Vector3(x, 0, z), pos: new THREE.Vector3(x, 0, z), yaw: rnd() * 6.28, hp: STATS[kind].hp, target: null, wait: rnd() * 3, cooldown: 0, angry: 0, dead: 0, rnd, fly: 0, attackT: 0 };
    this.play(a, kind === "shark" ? "Swim" : "Idle");
    this.list.push(a);
  }

  /** Deterministic spots: boars in groves and bamboo, buffalo in open meadows, sharks in deep water. */
  private spawnAll() {
    const T = this.terrain;
    const rnd = mulberry32(777);
    const want: Record<Kind, number> = { boar: 18, buffalo: 9, shark: 7, egret: 0, pirate: 0, skeleton: 0 };
    const got: Record<Kind, number> = { boar: 0, buffalo: 0, shark: 0, egret: 0, pirate: 0, skeleton: 0 };
    for (let tries = 0; tries < 20000; tries++) {
      const x = -480 + rnd() * 960, z = -480 + rnd() * 960;
      const h = T.heightAt(x, z), b = T.biomeAt(x, z);
      let kind: Kind | null = null;
      if ((b === BIOME.FOREST || b === BIOME.BAMBOO) && h > 1.5) kind = "boar";
      else if (b === BIOME.GRASS && h > 2 && T.slopeAt(x, z) < 0.3 && T.coastAt(x, z) > 25) kind = "buffalo";
      else if (h < -9 && T.coastAt(x, z) > -160) kind = "shark";
      if (!kind || got[kind] >= want[kind]) continue;
      if (this.list.some((a) => Math.hypot(a.home.x - x, a.home.z - z) < 30)) continue;
      got[kind]++;
      this.spawn(kind, x, z, tries + 1);
    }
    console.info(`[wildlife] ${got.boar} boars, ${got.buffalo} buffalo, ${got.shark} sharks`);
    this.spawnMainland();
  }

  /** The mainland: buffalo in the paddies, boars in the forests, egrets along the rivers and lagoons. */
  private spawnMainland() {
    const rnd = mulberry32(4242);
    const want: Record<Kind, number> = { boar: 16, buffalo: 16, shark: 0, egret: 22, pirate: 0, skeleton: 0 };
    const got: Record<Kind, number> = { boar: 0, buffalo: 0, shark: 0, egret: 0, pirate: 0, skeleton: 0 };
    const start = this.list.length;
    for (let tries = 0; tries < 6000; tries++) {
      const x = -3000 + rnd() * 1950, z = -2200 + rnd() * 4400;
      const p = mainlandSample(x, z);
      if (p.h < 0.4) continue;
      let kind: Kind | null = null;
      if (p.b === BIOME.FIELD) kind = "buffalo";
      else if (p.b === BIOME.FOREST && p.slope < 0.5) kind = "boar";
      else if (p.coast < 14 && p.coast > 1 && (p.b === BIOME.GRASS || p.b === BIOME.SAND || p.b === BIOME.BAMBOO) && x < coastX(z) - 40) kind = "egret";
      if (!kind || got[kind] >= want[kind]) continue;
      const gap = kind === "egret" ? 25 : 45;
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
    // the raiding party (kept out of sight until a raid)
    for (let i = 0; i < 5; i++) {
      this.spawn("pirate", f.x, f.z - 40, 320000 + i);
      const a = this.list[this.list.length - 1];
      a.raider = true;
      a.raidId = -1;
      a.obj.visible = false;
    }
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
    return this.list.some((a) => (a.kind === "pirate" || a.kind === "skeleton") && !a.dead && Math.hypot(a.pos.x - p.x, a.pos.z - p.z) < r);
  }

  private play(a: Animal, name: string, timeScale = 1) {
    const act = a.actions.get(name) ?? a.actions.get("Idle") ?? a.actions.get("Swim");
    if (!act) return;
    act.timeScale = timeScale;
    if (a.current === name) return;
    const prev = a.actions.get(a.current);
    act.reset().fadeIn(0.25).play();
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
  attack(from: THREE.Vector3, dir: THREE.Vector3, range: number, dmg: number, by: string): boolean {
    // one blow lands on one foe: the nearest one in front of you
    let best: Animal | null = null, bd = Infinity, bx = 0, bz = 0;
    for (const a of this.list) {
      if (a.dead || a.kind === "buffalo" || a.kind === "egret" || (a.raider && a.raidId === -1) || (a.boarder && a.deck === -1)) continue;
      const dx = a.pos.x - from.x, dz = a.pos.z - from.z;
      const d = Math.hypot(dx, dz);
      if (d > range + (a.kind === "shark" ? 1.2 : 0.6) || Math.abs(a.pos.y - from.y) > 3) continue;
      if (d > 0.3 && (dx * dir.x + dz * dir.z) / d < 0.45) continue;
      if (d < bd) {
        bd = d;
        best = a;
        bx = dx;
        bz = dz;
      }
    }
    if (!best) return false;
    // stagger back
    best.pos.x += (bx / Math.max(bd, 0.01)) * 0.6;
    best.pos.z += (bz / Math.max(bd, 0.01)) * 0.6;
    if (this.host) this.applyHit(best.id, dmg, by);
    else this.ev.sendHit(best.id, dmg);
    return true;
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
      this.play(a, "Death");
      this.ev.killed(id, by, STATS[a.kind].drops(), NAMES[a.kind]);
    }
  }

  /** (host) compact state for everyone else: [id, x, z, yaw, anim, hp] for animals near any player. */
  snapshot(players: WildPlayer[]): number[][] {
    const f = (n: number) => Math.round(n * 100) / 100;
    return this.list
      .filter((a) => players.some((p) => Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z) < 200))
      .slice(0, 64)
      .map((a) => [a.id, f(a.pos.x), f(a.pos.z), f(a.yaw), a.kind === "egret" ? (a.fly > 0.3 ? ANIM_RUN : a.target ? ANIM_MOVE : ANIM_IDLE) : a.current === "Idle" || a.current === "Death" ? ANIM_IDLE : (a.actions.get(a.current)?.timeScale ?? 1) > 1.3 ? ANIM_RUN : ANIM_MOVE, Math.max(0, Math.round(a.hp))]);
  }

  /** (puppet) apply the host's snapshot. */
  applySnapshot(rows: number[][]) {
    for (const [id, x, z, yaw, anim, hp] of rows) {
      const a = this.list[id];
      if (!a) continue;
      a.net = { x, z, yaw, anim, hp };
      if (hp <= 0 && !a.dead) {
        a.dead = 0.001;
        this.play(a, "Death");
      } else if (hp > 0 && a.dead) {
        a.dead = 0;
        a.obj.rotation.z = 0;
        a.pos.set(x, a.pos.y, z);
      }
      a.hp = hp;
    }
  }

  /**
   * @param players everyone the animals can see (local player first)
   * @param me where the local player is (what's drawn)
   */
  update(dt: number, players: WildPlayer[], me: THREE.Vector3, night: number, t: number, raid: { id: number; land: [number, number] } | null = null) {
    for (const a of this.list) {
      if (a.raider) {
        if (!raid) {
          a.obj.visible = false;
          a.raidId = -1;
          continue;
        }
        if (a.raidId !== raid.id) {
          // ashore! fan out from the landing spot, spoiling for a fight
          a.raidId = raid.id;
          const k = this.list.indexOf(a) % 5;
          a.pos.set(raid.land[0] + (k - 2) * 2.2, 0, raid.land[1] + (k % 2) * 2);
          a.home.copy(a.pos);
          a.hp = STATS[a.kind].hp;
          a.dead = 0;
          a.obj.rotation.z = 0;
          a.angry = 400;
          this.play(a, "Idle");
        }
      }
      if (a.boarder && a.deck === -1) {
        a.obj.visible = false;
        continue;
      }
      const near = Math.hypot(a.pos.x - me.x, a.pos.z - me.z) < 180;
      const active = this.host ? players.some((p) => Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z) < 180) : near;
      a.obj.visible = near && !(a.dead > 4);
      if (!active) continue;
      const s = STATS[a.kind];
      if (a.dead) {
        a.dead += dt;
        if (a.kind !== "buffalo" && !a.actions.has("Death")) a.obj.rotation.z = Math.min(Math.PI / 2, a.dead * 4); // tip over
        if (this.host && a.dead > 120 && !a.boarder) {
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
      if (!this.host) {
        // follow the host's snapshots smoothly
        if (a.net) {
          const k = 1 - Math.exp(-dt * 8);
          a.pos.x += (a.net.x - a.pos.x) * k;
          a.pos.z += (a.net.z - a.pos.z) * k;
          let dy = a.net.yaw - a.yaw;
          dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          a.yaw += dy * k;
          const run = a.net.anim === ANIM_RUN, move = a.net.anim !== ANIM_IDLE;
          if (a.kind === "egret") {
            a.fly = run ? Math.min(7, a.fly + dt * 3) : Math.max(0, a.fly - dt * 2);
            this.poseEgret(a, move, t);
          } else if (a.kind === "shark") this.play(a, "Swim", run ? 1.8 : 1);
          else if (a.kind === "boar") this.play(a, move ? "Jump" : "Idle", run ? 1.6 : 1.1);
          else if (a.kind === "pirate" || a.kind === "skeleton") this.play(a, run ? "Run" : move ? "Walk" : "Idle");
          else this.play(a, move ? "WalkSlow" : "Idle");
        }
        a.mixer.update(dt);
        this.place(a, t);
        continue;
      }
      if (a.kind === "egret") {
        this.updateEgret(a, dt, players, t);
        continue;
      }
      a.cooldown -= dt;
      a.angry = Math.max(0, a.angry - dt);
      // pick the closest player this animal would go after
      let prey: WildPlayer | null = null, pd = Infinity;
      for (const p of players) {
        if (!p.exposed || s.chase <= 0) continue;
        const d = Math.hypot(a.pos.x - p.pos.x, a.pos.z - p.pos.z);
        const wants =
          a.kind === "boar" ? d < (night > 0.5 ? 13 : 8) || (a.angry > 0 && d < 30)
          : a.kind === "pirate" ? d < 24 || (a.angry > 0 && d < 45)
          : a.kind === "skeleton" ? d < (night > 0.5 ? 30 : 16) || (a.angry > 0 && d < 40)
          : p.swimming && d < 26;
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
          a.cooldown = a.kind === "shark" ? 1.6 : a.raider || a.boarder ? 1.8 : 1.2;
          a.attackT = 0.7;
          const dmg = Math.round(s.dmg * (a.raider ? 0.6 : a.boarder ? 0.5 : 1)); // a raiding party / a deck crew is many, so each hits softer
          if (prey === players[0]) this.ev.hurt(dmg, a.pos.clone());
          else this.ev.hurtOther(prey.id, dmg, a.pos.clone());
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
      // a deck hand who's somehow off his deck climbs back aboard
      if (a.boarder && this.groundAt(a.pos.x, a.pos.z) === null) a.pos.copy(a.home);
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
          const deck = a.kind === "pirate" || a.kind === "skeleton" ? this.groundAt(nx, nz) : null;
          const ok = a.kind === "shark" ? hn < -2.5 : a.boarder ? deck !== null : hn > 0.3 || deck !== null;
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
      else if (a.kind === "pirate" || a.kind === "skeleton") this.play(a, a.attackT > 0 ? "Sword" : speed > 3 ? "Run" : speed > 0 ? "Walk" : "Idle");
      else this.play(a, speed > 0 ? "WalkSlow" : "Idle");
      a.mixer.update(dt);
      this.place(a, t);
    }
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
    const deck = a.kind === "pirate" || a.kind === "skeleton" ? this.groundAt(a.pos.x, a.pos.z) : null;
    const y = deck ?? (a.kind === "shark" ? waveHeight(a.pos.x, a.pos.z, t) - 0.75 : Math.max(this.terrain.heightAt(a.pos.x, a.pos.z), a.kind === "egret" ? -0.05 : -99) + a.fly);
    a.pos.y = y;
    a.obj.position.copy(a.pos);
    a.obj.rotation.y = a.yaw;
  }

  dispose() {
    for (const a of this.list) a.obj.removeFromParent();
    this.list = [];
  }
}
