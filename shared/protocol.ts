// Shared client <-> server contract for Boatrunners SMP worlds.
// Imported by the Vite client (src/) and the Cloudflare Worker (server/src/).
// Keep this file dependency-free.

export const PROTOCOL_VERSION = 1;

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
  inv: Record<string, number>; // inventory (future)
}

export type BoatKind = "rowboat" | "thung_chai"; // thung_chai: legacy saves (rendered as rowboat)

export interface BoatState {
  id: string;
  kind: BoatKind;
  owner: string; // player id
  p: Vec3;
  q: Quat;
  driver: string | null; // player id currently driving, if any
}

export interface OnlinePlayer {
  id: string;
  name: string;
  p: Vec3;
  r: number;
  a: AnimState;
  boatId: string | null;
}

export type AnimState = "idle" | "walk" | "run" | "jump" | "fall" | "swim" | "swim_idle" | "sit" | "paddle";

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
// GET  /worlds/:id/ws?pid=..&secret=..&name=..      -> WebSocket upgrade (members only)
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
  | { t: "state"; p: Vec3; r: number; a: AnimState; boatId: string | null } // ~10 Hz while moving
  | { t: "boat"; id: string; p: Vec3; q: Quat } // sent by the boat's current driver, ~10 Hz
  | { t: "board"; id: string } // request to drive a boat; server replies with boat msg (driver set) or error
  | { t: "unboard"; id: string; p: Vec3; q: Quat } // leave boat, final resting transform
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
    }
  | { t: "join"; player: OnlinePlayer }
  | { t: "leave"; id: string }
  | { t: "state"; id: string; p: Vec3; r: number; a: AnimState; boatId: string | null }
  | { t: "boat"; boat: BoatState }
  | { t: "members"; world: WorldSummary } // membership list changed (join/revoke/online change)
  | { t: "chat"; from: string; name: string; text: string; at: number }
  | { t: "pong"; n: number; serverTime: number }
  | { t: "kicked"; reason: string }
  | { t: "error"; message: string };
