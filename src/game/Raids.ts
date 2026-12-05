// Pirate raids: a schedule derived from the shared world clock, so every player in a world sees the same raid on
// the same town at the same moment. A raid lasts a few minutes: a pirate ship drops anchor offshore and a landing
// party storms the beach.
export interface RaidTarget {
  name: string;
  /** where the landing party comes ashore */
  land: [number, number];
  /** where the raiding ship anchors */
  anchor: [number, number];
}

export const RAID_TARGETS: RaidTarget[] = [
  { name: "An Vĩnh", land: [-44, 70], anchor: [-60, 140] },
  { name: "Cửa Đại", land: [-1100, -215], anchor: [-1010, -260] },
  { name: "Quảng Ngãi", land: [-1585, -262], anchor: [-1560, -215] },
  { name: "Đảo Bé", land: [-286, -215], anchor: [-286, -150] },
];

const SLOT = 15 * 60 * 1000; // a raid may start every 15 minutes...
const LENGTH = 5 * 60 * 1000; // ...and lasts 5

function hash(a: number, b: number) {
  const s = Math.sin(a * 91.7 + b * 47.3) * 43758.5453;
  return s - Math.floor(s);
}

export interface Raid {
  id: number;
  target: RaidTarget;
  start: number;
  end: number;
}

/** How long before a raid its sails are sighted (the raid starts a minute into its slot). */
export const RAID_WARNING = 60_000;
/** After a raid the ship weighs anchor and sails off for this long. */
export const RAID_LEAVING = 45_000;

/** Slot `i`'s raid (whether or not it's on now), or null if that slot has none. */
function slotRaid(i: number, seed: number): Raid | null {
  if (hash(seed, i) > 0.45) return null; // about 45% of slots have a raid
  const start = i * SLOT + RAID_WARNING; // a minute in, so the warning has time to spread
  return { id: i, target: RAID_TARGETS[Math.floor(hash(i, seed + 7) * RAID_TARGETS.length)], start, end: start + LENGTH };
}

/** The raid going on at `ms` (null if none). */
export function raidAt(ms: number, seed: number): Raid | null {
  const r = slotRaid(Math.floor(ms / SLOT), seed);
  return r && ms >= r.start && ms <= r.end ? r : null;
}

/**
 * The raid whose sails are in sight at `ms`: "warning" in the minute before it starts (the ship sailing in),
 * "raid" while it's on, "leaving" while the ship sails off afterwards. Null when the sea is clear.
 */
export function raidPhaseAt(ms: number, seed: number): { raid: Raid; phase: "warning" | "raid" | "leaving" } | null {
  const r = slotRaid(Math.floor(ms / SLOT), seed);
  if (!r) return null;
  if (ms < r.start) return { raid: r, phase: "warning" };
  if (ms <= r.end) return { raid: r, phase: "raid" };
  if (ms <= r.end + RAID_LEAVING) return { raid: r, phase: "leaving" };
  return null;
}
