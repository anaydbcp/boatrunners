import * as THREE from "three";
import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { createRenderer, type RenderContext } from "../engine/renderer";
import { Input } from "../engine/input";
import { Physics, RAPIER as R } from "../engine/physics";
import { Assets, type CharacterAsset } from "../assets/Assets";
import { Terrain } from "../world/Terrain";
import { Dressing, type DressingInfo } from "../world/Dressing";
import { NAMED_AREAS } from "../world/island";
import { Water } from "../world/Water";
import { Sky } from "../world/Sky";
import { waveHeight, waveTime, sea } from "../world/waves";
import { roughness, swellScale } from "../world/seaState";
import { PlayerController } from "../player/PlayerController";
import { ThirdPersonCamera } from "../player/ThirdPersonCamera";
import { CharacterView } from "../player/CharacterView";
import { BENCHES, Boat, PADDLED, readOars, type Oars } from "../boats/Boat";
import { rowboatSpec } from "../boats/Rowboat";
import { thungChaiSpec } from "../boats/ThungChai";
import { junkSpec, sailboatSpec, sloopSpec, warJunkSpec } from "../boats/KitBoats";
import { GivePanel } from "../ui/GivePanel";
import { ShipwrightPanel, type Yard } from "../ui/ShipwrightPanel";
import { YARDS } from "../world/yards";
import type { BoatSpec } from "../boats/Boat";
import type { Net, WelcomeMsg } from "../net/NetClient";
import { RemotePlayers } from "../net/RemotePlayers";
import { Hud } from "../ui/Hud";
import { PauseMenu } from "../ui/PauseMenu";
import { DAY_LENGTH_MS, PROTOCOL_VERSION, isLook, isNightAt, type BoatKind, type BoatState, type LookId, type ServerMsg, type WorldSummary } from "../../shared/protocol";
import { loadIdentity, loadLook, loadStyle, prefGet, prefSet } from "../net/identity";
const loadIdentityId = () => loadIdentity().id;
import { settings, type Settings } from "./Settings";
import { SettingsPanel } from "../ui/SettingsPanel";
import { Notice } from "../ui/Notice";
import { Inventory } from "./Inventory";
import { Hotbar } from "../ui/Hotbar";
import { ITEMS, RECIPES, STARTER_INV, STATION_NAMES, TRADES, type ItemId, FOOD } from "../../shared/items";
import { CraftingPanel } from "../ui/CraftingPanel";
import { CHART_COST, GREAT_COST, MapView } from "../ui/MapView";
import { MapBoards } from "../world/MapBoards";
import { BagPanel } from "../ui/BagPanel";
import { Quests } from "./Quests";
import { MarketPanel, QuestBoardPanel } from "../ui/GuildPanels";
import type { Resource } from "../world/Nature";
import { GameAudio, type Surface } from "./Audio";
import { Npcs } from "./Npcs";
import { Wildlife, type CombatSound, type WildRaid } from "./Wildlife";
import { CombatFx } from "./CombatFx";
import { BLOOD_RED } from "./BloodFx";
import { impostorLight } from "../world/Impostors";
import { Structures } from "../world/Structures";
import { SETTLEMENTS, TOWN_SQUARE, townJettyEnd } from "../world/town";
import { Lanterns } from "../world/Lanterns";
import { Fleet } from "../world/Fleet";
import { type Raid } from "./Raids";
import { raidScene } from "./RaidDirector";
import { RaidBanner } from "../ui/RaidBanner";
import { DeathScreen, causeOfDeath } from "./DeathScreen";
import { pushOutOfHouses } from "./PirateTactics";
import { ViewModel } from "./ViewModel";
import { bakeArm } from "../player/FirstPersonArms";
import { iconHtml, itemModel, renderIcons } from "./ItemModels";
import { HarvestFx } from "./HarvestFx";

/** Tools you raise in your hands (left click) rather than use on things. */
const RAISABLE = new Set<ItemId>(["map", "compass", "binoculars"]);
/** held things that take hand-picked stuff (fiber, berries, pebbles) when you swing them at it (axe/pickaxe too) */
const TOOL_PICKERS = new Set<ItemId>(["sword", "spear", "sickle"]);
/**
 * The two weapons: the sword hits hard (and fast) but you have to be close; the spear keeps you well out of reach
 * but each thrust does a little over half the damage, and only along a narrow line (`arc`: how far off straight
 * ahead it still connects, as the cosine of the angle).
 */
const WEAPONS = {
  sword: { range: 2.3, dmg: 44, cd: 0.5, arc: 0.35 },
  spear: { range: 4.2, dmg: 24, cd: 0.62, arc: 0.8 },
};
import { Journal, JournalPanel } from "./Journal";
import { Rain, seedFor, weatherAt, weatherHere, type WeatherState } from "../world/Weather";
import type { StationSpot } from "../world/Dressing";
import { HARBOUR } from "../../shared/harbour";

const FERRY_FARE = 15;
import { coastX, moatWater, PALACES, PIRATE_ISLE, TOWN, VILLAGES } from "../world/mainland";
import { castleFloorAt } from "../world/castleLayout";
import { Arenas } from "./Arenas";
import { Castles } from "./Castles";
import { PirateFort } from "../world/PirateFort";
import { HUNTER_ID, Naval } from "./Naval";
import { Perils } from "./Perils";
import { Antics } from "./Antics";
import { Finds } from "./Finds";
import { Drops } from "./Drops";
import { Minigames } from "./Minigames";
import { Strangers } from "./Strangers";
import { TownLife } from "./TownLife";
import { Horses } from "./Horses";
import { Interiors, type Home } from "../world/Interiors";
import { HouseLoot } from "./HouseLoot";
import { Beachcombing } from "./Beachcombing";
import { Doors } from "../world/Doors";
import { SHIP_STATS } from "../../shared/ships";
import { MainlandNature } from "../world/MainlandNature";
import { BuildPanel } from "../ui/BuildPanel";
import { BP, type BlueprintId, type Structure } from "../../shared/buildings";
import { BIOME, PLACES, sampleField } from "../world/island";

/**
 * What E does at each kind of gatherable and what it gives. Trees and rocks need the right tool in hand and a few
 * hits (`hits`), then fall / break apart and stay gone until they regrow (`regrow`, seconds).
 */
const GATHER: Record<Resource["kind"], { verb: string; anim: "chop" | "gather"; needs?: ItemId; hits?: number; regrow?: number; fx?: number; give: () => [ItemId, number][] }> = {
  tree: { verb: "chop the tree", anim: "chop", needs: "axe", hits: 3, regrow: 240, fx: 0x8a5a2e, give: () => [["wood", 3 + (Math.random() < 0.5 ? 1 : 0)]] },
  deadtree: { verb: "snap off dry branches", anim: "gather", regrow: 200, fx: 0x7a6a55, give: () => [["wood", 1]] },
  rock: { verb: "break the rock", anim: "chop", needs: "pickaxe", hits: 3, regrow: 300, fx: 0x8c8a84, give: () => [["stone", 2 + (Math.random() < 0.5 ? 1 : 0)]] },
  ironrock: { verb: "mine the dark rock", anim: "chop", needs: "pickaxe", hits: 4, regrow: 360, fx: 0x4a4440, give: () => [["stone", 1], ["iron_ore", 1 + (Math.random() < 0.4 ? 1 : 0)]] },
  pebbles: { verb: "pick up pebbles", anim: "gather", regrow: 120, fx: 0x9a958c, give: () => [["stone", 1]] },
  // fiber comes only from the red-leaved bushes (the whole bush is taken; it grows back)
  bush: { verb: "gather fiber", anim: "gather", regrow: 90, fx: 0xa8231c, give: () => [["fiber", 2 + (Math.random() < 0.5 ? 1 : 0)]] },
  berrybush: { verb: "pick berries", anim: "gather", give: () => [["berries", 1 + Math.floor(Math.random() * 3)]] },
  bamboo: { verb: "cut bamboo", anim: "chop", needs: "axe", hits: 2, regrow: 150, fx: 0x9cbf4a, give: () => [["bamboo", 2 + (Math.random() < 0.5 ? 1 : 0)]] },
  palm: { verb: "chop the palm", anim: "chop", needs: "axe", hits: 2, regrow: 200, fx: 0x7a5a36, give: () => [["coconut", 1 + (Math.random() < 0.5 ? 1 : 0)], ["wood", 1]] },
  oyster: { verb: "open oysters", anim: "gather", give: () => (Math.random() < 0.28 ? [["pearl", 1]] : []) },
  rice: { verb: "harvest rice", anim: "gather", needs: "sickle", give: () => [["rice", 1 + (Math.random() < 0.5 ? 1 : 0)]] },
  garlic: { verb: "pull garlic", anim: "gather", give: () => [["garlic", 1 + (Math.random() < 0.35 ? 1 : 0)]] },
};
const REGROW_MS = 75_000;

export interface PlaySession {
  net: Net;
  welcome: WelcomeMsg;
  summary: WorldSummary | null;
  onLeave: () => void;
  /** Leave and join the same world again (after a disconnect). */
  onRetry: () => void;
}

/**
 * Owns the 3D world. Starts in "preview" (menu backdrop orbiting Lý Sơn) and switches to
 * "play" when a world session is entered.
 */
export class Game {
  ctx!: RenderContext;
  input!: Input;
  physics = new Physics();
  assets = new Assets();
  world!: Terrain;
  water!: Water;
  sky!: Sky;
  dressing!: Dressing;
  lySon!: DressingInfo;
  private boatSpec!: BoatSpec;
  private basketSpec!: BoatSpec;
  private sailSpec!: BoatSpec;
  private junkSpec!: BoatSpec;
  private warJunkSpec!: BoatSpec;
  /** the latest word on every boat (afloat or laid up at a shipyard) */
  private boatInfo = new Map<string, BoatState>();
  private tmpV = new THREE.Vector3();
  /** walking the deck of the ship I'm aboard (at the helm or riding): where, in her own frame */
  private deck: { boat: Boat; x: number; z: number } | null = null;
  private shipwright: ShipwrightPanel | null = null;
  private givePanel: GivePanel | null = null;
  private sloopSpec!: BoatSpec;
  private looks = new Map<LookId, Promise<CharacterAsset | null>>();
  private loaded = new Map<LookId, CharacterAsset | null>();
  private myLook: LookId = "villager_m";
  private viewExact = true;
  private labels!: CSS2DRenderer;
  private clock = new THREE.Clock();
  private mode: "preview" | "play" = "preview";
  private previewAngle = 0;

  // play state
  private session: PlaySession | null = null;
  private player: PlayerController | null = null;
  private view: CharacterView | null = null;
  private cam: ThirdPersonCamera | null = null;
  private boats = new Map<string, Boat>();
  private myBoat: Boat | null = null;
  private pendingBoard: string | null = null;
  /** boat we're riding in as a passenger (someone else rows) */
  private myRide: Boat | null = null;
  private pendingRide: { id: string; at: number } | null = null;
  private inv: Inventory | null = null;
  private hotbar: Hotbar | null = null;
  private fovNow = 70;
  private zoomed = false;
  private craft: CraftingPanel | null = null;
  private mapView: MapView | null = null;
  /** the great map on a wall in every village (built once; shows the current player's great map) */
  private mapBoards: MapBoards | null = null;
  private bag: BagPanel | null = null;
  private quests: Quests | null = null;
  private journal: Journal | null = null;
  private journalPanel: JournalPanel | null = null;
  private animalTimer = 0;
  private board: QuestBoardPanel | null = null;
  private market: MarketPanel | null = null;
  private regrow = new Map<number, number>(); // resource id -> time it can be gathered again
  private gathering: { res: Resource; until: number; anim: "chop" | "gather" } | null = null;
  private fishing: { state: "waiting" | "bite"; until: number; at: THREE.Vector3; offshore: number } | null = null;
  private bobber: THREE.Mesh | null = null;
  private lantern: THREE.PointLight | null = null;
  readonly audio = new GameAudio();
  npcs: Npcs | null = null;
  wildlife: Wildlife | null = null;
  private hp = 100;
  private vm: ViewModel | null = null;
  private fx: HarvestFx | null = null;
  /** sparks, mist and the bosses' shockwaves */
  private cfx: CombatFx | null = null;
  /** after a dodge: until when your next blow is a counter (harder), and when the last "DODGED!" popped */
  private counterUntil = 0;
  private lastDodgePop = 0;
  private mapTimer = 0;
  private exploreTimer = 0;
  /** well fed until (performance.now ms): heal faster */
  private fedUntil = 0;
  private lastHurt = 0;
  private swingCd = 0;
  private wildTimer = 0;
  structures: Structures | null = null;
  private buildPanel: BuildPanel | null = null;
  private placing: { kind: BlueprintId; ghost: THREE.Group | null; yaw: number; pos: THREE.Vector3; ok: boolean } | null = null;
  private hooks = new Map<string, { res?: number }>();
  private builtSettlements = new Set<string>();
  private lanterns: Lanterns | null = null;
  private fleet: Fleet | null = null;
  private naval: Naval | null = null;
  private perils: Perils | null = null;
  private antics: Antics | null = null;
  private finds: Finds | null = null;
  /** the mainland's castles: built on approach, their chests, townsfolk and boss bars */
  castles: Castles | null = null;
  /** the fighting arenas beside the two great castles: champion bouts, the crowd, player duels */
  arenas: Arenas | null = null;
  private drops: Drops | null = null;
  private games: Minigames | null = null;
  private strangers: Strangers | null = null;
  /** market sellers, stall/station markers, the tracker waypoint, village music */
  private town: TownLife | null = null;
  /** stables and your rented horse */
  horses: Horses | null = null;
  /** furniture in the walk-in houses near you */
  private interiors: Interiors | null = null;
  /** what's kept in the houses' chests */
  private houseLoot: HouseLoot | null = null;
  /** treasure washed up on the beaches */
  private beach: Beachcombing | null = null;
  /** the walk-in houses' front doors (E opens / shuts them) */
  private doors: Doors | null = null;
  /** the sleep overlay while you're in bed */
  private sleeping: HTMLElement | null = null;
  private wakeKey: ((e: KeyboardEvent) => void) | null = null;
  private ferrying = false;
  private swinging = 0;
  private swingDur = 0.45;
  /** Start a swing of whatever's in hand (each tool has its own pace). */
  private startSwing() {
    const h = this.inv?.held;
    this.swingDur = h === "axe" || h === "pickaxe" || h === "hammer" ? 0.62 : h === "spear" ? 0.5 : h === "sword" ? 0.42 : 0.5;
    this.swinging = this.swingDur;
    if (this.view) this.view.swingDuration = this.swingDur;
  }
  private stepDist = 0;
  private emoting: { anim: "wave" | "dance" | "talk"; until: number } | null = null;
  private oarTimer = 0;
  private lastCoins = 0;
  private notice: Notice | null = null;
  private remotes: RemotePlayers | null = null;
  private hud: Hud | null = null;
  private pause: PauseMenu | null = null;
  private sendTimer = 0;
  private lastSent = "";
  private heartbeat = 0;
  private placeTimer = 0;
  private lastPlace = "";
  private summary: WorldSummary | null = null;
  private myId = "";
  private fpsAcc = 0;
  private fpsN = 0;
  private fps = 0;
  /** ?tod=0.4 in the URL pins the time of day (testing / screenshots). */
  todOverride: number | null = (() => {
    const v = new URLSearchParams(location.search).get("tod");
    return v === null ? null : Number(v);
  })();

  /** ?weather=storm|squall|clear pins the weather (testing) */
  weatherOverride: WeatherState["kind"] | null = (new URLSearchParams(location.search).get("weather") as WeatherState["kind"] | null) ?? null;
  wx: WeatherState = { rain: 0, storm: 0, kind: "clear" };
  private rain: Rain | null = null;
  private weatherSeed = 0;

  constructor(private container: HTMLElement) {}

  /** Today's weather here, its effects on sky, sea, rain and sound, and the odd lightning strike. */
  private updateWeather(dt: number, t: number, camPos: THREE.Vector3) {
    const prev = this.wx.kind;
    if (this.mode !== "play" || !this.session) this.wx = { rain: 0, storm: 0, kind: "clear" };
    else if (this.weatherOverride) this.wx = { kind: this.weatherOverride, rain: this.weatherOverride === "clear" ? 0 : this.weatherOverride === "squall" ? 0.75 : 1, storm: this.weatherOverride === "storm" ? 1 : 0 };
    else this.wx = weatherHere(this.session.net.now(), this.weatherSeed, camPos.x, camPos.z);
    // a typhoon brings its own weather wherever it passes
    const tk = this.mode === "play" ? (this.perils?.stormAt(camPos.x, camPos.z) ?? 0) : 0;
    if (tk > 0) this.wx = { ...this.wx, rain: Math.max(this.wx.rain, tk), storm: Math.max(this.wx.storm, tk) };
    const w = this.wx;
    this.sky.gloom = Math.min(1, w.rain * 0.8 + w.storm * 0.25);
    // storms raise the sea everywhere; far from any coast the swell is bigger anyway
    sea.scale = Math.min(4, (1 + 1.5 * w.storm + 0.15 * w.rain) * swellScale(roughness(camPos.x, camPos.z)));
    // indoors it rains on the roof, not on you; the rain's as lit as the world is (and flashes with the lightning)
    const indoors = !!this.interiors?.inside(camPos.x, camPos.z, camPos.y);
    this.rain?.update(t, camPos, w, indoors, 1 - 0.78 * this.sky.night + this.sky.flash * 0.6);
    this.audio.setWeather(w.rain * (indoors ? 0.55 : 1), w.storm);
    // lightning: now and then in a storm, every few seconds in the worst of one; a near strike flickers (a flash,
    // a dark beat, a second flash) and its thunder cracks almost at once, a far one is a dim glow and a late rumble
    if (w.storm > 0.6 && Math.random() < dt / (w.storm > 0.9 ? 5 : 12)) {
      const near = Math.random() < (w.storm > 0.9 ? 0.45 : 0.2);
      this.sky.flash = near ? 1.3 : 0.55;
      if (near) {
        window.setTimeout(() => (this.sky.flash = 0.15), 70);
        window.setTimeout(() => (this.sky.flash = 1.1), 150);
      }
      this.audio.thunder(near ? 0.15 + Math.random() * 0.4 : 1.5 + Math.random() * 3);
    }
    if (this.mode === "play" && w.kind !== prev && this.hud)
      this.hud.toast(w.kind === "storm" ? "⛈ A storm is coming in: the sea is getting rough. Make for shore!" : w.kind === "squall" ? "🌧 A rain squall is blowing in." : "🌤 The rain is clearing.");
  }

  /** Load (once) and cache a player look. */
  loadLook = (look: LookId): Promise<CharacterAsset | null> => {
    let p = this.looks.get(look);
    if (!p) {
      p = this.assets.character(look).then((a) => (this.loaded.set(look, a), a));
      this.looks.set(look, p);
    }
    return p;
  };

  /**
   * Character for a player: their chosen look if it's loaded (fetching it on demand), otherwise the default villager
   * for their id. `exact` is false while a stand-in is shown, so callers can swap once the real look arrives.
   */
  charFor = (id: string, look?: string): { asset: CharacterAsset | null; exact: boolean } => {
    let h = 0;
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
    const fallback = this.loaded.get(h & 1 ? "villager_f" : "villager_m") ?? this.loaded.get("villager_m") ?? null;
    if (!isLook(look)) return { asset: fallback, exact: true };
    if (this.loaded.has(look)) return { asset: this.loaded.get(look) ?? fallback, exact: true };
    void this.loadLook(look);
    return { asset: fallback, exact: false };
  };

  async init(onProgress: (msg: string) => void) {
    onProgress("Waking the physics engine…");
    await this.physics.init();
    this.ctx = createRenderer(this.container);
    this.ctx.camera.near = 0.25;
    this.ctx.camera.updateProjectionMatrix();
    this.input = new Input(this.ctx.canvas);
    this.input.onLockLost = (byUser) => {
      if (byUser) this.escRequested = true;
    };
    this.input.canAutoLock = () => this.mode === "play" && !!this.player && !this.uiOpen();
    this.labels = new CSS2DRenderer();
    this.labels.setSize(window.innerWidth, window.innerHeight);
    this.labels.domElement.className = "labels";
    this.container.appendChild(this.labels.domElement);
    window.addEventListener("resize", () => this.labels.setSize(window.innerWidth, window.innerHeight));

    onProgress("Loading Quaternius assets…");
    await this.assets.init();
    this.water = new Water({ shallow: "#5fd3c6", deep: "#1f6f93" }, false);
    this.ctx.scene.add(this.water.group);
    this.sky = new Sky(this.ctx.scene, this.ctx.renderer);
    // Downloads that don't depend on the island start now and overlap with building it. Only the player's own look
    // blocks the title screen; the default villagers (stand-ins for other players) stream in afterwards.
    const ownLook = this.loadLook(loadLook(loadIdentityId()));
    const rowboatP = this.assets.instance("boats/rowboat");
    onProgress("Shaping Lý Sơn…");
    const tT = performance.now();
    this.world = new Terrain(this.ctx.scene, this.physics, this.water);
    console.info(`[boot] terrain ${Math.round(performance.now() - tT)} ms`);
    onProgress("Building An Vĩnh…");
    const tD = performance.now();
    this.dressing = new Dressing(this.ctx.scene, this.world, this.assets, this.physics);
    this.dressing.nature.renderer = this.ctx.renderer; // for baking distant-tree impostors
    this.structures = new Structures(this.ctx.scene, this.world, this.assets, this.physics);
    this.fleet = new Fleet(this.ctx.scene); // the pirate fleet (also sails past the title screen)
    this.vm = new ViewModel(this.assets);
    // a blow that lands kicks the view a little
    this.vm.onImpact = (move) => {
      if (this.cam) this.cam.pitch -= move === "chop" ? 0.018 : 0.01;
    };
    this.fx = new HarvestFx(this.ctx.scene, this.assets);
    this.cfx = new CombatFx(this.ctx.scene);
    CharacterView.itemLoader = (id) => itemModel(this.assets, id as ItemId);
    void renderIcons(this.assets).then(() => {
      this.hotbar?.render();
      if (this.bag?.visible) this.bag.render();
    });
    this.lySon = await this.dressing.build();
    console.info("[island] spawn", this.lySon.spawn.toArray(), "boat slots", this.lySon.boatSlots.map((v) => v.toArray()));
    console.info(`[boot] dressing ${Math.round(performance.now() - tD)} ms`);
    this.world.prime(this.lySon.spawn);
    onProgress("Waking the villagers…");
    await ownLook;
    void this.loadLook("villager_m");
    void this.loadLook("villager_f");
    const rowboat = await rowboatP;
    this.boatSpec = rowboatSpec(rowboat);
    this.basketSpec = thungChaiSpec();
    const [sb, sl, jk, wj, cannon] = await Promise.all(
      ["pirate/sail_boat.glb", "pirate/sail_ship.glb", "pirate/viking_boat.glb", "pirate/ship.glb"].map((p) => this.assets.instance(p)).concat(this.assets.instance("pirate/cannon.glb").catch(() => null) as Promise<THREE.Object3D>),
    );
    this.sailSpec = sailboatSpec(sb);
    this.sloopSpec = sloopSpec(sl, cannon);
    this.junkSpec = junkSpec(jk, cannon);
    this.warJunkSpec = warJunkSpec(wj);
    // audio may only start after a user gesture
    window.addEventListener("pointerdown", () => this.audio.start());
    window.addEventListener("keydown", () => this.audio.start());
    settings.subscribe((s) => this.audio.setVolume(s.volume));
    this.settingsPanel = new SettingsPanel(document.getElementById("ui")!);
    // villagers stream in after the title screen is up
    this.npcs = new Npcs(this.ctx.scene, this.world, this.dressing, this.loadLook);
    void this.npcs.spawn();
    for (const [i, y] of YARDS.entries()) {
      const p = new THREE.Vector3(y.x + 1.6, this.world.heightAt(y.x + 1.6, y.z - 0.8), y.z - 0.8);
      void this.npcs.addFixed(y.wright.split(" the ")[0], p, Math.PI * 0.75, i ? "fisher_m" : "villager_m", [5, 2, 2]);
    }
    void this.dressYards();
    this.wildlife = new Wildlife(this.ctx.scene, this.world, {
      hurt: (dmg, from, what) => this.hurt(dmg, from, what),
      hurtOther: (to, dmg, from) => this.session?.net.send({ t: "hurt", to, dmg, x: from.x, z: from.z }),
      sfx: (what, pos) => this.combatSfx(what, pos),
      announce: (text, big) => {
        if (big) this.hud?.combatPop(text, "boss");
        else this.hud?.toast(text);
      },
      sendHit: (id, dmg) => this.session?.net.send({ t: "hit", id, dmg }),
      killed: (id, by, items, what) => {
        this.session?.net.send({ t: "wkill", id, by });
        if (by === this.myId) this.loot(items, what);
      },
    });
    this.wildlife.fx = this.cfx;
    this.wildlife.pushOut = (p) => {
      pushOutOfHouses(this.dressing.houses, p);
      pushOutOfHouses(this.houseFootprints(), p);
    };
    this.wildlife.solidAt = (x, y, z) => this.solidAt(x, y, z);
    void this.wildlife.load().then(() => this.fleet?.addPirates(this.assets, this.physics, this.wildlife!.crewTemplates()));
    this.naval = new Naval({
      scene: this.ctx.scene,
      fleet: () => this.fleet,
      audio: this.audio,
      hud: () => this.hud,
      fx: () => this.fx,
      inv: () => this.inv,
      wildlife: () => this.wildlife,
      heightAt: (x, z) => this.world.heightAt(x, z),
      myId: () => this.myId,
      isHost: () => !!this.wildlife?.host,
      send: (m) => this.session?.net.send(m),
      now: () => (this.session ? this.session.net.now() : Date.now()),
      myBoat: () => this.myBoat,
      myRide: () => this.myRide,
      deck: () => this.deck,
      storm: () => this.wx.storm,
      boats: () => this.boats,
      players: () => (this.player ? this.wildPlayers(this.player, this.input.suspended) : []),
      me: () => this.player?.pos ?? null,
      cam: () => this.cam,
      hurtMe: (dmg, from) => this.hurt(dmg, from),
      leaveBoatTo: (p) => {
        const b = this.myBoat;
        if (!b) return;
        const st = b.netState();
        this.session!.net.send({ t: "unboard", id: b.id, p: st.p, q: st.q });
        this.exitBoatLocal();
        this.player?.teleport(p.x, p.y, p.z);
      },
      takeHelm: (b) => {
        this.pendingBoard = b.id;
        this.session!.net.send({ t: "board", id: b.id });
      },
      launchShip: (x, z, yaw) => this.session?.net.send({ t: "launch", x, z, yaw, kind: "sloop" }),
      ballHit: (p, mine) => (this.perils?.ballHit(p, mine) ?? false) || (this.strangers?.ballHit(p, mine) ?? false),
      seaExtra: (x, z) => this.perils?.seaExtra(x, z) ?? 0,
    });
    this.wildlife.groundAt = (x, z) => this.naval?.deckAt(x, z) ?? castleFloorAt(x, z);
    this.perils = new Perils({
      scene: this.ctx.scene,
      assets: this.assets,
      audio: this.audio,
      now: () => (this.session ? this.session.net.now() : Date.now()),
      nightKey: () => (this.session ? Math.floor((this.session.net.now() - this.session.welcome.world.createdAt) / DAY_LENGTH_MS + 0.8) : 0),
      night: () => this.sky.night,
      myId: () => this.myId,
      me: () => (this.mode === "play" ? (this.player?.pos ?? null) : null),
      swimming: () => this.player?.mode === "swim",
      myBoat: () => this.myBoat,
      myRide: () => this.myRide,
      boats: () => this.boats,
      naval: () => this.naval,
      hud: () => this.hud,
      fx: () => this.fx,
      inv: () => this.inv,
      send: (m) => this.session?.net.send(m),
      lightning: (delay) => {
        this.sky.flash = 1;
        this.audio.thunder(delay);
      },
      hurtMe: (dmg, from) => this.hurt(dmg, from),
      capsize: (b) => this.antics?.capsizeMine(b, "The whirlpool rolls your boat right over!"),
    });
    this.drops = new Drops({
      scene: this.ctx.scene,
      assets: this.assets,
      myId: () => this.myId,
      me: () => (this.player && !this.myBoat && !this.myRide ? this.player.pos : null),
      send: (m) => this.session?.net.send(m),
      give: (id, n) => this.inv?.add(id, n) ?? 0,
      toast: (t) => this.hud?.toast(t),
      pickup: (html) => this.hud?.pickup(html),
    });
    this.castles = new Castles({
      scene: this.ctx.scene,
      assets: this.assets,
      physics: this.physics,
      audio: this.audio,
      heightAt: (x, z) => this.world.heightAt(x, z),
      player: () => this.player,
      afloat: () => !!(this.myBoat || this.myRide),
      hud: () => this.hud,
      inv: () => this.inv,
      npcs: () => this.npcs,
      wildlife: () => this.wildlife,
      worldId: () => this.session?.welcome.world.id ?? "solo",
    });
    this.houseLoot = new HouseLoot({
      scene: this.ctx.scene,
      audio: this.audio,
      player: () => this.player,
      afloat: () => !!(this.myBoat || this.myRide),
      hud: () => this.hud,
      inv: () => this.inv,
      worldId: () => this.session?.welcome.world.id ?? "solo",
      chests: () => this.interiors?.chests() ?? [],
    });
    this.beach = new Beachcombing({
      scene: this.ctx.scene,
      assets: this.assets,
      audio: this.audio,
      now: () => (this.session ? this.session.net.now() : Date.now()),
      player: () => this.player,
      afloat: () => !!(this.myBoat || this.myRide),
      heightAt: (x, z) => this.world.heightAt(x, z),
      hud: () => this.hud,
      inv: () => this.inv,
      worldId: () => this.session?.welcome.world.id ?? "solo",
      openBottle: () => this.finds?.openBottle(),
    });
    this.arenas = new Arenas({
      scene: this.ctx.scene,
      assets: this.assets,
      physics: this.physics,
      audio: this.audio,
      loadLook: this.loadLook,
      player: () => this.player,
      busy: () => !!(this.myBoat || this.myRide),
      hud: () => this.hud,
      inv: () => this.inv,
      fx: () => this.cfx,
      hurt: (dmg, from, what) => this.hurt(dmg, from, what),
      heal: () => {
        this.hp = 100;
        this.hud?.setHealth(100, 100);
      },
      face: (yaw) => {
        if (this.player) this.player.yaw = yaw;
        if (this.cam) this.cam.yaw = yaw;
      },
      kick: (a) => this.cam?.kick(a),
      myName: () => this.session?.welcome.you.name ?? "You",
      send: (m) => this.session?.net.send(m),
      others: () => (this.remotes?.wildPlayers() ?? []).map((o) => ({ id: o.id, pos: o.pos })),
      nameOf: (id) => this.remotes?.nameOf(id) ?? null,
      night: () => this.sky.night,
    });
    if (this.npcs) {
      this.npcs.groundAt = castleFloorAt;
      this.npcs.solidAt = (x, y, z) => this.solidAt(x, y, z);
      this.npcs.moreHouses = () => this.houseFootprints();
    }
    this.finds = new Finds({
      scene: this.ctx.scene,
      assets: this.assets,
      audio: this.audio,
      now: () => (this.session ? this.session.net.now() : Date.now()),
      myId: () => this.myId,
      player: () => this.player,
      myBoat: () => this.myBoat,
      myRide: () => this.myRide,
      heightAt: (x, z) => this.world.heightAt(x, z),
      hud: () => this.hud,
      inv: () => this.inv,
      naval: () => this.naval,
      send: (m) => this.session?.net.send(m),
      chat: (text) => this.hud?.chat("", text, true),
    });
    this.strangers = new Strangers({
      scene: this.ctx.scene,
      assets: this.assets,
      audio: this.audio,
      now: () => (this.session ? this.session.net.now() : Date.now()),
      myId: () => this.myId,
      player: () => this.player,
      myBoat: () => this.myBoat,
      myRide: () => this.myRide,
      hud: () => this.hud,
      inv: () => this.inv,
      naval: () => this.naval,
      send: (m) => this.session?.net.send(m),
      nameOf: (id) => this.remotes?.nameOf(id) ?? this.summary?.members.find((m) => m.id === id)?.name ?? "Someone",
      chat: (text) => this.hud?.chat("", text, true),
    });
    this.games = new Minigames({
      scene: this.ctx.scene,
      assets: this.assets,
      audio: this.audio,
      now: () => (this.session ? this.session.net.now() : Date.now()),
      myId: () => this.myId,
      myName: () => this.session?.welcome.you.name ?? "You",
      player: () => this.player,
      myBoat: () => this.myBoat,
      myRide: () => this.myRide,
      hud: () => this.hud,
      inv: () => this.inv,
      send: (m) => this.session?.net.send(m),
      nameOf: (id) => this.remotes?.nameOf(id) ?? this.summary?.members.find((m) => m.id === id)?.name ?? "Someone",
      chat: (text) => this.hud?.chat("", text, true),
      naval: () => this.naval,
      fx: () => this.fx,
      ask: (title, body, actions) => {
        // a question at the start buoy: free the mouse for the buttons, and whichever is clicked takes it back
        if (this.mode !== "play" || !this.notice || this.uiOpen()) return false;
        this.input.suspended = true;
        this.input.unlock();
        this.notice.show(title, body, actions.map((a) => ({ ...a, run: () => (this.resume(), a.run()) })));
        return true;
      },
    });
    this.antics = new Antics({
      audio: this.audio,
      myId: () => this.myId,
      waveT: () => waveTime(this.session ? this.session.net.now() : Date.now()),
      player: () => this.player,
      boats: () => this.boats,
      myBoat: () => this.myBoat,
      myRide: () => this.myRide,
      deck: () => this.deck,
      cam: () => this.cam,
      naval: () => this.naval,
      hud: () => this.hud,
      send: (m) => this.session?.net.send(m),
      nameOf: (id) => this.remotes?.nameOf(id) ?? this.summary?.members.find((m) => m.id === id)?.name ?? "Someone",
      online: (id) => !!this.summary?.members.some((m) => m.id === id && m.online),
      others: () => (this.remotes?.wildPlayers() ?? []).map((o) => ({ id: o.id, pos: o.pos, seated: !o.exposed })),
      leaveBoat: () => {
        const b = this.myBoat;
        if (b) {
          const st = b.netState();
          this.session?.net.send({ t: "unboard", id: b.id, p: st.p, q: st.q });
          this.exitBoatLocal();
        } else if (this.myRide) {
          this.session?.net.send({ t: "unride", id: this.myRide.id });
          this.exitRideLocal(false);
        }
        this.deck = null;
      },
      storm: (x, z) => this.perils?.stormAt(x, z) ?? 0,
    });
    this.town = new TownLife({
      camera: this.ctx.camera,
      stations: this.dressing.stations,
      islandSellers: this.dressing.sellers,
      npcs: () => this.npcs,
      quests: () => this.quests,
      audio: this.audio,
      heightAt: (x, z) => this.world.heightAt(x, z),
      extraMarks: () => this.horses?.marks() ?? [],
    });
    this.horses = new Horses({
      scene: this.ctx.scene,
      physics: this.physics,
      assets: this.assets,
      audio: this.audio,
      hud: () => this.hud,
      inv: () => this.inv,
      player: () => this.player,
      cam: () => this.cam,
      npcs: () => this.npcs,
      heightAt: (x, z) => this.world.heightAt(x, z),
      busy: () => !!(this.myBoat || this.myRide || this.deck),
    });
    const blockedHomes = new Set<string>();
    const homesNow = () => {
      const homes: Home[] = this.dressing.homes.map((h, i) => ({ key: `av_${i}`, x: h.x, z: h.z, base: h.base, yaw: h.yaw, w: h.spec.w, d: h.spec.d, floors: h.spec.floors, seed: h.spec.seed, floorY: h.spec.floorY }));
      for (const b of this.structures?.built.values() ?? []) {
        if (!b.walkIn) continue;
        const big = b.s.kind === "house";
        homes.push({ key: b.s.id, x: b.s.x, z: b.s.z, base: b.base, yaw: b.s.yaw, w: big ? 3 : 2, d: big ? 4 : 3, floors: big ? 2 : 1, seed: Math.floor(b.s.x * 31 + b.s.z * 17), floorY: b.floorY });
        // no grass growing up through the floorboards
        if (!blockedHomes.has(b.s.id)) {
          blockedHomes.add(b.s.id);
          this.dressing.blockFootprint(b.s.x, b.s.z, big ? 5.4 : 4);
        }
      }
      // the castle villages' houses
      for (const pal of this.castles?.all() ?? [])
        if (pal.built)
          for (const h of pal.homes) {
            homes.push(h);
            // (no grass growing up through their floorboards either)
            if (!blockedHomes.has(h.key)) {
              blockedHomes.add(h.key);
              this.dressing.blockFootprint(h.x, h.z, Math.hypot(h.w, h.d) * 0.95);
            }
          }
      return homes;
    };
    this.interiors = new Interiors(this.ctx.scene, this.assets, this.physics, homesNow);
    this.doors = new Doors(this.ctx.scene, this.assets, this.physics, homesNow);
    settings.subscribe((s) => this.applySettings(s));
    this.clock.start();
    this.ctx.renderer.setAnimationLoop(() => this.frame());
  }

  // ------------------------------------------------------------------ session

  enterPlay(s: PlaySession) {
    this.session = s;
    this.mode = "play";
    const w = s.welcome;
    this.myId = w.you.id;
    this.summary = s.summary;
    this.hud = new Hud(document.getElementById("ui")!);
    this.hud.onChat = (text) => {
      // /wave, /dance, /talk play an emote instead of chatting
      const em = /^\/(wave|dance|talk)$/i.exec(text.trim());
      if (em) return this.emote(em[1].toLowerCase() as "wave" | "dance" | "talk");
      // /give <name> <amount>: hand someone coins
      const gv = /^\/(?:give|pay)\s+(.+?)\s+(\d+)$/i.exec(text.trim());
      if (gv) return this.giveByName(gv[1], Number(gv[2]));
      if (/^\/(give|pay)\b/i.test(text.trim())) return this.hud?.chat("", "Usage: /give <name> <amount> (or press G)", true);
      s.net.send({ t: "chat", text });
      this.emote("talk", 600 + Math.min(4000, text.length * 70)); // your character talks while the words are up
    };
    this.hud.onChatClosed = () => this.input.lock();
    this.hud.setOnline(this.summary, this.myId);
    this.notice = new Notice(document.getElementById("ui")!);
    this.pause = new PauseMenu(document.getElementById("ui")!, {
      worldName: w.world.name,
      summary: this.summary,
      myId: this.myId,
      offline: s.net.offline,
      onResume: () => this.resume(),
      onLeave: () => {
        this.leave();
        s.onLeave();
      },
      onSettings: () => this.settingsPanel.open(),
      onSkipTutorial: () => this.quests?.skipTutorial(),
      tutorialActive: () => (this.quests?.tutorial ?? -1) >= 0,
      racing: () => !!this.games?.racing,
      onQuitRace: () => {
        this.games?.quitRace();
        this.resume();
      },
    });

    this.inv = new Inventory(w.inv ?? (w.save?.inv && Object.keys(w.save.inv).length ? w.save.inv : (STARTER_INV as Record<string, number>)), (inv) => s.net.send({ t: "inv", inv }));
    this.hotbar = new Hotbar(this.hud.el, this.inv);
    this.bag = new BagPanel(this.hud.el, this.inv);
    this.bag.onEat = (id) => this.eat(id);
    this.bag.onToggle = (open) => {
      // the bag needs the mouse (drag things around); the hotbar under it takes drops while it's open
      this.hotbar?.setEditing(open);
      if (open) this.input.unlock();
      else this.input.lock();
    };
    this.givePanel = new GivePanel(document.getElementById("ui")!, this.inv, {
      others: () => this.otherPlayers(),
      give: (to, n) => s.net.send({ t: "give", to, n }),
    });
    this.inv.onHotbarFull = (id) => this.hud?.toast(`${ITEMS[id].icon} ${ITEMS[id].name} is in your bag: open it (Tab) and click it to put it in your hand.`);
    this.lastCoins = this.inv.count("coin");
    this.inv.onChange = () => {
      this.hotbar?.render();
      if (this.bag?.visible) this.bag.render();
      this.journal?.checkFinds();
      const c = this.inv?.count("coin") ?? 0;
      if (c > this.lastCoins) this.audio.coin();
      this.lastCoins = c;
    };
    this.craft = new CraftingPanel(document.getElementById("ui")!, this.inv);
    this.craft.onCraft = () => this.audio.craft();
    this.quests = new Quests(this.hud.el, this.inv, w.world.id, w.world.createdAt, () => s.net.now(), !w.save);
    this.quests.onToast = (m) => this.hud?.toast(m);
    this.journal = new Journal(w.world.id, this.inv);
    this.journal.onToast = (m) => this.hud?.toast(m);
    this.journalPanel = new JournalPanel(document.getElementById("ui")!, this.journal);
    this.board = new QuestBoardPanel(document.getElementById("ui")!, this.quests);
    this.market = new MarketPanel(document.getElementById("ui")!, this.inv);
    this.shipwright = new ShipwrightPanel(document.getElementById("ui")!, this.inv, {
      ships: () => [...this.boatInfo.values()].filter((b) => b.owner === this.myId).map((b) => ({ ...b, hp: this.boats.get(b.id)?.hp ?? b.hp })),
      where: (id) => {
        const b = this.boats.get(id);
        return b ? { x: b.group.position.x, z: b.group.position.z, aboard: !!b.driver || b.passengers.length > 0 } : null;
      },
      send: (m) => this.session?.net.send(m),
      launch: (kind, yard) => this.launchAtYard(kind, yard),
      toast: (t) => this.hud?.toast(t),
    });
    this.market.onSell = () => {
      this.quests?.flag("sold");
      this.audio.coin();
    };
    this.buildPanel = new BuildPanel(document.getElementById("ui")!, this.inv);
    this.buildPanel.onPick = (kind) => this.startPlacing(kind);
    this.mapView = new MapView(this.hud.el, this.world, this.dressing.stations);
    this.mapView.setWorld(w.world.id, this.myId, this.lySon.spawn);
    this.mapView.greatPanel.pos = () => this.player?.pos ?? this.lySon.spawn;
    this.mapBoards ??= new MapBoards(this.ctx.scene, this.assets, this.physics, (x, z) => this.world.heightAt(x, z), this.dressing.stations, this.mapView.greatTexture);
    this.mapBoards.setTexture(this.mapView.greatTexture);
    this.mapBoards.build("anvinh");
    this.mapBoards.build("anhai");
    this.finds?.setWorld(w.world.id);
    this.mapView.marks = () => [...(this.finds?.marks() ?? []), ...(this.perils?.marks() ?? []), ...(this.strangers?.marks() ?? [])];
    this.rain = new Rain(this.ctx.scene, (x, z) => {
      if (this.interiors?.inside(x, z)) return null;
      const g = this.world.heightAt(x, z);
      return g > 0.3 ? g : Math.max(g, waveHeight(x, z, waveTime(this.session?.net.now() ?? 0)));
    });
    this.lanterns = new Lanterns(this.ctx.scene);
    this.lanterns.buildAnVinh(this.world);
    this.weatherSeed = seedFor(w.world.id);
    this.wx = this.weatherOverride ? this.wx : weatherAt(s.net.now(), this.weatherSeed); // no "rain is coming" toast on arrival
    // the ferry: An Vĩnh's dock head ⇄ the Quảng Ngãi jetty
    const qn = townJettyEnd();
    const av = { x: HARBOUR.x, y: HARBOUR.deck, z: HARBOUR.z0 + HARBOUR.len - 1.5 };
    this.dressing.stations.push({ kind: "ferry", sid: "ferry_av", ...av, dest: { x: qn.x, y: 1.25, z: qn.z - 1, yaw: 0, name: "Quảng Ngãi" } });
    this.dressing.stations.push({ kind: "ferry", sid: "ferry_qn", x: qn.x, y: 1.25, z: qn.z, dest: { ...av, z: av.z - 2, yaw: Math.PI, name: "An Vĩnh" } });
    for (const [i, y] of YARDS.entries()) this.dressing.stations.push({ kind: "shipwright", sid: `yard_${i}`, yard: i, x: y.x, y: this.world.heightAt(y.x, y.z), z: y.z });

    this.player = new PlayerController(this.physics, this.world);
    this.player.stillWater = moatWater;
    this.player.onSplash = (drop, flung, flips, flop) => this.games?.splash(drop, flung, flips, flop);
    this.myLook = loadLook(this.myId);
    const mine = this.charFor(this.myId, this.myLook);
    this.view = new CharacterView(mine.asset, loadStyle());
    this.viewExact = mine.exact;
    this.refreshArms(mine.asset);
    this.ctx.scene.add(this.view.root);
    this.cam = new ThirdPersonCamera(this.ctx.camera, this.world);
    this.cam.occlusion = (from, dir, maxDist) => this.cameraOcclusion(from, dir, maxDist);
    this.applySettings(settings.value);
    this.remotes = new RemotePlayers(this.ctx.scene, this.charFor, this.boats);

    this.applyWelcome(w);
    // wildlife: older servers (no host) and the solo world mean we simulate our own animals
    if (this.wildlife) this.wildlife.host = s.net.offline || w.host === undefined || w.host === null || w.host === this.myId;
    s.net.onMessage = (m) => this.onNet(m);
    s.net.onStatus = (st, reason) => {
      if (st === "reconnecting") this.hud?.setNetStatus("Reconnecting…");
      else if (st === "connected") this.hud?.setNetStatus("");
      else {
        this.hud?.setNetStatus(`Disconnected${reason ? `: ${reason}` : ""}`);
        this.disconnected(reason ?? "");
      }
    };
    if (w.protocol > PROTOCOL_VERSION)
      this.blockWith("Update available", "Boatrunners has been updated since you opened this page. Reload to get the latest version.", [
        { label: "Reload", primary: true, run: () => location.reload() },
        { label: "Keep playing", run: () => this.resume() },
      ]);
    else if (w.protocol < PROTOCOL_VERSION && !s.net.offline)
      this.hud.toast("This world's server is a little out of date — riding along may not work yet.");
    this.hud.showLocation("Lý Sơn", "Quảng Ngãi · đảo tiền tiêu");
    this.lastPlace = "Lý Sơn";
    this.input.lock();
  }

  // ------------------------------------------------------------------ citybuilding

  /** Show a structure and hook it into the game: stations, harvestable gardens, settlers for homes. */
  private async addStructure(s: Structure) {
    if (!this.structures || this.structures.built.has(s.id)) return;
    this.hookStructure(await this.structures.add(s));
  }

  private hookStructure(b: { s: Structure; base: number }) {
    const s = b.s;
    const bp = BP[s.kind];
    const hook: { res?: number } = {};
    if (s.owner === this.myId && s.owner !== "town") this.journal?.discover("built", s.kind);
    if (bp.station) this.dressing.stations.push({ kind: bp.station, x: s.x, y: b.base, z: s.z, sid: s.id });
    if (s.kind === "garden") hook.res = this.dressing.nature.addDynamicResource("berrybush", s.x, s.z);
    // in town, only every other house has someone at home (keeps the crowd affordable)
    if (bp.home && !(s.owner === "town" && Number(/(\d+)$/.exec(s.id)?.[1] ?? 0) % 2)) {
      const depth = s.kind === "house" ? 4 : 3;
      const door = new THREE.Vector3(0, 0, depth + 1.3).applyAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw).add(new THREE.Vector3(s.x, 0, s.z));
      void this.npcs?.addResident(s.id, door);
    }
    this.hooks.set(s.id, hook);
  }

  private removeStructure(id: string) {
    this.structures?.remove(id);
    const i = this.dressing.stations.findIndex((st) => st.sid === id);
    if (i >= 0) this.dressing.stations.splice(i, 1);
    const h = this.hooks.get(id);
    if (h?.res !== undefined) this.dressing.nature.removeResource(h.res);
    this.npcs?.removeResident(id);
    this.hooks.delete(id);
  }

  private async startPlacing(kind: BlueprintId) {
    this.resume();
    this.cancelPlacing();
    const placing = { kind, ghost: null as THREE.Group | null, yaw: this.cam!.yaw + Math.PI, pos: new THREE.Vector3(), ok: false };
    this.placing = placing;
    const ghost = await this.structures!.ghost(kind);
    if (this.placing !== placing) return; // cancelled while loading
    placing.ghost = ghost;
    this.ctx.scene.add(ghost);
  }

  private cancelPlacing() {
    this.placing?.ghost?.removeFromParent();
    this.placing = null;
  }

  /** Aim point: where the view ray meets the ground (or, for docks, the water), up to ~14 m away. */
  private aimPoint(water: boolean, t: number): THREE.Vector3 {
    const cam = this.ctx.camera;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    const o = cam.position;
    for (let d = 2; d < 14; d += 0.25) {
      const x = o.x + dir.x * d, y = o.y + dir.y * d, z = o.z + dir.z * d;
      const ground = water ? Math.max(this.world.heightAt(x, z), waveHeight(x, z, t)) : this.world.heightAt(x, z);
      if (y <= ground) return new THREE.Vector3(x, ground, z);
    }
    const p = this.player!.pos;
    return new THREE.Vector3(p.x + Math.sin(this.cam!.yaw + Math.PI) * 6, 0, p.z + Math.cos(this.cam!.yaw + Math.PI) * 6);
  }

  /** Hammer: right click opens blueprints; while placing, the ghost follows your aim. */
  private updateBuilding(held: ItemId | null, t: number) {
    const input = this.input;
    if (held !== "hammer") {
      if (this.placing) this.cancelPlacing();
      return;
    }
    if (!this.placing) {
      if (input.pressed("Mouse2")) {
        this.input.unlock();
        this.input.suspended = true;
        this.buildPanel?.open(() => this.resume());
      }
      return;
    }
    const pl = this.placing;
    if (input.pressed("Mouse2")) return this.cancelPlacing();
    if (input.pressed("KeyR")) pl.yaw += BP[pl.kind].home ? Math.PI / 2 : Math.PI / 8;
    const bp = BP[pl.kind];
    const aim = this.aimPoint(!!bp.water, t);
    pl.pos.set(aim.x, 0, aim.z);
    const afford = this.buildPanel!.afford(pl.kind);
    pl.ok = afford && this.structures!.valid(pl.kind, aim.x, aim.z, t) && Math.hypot(aim.x - this.player!.pos.x, aim.z - this.player!.pos.z) > bp.r * 0.6;
    if (pl.ghost) {
      pl.ghost.position.set(aim.x, this.structures!.baseY(pl.kind, aim.x, aim.z), aim.z);
      pl.ghost.rotation.y = pl.yaw;
      (pl.ghost.userData.mat as THREE.MeshBasicMaterial).color.set(pl.ok ? 0x66ff88 : 0xff5544);
    }
    this.hud?.setPrompt(pl.ok ? `Build ${bp.name.toLowerCase()} · R rotate · right click cancel` : afford ? "Can't build here: too steep, too wet, or crowded" : `Not enough materials for a ${bp.name.toLowerCase()}`);
    if (pl.ok && input.pressed("Mouse0")) {
      for (const [id, n] of Object.entries(bp.cost) as [ItemId, number][]) this.inv!.remove(id, n);
      this.session!.net.send({ t: "build", kind: pl.kind, x: pl.pos.x, z: pl.pos.z, yaw: pl.yaw });
      this.audio.craft();
      if (!this.buildPanel!.afford(pl.kind)) this.cancelPlacing();
    }
  }

  /** Your own structure within reach (for taking it down with the hammer). */
  private nearestOwnStructure(): Structure | null {
    const p = this.player!.pos;
    let best: Structure | null = null, bd = Infinity;
    for (const b of this.structures?.built.values() ?? []) {
      const d = Math.hypot(b.s.x - p.x, b.s.z - p.z) - BP[b.s.kind].r;
      if (b.s.owner === "town") continue;
      if (d < 1.6 && d < bd && (b.s.owner === this.myId || this.summary?.role === "owner" || this.session?.net.offline)) {
        bd = d;
        best = b.s;
      }
    }
    return best;
  }

  /** Set your thúng chai down in the water in front of you (it's yours to carry: launching again moves it). */
  private toggleRaise() {
    const vm = this.vm!;
    vm.raised = !vm.raised;
    if (vm.raised && this.inv?.held === "map") {
      this.mapView?.autoChart(this.player!.pos);
      this.mapView?.drawHeld(this.player!.pos);
      vm.mapTexture = this.mapView?.texture ?? null;
      this.quests?.flag("map");
    }
    this.audio.rustle();
  }

  // ------------------------------------------------------------------ walking a ship's deck

  /** Walk her deck in her own frame (she can sail on under you), first person like on land. */
  private walkDeck(dt: number, input: Input) {
    const d = this.deck!, b = d.boat, p = this.player!;
    const ax = input.suspended || this.naval?.manning ? { x: 0, y: 0 } : input.moveAxis(); // (crewing a gun: you stay at it)
    const run = input.isDown("ShiftLeft") || input.pad.lb;
    const sp = run ? 5 : 3.2;
    const cy = this.cam!.yaw, by = b.yaw;
    const wx = -Math.sin(cy) * ax.y + Math.cos(cy) * ax.x, wz = -Math.cos(cy) * ax.y - Math.sin(cy) * ax.x;
    const c = Math.cos(-by), sn = Math.sin(-by);
    [d.x, d.z] = b.clampDeck(d.x + (wx * c + wz * sn) * sp * dt, d.z + (-wx * sn + wz * c) * sp * dt);
    b.group.localToWorld(p.pos.set(d.x, b.deckY(d.z) ?? b.spec.seat[1], d.z));
    p.renderPos.copy(p.pos);
    const moving = Math.hypot(ax.x, ax.y) > 0.1;
    p.anim = moving ? (run ? "run" : "walk") : "idle";
    p.speed = moving ? sp : 0;
    p.yaw = cy;
    p.body.setNextKinematicTranslation({ x: p.pos.x, y: p.pos.y + 0.85, z: p.pos.z });
  }

  /** my own oars while I crew someone else's boat (sent to her helmsman) */
  private crewOars: Oars = { port: 0, stbd: 0 };
  private crewSent = { key: "0,0", at: 0 };

  /** Tell the helmsman what my oars are doing: on every change, and every second while I'm pulling. */
  private sendCrewOars(boat: Boat) {
    if (!boat.driver || boat.driver === this.myId) return;
    const key = `${this.crewOars.port},${this.crewOars.stbd}`;
    const now = performance.now();
    if (key === this.crewSent.key && (key === "0,0" || now - this.crewSent.at < 1000)) return;
    this.crewSent = { key, at: now };
    this.session!.net.send({ t: "ev", k: "oar", a: [this.crewOars.port, this.crewOars.stbd], s: boat.id, to: boat.driver });
  }

  private updateOarGauge() {
    const g = this.hud?.oars;
    if (!g) return;
    const helm = this.myBoat && !this.deck ? this.myBoat : null;
    if (helm) {
      const crew = helm.crew().length;
      const benches = BENCHES[helm.spec.kind] ?? 1;
      g.update(helm.power, crew ? `${crew + 1} rowing` : benches > 1 ? `alone · ${benches} benches` : "rowing");
    } else if (this.myRide && !this.deck && this.myRide.driver) g.update(this.crewOars, "crewing");
    else g.update(null);
  }

  private nearHelm() {
    const d = this.deck;
    return !!d && Math.hypot(d.x - d.boat.spec.seat[0], d.z - d.boat.spec.seat[2]) < 1.7;
  }

  /** E aboard a decked ship: leave the helm for the deck, or come back to it. */
  private deckInteract(): boolean {
    const atHelm = this.myBoat && !this.deck ? this.myBoat : null;
    const riding = this.myRide && !this.deck ? this.myRide : null;
    const b = atHelm ?? riding;
    if (b?.spec.deck) {
      const [sx, , sz] = b.spec.seat;
      this.deck = { boat: b, x: sx, z: sz - 1 };
      if (atHelm) {
        b.lashed = b.speed > 1.5 && b.throttle >= 0 ? 1 : null;
        this.hud?.toast(b.lashed ? "You lash the helm: the ship holds its course under sail. E back at the wheel to steer." : "You leave the helm. (Get it moving first and it'll hold its course.)");
      }
      return true;
    }
    if (!this.deck) return false;
    if (!this.nearHelm()) return true; // (guns, holes: the naval side handles those)
    const boat = this.deck.boat;
    if (this.myBoat === boat) {
      this.deck = null;
      boat.lashed = null;
      return true;
    }
    if (boat.driver && boat.driver !== this.myId) {
      this.hud?.toast(`${this.remotes?.nameOf(boat.driver) ?? "Someone"} has the helm.`);
      return true;
    }
    // an empty helm: take her
    this.exitRideLocal(false);
    this.pendingBoard = boat.id;
    this.session!.net.send({ t: "board", id: boat.id });
    return true;
  }

  /** Prompt aboard a decked ship (undefined = not mine to say). */
  private deckPrompt(): string | null | undefined {
    const atHelm = this.myBoat && !this.deck ? this.myBoat : null;
    if (atHelm?.spec.deck) return "E — leave the helm and walk the deck · Space — step off";
    if (this.myRide && !this.deck && this.myRide.spec.deck) return "E — get up and walk the deck";
    if (!this.deck) return undefined;
    if (this.nearHelm()) {
      const b = this.deck.boat;
      return this.myBoat === b ? "E — take the wheel" : b.driver && b.driver !== this.myId ? `${this.remotes?.nameOf(b.driver) ?? "Someone"} has the helm` : "E — take the helm";
    }
    return this.naval?.deckHint() ?? null;
  }

  /** Space on deck: over the side, into the sea next to her. */
  private overTheSide() {
    const d = this.deck!, b = d.boat;
    const side = d.x >= 0 ? 1 : -1;
    const out = b.group.localToWorld(new THREE.Vector3(side * ((b.spec.deck?.hx ?? 1) + 1.8), 0, d.z));
    if (this.myBoat === b) {
      const st = b.netState();
      this.session!.net.send({ t: "unboard", id: b.id, p: st.p, q: st.q });
      this.exitBoatLocal();
    } else {
      this.session!.net.send({ t: "unride", id: b.id });
      this.exitRideLocal(false);
    }
    this.player!.teleport(out.x, Math.max(this.world.heightAt(out.x, out.z), waveHeight(out.x, out.z, waveTime(this.session!.net.now())) - 0.4), out.z);
    this.audio.splash(true);
  }

  /** The yards' props (Quaternius pirate kit): a hull up on the sand, barrels, an anchor. */
  private async dressYards() {
    const put = async (path: string, x: number, z: number, scale: number, yaw: number, dy = 0) => {
      const m = await this.assets.instance(path).catch(() => null);
      if (!m) return;
      const box = new THREE.Box3().setFromObject(m);
      m.scale.setScalar(scale);
      m.position.set(x, this.world.heightAt(x, z) - box.min.y * scale + dy, z);
      m.rotation.y = yaw;
      m.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : 0));
      this.ctx.scene.add(m);
    };
    for (const y of YARDS) {
      await Promise.all([
        put("pirate/lifeboat.glb", y.x - 3.6, y.z + 1.5, 4, 0.4, -0.05),
        put("pirate/barrel.glb", y.x + 2.6, y.z + 1.6, 1.3, 0.3),
        put("pirate/barrel.glb", y.x + 3.4, y.z + 0.7, 1.3, 1.1),
        put("pirate/anchor.glb", y.x - 0.8, y.z - 2.8, 2.2, 0.9),
      ]);
    }
  }

  /** Put one of your ships in the water at a free berth off the yard (a new hull, or one laid up there). */
  private launchAtYard(kind: BoatKind, y: Yard) {
    const busy = (x: number, z: number) => [...this.boats.values()].some((b) => Math.hypot(b.group.position.x - x, b.group.position.z - z) < 14);
    const berth = y.berths.find((b) => !busy(b.x, b.z)) ?? y.berths[0];
    this.session?.net.send({ t: "launch", x: berth.x, z: berth.z, yaw: berth.yaw, kind });
    this.world.prime(new THREE.Vector3(berth.x, 0, berth.z));
  }

  private launchBasket(t: number, kind: "thung_chai" | "sailboat" = "thung_chai") {
    const p = this.player!.pos;
    const yaw = this.cam!.yaw;
    for (const d of [2.5, 3.5, 4.5, 6, 8, 10]) {
      const x = p.x - Math.sin(yaw) * d, z = p.z - Math.cos(yaw) * d;
      if (waveHeight(x, z, t, 1) - this.world.heightAt(x, z) > 0.35) {
        this.session!.net.send({ t: "launch", x, z, yaw: yaw + Math.PI, kind });
        this.audio.splash();
        return this.hud?.toast(kind === "sailboat" ? "⛵ You launch your sailboat. E to climb aboard; Shift for a gust." : "🧺 You set your thúng chai in the water. E to climb in. (It spins: A and D paddle on the left and right, both together to go straight.)");
      }
    }
    this.hud?.toast("Face the water from its edge to launch your basket boat.");
  }

  // ------------------------------------------------------------------ fish traps

  private static TRAP_EVERY = 90_000; // one fish per 90 s, up to 4
  private nearestOwnTrap(): Structure | null {
    const p = this.player?.pos;
    if (!p) return null;
    for (const b of this.structures?.built.values() ?? []) {
      if (b.s.kind !== "trap" || (b.s.owner !== this.myId && !this.session?.net.offline)) continue;
      if (Math.hypot(b.s.x - p.x, b.s.z - p.z) < (this.myBoat ? 4 : 2.6)) return b.s;
    }
    return null;
  }

  private trapCatch(s: Structure) {
    const key = `trap_${s.id}`;
    const since = Number(prefGet(key) ?? 0) || 0;
    if (!since) prefSet(key, String(Date.now())); // first seen: start soaking now
    const n = since ? Math.min(4, Math.floor((Date.now() - since) / Game.TRAP_EVERY)) : 0;
    return { key, n };
  }

  private emptyTrap(s: Structure) {
    const { key, n } = this.trapCatch(s);
    if (!n) return this.hud?.toast("Nothing in it yet. Traps fill up slowly: come back in a few minutes.");
    const fresh = MainlandNature.inMainland(s.x, s.z) && s.x < coastX(s.z) - 25;
    const got: Partial<Record<ItemId, number>> = {};
    for (let i = 0; i < n; i++) {
      const r = Math.random();
      const id: ItemId = fresh ? (r < 0.55 ? "snakehead" : "catfish") : r < 0.75 ? "fish" : "squid";
      got[id] = (got[id] ?? 0) + 1;
    }
    const msg = (Object.entries(got) as [ItemId, number][]).filter(([id, k]) => this.inv!.add(id, k)).map(([id, k]) => `${ITEMS[id].icon} +${k}`);
    prefSet(key, String(Date.now()));
    this.audio.splash();
    this.hud?.toast(`You empty the trap: ${msg.join(" ")}`);
  }

  // ------------------------------------------------------------------ homes & sleeping

  private homeKey() {
    return `home_${this.session?.welcome.world.id ?? "none"}`;
  }

  /** The doorstep of a cottage/townhouse (front = +z in its own frame). */
  private doorOf(s: Structure) {
    const depth = s.kind === "house" ? 4 : 3;
    return new THREE.Vector3(0, 0, depth + 1.3).applyAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw).add(new THREE.Vector3(s.x, 0, s.z));
  }

  /** One of your own homes whose door you're standing at. */
  private nearestOwnHome(): Structure | null {
    if (this.myBoat || this.myRide || this.inv?.held === "hammer") return null;
    const p = this.player!.pos;
    for (const b of this.structures?.built.values() ?? []) {
      if (!BP[b.s.kind].home || (b.s.owner !== this.myId && !this.session?.net.offline)) continue;
      if (b.s.owner === "town") continue;
      const d = this.doorOf(b.s);
      if (Math.hypot(d.x - p.x, d.z - p.z) < 2.2) return b.s;
    }
    return null;
  }

  private nightNow() {
    return !!this.session && isNightAt(this.session.net.now(), this.session.welcome.world.createdAt);
  }

  /** Make this your home (respawn point), and at night, sleep: the night passes once everyone online is in bed. */
  private goToBed(home: Structure) {
    prefSet(this.homeKey(), home.id);
    if (!this.nightNow()) return this.hud?.toast("🏠 This is your home now: if you're knocked out, you'll wake up here. Come back at night to sleep.");
    if (this.sleeping) return;
    const el = document.createElement("div");
    el.className = "fade sleep";
    el.innerHTML = `<div>💤 Sleeping…<br><small>…</small><br><span class="muted small">press any key to get up</span></div>`;
    document.getElementById("ui")!.appendChild(el);
    requestAnimationFrame(() => el.classList.add("on"));
    this.sleeping = el;
    this.input.suspended = true;
    this.session!.net.send({ t: "sleep", on: true });
    this.wakeKey = () => this.getUp(null);
    window.setTimeout(() => this.wakeKey && window.addEventListener("keydown", this.wakeKey, { once: true }), 600);
  }

  private getUp(msg: string | null) {
    const el = this.sleeping;
    if (!el) return;
    this.sleeping = null;
    if (this.wakeKey) window.removeEventListener("keydown", this.wakeKey);
    this.wakeKey = null;
    if (!msg) this.session?.net.send({ t: "sleep", on: false });
    el.classList.remove("on");
    window.setTimeout(() => el.remove(), 900);
    this.input.suspended = false;
    if (msg) this.hud?.toast(msg);
  }

  /** Quảng Ngãi is built the first time you come within sight of it. */
  private fort: PirateFort | null = null;
  private ensureTown(p: THREE.Vector3) {
    if (!this.structures) return;
    if (!this.fort && Math.hypot(p.x - PIRATE_ISLE.x, p.z - PIRATE_ISLE.z) < 1300) {
      this.fort = new PirateFort(this.physics, (x, z) => this.world.heightAt(x, z));
      this.ctx.scene.add(this.fort.group);
      void this.fort.build(this.assets);
    }
    // castles are built (once) when you come within sight of them
    this.castles?.ensure(p);
    for (const st of SETTLEMENTS) {
      if (this.builtSettlements.has(st.id) || Math.hypot(p.x - st.x, p.z - st.z) > 900) continue;
      this.builtSettlements.add(st.id);
      this.mapBoards?.build(st.id);
      void this.structures.addMany(st.structures()).then((list) => list.forEach((b) => this.hookStructure(b)));
      st.stations.forEach((s, i) => this.dressing.stations.push({ ...s, y: this.world.heightAt(s.x, s.z), sid: `town_${st.id}_st${i}` }));
      if (st.id === "qn") this.lanterns?.build(this.world);
    }
  }

  private applyWelcome(w: WelcomeMsg) {
    if (w.structures) for (const s of w.structures) void this.addStructure(s);
    // reconnecting mid-ride: ask for our seat back before the welcome's boat list (which no longer has us) lands
    if (this.myRide && !this.pendingRide) this.pendingRide = { id: this.myRide.id, at: Date.now() };
    // boats
    for (const b of w.boats) this.upsertBoat(b);
    // The server frees boats when a socket drops; after a reconnect, re-claim the one we're still sitting in.
    if (this.myBoat && this.myBoat.driver !== this.myId) {
      this.pendingBoard = this.myBoat.id;
      this.session!.net.send({ t: "board", id: this.myBoat.id });
    }
    if (this.myRide && this.pendingRide?.id === this.myRide.id) this.session!.net.send({ t: "ride", id: this.myRide.id });
    // remotes
    this.remotes!.clear();
    const now = this.session!.net.now();
    for (const o of w.online) this.remotes!.upsert(o, now);
    // my position
    if (!this.player!.pos.lengthSq() || this.player!.mode !== "boat") {
      if (w.save) {
        const [x, y, z] = w.save.p;
        this.player!.teleport(x, Math.max(y, this.world.heightAt(x, z)) + 0.1, z);
        this.player!.yaw = w.save.r;
      } else {
        const s = this.lySon.spawn;
        this.player!.teleport(s.x, s.y + 0.1, s.z);
        this.player!.yaw = this.lySon.spawnYaw;
      }
      this.cam!.yaw = this.player!.yaw;
    }
  }

  private upsertBoat(b: BoatState) {
    this.boatInfo.set(b.id, b);
    let boat = this.boats.get(b.id);
    if (b.stored) {
      // laid up at a shipyard: out of the water
      if (!boat) return;
      if (this.myBoat === boat) this.exitBoatLocal();
      if (this.myRide === boat) this.exitRideLocal(false);
      boat.dispose();
      this.boats.delete(b.id);
      return;
    }
    const now = this.session?.net.now() ?? Date.now();
    if (!boat) {
      const spec = { thung_chai: this.basketSpec, sailboat: this.sailSpec, sloop: this.sloopSpec, junk: this.junkSpec, war_junk: this.warJunkSpec, rowboat: this.boatSpec }[b.kind] ?? this.boatSpec;
      boat = new Boat(b, spec, this.physics, this.world);
      this.boats.set(b.id, boat);
      this.ctx.scene.add(boat.group);
    }
    if (b.driver === this.myId) {
      if (this.pendingBoard === b.id) {
        this.pendingBoard = null;
        if (this.myBoat !== boat) this.enterBoat(boat);
        else boat.setMode("local"); // re-claimed after a reconnect: keep rowing
      } else if (this.antics?.isDrifting(b.id)) boat.setMode("local"); // cut adrift: we carry her off on the current
    } else if (b.driver) {
      if (this.myBoat === boat) this.exitBoatLocal();
      boat.setMode("remote");
    } else if (this.myBoat !== boat) {
      boat.setMode("idle");
    }
    boat.applyNetwork(b, now);
    const riding = boat.passengers.includes(this.myId);
    if (riding && this.pendingRide?.id === b.id) {
      this.pendingRide = null;
      if (this.myRide !== boat) this.enterRide(boat);
    } else if (!riding && this.myRide === boat && this.pendingRide?.id !== b.id) this.exitRideLocal(true); // the server dropped us
  }

  private onNet(m: ServerMsg) {
    const now = this.session!.net.now();
    switch (m.t) {
      case "welcome":
        this.applyWelcome(m);
        break;
      case "join":
        this.remotes!.upsert(m.player, now);
        this.hud?.chat("", `${m.player.name} came ashore.`, true);
        break;
      case "leave":
        this.remotes!.remove(m.id);
        break;
      case "state":
        this.remotes!.state(m.id, m.p, m.r, m.a, m.boatId, now, m.h, m.dk);
        break;
      case "boat":
        this.upsertBoat(m.boat);
        break;
      case "members":
        this.summary = m.world;
        this.hud?.setOnline(m.world, this.myId);
        this.pause?.setSummary(m.world);
        break;
      case "host":
        if (this.wildlife) this.wildlife.host = m.id === this.myId || m.id === null;
        break;
      case "wild":
        if (this.wildlife && !this.wildlife.host) {
          this.wildlife.applySnapshot(m.a.filter((r) => !this.naval?.isHunter(r[0])));
          this.naval?.applyRows(m.a.filter((r) => this.naval?.isHunter(r[0])));
        }
        break;
      case "hit":
        if (this.naval?.isHunter(m.id)) {
          if (this.wildlife?.host) this.naval.applyHit(m.id - HUNTER_ID, m.dmg, m.from);
        } else if (this.wildlife?.host) this.wildlife.applyHit(m.id, m.dmg, m.from);
        break;
      case "fire":
        this.naval?.remoteFire(m.o, m.v, m.pirate);
        break;
      case "ev":
        if (m.from === this.myId) break;
        this.perils?.onEvent(m.from, m.k, m.a ?? [], m.s);
        this.antics?.onEvent(m.from, m.k, m.a ?? [], m.s);
        this.finds?.onEvent(m.k, m.s);
        this.drops?.onEvent(m.k, m.a ?? [], m.s);
        this.games?.onEvent(m.from, m.k, m.a ?? []);
        this.strangers?.onEvent(m.from, m.k, m.a ?? []);
        this.arenas?.onEvent(m.from, m.k, m.a ?? [], m.s);
        if (m.k === "door" && m.s) this.doors?.set(m.s, !!m.a?.[0]);
        if (m.k === "oar" && m.s && m.a) this.boats.get(m.s)?.setCrewOars(m.from, m.a[0] ?? 0, m.a[1] ?? 0);
        break;
      case "engage":
        if (this.wildlife?.host) this.naval?.onEngage(m.ship, m.from, m.mode);
        break;
      case "sunk":
        this.onSunk(m.id, !!m.saved);
        break;
      case "hurt": {
        const from = new THREE.Vector3(m.x, this.player?.pos.y ?? 0, m.z);
        this.hurt(m.dmg, from, this.wildlife?.whatNear(from));
        break;
      }
      case "time":
        if (this.session) this.session.welcome.world.createdAt = m.createdAt;
        if (this.sleeping) this.getUp("☀️ You wake up rested. Good morning!");
        break;
      case "sleepers":
        if (this.sleeping) this.sleeping.querySelector("small")!.textContent = m.of > 1 ? `${m.n} of ${m.of} in bed: the night passes when everyone sleeps` : "…";
        break;
      case "built":
        void this.addStructure(m.s);
        break;
      case "demolished":
        this.removeStructure(m.id);
        break;
      case "wkill":
        if (m.by === this.myId && this.wildlife && !this.wildlife.host) this.loot(...this.wildlife.dropsFor(m.id));
        break;
      case "given":
        this.inv?.replace(m.inv);
        this.audio.coin();
        this.hud?.toast(`🪙 ${m.name} gave you ${m.n.toLocaleString()} coin${m.n === 1 ? "" : "s"}!`);
        this.hud?.chat("", `${m.name} gave you 🪙 ${m.n.toLocaleString()}`, true);
        break;
      case "gave": {
        const who = this.otherPlayers().find((o) => o.id === m.to)?.name ?? this.remotes?.nameOf(m.to) ?? "them";
        if (m.ok) this.hud?.toast(`🪙 You gave ${who} ${m.n.toLocaleString()} coin${m.n === 1 ? "" : "s"}.`);
        else {
          this.inv?.add("coin", m.n);
          this.hud?.toast(`Couldn't give ${who} the coins (${this.session?.net.offline ? "you're playing solo" : "they've gone offline"}). They're back in your purse.`);
        }
        break;
      }
      case "chat":
        this.hud?.chat(m.name, m.text);
        if (m.from !== this.myId) this.audio.ping();
        break;
      case "kicked":
        this.hud?.setNetStatus(m.reason === "revoked" ? "You were removed from this world." : `Disconnected: ${m.reason}`);
        break;
      case "error":
        if (this.pendingBoard) this.pendingBoard = null;
        this.pendingRide = null;
        // a re-claim after reconnect failed (someone else took the boat): step out where we are
        if (this.myBoat && this.myBoat.driver !== this.myId) {
          const b = this.myBoat;
          this.exitBoatLocal();
          this.placeBeside(b, this.footingNear(b));
        }
        if (this.myRide && !this.myRide.passengers.includes(this.myId)) this.exitRideLocal(true);
        this.hud?.toast(m.message);
        break;
    }
  }

  /** A boat went down: whoever was aboard is in the water, and (bar the free rowboat) the boat is lost. */
  private onSunk(id: string, saved = false) {
    const b = this.boats.get(id);
    if (!saved && this.boatInfo.get(id)?.kind !== "rowboat") this.boatInfo.delete(id);
    if (!b) return;
    this.naval?.sinkFx(b);
    const aboard = this.myBoat === b || this.myRide === b;
    const c = b.group.position.clone();
    if (this.myBoat === b) this.exitBoatLocal();
    if (this.myRide === b) this.exitRideLocal(false);
    if (aboard) this.player?.teleport(c.x + 1, c.y - 0.4, c.z);
    const name = SHIP_STATS[b.spec.kind].name;
    if (b.owner === this.myId) {
      if (b.spec.kind === "sailboat" && !saved) this.inv?.remove("sailboat", 1);
      this.hud?.toast(
        b.spec.kind === "rowboat"
          ? `💥 Your ${name} sank! The harbourmaster has a spare waiting at the An Vĩnh dock.`
          : saved
            ? `💥 Your ${name} sank, but it was insured: it'll be raised and laid up at the shipyard. (The policy is spent.)`
            : `💥 Your ${name} sank, and everything with it. It's gone. (Insure your ships at a shipyard.)`,
      );
    } else if (aboard) this.hud?.toast(`💥 The ${name} sank under you!`);
    if (b.spec.kind !== "rowboat") {
      b.dispose();
      this.boats.delete(id);
    }
  }

  private enterBoat(boat: Boat) {
    const p = this.player!;
    this.antics?.borrowed(boat);
    boat.capsized = false;
    this.myBoat = boat;
    boat.setMode("local");
    p.mode = "boat";
    p.setCollisionEnabled(false);
    this.cam!.distance = Math.max(this.cam!.distance, 8);
    const benches = BENCHES[boat.spec.kind] ?? 1;
    this.hud?.toast(
      boat.spec.deck
        ? `A pulls the port oars, D the starboard: both to go ahead, one to turn. S backs water. She has ${benches} benches a side: alone at the helm she crawls, so bring a crew (they row with A/D too). E to walk the deck, Space to step off.`
        : `A pulls the port (left) oar, D the starboard (right): both together to go straight, one alone turns you. S backs water, Shift pulls hard. Friends aboard row too. Space (or E) to step out.`,
    );
    this.quests?.flag("boat");
  }

  /** Leave the boat: find dry footing (land or dock) next to it, else drop into the water. */
  private exitBoat() {
    const boat = this.myBoat;
    if (!boat) return;
    const st = boat.netState();
    this.session!.net.send({ t: "unboard", id: boat.id, p: st.p, q: st.q });
    const best = this.footingNear(boat);
    this.exitBoatLocal();
    this.placeBeside(boat, best);
  }

  private placeBeside(boat: Boat, best: THREE.Vector3 | null) {
    const p = this.player!;
    const c = boat.group.position;
    if (best) p.teleport(best.x, best.y, best.z);
    else p.teleport(c.x + 1.8, c.y - 0.6, c.z);
  }

  private enterRide(boat: Boat) {
    const p = this.player!;
    this.myRide = boat;
    p.mode = "boat";
    p.setCollisionEnabled(false);
    this.cam!.distance = Math.max(this.cam!.distance, 8);
    this.hud?.toast(
      boat.driver
        ? `Crewing for ${this.remotes?.nameOf(boat.driver) ?? "your friend"}: pull the port oar with A, the starboard with D (S to back water). Space (or E) to hop out.`
        : "Sitting in the boat. Space (or E) to hop out.",
    );
  }

  private leaveRide() {
    const boat = this.myRide;
    if (!boat) return;
    this.session!.net.send({ t: "unride", id: boat.id });
    const best = this.footingNear(boat);
    this.exitRideLocal(false);
    this.placeBeside(boat, best);
  }

  private exitRideLocal(dropped: boolean) {
    const boat = this.myRide;
    if (!boat) return;
    this.myRide = null;
    this.deck = null;
    const p = this.player!;
    p.mode = "walk";
    p.setCollisionEnabled(true);
    this.cam!.distance = Math.min(this.cam!.distance, 6);
    if (dropped) this.placeBeside(boat, this.footingNear(boat));
  }

  /** Dry footing (land or dock) within a few metres of a boat, if any. */
  private footingNear(boat: Boat): THREE.Vector3 | null {
    const c = boat.group.position;
    const t = waveTime(this.session!.net.now());
    let best: THREE.Vector3 | null = null;
    for (let r = 1.9; r <= 4.5 && !best; r += 0.8)
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
        const ray = new R.Ray({ x, y: c.y + 4, z }, { x: 0, y: -1, z: 0 });
        const hit = this.physics.world.castRay(ray, 8, true, undefined, undefined, undefined, boat.body);
        const gy = hit ? c.y + 4 - hit.timeOfImpact : this.world.heightAt(x, z);
        if (gy > waveHeight(x, z, t) + 0.1 && gy < c.y + 2.5) {
          best = new THREE.Vector3(x, gy + 0.05, z);
          break;
        }
      }
    return best;
  }

  private exitBoatLocal() {
    const boat = this.myBoat;
    if (!boat) return;
    boat.setMode("idle");
    boat.lashed = null;
    this.myBoat = null;
    this.deck = null;
    const p = this.player!;
    p.mode = "walk";
    p.setCollisionEnabled(true);
    this.cam!.distance = Math.min(this.cam!.distance, 6);
  }

  /** Dev/testing: drop the player at (x, z) and point the camera (also exposed as window.game in dev builds). */
  debugTeleport(x: number, z: number, camYaw?: number, pitch?: number, dist?: number) {
    if (!this.player || this.myBoat) return;
    this.player.teleport(x, this.world.heightAt(x, z) + 0.3, z);
    if (camYaw !== undefined) this.cam!.yaw = camYaw;
    if (pitch !== undefined) this.cam!.pitch = pitch;
    if (dist !== undefined) this.cam!.distance = dist;
  }

  /** Knocked out / lost at sea / stuck: you come to at home if you have one, otherwise in the nearest village. */
  private respawn(msg: (place: string) => string) {
    const from = this.player!.pos.clone();
    if (this.myBoat) this.exitBoat();
    if (this.myRide) this.leaveRide();
    this.horses?.dismount();
    // wake up at your own home if you've slept in one (and it's still standing)
    const home = this.structures?.built.get(prefGet(this.homeKey()) ?? "");
    if (home) {
      const d = this.doorOf(home.s);
      this.player!.teleport(d.x, this.world.heightAt(d.x, d.z) + 0.4, d.z);
      this.hud?.toast("🏠 You come to at home.");
      return;
    }
    const t = this.respawnTarget(from);
    const c = this.clearSpot(t);
    this.player!.teleport(c.x, this.world.heightAt(c.x, c.z) + 0.4, c.z);
    this.hud?.toast(msg(t.name));
  }

  /** Friendly places you can come to (not the boss castles' burnt villages), with their buildings to keep clear of. */
  private respawnPlaces: { name: string; x: number; z: number; avoid: { x: number; z: number }[] }[] | null = null;
  /** The nearest friendly village to `from`, skipping one the pirates are raiding right now. */
  private respawnTarget(from: THREE.Vector3) {
    if (!this.respawnPlaces) {
      const built = (id: string) => SETTLEMENTS.find((s) => s.id === id)?.structures() ?? [];
      this.respawnPlaces = [
        { name: "An Vĩnh", x: PLACES.village.x, z: PLACES.village.z, avoid: [] },
        { name: "An Hải", x: PLACES.anHai.x, z: PLACES.anHai.z, avoid: [] },
        { name: TOWN.name, x: TOWN_SQUARE.x, z: TOWN_SQUARE.z, avoid: built("qn") },
        ...VILLAGES.filter((v) => v.kind === "fishing" || v.kind === "hamlet" || v.kind === "farming").map((v) => ({ name: v.name, x: v.x, z: v.z, avoid: built(v.id) })),
        ...PALACES.map((c) => {
          // the castle courtyard, by the guild board
          const q = SETTLEMENTS.find((s) => s.id === c.id)?.stations.find((s) => s.kind === "quests");
          return { name: c.name, x: q?.x ?? c.x, z: q?.z ?? c.z, avoid: built(c.id) };
        }),
      ];
    }
    const raid = this.lastRaid && this.raidBeaten !== this.lastRaid.id ? this.lastRaid.target.land : null;
    let best = this.respawnPlaces[0], bd = Infinity;
    for (const pl of this.respawnPlaces) {
      if (raid && Math.hypot(pl.x - raid[0], pl.z - raid[1]) < 120) continue;
      const d = Math.hypot(pl.x - from.x, pl.z - from.z);
      if (d < bd) [best, bd] = [pl, d];
    }
    return best;
  }

  /** Open dry ground near a village's centre: clear of its houses (laid out or already built) and out of the water. */
  private clearSpot(pl: { x: number; z: number; avoid: { x: number; z: number }[] }) {
    const probe = new R.Capsule(0.5, 0.35);
    for (let r = 0; r <= 30; r += 2) {
      const n = r === 0 ? 1 : Math.ceil(r * 1.5);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const x = pl.x + Math.cos(a) * r, z = pl.z + Math.sin(a) * r;
        const h = this.world.heightAt(x, z);
        if (h < 0.5 || pl.avoid.some((s) => Math.hypot(s.x - x, s.z - z) < 6)) continue;
        if (this.physics.world.intersectionWithShape({ x, y: h + 1.2, z }, Game.ID_ROT, probe, undefined, undefined, this.player?.collider)) continue;
        return { x, z };
      }
    }
    return { x: pl.x, z: pl.z };
  }

  private camProbe = new R.Ball(0.22);
  private static readonly ID_ROT = { x: 0, y: 0, z: 0, w: 1 };
  private solidBall = new R.Ball(0.3);
  private footprints: { n: number; list: { x: number; z: number; hw: number; hd: number; yaw: number }[] } = { n: -1, list: [] };
  /** Built homes (town, villages, players'): their footprints, for keeping villagers and pirates outdoors. */
  private houseFootprints() {
    const built = this.structures?.built;
    if (!built) return this.footprints.list;
    if (this.footprints.n !== built.size) {
      const list: { x: number; z: number; hw: number; hd: number; yaw: number }[] = [];
      for (const b of built.values()) if (b.s.kind === "hut" || b.s.kind === "house") list.push({ x: b.s.x, z: b.s.z, hw: b.s.kind === "house" ? 3 : 2, hd: b.s.kind === "house" ? 4 : 3, yaw: b.s.yaw });
      this.footprints = { n: built.size, list };
    }
    return this.footprints.list;
  }
  /**
   * Is anything solid at chest height over the ground at (x, y, z)? Walls, closed doors, stalls, fences, castle
   * walls, trunks… (not boats or people). Villagers and pirates walk round such things instead of through them.
   */
  private solidAt(x: number, y: number, z: number) {
    const flags = R.QueryFilterFlags.EXCLUDE_DYNAMIC | R.QueryFilterFlags.EXCLUDE_KINEMATIC | R.QueryFilterFlags.EXCLUDE_SENSORS;
    return !!this.physics.world.intersectionWithShape({ x, y: y + 1.15, z }, Game.ID_ROT, this.solidBall, flags, undefined, this.player?.collider);
  }
  /** Sphere-cast from the camera target toward the camera; ignores the player and the boat they're in. */
  private cameraOcclusion(from: THREE.Vector3, dir: THREE.Vector3, maxDist: number): number | null {
    const p = this.player;
    if (!p) return null;
    const hit = this.physics.world.castShape(
      { x: from.x, y: from.y, z: from.z }, Game.ID_ROT, { x: dir.x, y: dir.y, z: dir.z }, this.camProbe, 0, maxDist, true,
      undefined, undefined, p.collider, (this.myBoat ?? this.myRide)?.body,
    );
    return hit ? hit.time_of_impact : null;
  }

  private blockWith(title: string, body: string, actions: { label: string; primary?: boolean; run: () => void }[]) {
    this.input.suspended = true;
    this.input.unlock();
    this.pause?.hide();
    this.notice?.show(title, body, actions);
  }

  /** The connection is gone for good (kicked, outdated, or out of retries): stop and say why. */
  private disconnected(reason: string) {
    const s = this.session;
    if (!s) return;
    const back = { label: "Back to menu", run: () => (this.leave(), s.onLeave()) };
    const retry = (label: string) => ({ label, primary: true, run: () => (this.leave(), s.onRetry()) });
    if (reason === "outdated")
      this.blockWith("Update available", "Boatrunners was updated and this world now needs the new version. Reload to keep playing.", [
        { label: "Reload", primary: true, run: () => location.reload() },
        back,
      ]);
    else if (reason === "revoked") this.blockWith("Removed from world", "The owner removed you from this world.", [back]);
    else if (reason === "deleted") this.blockWith("World deleted", "The owner deleted this world.", [back]);
    else if (reason === "left") this.blockWith("You left this world", "You can rejoin any time with its invite code.", [back]);
    else if (/another session/.test(reason))
      this.blockWith("Playing somewhere else", "You joined this world from another tab or device.", [retry("Play here instead"), back]);
    else this.blockWith("Disconnected", "Lost connection to the world server.", [retry("Reconnect"), back]);
  }

  private resume() {
    this.pause?.hide();
    this.input.suspended = false;
    this.input.lock();
  }

  leave() {
    this.notice?.dispose();
    this.notice = null;
    this.deathScreen?.dispose();
    this.deathScreen = null;
    this.deathHud = null;
    this.hotbar = null;
    this.inv = null;
    this.zoomed = false;
    this.craft?.dispose();
    this.craft = null;
    this.mapView?.dispose(); // (saves your maps)
    this.mapView = null;
    this.rain?.dispose();
    this.rain = null;
    this.lanterns?.dispose();
    this.lanterns = null;
    this.bag = null;
    this.quests?.dispose();
    this.quests = null;
    this.journalPanel?.dispose();
    this.journalPanel = null;
    this.journal = null;
    this.board?.dispose();
    this.board = null;
    this.market?.dispose();
    this.market = null;
    this.shipwright?.dispose();
    this.shipwright = null;
    this.buildPanel?.dispose();
    this.buildPanel = null;
    this.cancelPlacing();
    for (const id of [...(this.structures?.built.keys() ?? [])]) this.removeStructure(id);
    this.builtSettlements.clear();
    this.horses?.reset();
    this.castles?.reset();
    this.houseLoot?.reset();
    this.beach?.reset();
    this.arenas?.reset();
    this.fort?.dispose();
    this.fort = null;
    for (let i = this.dressing.stations.length - 1; i >= 0; i--) if (/^(town|ferry|yard)_/.test(this.dressing.stations[i].sid ?? "")) this.dressing.stations.splice(i, 1);
    if (this.fishing) this.endFishing(null);
    this.updateLantern(null);
    this.gathering = null;
    this.session?.net.close();
    this.session = null;
    this.mode = "preview";
    this.hud?.dispose();
    this.pause?.dispose();
    this.hud = null;
    this.pause = null;
    this.view?.dispose();
    this.remotes?.clear();
    for (const b of this.boats.values()) b.dispose();
    this.boats.clear();
    this.boatInfo.clear();
    this.myBoat = null;
    this.myRide = null;
    this.pendingRide = null;
    if (this.player) this.physics.world.removeRigidBody(this.player.body);
    this.player = null;
    this.input.unlock();
  }

  // ------------------------------------------------------------------ frame

  private frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    const input = this.input;
    input.pollGamepad();
    const now = this.session?.net.now() ?? Date.now();
    const t = waveTime(now);
    this.fpsAcc += dt;
    this.fpsN++;
    if (this.fpsAcc > 0.5) {
      this.fps = Math.round(this.fpsN / this.fpsAcc);
      this.fpsAcc = 0;
      this.fpsN = 0;
    }

    let tod: number;
    const focus = new THREE.Vector3();
    if (this.mode === "play" && this.player && this.session) {
      tod = this.todOverride ?? (((now - this.session.welcome.world.createdAt) / DAY_LENGTH_MS + 0.3) % 1 + 1) % 1;
      this.handleUiKeys();
      const p = this.player;
      const camYaw = this.cam!.yaw;
      const alpha = this.physics.step(dt, (fdt) => {
        p.step(fdt, input, camYaw, t);
        for (const b of this.boats.values()) b.step(fdt, t, b === this.myBoat && !this.deck ? input : null);
      });
      p.interpolate(alpha);
      for (const b of this.boats.values()) b.update(alpha, now);

      if (this.deck && this.deck.boat !== this.myBoat && this.deck.boat !== this.myRide) this.deck = null;
      if (this.deck) this.walkDeck(dt, input);
      else if (this.myBoat) {
        this.myBoat.seatWorld(p.pos);
        p.renderPos.copy(p.pos);
        p.yaw = this.myBoat.yaw;
        p.anim = Math.abs(this.myBoat.throttle) + Math.abs(this.myBoat.turn) > 0.1 ? "paddle" : "sit";
        p.body.setNextKinematicTranslation({ x: p.pos.x, y: p.pos.y + 0.85, z: p.pos.z });
      } else if (this.myRide) {
        this.myRide.passengerSeatWorld(this.myId, p.pos);
        p.renderPos.copy(p.pos);
        p.yaw = this.myRide.yaw;
        // crewing: your oars go to her helmsman, who rows her
        this.crewOars = input.suspended ? { port: 0, stbd: 0 } : readOars(input);
        this.sendCrewOars(this.myRide);
        p.anim = this.crewOars.port || this.crewOars.stbd ? "paddle" : "sit";
        p.body.setNextKinematicTranslation({ x: p.pos.x, y: p.pos.y + 0.85, z: p.pos.z });
      }
      this.horses?.update(dt, input); // on horseback: rides, and carries the rider in the saddle
      if (this.pendingRide && Date.now() - this.pendingRide.at > 4000) {
        this.pendingRide = null;
        this.hud?.toast("Couldn't get in — this world's server may not support riding along yet.");
      }
      if (!this.viewExact) {
        // our chosen look finished downloading: swap the stand-in for it
        const c = this.charFor(this.myId, this.myLook);
        if (c.exact) {
          this.view!.dispose();
          this.view = new CharacterView(c.asset, loadStyle());
          this.ctx.scene.add(this.view.root);
          this.viewExact = true;
          this.refreshArms(c.asset);
        }
      }
      this.view!.root.position.copy(p.renderPos);
      this.view!.root.rotation.y = p.yaw;
      // swim clips expect the character origin at the water surface
      if (p.mode === "swim") this.view!.root.position.y = waveHeight(p.renderPos.x, p.renderPos.z, t) - 0.05;
      if (this.emoting && (performance.now() > this.emoting.until || p.speed > 0.6 || !p.grounded || p.mode !== "walk")) this.emoting = null;
      if (this.emoting) p.anim = this.emoting.anim; // also what other players receive
      if (this.swinging > 0 && !this.myBoat && !this.myRide) p.anim = "attack";
      const shownAnim = this.gathering?.anim ?? (this.fishing && !this.myBoat && !this.myRide ? "fish" : p.anim);
      this.view!.setAnim(shownAnim, p.mode === "walk" && shownAnim === p.anim ? p.speed : undefined);
      const paddling = this.myBoat && PADDLED.has(this.myBoat.spec.kind) ? this.myBoat : null;
      const crewing = !paddling && this.myRide?.paddled && !this.deck ? this.crewOars : null;
      this.view!.setPaddle(
        paddling
          ? { throttle: paddling.throttle, turn: paddling.turn }
          : crewing
            ? { throttle: (crewing.port + crewing.stbd) / 2, turn: (crewing.stbd - crewing.port) * 0.8 }
            : null,
        dt,
      );
      this.updateOarGauge();
      this.view!.update(dt);
      const seated = !!(this.myBoat || this.myRide || this.horses?.riding) && !this.deck;
      // One rule for what's in your hand: LEFT CLICK USES IT (swing the sword, axe or pickaxe; cast the rod; raise
      // or lower the map, compass or binoculars; set a carried boat in the water), and holding the button keeps
      // swinging. Right click is the held thing's second use (the map's other chart). E is only ever for the world
      // around you (pick up, talk, board, man a gun), so it works whatever you're holding. Empty hands: left
      // click shoves a friend or slips someone's mooring line. Swimming, your hands are busy: nothing is held.
      const held = p.mode === "swim" ? null : (this.inv?.held ?? null);
      const vm = this.vm!;
      void vm.setHeld(held);
      this.view!.setHeld(held); // (seen when the camera swings out for an emote)
      void vm.setCompassOwned((this.inv?.count("compass") ?? 0) > 0);
      if (vm.raised && !RAISABLE.has(held as ItemId)) vm.raised = false;
      const use = this.usePressed();
      if (RAISABLE.has(held as ItemId) && use) this.toggleRaise();
      if ((held === "basket_boat" || held === "sailboat") && !seated && use) this.launchBasket(t, held === "sailboat" ? "sailboat" : "thung_chai");
      if (!held && use && !seated && !this.naval?.manning) this.antics?.handUse();
      if (held === "map" && vm.raised) {
        if (input.pressed("Mouse2")) {
          this.mapView?.switchChart();
          this.mapTimer = 0;
        }
        if ((this.mapTimer -= dt) <= 0) {
          this.mapTimer = 0.1;
          this.mapView?.drawHeld(p.pos);
          vm.mapTexture = this.mapView?.texture ?? null;
        }
      }
      if ((this.exploreTimer -= dt) <= 0) {
        this.exploreTimer = 1;
        this.mapView?.explore(p.pos);
      }
      this.updateFishing(dt, held, t);
      // a sword, spear or sickle swung at fiber, berries or pebbles just takes them (the sickle reaps rice)
      if (held && TOOL_PICKERS.has(held) && use && this.swinging <= 0) {
        const res = this.nearestGatherable();
        if (res && this.toolPick(res)) this.swingCd = 0.5;
      }
      this.updateCombat(dt, held);
      this.updateDrowning(dt);
      this.updateBuilding(held, t);
      const raid = this.updateRaid(p.pos, t);
      this.wildlife?.update(dt, this.wildPlayers(p, input.suspended), p.pos, this.sky.night, t, raid);
      this.wildTimer -= dt;
      if (this.wildlife?.host && this.wildTimer <= 0 && !this.session.net.offline && (this.remotes?.count ?? 0) > 0) {
        this.wildTimer = 0.25; // share the herd ~4×/s while anyone else is here
        this.session.net.send({ t: "wild", a: [...this.wildlife.snapshot(this.wildPlayers(p, input.suspended)), ...(this.naval?.rows() ?? [])] });
      }
      this.naval?.update(dt, t, input);
      this.perils?.update(dt, t);
      this.antics?.update(dt, input);
      this.finds?.update(dt);
      this.drops?.update(dt);
      this.games?.update(dt);
      this.strangers?.update(dt);
      const pull = this.perils?.swimPull;
      if (pull && p.mode === "swim") p.teleport(p.pos.x + pull.x * dt, p.pos.y, p.pos.z + pull.z * dt);
      if (this.perils) this.perils.swimPull = null;
      this.updateLantern(held);
      if (this.gathering && performance.now() > this.gathering.until) this.finishGather();
      this.updateRegrow(dt);
      this.fx?.update(dt);
      this.cfx?.update(dt, this.ctx.camera);
      // axe / pickaxe: hold left click to keep swinging at the tree or rock in front of you
      if ((held === "axe" || held === "pickaxe") && this.useHeld() && this.swinging <= 0 && performance.now() >= this.hitCd) {
        const res = this.nearestGatherable();
        if (res && GATHER[res.kind].needs === held && Date.now() >= (this.regrow.get(res.id) ?? 0)) this.gatherHit(res);
        else if (!(res && this.toolPick(res))) this.startSwing();
      }
      this.updateSounds(dt, p);
      this.npcs?.update(dt, p.pos, this.sky.night);
      this.town?.update(dt, p.pos, this.hud?.el ?? null, this.uiOpen());
      this.interiors?.update(dt, p.pos);
      this.doors?.update(dt);
      this.quests?.update(p.pos);
      if (this.gathering) p.anim = this.gathering.anim;
      else if (this.fishing && !this.myBoat && !this.myRide) p.anim = "fish";
      this.zoomed = held === "binoculars" && vm.raised && !input.suspended;
      this.hud!.setHeld(false, this.zoomed);
      const baseFov = settings.value.fov;
      const fovTarget = this.zoomed ? 14 : baseFov;
      this.fovNow += (fovTarget - this.fovNow) * (1 - Math.exp(-dt * 12));
      if (Math.abs(this.ctx.camera.fov - this.fovNow) > 0.01) {
        this.ctx.camera.fov = this.fovNow;
        this.ctx.camera.updateProjectionMatrix();
      }
      this.cam!.sensitivity = 0.0024 * settings.value.sensitivity * (this.fovNow / baseFov); // steadier when zoomed in
      // first person on foot; third person in a boat (you see yourself paddle), except while looking at a raised map,
      // compass or binoculars; emotes swing the camera out so you can see yourself
      this.cam!.mode = this.zoomed ? "first" : (this.emoting && this.emoting.anim !== "talk") || p.anim === "tumble" || p.mode === "swim" || (seated && !vm.raised) ? "third" : "first";
      const fp = this.cam!.mode === "first";
      // first person: our own body would fill the view, and we face wherever we look
      this.view!.root.visible = !fp;
      if (fp && !seated && p.mode !== "boat") p.yaw = this.cam!.yaw;
      this.cam!.update(dt, input, p.renderPos, seated ? 1.2 : 1.55, seated ? 1.08 : p.mode === "swim" ? 1.5 : 1.62 - p.crouch * 0.7, seated || p.slideT > 0 ? 0 : p.speed);
      if (!this.cam!.waterAt) this.cam!.waterAt = (x, z) => waveHeight(x, z, waveTime(this.session ? this.session.net.now() : Date.now()));
      // Space steps out of a boat (E too); off a deck, it's over the side
      if (this.naval?.manning && !input.suspended && (input.pressed("Space") || input.padPressed.a)) this.naval.unman();
      else if (this.deck && !input.suspended && (input.pressed("Space") || input.padPressed.a)) this.overTheSide();
      else if (seated && !input.suspended && (input.pressed("Space") || input.padPressed.a)) {
        if (this.myBoat) this.exitBoat();
        else this.leaveRide();
      }
      focus.copy(p.renderPos);

      // interaction prompt
      if (input.pressed("KeyE") || input.padPressed.x) this.interact();
      this.updatePrompt();
      this.hud!.setHeading(THREE.MathUtils.radToDeg(-this.cam!.yaw));
      if (p.pos.y < -70) this.respawn((at) => `Lost at sea… washed up at ${at}.`);
      this.remotes!.update(dt, now, this.sky.night);
      this.netSend(dt);
      this.updatePlace(dt, p.pos);
      this.ensureTown(p.pos);
      this.hud!.setDebug(this.debugText(p.pos));
    } else {
      tod = 0.36 + ((Date.now() / 1000) % 600) / 6000;
      this.physics.step(dt, () => {});
      this.previewAngle += dt * 0.04;
      this.audio.update(dt, { sea: 0.75, wind: 0.35, forest: 0, night: this.sky.night }); // title screen: the sea
      this.npcs?.update(dt, this.lySon.spawn, this.sky.night, false); // villagers go about their day, no nameplates
      this.town?.update(dt, null, null, false);
      const sp = this.lySon.spawn;
      const c = this.ctx.camera;
      c.position.set(Math.sin(this.previewAngle) * 330, 70, 40 + Math.cos(this.previewAngle) * 330);
      c.lookAt(0, 6, 10);
      focus.set(sp.x, 0, sp.z);
    }

    const camPos = this.ctx.camera.position;
    this.world.update(camPos, focus);
    this.dressing.update(focus);
    this.updateWeather(dt, t, camPos);
    this.fleet?.update(this.session ? this.session.net.now() : Date.now(), t, camPos);
    this.fort?.update(t, (x, z) => waveHeight(x, z, t));
    // far-off landmarks: the fog hides them anyway, so don't draw them
    this.castles?.update(dt, camPos);
    if (this.mode === "play") {
      this.houseLoot?.update(camPos);
      this.beach?.update(dt, camPos);
    }
    if (this.session && this.player) this.arenas?.update(dt, camPos);
    if (this.fort) this.fort.group.visible = Math.hypot(PIRATE_ISLE.x - camPos.x, PIRATE_ISLE.z - camPos.z) < 1300;
    this.autoQuality(dt);
    this.sky.update(tod, focus, camPos, this.ctx.renderer);
    this.dressing.setNight(this.sky.night);
    this.structures?.setNight(this.sky.night);
    this.lanterns?.setNight(this.sky.night);
    impostorLight.value = 0.35 + 0.65 * (1 - this.sky.night); // billboards dim with the day
    this.water.setHulls(this.hullsNear(camPos));
    this.water.update(camPos, t, this.sky.night);
    this.ctx.renderer.render(this.ctx.scene, this.ctx.camera);
    // your hands and what's in them, over the world
    if (this.vm && this.mode === "play" && this.player) {
      const fp = this.cam?.mode === "first";
      const seated = !!(this.myBoat || this.myRide || this.horses?.riding) && !this.deck;
      this.vm.visible = fp && !this.zoomed && !this.input.suspended && (!seated || this.vm.raised);
      const swing = this.swinging > 0 ? 1 - this.swinging / this.swingDur : this.gathering ? 1 - Math.max(0, this.gathering.until - performance.now()) / (this.gathering.anim === "chop" ? 900 : 600) : 0;
      const hand = !!this.gathering && this.gathering.anim !== "chop";
      this.vm.update(dt, this.ctx.camera.aspect, this.player.speed, swing, this.cam!.yaw, 1 - this.sky.night * 0.7, t, hand);
      this.vm.render(this.ctx.renderer);
    }
    this.labels.render(this.ctx.scene, this.ctx.camera);
    input.endFrame();
  }

  /** Open boats near the camera, closest first, for the water's "no sea inside a hull" mask. */
  private hullsNear(cam: THREE.Vector3) {
    const out: { pos: THREE.Vector3; quat: THREE.Quaternion; cz?: number; rx: number; rz: number; top: number; pow?: number; profile?: readonly (readonly [number, number])[]; d: number }[] = [];
    for (const b of this.boats.values()) {
      const m = b.spec.waterMask;
      if (!m || b.capsized) continue;
      const p = b.group.position;
      const d = Math.hypot(p.x - cam.x, p.z - cam.z);
      // (her whole pose, so the mask pitches and rolls with her; `top` is in her own frame)
      if (d < 120) out.push({ pos: p, quat: b.group.quaternion, cz: m.cz, rx: m.rx, rz: m.rz, top: m.y + 0.45, pow: m.pow, profile: m.profile, d });
    }
    return out.sort((a, b) => a.d - b.d);
  }

  /** First-person arms: cut from your own character model (sleeves + skin tone). */
  private refreshArms(asset: CharacterAsset | null) {
    const style = loadStyle();
    this.vm?.setArms(bakeArm(asset, style, "r"), bakeArm(asset, style, "l"));
  }

  /** Is any menu, panel, chat or the bag open (i.e. the mouse belongs to the UI)? */
  private uiOpen(): boolean {
    return !!(
      this.hud?.chatOpen ||
      this.notice?.visible ||
      this.deathScreen?.active ||
      this.settingsPanel?.visible ||
      this.pause?.visible ||
      this.bag?.visible ||
      [this.craft, this.board, this.market, this.shipwright, this.buildPanel, this.journalPanel, this.mapView?.greatPanel].some((p) => p?.visible)
    );
  }

  private handleUiKeys() {
    const input = this.input;
    const hud = this.hud!;
    // Esc closes whatever is open first; only with nothing open does it bring up the pause menu
    const esc = input.pressedRaw("Escape") || this.escRequested;
    const busy = () => {
      input.suspended = true;
      this.escRequested = false;
      hud.setClickToPlay(false);
    };
    if (hud.chatOpen || this.notice?.visible || this.deathScreen?.active) return busy();
    if (this.settingsPanel.visible) {
      busy();
      if (esc) this.settingsPanel.close();
      return;
    }
    for (const panel of [this.craft, this.board, this.market, this.shipwright, this.givePanel, this.buildPanel, this.journalPanel, this.mapView?.greatPanel])
      if (panel?.visible) {
        busy();
        // Esc, or the key that opened it (E at a stall, J for the journal), closes it
        if (esc || input.pressedRaw("KeyE") || (panel === this.journalPanel && input.pressedRaw("KeyJ"))) panel.close();
        return;
      }
    if (this.pause!.visible) {
      busy();
      if (esc) this.resume();
      return;
    }
    input.suspended = false;
    if (input.pressed("KeyT")) {
      input.unlock();
      hud.openChat();
      return;
    }
    if (input.pressed("KeyH")) this.quests?.toggleTracker();
    if (input.pressed("F3")) hud.debugOn = !hud.debugOn;

    if (input.pressed("KeyZ")) this.emote("wave");
    if (input.pressed("KeyX")) this.emote("dance");
    // (C is the slide, in PlayerController; talking plays by itself when you say something in chat)
    if (input.pressed("KeyQ")) this.dropHeld();
    if (input.pressed("KeyF")) this.eat();
    if (input.pressed("KeyG")) this.openGive();
    if (input.pressed("KeyJ") && this.journalPanel) {
      input.unlock();
      input.suspended = true;
      this.journalPanel.open(() => this.resume());
      this.quests?.flag("journal");
    }
    if (input.pressed("Tab")) {
      this.bag?.toggle();
      this.quests?.flag("bag");
    }
    // hotbar: number keys (the selected slot's key again empties your hands), or the mouse wheel in first person
    // (in third person the wheel zooms the camera)
    for (let i = 0; i < 6; i++)
      if (input.pressed(`Digit${i + 1}`)) {
        this.inv?.select(this.inv.selected === i ? -1 : i);
        this.hotbar?.flashName();
      }
    if (input.wheel && this.cam?.mode === "first" && !this.zoomed) {
      this.inv?.select((this.inv?.selected ?? 0) + Math.sign(input.wheel));
      this.hotbar?.flashName();
      input.wheel = 0;
    }
    if (this.bag?.visible) {
      // the bag holds the mouse (you can still walk): Esc just closes it
      this.escRequested = false;
      hud.setClickToPlay(false);
      if (esc) this.bag.toggle(false);
      return;
    }
    // Browsers swallow the Esc that releases pointer lock, so Input reports it (switching tabs doesn't count)
    if (esc) {
      this.escRequested = false;
      input.unlock();
      hud.setClickToPlay(false);
      this.pause!.show();
      return;
    }
    // the mouse is free (back from another tab, or a menu closed with Esc): one click on the world picks it up again
    hud.setClickToPlay(!input.locked && document.hasFocus());
  }
  private escRequested = false;
  settingsPanel!: SettingsPanel;

  /** If frames are consistently slow, step the graphics quality down (once per level, with a note). */
  private aqTime = 0;
  private aqFrames = 0;
  private aqWarm = 0;
  private autoQuality(dt: number) {
    if (this.mode !== "play" || !settings.value.autoQuality || this.input.suspended) return;
    if ((this.aqWarm += dt) < 8) return; // let the world finish loading first
    this.aqTime += dt;
    this.aqFrames++;
    if (this.aqTime < 6) return;
    const avg = this.aqTime / this.aqFrames;
    this.aqTime = 0;
    this.aqFrames = 0;
    const q = settings.value.quality;
    if (avg > 0.026 && q !== "low") {
      const next = q === "high" ? "medium" : "low";
      settings.set({ quality: next });
      this.aqWarm = 4; // give it a moment to settle at the new level
      this.hud?.toast(`⚙ Graphics set to ${next} to keep the game smooth (change it in Settings).`);
    }
  }

  private applySettings(s: Settings) {
    const r = this.ctx.renderer;
    const dpr = window.devicePixelRatio || 1;
    const ratio = s.quality === "low" ? 1 : s.quality === "medium" ? Math.min(dpr, 1.25) : Math.min(dpr, 1.5); // (2× on retina was fill-bound)
    if (r.getPixelRatio() !== ratio) {
      r.setPixelRatio(ratio);
      r.setSize(window.innerWidth, window.innerHeight);
    }
    const sun = this.sky.sun;
    sun.castShadow = s.quality !== "low";
    const size = s.quality === "high" ? 2048 : 1024;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
    // grass carpet density, and how far small/mid detail (flowers, ferns, mushrooms, pebbles) is drawn
    if (s.quality === "low") this.dressing.setGrassDensity(0.35, 0.55);
    else if (s.quality === "medium") this.dressing.setGrassDensity(0.65, 0.8);
    else this.dressing.setGrassDensity(1, 1);
    if (this.ctx.camera.fov !== s.fov) {
      this.ctx.camera.fov = s.fov;
      this.ctx.camera.updateProjectionMatrix();
    }
    if (this.cam) {
      this.cam.sensitivity = 0.0024 * s.sensitivity;
      this.cam.invertY = s.invertY;
      this.cam.mode = s.camera;
      this.ctx.camera.near = s.camera === "first" ? 0.06 : 0.25;
      this.ctx.camera.updateProjectionMatrix();
      this.hud?.setCrosshair(s.camera === "first");
    }
  }

  /** Closest boat in reach: free ones can be rowed; ones someone else rows can be ridden if there's a seat. */
  private nearestBoat(): { boat: Boat; ride: boolean } | null {
    const p = this.player!.pos;
    let best: Boat | null = null, bd = 3.4;
    for (const b of this.boats.values()) {
      if ((b.driver && b.driver !== this.myId && b.passengerRoom <= 0) || b.capsized || this.antics?.isDrifting(b.id)) continue;
      // distance from her side (big hulls: you can climb aboard anywhere along them)
      const l = b.group.worldToLocal(this.tmpV.copy(p));
      const [hx, hy, hz] = b.spec.box ?? [b.spec.radius, b.spec.halfHeight, b.spec.radius];
      const d = Math.hypot(Math.max(0, Math.abs(l.x) - hx), Math.max(0, Math.abs(l.z) - hz)) + Math.min(hx, 1.4);
      if (d < bd && l.y > -2.5 && l.y < hy * 2 + 2.5) {
        bd = d;
        best = b;
      }
    }
    return best ? { boat: best, ride: !!best.driver && best.driver !== this.myId } : null;
  }

  private nearestStation() {
    const p = this.player!.pos;
    let best: (typeof this.dressing.stations)[number] | null = null, bd = 2.8;
    for (const s of this.dressing.stations) {
      const d = Math.hypot(s.x - p.x, s.z - p.z);
      if (d < bd && Math.abs(s.y - p.y) < 2) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  private nearestGatherable() {
    const p = this.player!;
    const dir = new THREE.Vector3(-Math.sin(this.cam!.yaw), 0, -Math.cos(this.cam!.yaw));
    // (what's already been taken is gone: look past it to the next one, so you never stand at "picked clean" with more lying there)
    const now = Date.now();
    return this.dressing.nature.nearestResource(p.pos, 2.2, dir, (r) => now < (this.regrow.get(r.id) ?? 0));
  }

  /** Pay the boatman and cross the strait (a fade to black and back). */
  private takeFerry(st: StationSpot) {
    const d = st.dest!;
    if (this.myBoat || this.myRide) return this.hud?.toast("Step off your boat first.");
    if (this.ferrying) return;
    if (!this.inv!.remove("coin", FERRY_FARE)) return this.hud?.toast(`The boatman wants 🪙 ${FERRY_FARE} for the crossing.`);
    this.ferrying = true;
    const fade = document.createElement("div");
    fade.className = "fade";
    fade.innerHTML = `<div>The boatman rows you across to ${d.name}…</div>`;
    document.getElementById("ui")!.appendChild(fade);
    this.audio.splash();
    requestAnimationFrame(() => fade.classList.add("on"));
    window.setTimeout(() => {
      this.player?.teleport(d.x, d.y + 0.3, d.z);
      if (this.cam) this.cam.yaw = d.yaw;
      this.world.prime(new THREE.Vector3(d.x, 0, d.z));
    }, 900);
    window.setTimeout(() => {
      fade.classList.remove("on");
      this.ferrying = false;
      window.setTimeout(() => fade.remove(), 900);
    }, 2400);
  }

  private openStation(kind: (typeof this.dressing.stations)[number]["kind"]) {
    if (kind === "ferry") {
      const st = this.nearestStation();
      if (st?.kind === "ferry") this.takeFerry(st);
      return;
    }
    if (kind === "cartography") return this.chartTravels(); // (no panel: you sit and chart)
    this.input.unlock();
    this.input.suspended = true;
    if (kind === "quests") {
      this.quests?.flag("board");
      this.board?.open(() => this.resume());
    } else if (kind === "market") {
      const st = this.nearestStation();
      this.market!.market = st?.market ?? "anvinh";
      this.market!.trade = st?.trade ?? null;
      this.market?.open(() => this.resume());
    } else if (kind === "shipwright") {
      this.shipwright!.yard = YARDS[this.nearestStation()?.yard ?? 0];
      this.shipwright?.open(() => this.resume());
    }
    else if (kind === "bigmap") this.useGreatMap();
    else this.craft?.open(kind, () => this.resume());
  }

  // ------------------------------------------------------------------ charting: your map and the villages' great map

  private costText(c: Partial<Record<ItemId, number>>) {
    return (Object.entries(c) as [ItemId, number][]).map(([id, n]) => `${ITEMS[id].icon} ${n}`).join(" ");
  }
  /** Take the cost if you have it all (true), else nothing. */
  private pay(c: Partial<Record<ItemId, number>>) {
    const all = Object.entries(c) as [ItemId, number][];
    if (!this.inv || all.some(([id, n]) => this.inv!.count(id) < n)) return false;
    for (const [id, n] of all) this.inv.remove(id, n);
    return true;
  }
  private chartPrompt() {
    if (!this.inv?.count("map")) return "Cartography table · you need a map to chart onto (make one at a crafting table)";
    if (!this.mapView?.unchartedCells) return "Cartography table · nothing new to chart";
    return `E — chart your travels onto your map (${this.costText(CHART_COST)})`;
  }
  private greatPrompt() {
    const n = this.mapView?.ungreatCells ?? 0;
    return n ? `E — put your map on the great map (${this.costText(GREAT_COST)})` : "E — study the great map";
  }

  /** At a cartography table: ink everything you've seen since last time onto the map you carry. */
  private chartTravels() {
    const mv = this.mapView;
    if (!mv || !this.inv) return;
    if (!this.inv.count("map")) return this.hud?.toast(`You need a map to chart onto. Make one at a crafting table (${this.costText(RECIPES.find((r) => r.id === "map")!.inputs)}).`);
    const n = mv.unchartedCells;
    if (!n) return this.hud?.toast("Nothing new to chart: everything you've seen is already on your map. Go and explore!");
    if (!this.pay(CHART_COST)) return this.hud?.toast(`Charting takes ${this.costText(CHART_COST)} (paper, and berries for ink).`);
    mv.chartTravels();
    this.audio.rustle();
    this.quests?.flag("charted");
    this.hud?.toast(`✎ You chart your travels: ${MapView.km2(n).toFixed(2)} km² of new ground on your map.`);
  }

  /** At a village's great map: add your map to it (it's the same great map in every village), then read it. */
  private useGreatMap() {
    const mv = this.mapView;
    if (!mv) return;
    const n = mv.ungreatCells;
    if (n) {
      if (this.pay(GREAT_COST)) {
        mv.updateGreat();
        this.audio.rustle();
        this.hud?.toast(`🗺 You copy your map onto the great map: ${MapView.km2(n).toFixed(2)} km² more of the world. Every village's great map shows it.`);
      } else this.hud?.toast(`Your map has ${MapView.km2(n).toFixed(2)} km² the great map lacks. Copying it on takes ${this.costText(GREAT_COST)}.`);
    }
    mv.greatPanel.open(() => this.resume());
  }

  private startGather(res: Resource) {
    const ready = this.regrow.get(res.id) ?? 0;
    if (Date.now() < ready) {
      this.hud?.toast("Nothing left here yet. It grows back in a while.");
      return;
    }
    const g = GATHER[res.kind];
    if (g.needs && this.inv?.held !== g.needs) {
      this.hud?.toast(`You need an ${ITEMS[g.needs].name.toLowerCase()} in your hand to ${g.verb}. Craft one (wood + stone) at a crafting table, or buy one at a market.`);
      return;
    }
    if (g.hits) return this.gatherHit(res);
    this.gathering = { res, until: performance.now() + (g.anim === "chop" ? 900 : 600), anim: g.anim };
    if (g.anim === "chop") {
      this.audio.chop();
      window.setTimeout(() => this.gathering && this.audio.chop(), 450);
    } else this.audio.rustle();
  }

  /** One swing of the axe / pickaxe at a tree or rock: chips fly; on the last hit it comes down. */
  private hitCount = new Map<number, { n: number; at: number }>();
  private hitCd = 0;
  private gatherHit(res: Resource) {
    if (performance.now() < this.hitCd) return;
    this.startSwing();
    this.hitCd = performance.now() + this.swingDur * 1000 + 60;
    // the blow lands partway through the swing: chips, sound and the count happen then
    window.setTimeout(() => this.landHit(res), this.swingDur * 560);
  }

  private landHit(res: Resource) {
    const g = GATHER[res.kind];
    this.audio.chop();
    const h = this.hitCount.get(res.id);
    const n = (h && performance.now() - h.at < 12000 ? h.n : 0) + 1;
    this.hitCount.set(res.id, { n, at: performance.now() });
    const at = new THREE.Vector3(res.x, res.y + 1, res.z);
    this.fx?.burst(at, g.fx ?? 0x8a5a2e, 8, 2.5);
    if (n < g.hits!) {
      this.hud?.setPrompt(`${res.kind === "rock" || res.kind === "ironrock" ? "Cracking" : "Chopping"}… ${n}/${g.hits}`);
      return;
    }
    this.hitCount.delete(res.id);
    // it comes down
    const model = this.dressing.nature.modelOf(res);
    if (model && (res.kind === "tree" || res.kind === "palm" || res.kind === "bamboo")) void this.fx?.fell(res.id, model.path, model.m, this.player!.pos, res.kind === "bamboo" ? 0.32 : 0.45, res.kind === "bamboo");
    else this.fx?.burst(at, g.fx ?? 0x8c8a84, 26, 4);
    this.audio.chop();
    this.harvest(res);
  }

  /** Give the haul, make the thing disappear until it regrows, and show what you got front and centre. */
  private harvest(res: Resource) {
    const g = GATHER[res.kind];
    this.regrow.set(res.id, Date.now() + (g.regrow ?? 75) * 1000);
    this.depleted.set(res.id, res);
    this.dressing.nature.setDepleted(res, true);
    if (!g.hits) this.fx?.burst(new THREE.Vector3(res.x, res.y + 0.4, res.z), g.fx ?? 0x5f9a3c, 10, 2);
    const got: [ItemId, number][] = [];
    for (const [id, n] of g.give()) {
      const added = this.inv!.add(id, n);
      if (added > 0) got.push([id, added]);
      else this.hud?.toast(`Your ${ITEMS[id].name.toLowerCase()} pouch is full.`);
    }
    if (got.length) this.hud?.pickup(got.map(([id, n]) => `<span class="pick">${iconHtml(id, "pick-ico")}<b>+${n}</b> ${ITEMS[id].name}</span>`).join(""));
    else if (res.kind === "oyster") this.hud?.toast("Only empty shells this time…");
  }

  /** Things grow back when their time comes. */
  private depleted = new Map<number, Resource>();
  private regrowTimer = 0;
  private updateRegrow(dt: number) {
    if ((this.regrowTimer -= dt) > 0) return;
    this.regrowTimer = 2;
    const now = Date.now();
    for (const [id, r] of this.depleted)
      if (now >= (this.regrow.get(id) ?? 0)) {
        this.depleted.delete(id);
        this.dressing.nature.setDepleted(r, false);
        this.fx?.regrow(id);
      }
  }

  private finishGather() {
    const g = this.gathering!;
    this.gathering = null;
    const p = this.player!.pos;
    if (Math.hypot(g.res.x - p.x, g.res.z - p.z) > 3.6) return; // walked away
    this.harvest(g.res);
  }

  /** Fishing rod: left click casts toward where you're looking if there's deep enough water; click on the bite. */
  private updateFishing(dt: number, held: ItemId | null, t: number) {
    const input = this.input;
    const p = this.player!;
    const click = this.usePressed();
    const rod = held === "fishing_rod" || held === "bamboo_rod";
    const better = held === "bamboo_rod" ? 1 : 0;
    if (!rod || (this.myBoat && this.myBoat.speed > 2.2)) {
      if (this.fishing) this.endFishing(null);
      return;
    }
    const now = performance.now();
    if (!this.fishing) {
      if (!click) return;
      const dir = new THREE.Vector3(-Math.sin(this.cam!.yaw), 0, -Math.cos(this.cam!.yaw));
      const at = p.pos.clone().addScaledVector(dir, this.myBoat || this.myRide ? 6 : 7);
      const depth = waveHeight(at.x, at.z, t) - this.world.heightAt(at.x, at.z);
      if (depth < 0.8) {
        this.hud?.toast("Cast toward deeper water: from the dock, the rocks, or your boat.");
        return;
      }
      // fish bite better in the rain
      this.fishing = { state: "waiting", until: now + (2500 + Math.random() * 5000) * (better ? 0.55 : 1) * (this.wx.rain > 0.5 ? 0.7 : 1), at, offshore: Math.max(0, -this.world.coastAt(at.x, at.z)) };
      this.audio.splash();
      if (!this.bobber) {
        this.bobber = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 8), new THREE.MeshStandardMaterial({ color: 0xe8412e, roughness: 0.4 }));
        const band = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.092, 0.05, 12), new THREE.MeshStandardMaterial({ color: 0xffffff }));
        this.bobber.add(band);
      }
      this.ctx.scene.add(this.bobber);
      return;
    }
    const f = this.fishing;
    const bob = f.state === "bite" ? -0.12 + Math.sin(now * 0.04) * 0.05 : Math.sin(now * 0.004) * 0.03;
    this.bobber!.position.set(f.at.x, waveHeight(f.at.x, f.at.z, t) + 0.02 + bob, f.at.z);
    if (f.state === "waiting") {
      if (click) return this.endFishing("You reel in an empty hook.");
      if (now > f.until) {
        f.state = "bite";
        f.until = now + 1150;
        this.audio.bite();
        this.hud?.setPrompt("Something's biting! Click!");
      }
    } else {
      if (click) {
        // farther from shore = bigger catches
        const r = Math.random(), far = Math.min(1, f.offshore / 90 + 0.25 * better);
        // inland water (rivers, lakes, lagoons behind the coast) has its own fish
        const fresh = MainlandNature.inMainland(f.at.x, f.at.z) && f.at.x < coastX(f.at.z) - 25;
        const id: ItemId = fresh ? (r < 0.55 + 0.1 * better ? "snakehead" : "catfish") : r < 0.05 + 0.12 * far ? "tuna" : r < 0.25 + 0.2 * far ? "squid" : "fish";
        const added = this.inv!.add(id, 1);
        if (added) this.games?.caught(id);
        this.audio.splash(true);
        return this.endFishing(added ? `${ITEMS[id].icon} Caught a ${ITEMS[id].name.toLowerCase()}!` : "Your fish basket is full.");
      }
      if (now > f.until) return this.endFishing("It got away…");
    }
    void dt;
  }

  private endFishing(msg: string | null) {
    this.fishing = null;
    this.bobber?.removeFromParent();
    this.hud?.setPrompt(null);
    if (msg) this.hud?.toast(msg);
  }

  /** Something hit you (`what`: e.g. "pirate"): lose health, get shoved back, and fall if it's too much. */
  private hurt(dmg: number, from: THREE.Vector3, what?: string) {
    const p = this.player;
    if (!p || !this.session || this.deathScreen?.active) return;
    if (p.dodging) return this.dodged(dmg); // (slid clear of it)
    this.hp -= dmg;
    this.lastHurt = performance.now();
    this.hud?.hurtFlash();
    this.audio.ouch();
    this.cam?.kick(Math.min(0.7, 0.2 + dmg / 45));
    if (dmg >= 4) {
      const away = new THREE.Vector3(p.pos.x - from.x, 0, p.pos.z - from.z);
      if (away.lengthSq() < 1e-4) away.set(0, 0, 1);
      this.cfx?.blood.spill(p.pos.clone().setY(p.pos.y + 1.1), away.normalize(), p.mode === "swim" ? null : p.pos.y, 0.6);
    }
    const push = new THREE.Vector3(p.pos.x - from.x, 0, p.pos.z - from.z).setLength(1.1);
    // (never shoved through a wall: the arena's barrier, a castle's)
    if (p.mode === "walk" && this.naval?.deckAt(p.pos.x, p.pos.z) == null && !this.solidAt(p.pos.x + push.x, p.pos.y, p.pos.z + push.z)) p.teleport(p.pos.x + push.x, Math.max(p.pos.y, this.world.heightAt(p.pos.x + push.x, p.pos.z + push.z)) + 0.05, p.pos.z + push.z);
    if (this.hp <= 0) {
      // in an arena's ring you yield instead
      if (this.arenas?.spare()) {
        this.hp = 1;
        this.hud?.setHealth(this.hp, 100);
        return;
      }
      return this.die(what);
    }
    this.hud?.setHealth(this.hp, 100);
  }

  /**
   * A blow (or a boss's shockwave) passed through you mid-slide: say so, and your next strike in the next moment
   * is a counter (see updateCombat). Little stings (a whirlpool's pull) don't count.
   */
  private dodged(dmg: number) {
    if (dmg < 4) return;
    const now = performance.now();
    this.counterUntil = now + 1600;
    if (now - this.lastDodgePop < 300) return;
    this.lastDodgePop = now;
    this.hud?.combatPop("DODGED!");
    this.audio.dodge();
    const p = this.player!;
    this.cfx?.mist(p.pos.clone().add(new THREE.Vector3(0, 0.2, 0)), 0x8fdcff, 10, 0.6, 0.8);
  }

  /** Where you fell (you stay there while the death screen is up), and the death screen itself. */
  private corpse: THREE.Vector3 | null = null;
  private deathScreen: DeathScreen | null = null;
  private deathHud: Hud | null = null;
  /** Your health ran out: the death screen (what got you, what you lost), then you come to at home or the harbour. */
  private die(what?: string) {
    const p = this.player!;
    this.hp = 0;
    this.hud?.setHealth(0, 100);
    const lost = Math.min(10, this.inv?.count("coin") ?? 0);
    if (lost) this.inv?.remove("coin", lost);
    const swimming = p.mode === "swim";
    this.corpse = p.mode === "walk" || swimming ? p.pos.clone() : null;
    if (this.hud && this.deathHud !== this.hud) {
      this.deathScreen?.dispose();
      this.deathScreen = new DeathScreen(this.hud.el);
      this.deathHud = this.hud;
    }
    const home = this.structures?.built.get(prefGet(this.homeKey()) ?? "");
    this.audio.knockedOut();
    this.input.unlock(); // (free the mouse for the button)
    const wake = () => {
      this.corpse = null;
      this.hp = 100;
      this.breath = 1;
      p.sinking = 0;
      this.hud?.setHealth(this.hp, 100);
      this.respawn((at) => `You come to in ${at}…${lost ? ` (dropped 🪙 ${lost})` : ""}`);
      this.input.lock();
    };
    if (!this.deathScreen) return wake();
    this.deathScreen.show({ cause: causeOfDeath(what, swimming), lost: lost ? [`🪙 −${lost} coins`] : [], where: home ? "You'll come to at home." : `You'll come to in ${this.respawnTarget(p.pos).name}.` }, wake);
  }

  /** Combat sounds out in the world, by how close they are. */
  private combatSfx(what: CombatSound, pos: THREE.Vector3) {
    const p = this.player;
    if (!p) return;
    const d = Math.hypot(pos.x - p.pos.x, pos.z - p.pos.z);
    const big = what === "roar" || what === "slam" || what === "wave";
    const vol = 1 - d / (big ? 70 : 30);
    if (vol <= 0) return;
    if (what === "windup") this.audio.windup(vol);
    else if (what === "swing") this.audio.swoosh(vol);
    else if (what === "roar") this.audio.roar(vol);
    else if (what === "slam" || what === "wave") {
      this.audio.slam(vol, what === "wave");
      this.cam?.kick(Math.max(0, 0.55 - d / 40));
    } else if (what === "vanish" || what === "appear") this.audio.vanish(vol, what === "appear");
    else this.audio.hit(what === "kill");
  }

  /**
   * Swimming wears you out (about two minutes at a steady stroke; much less swimming flat out or in a storm, more
   * just treading water). Run out of strength and you start going under: you lose health until you drown, unless
   * you make it to land or a boat. On dry land (or aboard) your strength comes back in a few seconds.
   */
  private breath = 1;
  private breathWarned = 0;
  private nextGurgle = 0;
  private updateDrowning(dt: number) {
    const p = this.player;
    if (!p) return;
    const swimming = p.mode === "swim" && !this.myBoat && !this.myRide && !this.deathScreen?.active;
    if (swimming) {
      const pace = p.speed > 3 ? 2.4 : p.speed > 0.4 ? 1 : 0.55;
      this.breath = Math.max(0, this.breath - (dt / 120) * pace * (1 + 0.9 * this.wx.storm));
    } else {
      if (this.breath < 0.15 && this.breathWarned === 2) this.audio.gasp();
      this.breath = Math.min(1, this.breath + dt / 5);
      this.breathWarned = 0;
    }
    const under = swimming && this.breath <= 0;
    p.sinking += ((under ? 1 : 0) - p.sinking) * Math.min(1, dt * 1.5);
    if (swimming && this.breath < 0.3 && this.breathWarned === 0) {
      this.breathWarned = 1;
      this.hud?.toast("🫧 You're tiring! Get to land or a boat before your strength gives out.");
    }
    if (under) {
      if (this.breathWarned < 2) {
        this.breathWarned = 2;
        this.hud?.toast("🌊 You're going under!");
      }
      // drowning: health drains away (and doesn't come back while you're under)
      this.hp -= 9 * dt;
      this.lastHurt = performance.now();
      const now = performance.now();
      if (now > this.nextGurgle) {
        this.nextGurgle = now + 900 + Math.random() * 700;
        this.audio.gurgle();
      }
      if (this.hp <= 0) return this.die("drowning");
      this.hud?.setHealth(this.hp, 100);
    }
    this.hud?.setBreath(swimming || this.breath < 1 ? this.breath : null, p.sinking * 0.85);
  }

  /** Eat `id` (or, with none given, the best food you have). */
  private eat(id?: ItemId) {
    const inv = this.inv!;
    if (!id) {
      const best = (Object.keys(FOOD) as ItemId[]).filter((k) => inv.count(k) > 0).sort((a, b) => FOOD[b]!.heal - FOOD[a]!.heal);
      // at full health only cooked food is worth it (for the well-fed bonus)
      id = this.hp >= 100 ? best.find((k) => FOOD[k]!.fed) : best[0];
      if (!id) return this.hud?.toast(this.hp >= 100 ? "You're not hungry." : "You have nothing to eat. Fish, pick berries, or cook at a hearth.");
    }
    const f = FOOD[id];
    if (!f || !inv.remove(id, 1)) return;
    this.hp = Math.min(100, this.hp + f.heal);
    this.hud?.setHealth(this.hp, 100);
    if (f.fed) this.fedUntil = performance.now() + f.fed * 1000;
    this.audio.rustle();
    this.hud?.toast(`${ITEMS[id].icon} Ate ${ITEMS[id].name.toLowerCase()} · ❤ +${f.heal}${f.fed ? " · well fed for a while" : ""}`);
  }

  private loot(items: [ItemId, number][], what: string) {
    const got = items.map(([id, n]) => (this.inv?.add(id, n) ? `${ITEMS[id].icon} +${n}` : "")).filter(Boolean);
    this.hud?.toast(`You beat the ${what}! ${got.join(" ")}`);
  }

  /** Everyone the animals can see: you first, then other players (from their last state). */
  private wildPlayers(p: PlayerController, menu: boolean) {
    const me = { id: this.myId, pos: p.pos, swimming: p.mode === "swim", exposed: !this.myBoat && !this.myRide && !menu && !this.deathScreen?.active };
    return [me, ...(this.remotes?.wildPlayers() ?? [])];
  }

  /**
   * Spear / sword: left click strikes whatever's in front of you. Your reach is longer than a pirate's (sword 2.5 m,
   * spear 3 m, against their 1.75 m and a short lunge), so you can step in, strike and step back out of their swing.
   */
  private updateCombat(dt: number, held: ItemId | null) {
    this.swingCd -= dt;
    this.swinging = Math.max(0, this.swinging - dt);
    if (this.deathScreen?.active) {
      // down: you stay where you fell until you come to
      const c = this.corpse;
      if (c) this.player!.teleport(c.x, c.y, c.z);
      this.deathScreen.update();
      return;
    }
    // health comes back after a few quiet seconds (sooner and faster when well fed)
    const fed = performance.now() < this.fedUntil;
    this.hud?.setFed(fed);
    if (this.hp < 100 && performance.now() - this.lastHurt > (fed ? 2500 : 5000)) {
      this.hp = Math.min(100, this.hp + (fed ? 12 : 6) * dt);
      this.hud?.setHealth(this.hp, 100);
    }
    // the sword hits much harder; the spear reaches much further (but you have to aim it: a narrow thrust)
    const weapon = held === "spear" ? WEAPONS.spear : held === "sword" ? WEAPONS.sword : null;
    if (!weapon || this.swingCd > 0 || !this.useHeld()) return; // (hold left click to keep swinging)
    this.swingCd = weapon.cd;
    this.startSwing();
    this.audio.swoosh(0.7);
    const p = this.player!;
    const dir = new THREE.Vector3(-Math.sin(this.cam!.yaw), 0, -Math.cos(this.cam!.yaw));
    const kind = held as "sword" | "spear";
    // the blade connects at the middle of the swing
    window.setTimeout(() => {
      if (this.deathScreen?.active) return;
      // a blow struck right after a dodge is a counter
      const counter = performance.now() < this.counterUntil;
      const dmg = Math.round(weapon.dmg * (counter ? 1.75 : 1));
      const at = p.pos.clone().addScaledVector(dir, 1.6).add(new THREE.Vector3(0, 1.2, 0));
      // flesh: how it bleeds (colour), the ground under it (null: in the water), how big a pool it leaves
      const landed = (where: THREE.Vector3, flesh: { blood: number; ground: number | null; big: number; at: THREE.Vector3 } | null, kill = false) => {
        this.audio.blade(kind, counter);
        if (flesh) {
          this.cfx?.blood.spill(where, dir, flesh.ground, kill ? 2.4 : counter ? 1.8 : 1, flesh.blood);
          if (kill && flesh.ground !== null) window.setTimeout(() => this.cfx?.blood.pool(flesh.at, flesh.ground!, flesh.blood, flesh.big), 700);
        } else this.fx?.burst(where, 0x3a2a20, 4, 2);
        this.cfx?.sparks(where, counter ? 0x9ee8ff : 0xffc46a, counter || kill ? 22 : flesh ? 8 : 14, counter ? 9 : 7, dir);
        this.cam?.kick(kill ? 0.42 : counter ? 0.38 : 0.2);
        if (counter) {
          this.counterUntil = 0;
          this.hud?.combatPop("COUNTER!", "counter");
        }
      };
      if (this.perils?.melee(p.pos, dir, weapon.range, dmg)) {
        this.audio.hit();
        landed(at, null);
        return;
      }
      // an arena champion (or, in the ring, another player)
      const ah = this.arenas?.strike(p.pos, dir, weapon.range, dmg, weapon.arc, counter);
      if (ah) {
        if (ah.blocked) return;
        return landed(ah.pos, { blood: BLOOD_RED, ground: ah.ground, big: 1.2, at: ah.at }, ah.kill);
      }
      const hit = this.wildlife?.attack(p.pos, dir, weapon.range, dmg, this.myId, weapon.arc, counter);
      // (its sound and number come from Wildlife)
      if (hit) return landed(hit.pos.clone().setY(hit.pos.y + 1.15 * hit.scale), { blood: hit.blood, ground: hit.ground, big: hit.big, at: hit.pos.clone() }, hit.kill);
      // villagers can be cut down too (they flee, and so does anyone who saw it)
      const v = this.npcs?.strike(p.pos, dir, weapon.range, dmg);
      if (v) {
        this.audio.hit(v.killed);
        landed(at.clone().setY(p.pos.y + 1.15), { blood: BLOOD_RED, ground: p.pos.y, big: 1.3, at: p.pos.clone().addScaledVector(dir, 1.4) }, v.killed);
        if (v.killed) this.hud?.toast(`${v.name} falls. The villagers scatter in terror.`);
      }
    }, this.swingDur * 500);
  }

  /** Play an emote (others see it through the normal state updates); moving cancels it. */
  private emote(anim: "wave" | "dance" | "talk", ms?: number) {
    if (this.myBoat || this.myRide || this.player?.mode !== "walk") return;
    this.emoting = { anim, until: performance.now() + (ms ?? (anim === "wave" ? 2200 : 60_000)) };
  }

  /** Left click / pad B this frame: use what's in your hand. */
  private usePressed() {
    return !this.naval?.manning && (this.input.pressed("Mouse0") || this.input.padPressed.b); // (crewing a gun, the click fires it)
  }
  /** Left click / pad B held down (tools and weapons keep swinging). */
  private useHeld() {
    return !this.input.suspended && !this.naval?.manning && (this.input.isDown("Mouse0") || this.input.pad.b);
  }

  /** A tool swung at something you'd otherwise pick by hand (fiber, berries, pebbles…) just takes it; a sickle reaps rice. */
  private toolPick(res: Resource): boolean {
    const g = GATHER[res.kind];
    if (g.hits || (g.needs && g.needs !== this.inv?.held) || this.gathering) return false;
    if (Date.now() < (this.regrow.get(res.id) ?? 0)) return false;
    this.startSwing();
    this.hitCd = performance.now() + this.swingDur * 1000 + 60;
    window.setTimeout(() => {
      const p = this.player?.pos;
      if (p && Math.hypot(res.x - p.x, res.z - p.z) < 3.6 && Date.now() >= (this.regrow.get(res.id) ?? 0)) this.harvest(res);
    }, this.swingDur * 500);
    return true;
  }

  /** Q: put down what's in your hand, there on the ground (anyone can pick it up with E). */
  private dropHeld() {
    const p = this.player, inv = this.inv;
    const id = inv?.held;
    if (!p || !inv || !id || this.myBoat || this.myRide || p.mode === "swim") return;
    const n = inv.count(id);
    if (n <= 0 || !inv.remove(id, n)) return;
    const yaw = this.cam!.yaw;
    const x = p.pos.x - Math.sin(yaw) * 1.1, z = p.pos.z - Math.cos(yaw) * 1.1;
    this.drops?.drop(id, n, x, Math.max(p.pos.y, this.world.heightAt(x, z)), z);
    this.audio.rustle();
    this.hud?.toast(`Dropped ${n > 1 ? `${n}× ` : ""}${ITEMS[id].name.toLowerCase()}`);
  }

  /** Ambient mix from where you are; footsteps by surface; oar strokes while rowing. */
  private updateSounds(dt: number, p: PlayerController) {
    const x = p.pos.x, z = p.pos.z;
    const coast = this.world.coastAt(x, z);
    const h = this.world.heightAt(x, z);
    const onWater = p.mode !== "walk" || coast < 0;
    const forest = this.world.biomeAt(x, z) === BIOME.FOREST ? 1 : sampleField(this.world.data, this.world.data.forest, x, z);
    this.audio.update(dt, {
      sea: onWater ? 1 : 1 - THREE.MathUtils.smoothstep(coast, 0, 50),
      wind: THREE.MathUtils.clamp((h - 6) / 18, 0, 1) + (onWater ? 0.4 : 0),
      forest: THREE.MathUtils.clamp(forest * 1.4, 0, 1),
      night: this.sky.night,
    });
    if (p.mode === "walk" && p.grounded && p.speed > 0.5) {
      this.stepDist += p.speed * dt;
      const stride = p.speed > 5.6 ? 1.0 : 0.8;
      if (this.stepDist > stride) {
        this.stepDist = 0;
        const b = this.world.biomeAt(x, z);
        const surface: Surface = p.pos.y > h + 0.4 ? "wood" : b === BIOME.PATH || this.world.coastAt(x, z) > 0 && Math.hypot(x + 22, z - 34) < 8 ? "stone" : b === BIOME.SAND ? "sand" : "grass";
        this.audio.footstep(surface, p.speed > 5.6 ? 1.3 : 1);
      }
    }
    if (this.myBoat && Math.abs(this.myBoat.throttle) + Math.abs(this.myBoat.turn) > 0.1) {
      this.oarTimer -= dt;
      if (this.oarTimer <= 0) {
        this.oarTimer = this.input.isDown("ShiftLeft") ? 0.8 : 1.1;
        this.audio.oar();
      }
    } else this.oarTimer = 0.2;
  }

  /** A held lantern is a warm point light at hand height, strong at night and faint by day. */
  private updateLantern(held: ItemId | null) {
    if (held === "lantern") {
      if (!this.lantern) {
        this.lantern = new THREE.PointLight(0xffb259, 0, 22, 1.6);
        this.ctx.scene.add(this.lantern);
      }
      const p = this.player!.renderPos;
      const fwd = new THREE.Vector3(-Math.sin(this.cam!.yaw), 0, -Math.cos(this.cam!.yaw));
      this.lantern.position.set(p.x + fwd.x * 0.5, p.y + 1.25, p.z + fwd.z * 0.5);
      this.lantern.intensity = 1.5 + 26 * this.sky.night;
    } else if (this.lantern) {
      this.lantern.removeFromParent();
      this.lantern.dispose();
      this.lantern = null;
    }
  }

  /**
   * Pirate raids (shared schedule, see RaidDirector): a horn and a banner when the sails are sighted a minute out,
   * the ship sails in and anchors, the landing party rows ashore; you're told when it's beaten off or over.
   */
  private lastRaid: Raid | null = null;
  /** (testing) force a raid */
  debugRaid: Raid | null = null;
  private raidBeaten = -1;
  private raidBeatenAt = 0;
  private raidPhase = "";
  private raidBanner: RaidBanner | null = null;
  private raidBannerHud: Hud | null = null;
  private updateRaid(p: THREE.Vector3, t: number): WildRaid | null {
    const now = this.session ? this.session.net.now() : Date.now();
    const sc = this.session || this.debugRaid ? raidScene(now, this.weatherSeed, (x, z) => this.world.heightAt(x, z), this.raidBeaten >= 0 ? { id: this.raidBeaten, at: this.raidBeatenAt } : null, this.debugRaid) : null;
    this.fleet?.setRaid(sc?.ship ?? null, sc?.boat ?? null, t);
    if (this.hud && this.raidBannerHud !== this.hud) {
      this.raidBanner = new RaidBanner(this.hud.el);
      this.raidBannerHud = this.hud;
    }
    const raid = sc && sc.phase === "raid" ? sc.raid : null;
    const name = sc?.raid.target.name ?? "";
    const dist = sc ? Math.hypot(p.x - sc.raid.target.land[0], p.z - sc.raid.target.land[1]) : 0;
    const far = Math.min(1, dist / 1500);
    // the horn: when the sails are sighted, and again as the boat puts off for the beach
    const key = sc ? `${sc.raid.id}:${sc.phase}` : "";
    if (sc && key !== this.raidPhase && this.raidBeaten !== sc.raid.id) {
      if (sc.phase === "warning") {
        this.audio.horn(far);
        this.raidBanner?.pulse();
        this.hud?.chat("", `🏴‍☠️ Pirate sails sighted off ${name}! They'll be ashore in about ${Math.ceil(sc.secsToStart)}s.`, true);
      } else if (sc.phase === "raid") {
        this.audio.horn(far);
        this.hud?.toast(`🏴‍☠️ Pirates are landing at ${name}! Grab a weapon and drive them off.`);
      }
    }
    this.raidPhase = key;
    if (raid && raid.id !== this.lastRaid?.id) this.raidStarted = performance.now();
    // every raider down: the raid is beaten (once)
    if (raid && this.raidBeaten !== raid.id && performance.now() - this.raidStarted > 4000 && this.wildlife?.raidersAlive() === 0) {
      this.raidBeaten = raid.id;
      this.raidBeatenAt = now;
      const near = dist < 200;
      if (near) {
        this.inv?.add("coin", 60);
        this.inv?.add("renown", 1);
      }
      this.hud?.toast(`⚔️ The raid on ${raid.target.name} was beaten off!${near ? " The townsfolk reward you: 🪙 60 and guild renown" : ""}`);
    } else if (!raid && this.lastRaid && this.raidBeaten !== this.lastRaid.id) this.hud?.toast(`The pirates sail away from ${this.lastRaid.target.name} with their plunder.`);
    this.lastRaid = raid;
    // the banner: a countdown while she sails in, then a tracker while the raid is on
    const km = dist > 400 ? ` · ${(dist / 100).toFixed(1)} km away` : "";
    if (sc && sc.phase === "warning") {
      const s = Math.ceil(sc.secsToStart);
      this.raidBanner?.set(`🏴‍☠️ Pirate sails sighted off ${name}`, `Raid in ${s}s${km}`, { urgent: s <= 15 });
    } else if (raid && this.raidBeaten !== raid.id) {
      const left = this.wildlife?.raidersAlive() ?? 0;
      this.raidBanner?.set(`⚔️ Raid on ${name}`, sc!.ashore ? `${left} pirate${left === 1 ? "" : "s"} ashore${km}` : `Landing party rowing in${km}`, { compact: true });
    } else this.raidBanner?.set(null);
    if (!raid || !sc || this.raidBeaten === raid.id) return null;
    const by = sc.boat ? (this.fleet?.boatY(sc.boat.x, sc.boat.z, t) ?? 0) : 0;
    return { id: raid.id, land: sc.land, dry: sc.dry, boat: sc.boat ? { ...sc.boat, y: by } : null, ashore: sc.ashore };
  }
  private raidStarted = 0;

  /** The pirates' treasure: only when no guard is left standing; it refills every 20 minutes. */
  private lootTreasure() {
    const f = this.fort!;
    if (this.wildlife?.guarded(f.chest, 45)) return this.hud?.toast("☠ The pirates guard their treasure. Beat the whole garrison first!");
    const key = `treasure_${this.session?.welcome.world.id}`;
    const next = Number(prefGet(key) ?? 0);
    if (Date.now() < next) return this.hud?.toast(`The chest is empty. The pirates will refill it in ${Math.ceil((next - Date.now()) / 60000)} min.`);
    prefSet(key, String(Date.now() + 20 * 60000));
    const haul: [ItemId, number][] = [["coin", 150 + Math.floor(Math.random() * 120)], ["pearl", 2], ["shark_tooth", 1], ["renown", 2]];
    for (const [id, n] of haul) this.inv!.add(id, n);
    this.audio.coin();
    this.hud?.pickup(haul.filter(([id]) => id !== "renown").map(([id, n]) => `<span class="pick">${iconHtml(id, "pick-ico")}<b>+${n}</b> ${ITEMS[id].name}</span>`).join(""));
    this.hud?.toast("🏴‍☠️ You've taken the pirates' treasure! (+2 guild renown)");
  }

  /** Rig the sail you're holding onto your own rowboat nearby. */
  private rigSail(): boolean {
    if (this.inv?.held !== "sail" || this.myBoat || this.myRide) return false;
    const p = this.player!.pos;
    const own = [...this.boats.values()].find((b) => b.owner === this.myId && b.spec.kind === "rowboat" && b.group.position.distanceTo(p) < 5);
    if (!own) {
      this.hud?.toast("Stand next to your rowboat to rig the sail.");
      return true;
    }
    if (own.sailMul > 1) {
      this.hud?.toast("Your rowboat already has a sail.");
      return true;
    }
    this.inv.remove("sail", 1);
    this.session!.net.send({ t: "rig", id: own.id });
    this.audio.craft();
    this.hud?.toast("⛵ Sail rigged! Your rowboat flies along now.");
    return true;
  }

  /** The pirates' moored sail ship: yours, if not a single one of the garrison is left standing. */
  private nearPirateShip() {
    if (!this.fort || !this.player) return false;
    const end = new THREE.Vector3(PIRATE_ISLE.dock.x, 1.2, PIRATE_ISLE.dock.z + 12);
    return Math.hypot(this.player.pos.x - end.x, this.player.pos.z - end.z) < 6;
  }
  private stealShip() {
    if (this.wildlife?.guarded(this.fort!.chest, 120)) return this.hud?.toast("☠ The crew would cut you down before you cast off. Every pirate and drowned crewman on the island must fall first!");
    const s = this.fort!.shipSpot;
    this.session!.net.send({ t: "launch", x: s.x - 10, z: s.z + 6, yaw: 0.25, kind: "sloop" });
    this.audio.coin();
    this.hud?.toast("🏴‍☠️ You've taken the pirates' ship! It's yours: climb aboard (E) and sail it away.");
    this.quests?.flag("stole");
  }

  /** Everyone else online in this world, nearest first. */
  private otherPlayers() {
    const me = this.player?.pos;
    return (this.summary?.members ?? [])
      .filter((m) => m.online && m.id !== this.myId)
      .map((m) => {
        const p = this.remotes?.posOf(m.id);
        return { id: m.id, name: m.name, dist: p && me ? Math.hypot(p.x - me.x, p.z - me.z) : null };
      })
      .sort((a, b) => (a.dist ?? 1e9) - (b.dist ?? 1e9));
  }

  /** G: the give-coins panel, with the player in front of you (or the nearest) picked. */
  private openGive() {
    if (!this.givePanel || !this.player) return;
    const others = this.otherPlayers();
    if (!others.length) return this.hud?.toast(this.session?.net.offline ? "You're playing solo: there's nobody to give coins to." : "Nobody else is online to give coins to.");
    if ((this.inv?.count("coin") ?? 0) < 1) return this.hud?.toast("Your purse is empty.");
    this.input.unlock();
    this.input.suspended = true;
    this.givePanel.show(() => this.resume(), others[0].id);
  }

  private giveByName(name: string, n: number) {
    const q = name.toLowerCase().replace(/^@/, "");
    const others = this.otherPlayers();
    const p = others.find((o) => o.name.toLowerCase() === q) ?? others.find((o) => o.name.toLowerCase().startsWith(q));
    if (!p) return this.hud?.chat("", `Nobody online called "${name}".`, true);
    if (!Number.isInteger(n) || n < 1) return this.hud?.chat("", "Give at least 1 coin.", true);
    if (!this.inv?.remove("coin", n)) return this.hud?.chat("", `You only have 🪙 ${this.inv?.count("coin") ?? 0}.`, true);
    this.session!.net.send({ t: "give", to: p.id, n });
  }

  private interact() {
    if (this.drops?.interact()) return;
    if (this.horses?.interact()) return;
    if (this.naval?.interact()) return;
    if (this.antics?.interact()) return;
    if (this.finds?.interact()) return;
    if (this.castles?.interact()) return;
    if (this.beach?.interact()) return;
    if (this.houseLoot?.interact()) return;
    if (this.arenas?.interact()) return;
    if (this.strangers?.interact()) return;
    if (this.deckInteract()) return;
    if (this.fort && this.player && this.player.pos.distanceTo(this.fort.chest) < 2.8) return this.lootTreasure();
    if (this.nearPirateShip()) return this.stealShip();
    if (this.rigSail()) return;
    const trap = this.nearestOwnTrap();
    if (trap && this.inv?.held !== "hammer") return this.emptyTrap(trap);
    if (this.myBoat || this.myRide) return; // (Space steps out)
    if (this.inv?.held === "hammer") {
      const own = this.nearestOwnStructure();
      if (own) {
        // take it down: half the materials come back
        const back: string[] = [];
        for (const [id, n] of Object.entries(BP[own.kind].cost) as [ItemId, number][]) {
          const r = Math.floor(n / 2);
          if (r > 0 && this.inv.add(id, r)) back.push(`${ITEMS[id].icon} +${r}`);
        }
        this.session!.net.send({ t: "demolish", id: own.id });
        this.hud?.toast(`Took down the ${BP[own.kind].name.toLowerCase()}. ${back.join(" ")}`);
        return;
      }
    }
    const st = this.nearestStation();
    if (st) return this.openStation(st.kind);
    const npc = this.npcs?.nearest(this.player!.pos);
    const door = this.nearestDoor();
    if (door && !this.npcBeforeDoor(npc, door)) return this.toggleDoor(door);
    if (npc) return this.hud?.toast(this.npcs!.greet(npc, this.player!.pos));
    const home = this.nearestOwnHome();
    if (home) return this.goToBed(home);
    const n = this.nearestBoat();
    if (!n) {
      // E picks by hand; trees, rocks, bamboo and rice want their tool swung (left click)
      const res = this.nearestGatherable();
      if (res && !this.gathering) {
        const g = GATHER[res.kind];
        if (g.needs) return this.hud?.toast(this.inv?.held === g.needs ? `Left click to ${g.verb}.` : `Hold ${/^[aeiou]/i.test(ITEMS[g.needs].name) ? "an" : "a"} ${ITEMS[g.needs].name.toLowerCase()} and left click to ${g.verb}.`);
        this.startGather(res);
      }
      return;
    }
    if (n.ride) {
      this.pendingRide = { id: n.boat.id, at: Date.now() };
      this.session!.net.send({ t: "ride", id: n.boat.id });
    } else {
      this.pendingBoard = n.boat.id;
      this.session!.net.send({ t: "board", id: n.boat.id });
    }
  }

  /** The house door in reach in front of you (on foot), if any. */
  private nearestDoor() {
    if (!this.player || this.myBoat || this.myRide || this.deck) return null;
    const dir = new THREE.Vector3(-Math.sin(this.cam!.yaw), 0, -Math.cos(this.cam!.yaw));
    return this.doors?.nearest(this.player.pos, dir) ?? null;
  }

  /** Is a villager you could talk to nearer than the door (so E talks to them instead)? */
  private npcBeforeDoor(npc: { pos: THREE.Vector3 } | null | undefined, door: NonNullable<ReturnType<Game["nearestDoor"]>>) {
    if (!npc) return false;
    const p = this.player!.pos;
    return Math.hypot(npc.pos.x - p.x, npc.pos.z - p.z) < this.doors!.distTo(door, p);
  }

  /** Open or shut a house door (and tell everyone else). It won't shut on anyone standing in its way. */
  private toggleDoor(d: NonNullable<ReturnType<Game["nearestDoor"]>>) {
    // (either way it swings through the doorway's inner side: never onto someone standing there)
    if (this.doors!.inSwing(d, this.player!.pos)) return this.hud?.toast("Step out of the doorway first.");
    if (this.npcs?.positions().some((p) => this.doors!.inSwing(d, p))) return this.hud?.toast("Someone's in the doorway.");
    d.open = !d.open;
    this.audio.chop();
    this.session?.net.send({ t: "ev", k: "door", s: d.key, a: [d.open ? 1 : 0] });
  }

  /** A hint while the map, compass or binoculars are in hand (only what isn't plain left click). */
  private raisePrompt(held: ItemId) {
    const up = this.vm?.raised;
    // (left click itself isn't spelled out: it always uses what you hold)
    return held === "map" && up ? "Right click — other chart" : null;
  }

  private updatePrompt() {
    this.hud!.promptExtra = null; // (no "left click — …" hints: left click always uses what you hold, or your hands)
    if (this.fishing || this.placing) return; // fishing / building own the prompt
    const ap = this.drops?.prompt() ?? this.antics?.prompt() ?? this.finds?.prompt() ?? this.castles?.prompt() ?? this.beach?.prompt() ?? this.houseLoot?.prompt() ?? this.arenas?.prompt() ?? this.strangers?.prompt();
    if (ap) return this.hud!.setPrompt(ap);
    const hp = this.horses?.prompt();
    if (hp) return this.hud!.setPrompt(hp);
    const naval = this.naval?.prompt();
    if (naval) return this.hud!.setPrompt(naval);
    const dp = this.deckPrompt();
    if (dp !== undefined) return this.hud!.setPrompt(dp);
    if (this.fort && this.player && this.player.pos.distanceTo(this.fort.chest) < 2.8) return this.hud!.setPrompt("E — open the pirates' treasure chest");
    if (this.nearPirateShip()) return this.hud!.setPrompt("E — steal the pirates' ship");
    if (this.inv?.held === "sail" && !this.myBoat) return this.hud!.setPrompt("E — rig the sail on your rowboat (stand next to it)");
    const trap = this.inv?.held !== "hammer" ? this.nearestOwnTrap() : null;
    if (trap) {
      const n = this.trapCatch(trap).n;
      return this.hud!.setPrompt(n ? `E — empty your fish trap (${n} waiting)` : "Your fish trap is empty · check back later");
    }
    const door = this.nearestDoor();
    if (door && !this.npcBeforeDoor(this.npcs?.nearest(this.player!.pos) ?? null, door)) return this.hud!.setPrompt(door.open ? "E — close door" : "E — open door");
    if (this.inv?.held !== "hammer" && !this.myBoat && !this.myRide) {
      const home = this.nearestOwnHome();
      if (home) return this.hud!.setPrompt(this.nightNow() ? "E — go to bed (sleep through the night)" : "E — make this your home (wake up here)");
    }
    if (this.inv?.held === "hammer" && !this.myBoat && !this.myRide) {
      const own = this.nearestOwnStructure();
      if (own) return this.hud!.setPrompt(`E — take down your ${BP[own.kind].name.toLowerCase()} (half back) · right click — blueprints`);
    }
    if (this.myBoat || this.myRide) {
      const h = this.inv?.held as ItemId | null;
      this.hud!.setPrompt(
        h && RAISABLE.has(h) && this.vm?.raised ? this.raisePrompt(h) : this.myBoat && !this.vm?.raised ? "Space — step out" : null,
      );
      return;
    }
    const st = this.nearestStation();
    const npc = st ? null : this.npcs?.nearest(this.player!.pos);
    if (npc) return this.hud!.setPrompt(`E — talk to ${npc.name}`);
    if (st)
      return this.hud!.setPrompt(
        st.kind === "ferry" ? `E — take the ferry to ${st.dest!.name} (🪙 ${FERRY_FARE})` : st.kind === "quests" ? "E — read the guild's quest board" : st.kind === "market" ? (st.trade ? `E — trade at the stall (${TRADES[st.trade].name.toLowerCase()})` : "E — trade at the market") : st.kind === "shipwright" ? `E — talk to ${YARDS[st.yard ?? 0].wright} (ships: build, repair, lay up, insure)` : st.kind === "cartography" ? this.chartPrompt() : st.kind === "bigmap" ? this.greatPrompt() : `E — use the ${STATION_NAMES[st.kind].toLowerCase()}`,
      );
    const n = this.nearestBoat();
    const held = this.inv?.held as ItemId | null;
    if (!n) {
      const res = this.gathering ? null : this.nearestGatherable();
      const g = res ? GATHER[res.kind] : null;
      if (res && g)
        this.hud!.setPrompt(
          Date.now() < (this.regrow.get(res.id) ?? 0) ? "🌱 Growing back · come back later" : g.needs && held !== g.needs ? `Hold ${/^[aeiou]/i.test(ITEMS[g.needs].name) ? "an" : "a"} ${ITEMS[g.needs].name.toLowerCase()} to ${g.verb}` : g.needs ? null : `E — ${g.verb}`,
        );
      else this.hud!.setPrompt(held && RAISABLE.has(held) ? this.raisePrompt(held) : null);
    }
    else if (n.ride) this.hud!.setPrompt(`E — ride along with ${this.remotes?.nameOf(n.boat.driver!) ?? "them"}`);
    else this.hud!.setPrompt(`E — board ${n.boat.owner === this.myId ? "your" : "a"} ${n.boat.spec.label}`);
  }

  private netSend(dt: number) {
    const s = this.session!;
    const p = this.player!;
    this.sendTimer -= dt;
    this.heartbeat -= dt;
    if (this.sendTimer > 0) return;
    this.sendTimer = 0.1;
    const f = (n: number) => Math.round(n * 100) / 100;
    const boatId = this.myBoat?.id ?? this.myRide?.id ?? null;
    const held = p.mode === "swim" ? null : this.inv?.held; // (nothing in your hands while swimming)
    const d = this.deck;
    const dk = d ? ([f(d.x), f(d.boat.deckY(d.z) ?? 0), f(d.z)] as [number, number, number]) : null;
    const r = d ? Math.atan2(Math.sin(p.yaw - d.boat.yaw), Math.cos(p.yaw - d.boat.yaw)) : p.yaw;
    const msg = { t: "state" as const, p: [f(p.pos.x), f(p.pos.y), f(p.pos.z)] as [number, number, number], r: f(r), a: p.anim, boatId, ...(held ? { h: held } : {}), ...(dk ? { dk } : {}) };
    const key = JSON.stringify(msg);
    if (key !== this.lastSent || this.heartbeat <= 0) {
      s.net.send(msg);
      this.lastSent = key;
      this.heartbeat = 2;
    }
    if (this.myBoat) {
      const st = this.myBoat.netState();
      s.net.send({ t: "boat", id: this.myBoat.id, p: st.p, q: st.q });
    }
  }

  private updatePlace(dt: number, pos: THREE.Vector3) {
    this.placeTimer -= dt;
    if (this.placeTimer > 0) return;
    this.placeTimer = 1;
    let best: (typeof NAMED_AREAS)[number] | null = null;
    for (const a of NAMED_AREAS) if (Math.hypot(a.x - pos.x, a.z - pos.z) < a.r && (!best || a.r < best.r)) best = a;
    const key = best?.name ?? "";
    if (best && key !== this.lastPlace) {
      this.hud!.showLocation(best.name, best.sub);
      this.journal?.discover("places", best.name);
    }
    // wildlife you've been close to goes in the journal
    if (this.wildlife && this.journal && --this.animalTimer <= 0) {
      this.animalTimer = 2;
      for (const k of this.wildlife.kindsNear(pos, 25)) this.journal.discover("animals", k);
    }
    this.lastPlace = key;
  }

  private debugText(p: THREE.Vector3) {
    const info = this.ctx.renderer.info.render;
    return `x ${p.x.toFixed(1)}  y ${p.y.toFixed(1)}  z ${p.z.toFixed(1)}\n${this.fps} fps · ${info.calls} draws · ${(info.triangles / 1e6).toFixed(2)}M tris · ${this.player?.mode}`;
  }
}
