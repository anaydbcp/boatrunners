// An Vĩnh harbour layout: the single source of truth for the dock, the default spawn and the starter-boat
// moorings. The client builds the dock from it (src/world/Dressing.ts) and the server places spawns/boats with it,
// so moving the harbour can never put new players' boats on land. Dependency-free (imported by the Worker too).
// Units: game metres (x east, y up, z south).
import type { Vec3 } from "./protocol";

export const HARBOUR = {
  x: -26, // dock centreline
  z0: 66, // first deck row, on the sand just above the waterline (terrain is fixed; Dressing warns if this drifts)
  len: 26, // dock length out to sea (+z)
  deck: 1.25, // deck height
} as const;

/** Where new players appear: on the beach beside the dock, facing the village (yaw π = north). */
export const HARBOUR_SPAWN: Vec3 = [HARBOUR.x + 2.5, 2.1, HARBOUR.z0 - 2];
export const HARBOUR_SPAWN_YAW = Math.PI;

/** Moorings either side of the dock's T-head; starter boat N uses slot N % length (+ an offset ring beyond that). */
export const HARBOUR_BOAT_SLOTS: Vec3[] = [-8.5, 8.5, -8.5, 8.5].map((sx, i) => [HARBOUR.x + sx, 0, HARBOUR.z0 + HARBOUR.len - 2 - (i >> 1) * 5] as Vec3);
