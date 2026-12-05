// The choreography of a pirate raid, as a pure function of the shared clock (so every player sees the same thing):
// a minute before the raid the raiding ship's sails are sighted far out to sea and she sails in to her anchorage;
// when the raid starts a landing boat rows the party from her side to the beach, where they wade ashore; when it's
// over (or beaten off) the boat rows back and the ship weighs anchor and sails away.
import { raidPhaseAt, RAID_LEAVING, RAID_WARNING, type Raid, type RaidTarget } from "./Raids";

export interface Pose {
  x: number;
  z: number;
  yaw: number;
}

export interface RaidScene {
  raid: Raid;
  phase: "warning" | "raid" | "leaving";
  /** seconds until the landing (0 once it's begun) */
  secsToStart: number;
  /** the raiding ship (null once she's out of sight) */
  ship: Pose | null;
  /** the landing boat while it's in the water (null: hoisted aboard) */
  boat: Pose | null;
  /** the landing party has reached the beach (false: still rowing in) */
  ashore: boolean;
  /** where the party steps out onto dry land, and the town they're after */
  dry: [number, number];
  land: [number, number];
}

/** How far out to sea the sails are first sighted (m), and how long the landing boat takes to row in (s). */
const APPROACH = 340;
export const ROW_SECS = 14;

interface Geo {
  /** unit vector from the anchorage toward the landing */
  ux: number;
  uz: number;
  /** unit vector from the anchorage out to sea (the way she comes in and leaves: clear water all the way) */
  ox: number;
  oz: number;
  /** where the boat leaves the ship, where it grounds, and the first dry land */
  launch: [number, number];
  beach: [number, number];
  dry: [number, number];
}
const geoCache = new Map<string, Geo>();

function geoOf(t: RaidTarget, heightAt: (x: number, z: number) => number): Geo {
  let g = geoCache.get(t.name);
  if (g) return g;
  const [ax, az] = t.anchor, [lx, lz] = t.land;
  const L = Math.hypot(lx - ax, lz - az) || 1;
  const ux = (lx - ax) / L, uz = (lz - az) / L;
  let beach: [number, number] | null = null, dry: [number, number] | null = null;
  // walk in from the anchorage: the boat grounds in knee-deep water, the party steps out a little further on
  for (let d = 8; d <= L + 60; d += 0.5) {
    const x = ax + ux * d, z = az + uz * d;
    const h = heightAt(x, z);
    if (!beach && h > -0.7) beach = [x - ux * 1.5, z - uz * 1.5];
    if (h > 0.45) {
      dry = [x + ux * 2, z + uz * 2];
      break;
    }
  }
  dry ??= [lx, lz];
  beach ??= [dry[0] - ux * 6, dry[1] - uz * 6];
  // the way out to sea: straight out from the shore if that's open water, else the nearest bearing that is
  let ox = -ux, oz = -uz;
  const base = Math.atan2(-ux, -uz);
  search: for (let k = 0; k < 24; k++) {
    const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12);
    const sx = Math.sin(a), sz = Math.cos(a);
    for (let d = 10; d <= APPROACH + 20; d += 10) if (heightAt(ax + sx * d, az + sz * d) > -2.5) continue search;
    ox = sx;
    oz = sz;
    break;
  }
  g = { ux, uz, ox, oz, launch: [ax + ux * 7, az + uz * 7], beach, dry };
  geoCache.set(t.name, g);
  return g;
}

const ease = (f: number) => (f <= 0 ? 0 : f >= 1 ? 1 : f * f * (3 - 2 * f));
function lerpAngle(a: number, b: number, k: number) {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * k;
}

/**
 * Where everything is at shared time `ms`. `beaten`: the raid this player saw beaten off, and when (shared ms):
 * the ship leaves early. `forced`: a raid forced for testing.
 */
export function raidScene(ms: number, seed: number, heightAt: (x: number, z: number) => number, beaten: { id: number; at: number } | null, forced: Raid | null = null): RaidScene | null {
  let ph: { raid: Raid; phase: "warning" | "raid" | "leaving" } | null;
  if (forced) {
    ph = ms < forced.start ? { raid: forced, phase: "warning" } : ms <= forced.end ? { raid: forced, phase: "raid" } : ms <= forced.end + RAID_LEAVING ? { raid: forced, phase: "leaving" } : null;
    if (ms < forced.start - RAID_WARNING) ph = null;
  } else ph = raidPhaseAt(ms, seed);
  if (!ph) return null;
  const { raid } = ph;
  let phase = ph.phase;
  let leaveAt = raid.end;
  if (beaten && beaten.id === raid.id && phase !== "warning") {
    leaveAt = Math.min(leaveAt, beaten.at);
    if (ms > leaveAt) phase = "leaving";
  }
  if (phase === "leaving" && ms > leaveAt + RAID_LEAVING) return null;
  const t = raid.target;
  const g = geoOf(t, heightAt);
  const [ax, az] = t.anchor;
  const inYaw = Math.atan2(g.ux, g.uz); // bow toward the shore (the landing boat)
  const outYaw = Math.atan2(g.ox, g.oz); // the ship's way out to sea
  const sailIn = Math.atan2(-g.ox, -g.oz);
  const broadside = inYaw + Math.PI / 2;
  let ship: Pose | null = null, boat: Pose | null = null, ashore = false;
  if (phase === "warning") {
    // sailing in, slowing as she nears the anchorage, then swinging broadside to the shore
    const s = Math.max(0, 1 - (raid.start - ms) / RAID_WARNING);
    const d = APPROACH * Math.pow(1 - s, 1.5);
    ship = { x: ax + g.ox * d, z: az + g.oz * d, yaw: lerpAngle(sailIn, broadside, ease((s - 0.82) / 0.18)) };
  } else if (phase === "raid") {
    ship = { x: ax, z: az, yaw: broadside };
    const f = (ms - raid.start) / 1000 / ROW_SECS;
    if (f < 1) {
      const k = ease(f);
      boat = { x: g.launch[0] + (g.beach[0] - g.launch[0]) * k, z: g.launch[1] + (g.beach[1] - g.launch[1]) * k, yaw: inYaw };
    } else {
      boat = { x: g.beach[0], z: g.beach[1], yaw: inYaw };
      ashore = true;
    }
  } else {
    // the boat rows back, then she turns for the open sea and is gone
    const e = (ms - leaveAt) / RAID_LEAVING;
    const fb = ((ms - leaveAt) / 1000) / ROW_SECS;
    if (fb < 1) {
      const k = ease(fb);
      boat = { x: g.beach[0] + (g.launch[0] - g.beach[0]) * k, z: g.beach[1] + (g.launch[1] - g.beach[1]) * k, yaw: inYaw + Math.PI };
    }
    // (she waits for her boat, then comes about and makes sail)
    const back = (ROW_SECS * 1000) / RAID_LEAVING;
    const d = APPROACH * Math.pow(Math.max(0, e - back) / (1 - back), 1.6);
    ship = { x: ax + g.ox * d, z: az + g.oz * d, yaw: lerpAngle(broadside, outYaw, ease((e - back * 0.7) / 0.2)) };
    ashore = true;
  }
  return { raid, phase, secsToStart: Math.max(0, (raid.start - ms) / 1000), ship, boat, ashore, dry: g.dry, land: t.land };
}
