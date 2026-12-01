// Gameplay constants shared by client and server.
// WORLD_SPAWN / STARTER_BOAT_SLOTS are game-space metres (x east, y up, z south, origin = Lý Sơn).
// They match the An Vĩnh dock built by src/world/Dressing.ts (logged at startup as `[island] ... boat slots`).
import type { Vec3 } from "./protocol";

export const WORLD_SPAWN: Vec3 = [-23.5, 2.1, 64];

/** Starter thúng chai slots along the An Vĩnh dock. Player N gets slot N % length (+ a small offset ring). */
export const STARTER_BOAT_SLOTS: Vec3[] = [
  [-34.5, 0, 90],
  [-17.5, 0, 90],
  [-34.5, 0, 85],
  [-17.5, 0, 85],
];

export const MAX_PLAYERS_PER_WORLD = 24;
