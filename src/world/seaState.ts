// How rough the open sea is: calm in the lee of land, building the farther you are from any coast (the mainland
// shore, the Lý Sơn group, the pirates' isle). Cheap and analytic (the terrain is far too slow to sample here).
import { coastX, PIRATE_ISLE } from "./mainland";

/** Distance (m) from the nearest land, roughly. */
export function offshore(x: number, z: number): number {
  const main = x - coastX(z);
  const lySon = Math.hypot(x, z) - 520; // the island and its islets
  const pirates = Math.hypot(x - PIRATE_ISLE.x, z - PIRATE_ISLE.z) - PIRATE_ISLE.r;
  return Math.max(0, Math.min(main, lySon, pirates));
}

/** 0 (sheltered) … 1 (open ocean), before the weather. */
export function roughness(x: number, z: number): number {
  return Math.min(1, Math.max(0, (offshore(x, z) - 300) / 1300));
}

/** How much the swell grows with roughness (the wave field's scale is multiplied by this). */
export function swellScale(r: number) {
  return 1 + 1.4 * r;
}
