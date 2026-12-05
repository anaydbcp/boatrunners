// Player-built structures (citybuilding). Shared by client and server (dependency-free).
import type { ItemId, Station } from "./items";

export interface Blueprint {
  name: string;
  icon: string;
  desc: string;
  cost: Partial<Record<ItemId, number>>;
  /** footprint radius (m) for spacing checks */
  r: number;
  /** placed over shallow water instead of on land */
  water?: boolean;
  /** works as a crafting station */
  station?: Station;
  /** a home: brings a settler */
  home?: boolean;
  /** placed by the world (towns), not offered in the blueprint list */
  hidden?: boolean;
}

export const BLUEPRINTS = {
  fence: { name: "Fence", icon: "🪵", desc: "A length of wooden fence.", cost: { wood: 1 }, r: 1.1 },
  hearth: { name: "Hearth", icon: "🍲", desc: "A cooking fire with a pot: cook rice and grill fish.", cost: { stone: 6, wood: 3, iron_ingot: 1 }, r: 1.2, station: "cooking" },
  lamp: { name: "Lamp post", icon: "🔥", desc: "A torch on an iron post that burns all night.", cost: { wood: 1, iron_ingot: 1 }, r: 0.6 },
  stall: { name: "Market stall", icon: "⛺", desc: "A canvas stall for the square.", cost: { wood: 6, fiber: 4 }, r: 1.8 },
  garden: { name: "Garden plot", icon: "🌱", desc: "A fenced bed of berry bushes. Harvest it with E.", cost: { wood: 2, fiber: 2, berries: 2 }, r: 1.8 },
  workbench: { name: "Workbench", icon: "🛠", desc: "A crafting table you can use anywhere.", cost: { wood: 6, iron_ingot: 1 }, r: 1.4, station: "crafting" },
  anvil: { name: "Anvil", icon: "⚒", desc: "A smithing station.", cost: { stone: 6, iron_ingot: 4 }, r: 1.3, station: "smithing" },
  maptable: { name: "Map table", icon: "✎", desc: "A cartography station: sit down to chart your travels onto your map.", cost: { wood: 6, paper: 2 }, r: 1.6, station: "cartography" },
  noticeboard: { name: "Notice board", icon: "📋", desc: "A guild notice board.", cost: { wood: 4 }, r: 1.2, hidden: true },
  trap: { name: "Fish trap (lờ)", icon: "🪤", desc: "A bamboo trap staked in a river or shallow sea. Come back later and empty it with E.", cost: { bamboo: 4, rope: 1 }, r: 0.9, water: true },
  dock: { name: "Dock section", icon: "⚓", desc: "4 m of jetty over shallow water. Line them up to reach a mooring.", cost: { wood: 4 }, r: 1.9, water: true },
  hut: { name: "Cottage", icon: "🏠", desc: "A small one-room home. A settler will move in.", cost: { wood: 20, stone: 12, fiber: 6 }, r: 3.6, home: true },
  house: { name: "Townhouse", icon: "🏘", desc: "A two-storey home. A family will move in.", cost: { wood: 34, stone: 20, iron_ingot: 2, bamboo: 4 }, r: 4.6, home: true },
} as const satisfies Record<string, Blueprint>;

export type BlueprintId = keyof typeof BLUEPRINTS;

export function isBlueprint(v: unknown): v is BlueprintId {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(BLUEPRINTS, v);
}

export interface Structure {
  id: string;
  kind: BlueprintId;
  x: number;
  z: number;
  yaw: number;
  owner: string;
}

export const MAX_STRUCTURES = 400;

/** Same table, typed as plain Blueprints (so optional fields like `water` can be read on any entry). */
export const BP = BLUEPRINTS as Record<BlueprintId, Blueprint>;
