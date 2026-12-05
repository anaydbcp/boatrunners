// Item catalog shared by client and server (dependency-free). Inventory = Record<itemId, count>.
export type ItemKind = "tool" | "material" | "food" | "currency" | "stat";

export interface ItemDef {
  name: string;
  icon: string; // emoji glyph until we have rendered icons
  kind: ItemKind;
  stack: number; // max per inventory entry
  desc: string;
}

export const ITEMS = {
  // tools (hold in the hotbar; right mouse uses binoculars / reads the map, left mouse casts the rod)
  compass: { name: "Compass", icon: "🧭", kind: "tool", stack: 1, desc: "Press E to hold it up: the red tip points north." },
  binoculars: { name: "Binoculars", icon: "🔭", kind: "tool", stack: 1, desc: "Press E (or right click) to raise them and look far away." },
  axe: { name: "Axe", icon: "🪓", kind: "tool", stack: 1, desc: "Hold it to chop trees, bamboo and palms (E or left click)." },
  pickaxe: { name: "Pickaxe", icon: "⛏️", kind: "tool", stack: 1, desc: "Hold it to break rocks and mine iron ore (E or left click)." },
  map: { name: "Map", icon: "🗺️", kind: "tool", stack: 1, desc: "Left click to read it. Your travels go on it when you chart them at a cartography table." },
  fishing_rod: { name: "Fishing rod", icon: "🎣", kind: "tool", stack: 1, desc: "Left click near deep water to cast; click again when it bites." },
  lantern: { name: "Lantern", icon: "🏮", kind: "tool", stack: 1, desc: "Lights your way at night while you hold it." },
  hammer: { name: "Builder's hammer", icon: "🔨", kind: "tool", stack: 1, desc: "Hold it and right click to open your blueprints; left click to build." },
  spear: { name: "Spear", icon: "🔱", kind: "tool", stack: 1, desc: "Left click to thrust. Reaches nearly twice as far as a sword, but hits lighter and must be aimed. Good against sharks from a boat." },
  sword: { name: "Iron sword", icon: "🗡️", kind: "tool", stack: 1, desc: "Left click to slash. Hits nearly twice as hard as a spear, in a wide cut, but you have to get close." },
  basket_boat: { name: "Thúng chai (basket boat)", icon: "🧺", kind: "tool", stack: 1, desc: "A round woven boat. Hold it and right click at the water's edge to launch it." },
  sail: { name: "Sail", icon: "⛵", kind: "tool", stack: 1, desc: "Hold it next to your rowboat and press E to rig it: your rowboat goes much faster." },
  sailboat: { name: "Sailboat", icon: "⛵", kind: "tool", stack: 1, desc: "A small sailing boat. Hold it and right click at the water's edge to launch it." },
  sickle: { name: "Sickle", icon: "🌙", kind: "tool", stack: 1, desc: "Hold it and press E in a mainland rice paddy to harvest the rice." },
  bamboo_rod: { name: "Bamboo rod", icon: "🎋", kind: "tool", stack: 1, desc: "A springy rod from Hòn Tre bamboo: quicker bites, bigger fish." },
  // gathered (E on trees, rocks, bushes, tall plants)
  wood: { name: "Wood", icon: "🪵", kind: "material", stack: 99, desc: "From trees." },
  stone: { name: "Stone", icon: "🪨", kind: "material", stack: 99, desc: "From boulders." },
  iron_ore: { name: "Iron ore", icon: "⛏️", kind: "material", stack: 99, desc: "Found in the dark volcanic rock of the cliffs." },
  fiber: { name: "Fiber", icon: "🌾", kind: "material", stack: 99, desc: "Stripped from the red-leaved bushes." },
  berries: { name: "Berries", icon: "🫐", kind: "food", stack: 99, desc: "From flowering bushes. Also makes ink." },
  bamboo: { name: "Bamboo", icon: "🎍", kind: "material", stack: 99, desc: "Grows on Hòn Tre, the bamboo island to the south-east, and along the mainland rivers." },
  rice: { name: "Paddy rice", icon: "🎑", kind: "food", stack: 99, desc: "Cut from the mainland paddies with a sickle. Cook it at a hearth." },
  garlic: { name: "Lý Sơn garlic", icon: "🧄", kind: "food", stack: 99, desc: "Pulled from the garlic fields of Lý Sơn. The mainland pays well for it." },
  meat: { name: "Boar meat", icon: "🍖", kind: "food", stack: 99, desc: "From wild boars. The market pays well." },
  hide: { name: "Boar hide", icon: "🟫", kind: "material", stack: 99, desc: "Tough leather from wild boars." },
  shark_tooth: { name: "Shark tooth", icon: "🦷", kind: "material", stack: 99, desc: "A trophy from the deep water." },
  coconut: { name: "Coconut", icon: "🥥", kind: "food", stack: 99, desc: "From the palms of Bãi San Hô and the beaches." },
  pearl: { name: "Pearl", icon: "🦪", kind: "material", stack: 99, desc: "Rare, from the oyster beds on Hòn Đen's black shore." },
  // crafted
  rope: { name: "Rope", icon: "🪢", kind: "material", stack: 99, desc: "Twisted from fiber." },
  paper: { name: "Paper", icon: "📜", kind: "material", stack: 99, desc: "Pressed from fiber and wood pulp." },
  iron_ingot: { name: "Iron ingot", icon: "🔩", kind: "material", stack: 99, desc: "Smelted at a smithing table." },
  hook: { name: "Fish hook", icon: "🪝", kind: "material", stack: 20, desc: "Forged from iron." },
  cannonball: { name: "Cannonball", icon: "⚫", kind: "material", stack: 99, desc: "Shot for a ship's cannons. One goes in each gun you fire." },
  // the catch
  fish: { name: "Mackerel", icon: "🐟", kind: "food", stack: 99, desc: "Common near the shore." },
  squid: { name: "Squid", icon: "🦑", kind: "food", stack: 99, desc: "Lý Sơn is famous for it. Deeper water." },
  tuna: { name: "Tuna", icon: "🐠", kind: "food", stack: 20, desc: "A rare catch far out at sea." },
  snakehead: { name: "Snakehead (cá lóc)", icon: "🐟", kind: "food", stack: 99, desc: "A fierce freshwater fish of the mainland rivers and lakes." },
  catfish: { name: "Catfish (cá trê)", icon: "🐡", kind: "food", stack: 99, desc: "Whiskered and slow, from the muddy river bottoms." },
  // cooked at a hearth
  com: { name: "Cơm (cooked rice)", icon: "🍚", kind: "food", stack: 99, desc: "Rice cooked over a hearth. The islanders pay well for it." },
  grilled_fish: { name: "Cá nướng (grilled fish)", icon: "🍢", kind: "food", stack: 99, desc: "Fish grilled over a hearth with a little salt." },
  // money and progress
  coin: { name: "Đồng", icon: "🪙", kind: "currency", stack: 9999, desc: "Earned from quests and the market." },
  renown: { name: "Guild renown", icon: "⭐", kind: "stat", stack: 9999, desc: "Quests completed for the An Vĩnh guild." },
} as const satisfies Record<string, ItemDef>;

export type ItemId = keyof typeof ITEMS;

export function isItem(v: unknown): v is ItemId {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(ITEMS, v);
}

export type Station = "crafting" | "smithing" | "cartography" | "cooking";

export interface Recipe {
  id: string;
  station: Station;
  out: ItemId;
  n: number;
  inputs: Partial<Record<ItemId, number>>;
}

/** Fiber/wood/stone → rope, paper & maps (crafting), iron (smithing) → hooks/lanterns. (Cartography tables chart your travels.) */
export const RECIPES: Recipe[] = [
  { id: "rope", station: "crafting", out: "rope", n: 1, inputs: { fiber: 3 } },
  { id: "paper", station: "crafting", out: "paper", n: 2, inputs: { fiber: 2, wood: 1 } },
  { id: "fishing_rod", station: "crafting", out: "fishing_rod", n: 1, inputs: { wood: 2, rope: 1, hook: 1 } },
  { id: "bamboo_rod", station: "crafting", out: "bamboo_rod", n: 1, inputs: { bamboo: 3, rope: 1, hook: 1 } },
  { id: "axe", station: "crafting", out: "axe", n: 1, inputs: { wood: 2, stone: 2 } },
  { id: "pickaxe", station: "crafting", out: "pickaxe", n: 1, inputs: { wood: 2, stone: 3 } },
  { id: "hammer", station: "crafting", out: "hammer", n: 1, inputs: { wood: 2, iron_ingot: 1 } },
  { id: "spear", station: "crafting", out: "spear", n: 1, inputs: { wood: 2, iron_ingot: 1, rope: 1 } },
  { id: "sword", station: "smithing", out: "sword", n: 1, inputs: { iron_ingot: 3, wood: 1, hide: 1 } },
  { id: "iron_ingot", station: "smithing", out: "iron_ingot", n: 1, inputs: { iron_ore: 2, wood: 1 } },
  { id: "hook", station: "smithing", out: "hook", n: 2, inputs: { iron_ingot: 1 } },
  { id: "cannonball", station: "smithing", out: "cannonball", n: 4, inputs: { iron_ingot: 1 } },
  { id: "lantern", station: "smithing", out: "lantern", n: 1, inputs: { iron_ingot: 1, fiber: 2, stone: 1 } },
  { id: "compass", station: "smithing", out: "compass", n: 1, inputs: { iron_ingot: 1, stone: 1 } },
  { id: "map", station: "crafting", out: "map", n: 1, inputs: { paper: 2, berries: 1 } },
  { id: "sail", station: "crafting", out: "sail", n: 1, inputs: { fiber: 10, rope: 2, wood: 3 } },
  { id: "sailboat", station: "crafting", out: "sailboat", n: 1, inputs: { wood: 24, rope: 4, fiber: 8, iron_ingot: 1 } },
  { id: "basket_boat", station: "crafting", out: "basket_boat", n: 1, inputs: { bamboo: 8, rope: 2, wood: 1 } },
  { id: "sickle", station: "smithing", out: "sickle", n: 1, inputs: { iron_ingot: 1, wood: 1 } },
  { id: "com", station: "cooking", out: "com", n: 2, inputs: { rice: 3, wood: 1 } },
  { id: "grilled_fish", station: "cooking", out: "grilled_fish", n: 1, inputs: { fish: 1, wood: 1 } },
  { id: "grilled_snakehead", station: "cooking", out: "grilled_fish", n: 2, inputs: { snakehead: 1, garlic: 1, wood: 1 } },
];

export const STATION_NAMES: Record<Station, string> = { crafting: "Crafting table", smithing: "Smithing table", cartography: "Cartography table", cooking: "Hearth" };

/** An Vĩnh market: what the fishmonger pays, and what she sells. */
export const SELL_PRICES: Partial<Record<ItemId, number>> = {
  fish: 4, squid: 9, tuna: 30, berries: 1, iron_ore: 3, wood: 1, stone: 1, bamboo: 3, coconut: 5, pearl: 60, meat: 8, hide: 6, shark_tooth: 25,
  // the island grows no rice and has no rivers: mainland food fetches a premium here
  rice: 6, com: 11, garlic: 3, grilled_fish: 8, snakehead: 13, catfish: 10,
};
export const BUY_PRICES: Partial<Record<ItemId, number>> = { axe: 20, pickaxe: 25, hook: 12, rope: 5, paper: 4, lantern: 40, fishing_rod: 35, compass: 25, spear: 45, hammer: 30, sickle: 25, cannonball: 4 };

export type MarketId = "anvinh" | "quangngai";
/** Each market has its own prices: carry goods across the strait to profit (trade routes). */
export const MARKETS: Record<MarketId, { name: string; note: string; sell: Partial<Record<ItemId, number>>; buy: Partial<Record<ItemId, number>> }> = {
  anvinh: { name: "An Vĩnh market", note: "Island prices: rice, cooked food and river fish from the mainland sell high here.", sell: SELL_PRICES, buy: BUY_PRICES },
  quangngai: {
    name: "Quảng Ngãi market",
    note: "Mainland prices: Lý Sơn garlic, squid and sea trophies sell high here; rice and river fish are cheap.",
    sell: { fish: 3, squid: 15, tuna: 42, berries: 1, iron_ore: 4, wood: 1, stone: 1, bamboo: 1, coconut: 3, pearl: 85, meat: 6, hide: 8, shark_tooth: 35, rice: 2, com: 5, garlic: 12, grilled_fish: 6, snakehead: 5, catfish: 4 },
    buy: { axe: 15, pickaxe: 20, sail: 45, sailboat: 160, basket_boat: 55, sickle: 15, iron_ingot: 9, hook: 10, rope: 4, paper: 3, lantern: 34, fishing_rod: 30, compass: 22, hammer: 24, rice: 4 },
  },
};

/**
 * What a single market stall deals in: a slice of its market's price list (buy and sell). A stall without a trade is
 * the whole market.
 */
export type TradeId = "fish" | "produce" | "iron" | "chandler" | "curios";
export const TRADES: Record<TradeId, { name: string; note: string; items: ItemId[] }> = {
  fish: { name: "Fishmonger", note: "Cá tươi: the catch of the day, and hooks and rods to catch more.", items: ["fish", "squid", "tuna", "snakehead", "catfish", "grilled_fish", "shark_tooth", "hook", "fishing_rod"] },
  produce: { name: "Rice & produce", note: "Gạo và rau: rice, garlic, fruit and meat, bought and sold by the basket.", items: ["rice", "com", "garlic", "berries", "coconut", "meat", "sickle"] },
  iron: { name: "Ironmonger", note: "Lò rèn: ore in, tools and iron out.", items: ["iron_ore", "iron_ingot", "axe", "pickaxe", "sickle", "hook", "hammer", "cannonball", "stone"] },
  chandler: { name: "Ship's chandler", note: "Tạp hóa: rope, sails, lanterns, charts and boats for the voyage.", items: ["rope", "paper", "lantern", "compass", "sail", "sailboat", "basket_boat", "wood", "bamboo", "hide"] },
  curios: { name: "Pearls & curios", note: "Đồ quý: pearls, trophies and fine leather, at a jeweller's prices.", items: ["pearl", "shark_tooth", "hide", "tuna", "lantern", "compass"] },
};

/** Eating: health restored, and (cooked food) seconds of being "well fed" (faster healing). */
export const FOOD: Partial<Record<ItemId, { heal: number; fed?: number }>> = {
  com: { heal: 35, fed: 180 },
  grilled_fish: { heal: 40, fed: 180 },
  coconut: { heal: 12 },
  tuna: { heal: 12 },
  meat: { heal: 8 },
  squid: { heal: 8 },
  fish: { heal: 6 },
  snakehead: { heal: 6 },
  catfish: { heal: 6 },
  berries: { heal: 4 },
  garlic: { heal: 3 },
  rice: { heal: 2 },
};

/** Guild ranks by renown (quests completed). */
export const RANKS: [number, string][] = [
  [0, "Newcomer"],
  [3, "Deckhand"],
  [8, "Fisher"],
  [15, "Navigator"],
  [25, "Captain"],
  [40, "Admiral of Lý Sơn"],
];
export function rankFor(renown: number): string {
  let r = RANKS[0][1];
  for (const [n, name] of RANKS) if (renown >= n) r = name;
  return r;
}

/** What every new player starts with. */
export const STARTER_INV: Partial<Record<ItemId, number>> = { compass: 1, binoculars: 1, map: 1 };

/** Validate an inventory from the wire: known items only, whole counts within each item's stack size. */
export function sanitizeInv(v: unknown): Partial<Record<ItemId, number>> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Partial<Record<ItemId, number>> = {};
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
    if (!isItem(k) || typeof n !== "number" || !Number.isInteger(n) || n < 0) return null;
    if (n > 0) out[k] = Math.min(n, ITEMS[k].stack);
  }
  return out;
}
