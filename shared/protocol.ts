// Shared client <-> server contract for Boatrunners SMP worlds.
// Imported by the Vite client (src/) and the Cloudflare Worker (server/src/).
// Keep this file dependency-free.

/**
 * Bump whenever messages change. Clients send theirs as `v` on the WebSocket URL; the server turns away clients
 * older than MIN_CLIENT_PROTOCOL (kicked: "outdated"), and a client seeing a newer server asks the player to reload.
 * v2: boat passengers + ride/unride, player looks, recall.
 * v3: shared wildlife (host-simulated: wild/hit/hurt/wkill/host), held item in state.
 * v4: citybuilding (build/demolish, structures in welcome).
 * v7: sailboats, captured pirate ships, sails rigged on rowboats.
 * v6: launch a crafted basket boat (thúng chai).
 * v8: hull points + sinking (hull/sunk), cannon fire (fire), pirate engagements (engage, relayed to the wildlife host).
 * v9: junks (ghe bầu, thuyền chiến), shipwrights: store / insure / repair, insured ships raised after sinking.
 * v10: "ev" relay (sea events, pranks, races: any client to everyone or one player), "give" coins to another player,
 *      a "tumble" anim (flung through the air), ghost / kraken shot (fire pirate 7–8) from anyone.
 * v5: sleeping (sleep vote; "time" moves the world clock to morning, "sleepers" reports the count).
 */
import type { Structure } from "./buildings";

export const PROTOCOL_VERSION = 10;

/** Where the world clock jumps to when everyone sleeps (time of day, 0.25 = sunrise). */
export const WAKE_TOD = 0.27;
/** Next clock origin so time of day is WAKE_TOD at `now` (always moving the day forward). */
export function morningClock(now: number, clock: number): number {
  const x = (now - clock) / DAY_LENGTH_MS + 0.3;
  const target = Math.ceil(x - WAKE_TOD) + WAKE_TOD;
  return now - (target - 0.3) * DAY_LENGTH_MS;
}
/** Is it sleeping time (late evening to before dawn)? */
export function isNightAt(now: number, clock: number): boolean {
  const tod = ((((now - clock) / DAY_LENGTH_MS + 0.3) % 1) + 1) % 1;
  return tod > 0.76 || tod < 0.23;
}
/** Oldest client protocol the server still accepts (raise only when a change is not backward compatible). */
export const MIN_CLIENT_PROTOCOL = 1;

/** Real-time day length in ms for one full in-game day. */
export const DAY_LENGTH_MS = 24 * 60 * 1000; // 24 real minutes

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

/** Device identity, generated once and kept in localStorage. */
export interface PlayerIdentity {
  id: string; // random uuid
  secret: string; // random 32-byte hex, never shown to other players
  name: string; // display name, 1-20 chars
}

export type Role = "owner" | "member";

export interface WorldSummary {
  id: string;
  name: string;
  ownerId: string;
  ownerName: string;
  invite: string; // e.g. "LYSON-7Q2K" (shown to every member so they can invite friends)
  role: Role; // the requesting player's role
  members: { id: string; name: string; role: Role; online: boolean }[];
  createdAt: number; // epoch ms
}

/** Persisted per-player state inside a world. */
export interface PlayerSave {
  p: Vec3;
  r: number; // yaw radians
  boatId: string | null; // boat the player was driving when last saved
  inv: Record<string, number>; // inventory: item id -> count (see shared/items.ts)
}

export type BoatKind = "rowboat" | "thung_chai" | "sailboat" | "sloop" | "junk" | "war_junk"; // v6 basket boat, v7 sailboat + captured pirate sloop, v9 junks
export const BOAT_KINDS: readonly BoatKind[] = ["rowboat", "thung_chai", "sailboat", "sloop", "junk", "war_junk"];

export interface BoatState {
  id: string;
  kind: BoatKind;
  owner: string; // player id
  p: Vec3;
  q: Quat;
  driver: string | null; // player id currently driving, if any
  passengers?: string[]; // player ids riding along (not rowing); absent from older servers = none
  sail?: boolean; // v7: a rowboat rigged with a sail (faster)
  hp?: number; // v8: hull points left (absent = undamaged; max from shared/ships.ts)
  stored?: boolean; // v9: laid up at a shipwright (not in the water)
  ins?: boolean; // v9: insured (one sinking: she's raised and laid up at the shipwright)
}

/** Player appearance presets (character GLBs in public/assets/q/character, picked in the main menu). */
export const LOOKS = ["villager_m", "villager_f", "fisher_m", "fisher_f", "ranger_m", "ranger_f"] as const;
export type LookId = (typeof LOOKS)[number];
export function isLook(v: unknown): v is LookId {
  return typeof v === "string" && (LOOKS as readonly string[]).includes(v);
}

/** Customisation palettes; a player's style is [hair, dye, skin] indices into these (index 0 = as authored). */
export const HAIR_COLORS = ["#3b2a20", "#17110e", "#6b4a2f", "#9a6a3a", "#c9a063", "#8e8a86", "#a3412c"] as const;
export const DYE_COLORS = ["#ffffff", "#93a9dd", "#de9590", "#a3cf94", "#e6c77f", "#bb9fd9", "#8fd1cb"] as const; // multiplies the outfit
export const SKIN_TONES = ["#ffffff", "#f3dcc6", "#ddb391", "#bb8a62", "#8f6242"] as const; // multiplies the skin
export type LookStyle = [number, number, number];
export function asStyle(v: unknown): LookStyle | null {
  const a = typeof v === "string" ? v.split(",").map(Number) : v;
  if (!Array.isArray(a) || a.length !== 3) return null;
  const lim = [HAIR_COLORS.length, DYE_COLORS.length, SKIN_TONES.length];
  return a.every((n, i) => Number.isInteger(n) && n >= 0 && n < lim[i]) ? (a as LookStyle) : null;
}

export interface OnlinePlayer {
  id: string;
  name: string;
  p: Vec3;
  r: number;
  a: AnimState;
  boatId: string | null;
  look?: LookId; // absent for clients that predate looks -> default villager by id
  style?: LookStyle; // hair / outfit dye / skin tone; absent = as authored
}

export type AnimState = "idle" | "walk" | "run" | "jump" | "fall" | "swim" | "swim_idle" | "sit" | "paddle" | "chop" | "gather" | "fish" | "wave" | "dance" | "talk" | "attack" | "tumble";

export interface WorldInfo {
  id: string;
  name: string;
  seed: number;
  spawn: Vec3;
  createdAt: number; // epoch ms; time of day = ((now - createdAt) / DAY_LENGTH_MS + 0.3) % 1
}

// ---------------------------------------------------------------------------
// HTTP API  (base URL = VITE_SERVER_URL, e.g. http://localhost:8787)
// All bodies JSON. Errors: non-2xx with { error: string }.
//
// POST /worlds                 body CreateWorldReq  -> { world: WorldSummary }
// POST /worlds/join            body JoinWorldReq    -> { world: WorldSummary }
// POST /worlds/mine            body { player }      -> { worlds: WorldSummary[] }
// POST /worlds/:id/revoke      body RevokeReq       -> { world: WorldSummary }   (owner only)
// GET  /worlds/:id/ws?pid=..&secret=..&name=..&look=..&style=h,d,s&v=..  -> WebSocket upgrade (members only; look/style/v optional)
// ---------------------------------------------------------------------------

export interface CreateWorldReq {
  player: PlayerIdentity;
  worldName: string;
}
export interface JoinWorldReq {
  player: PlayerIdentity;
  invite: string; // case-insensitive
}
export interface RevokeReq {
  player: PlayerIdentity;
  targetId: string;
}

// ---------------------------------------------------------------------------
// WebSocket messages (JSON text frames)
// ---------------------------------------------------------------------------

export type ClientMsg =
  | { t: "state"; p: Vec3; r: number; a: AnimState; boatId: string | null; h?: string; dk?: Vec3 } // ~10 Hz while moving; h = held tool; v9 dk = walking boatId's deck here (boat-local; r is then local too)
  // Wildlife is simulated by one client, the "host" (see ServerMsg host). Snapshot rows: [id, x, z, yaw, anim, hp].
  | { t: "wild"; a: number[][] } // host only, ~4 Hz
  | { t: "hit"; id: number; dmg: number } // you struck animal `id` (relayed to the host)
  | { t: "hurt"; to: string; dmg: number; x: number; z: number } // host only: an animal bit player `to`
  | { t: "wkill"; id: number; by: string } // host only: animal `id` died; `by` gets the loot
  | { t: "build"; kind: string; x: number; z: number; yaw: number } // place a structure (materials already paid)
  | { t: "demolish"; id: string } // remove one of your own structures
  | { t: "sleep"; on: boolean } // v5: in bed (or got up)
  | { t: "launch"; x: number; z: number; yaw: number; kind?: BoatKind } // v6: put your basket boat (v7: or sailboat / taken pirate ship) in the water here
  | { t: "rig"; id: string } // v7: rig a sail on your rowboat
  | { t: "boat"; id: string; p: Vec3; q: Quat } // sent by the boat's current driver, ~10 Hz
  | { t: "board"; id: string } // request to drive a boat; server replies with boat msg (driver set) or error
  | { t: "unboard"; id: string; p: Vec3; q: Quat } // leave boat, final resting transform
  | { t: "ride"; id: string } // sit in a boat as a passenger; server replies with boat msg (passengers incl. you) or error
  | { t: "unride"; id: string } // get out as a passenger
  | { t: "recall" } // return your own boat to its mooring at the An Vĩnh dock (if nobody else is rowing it)
  | { t: "inv"; inv: Record<string, number> } // your whole inventory after a change (validated against shared/items.ts)
  | { t: "hull"; id: string; d: number } // v8: change a boat's hull points (negative = damage, positive = patched); at 0 it sinks
  | { t: "fire"; o: Vec3; v: Vec3; pirate?: number } // v8: a cannon went off (origin, muzzle velocity); everyone near sees the ball
  | { t: "engage"; ship: number; mode: "fight" | "chase" | "off" } // v8: to the wildlife host: pirate ship `ship` turns on you (or gives up)
  | { t: "store"; id: string } // v9: lay one of your boats up at the shipwright (out of the water)
  | { t: "insure"; id: string } // v9: insure one of your boats (premium already paid)
  | { t: "repair"; id: string } // v9: the shipwright makes her hull good (paid for)
  | { t: "ev"; k: string; a?: number[]; s?: string; to?: string } // v10: relayed as-is to everyone else (or just `to`): k = what happened
  | { t: "give"; to: string; n: number } // v10: hand `n` coins to player `to` (already taken out of your inventory; refunded if "gave" says not ok)
  | { t: "chat"; text: string }
  | { t: "ping"; n: number };

export type ServerMsg =
  | {
      t: "welcome";
      protocol: number;
      you: { id: string; name: string; role: Role };
      world: WorldInfo;
      save: PlayerSave | null; // null on first ever join -> spawn at world.spawn
      online: OnlinePlayer[]; // other players currently online (excludes you)
      boats: BoatState[]; // every boat in the world (your starter boat is created on first join)
      serverTime: number;
      inv?: Record<string, number>; // your inventory (starter kit on first join); absent from older servers
      host?: string | null; // wildlife host (v3)
      structures?: Structure[]; // player-built (v4)
    }
  | { t: "join"; player: OnlinePlayer }
  | { t: "leave"; id: string }
  | { t: "state"; id: string; p: Vec3; r: number; a: AnimState; boatId: string | null; h?: string; dk?: Vec3 }
  | { t: "host"; id: string | null } // who simulates wildlife now
  | { t: "wild"; a: number[][] }
  | { t: "hit"; from: string; id: number; dmg: number } // to the host only
  | { t: "hurt"; dmg: number; x: number; z: number } // to the bitten player only
  | { t: "wkill"; id: number; by: string }
  | { t: "built"; s: Structure }
  | { t: "demolished"; id: string }
  | { t: "time"; createdAt: number } // v5: the world clock moved (everyone slept through the night)
  | { t: "sleepers"; n: number; of: number }
  | { t: "boat"; boat: BoatState }
  | { t: "sunk"; id: string; p: Vec3; saved?: boolean } // v8: the boat went down (a rowboat is then back at its mooring, an insured ship laid up at the shipwright (v9 saved): a boat msg follows)
  | { t: "fire"; from: string; o: Vec3; v: Vec3; pirate?: number }
  | { t: "engage"; from: string; ship: number; mode: "fight" | "chase" | "off" } // to the host only
  | { t: "ev"; from: string; k: string; a?: number[]; s?: string } // v10
  | { t: "given"; from: string; name: string; n: number; inv: Record<string, number> } // v10: someone gave you coins (your whole inventory now)
  | { t: "gave"; to: string; n: number; ok: boolean } // v10: your gift arrived (or not: they're offline; take the coins back)
  | { t: "members"; world: WorldSummary } // membership list changed (join/revoke/online change)
  | { t: "chat"; from: string; name: string; text: string; at: number }
  | { t: "pong"; n: number; serverTime: number }
  | { t: "kicked"; reason: string }
  | { t: "error"; message: string };
