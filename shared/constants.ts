// Gameplay constants shared by client and server.
// Spawn and starter-boat slots come from the harbour layout (shared/harbour.ts), which the client also builds the
// dock from, so the two can't drift apart.
import type { Vec3 } from "./protocol";
import { HARBOUR_BOAT_SLOTS, HARBOUR_SPAWN } from "./harbour";

export const WORLD_SPAWN: Vec3 = HARBOUR_SPAWN;

/** Starter boat slots along the An Vĩnh dock. Player N gets slot N % length (+ a small offset ring). */
export const STARTER_BOAT_SLOTS: Vec3[] = HARBOUR_BOAT_SLOTS;

export const MAX_PLAYERS_PER_WORLD = 24;
/** The one shared world everyone plays in (no invites, no member cap; only a cap on players online at once). */
export const GLOBAL_WORLD_ID = "boatrunners-world";
export const GLOBAL_WORLD_NAME = "Lý Sơn & Quảng Ngãi";
export const GLOBAL_MAX_ONLINE = 80;

/** Passenger seats per boat (besides the rower). */
export const BOAT_PASSENGERS: Record<string, number> = { rowboat: 1, thung_chai: 0, sailboat: 1, sloop: 4, junk: 3, war_junk: 4 };
