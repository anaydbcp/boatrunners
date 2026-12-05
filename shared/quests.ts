// Guild contracts on the An Vĩnh quest board. Each in-game day offers a fresh set of 3, picked deterministically
// from the pool by world + day, so everyone in a world sees the same board.
import type { ItemId } from "./items";

export interface QuestDef {
  id: string;
  title: string;
  /** what the board says */
  text: string;
  /** deliver: hand over items at the board · have: just own them (tools) · visit: reach a place, then report back */
  kind: "deliver" | "have" | "visit";
  item?: ItemId;
  n?: number;
  place?: { name: string; x: number; z: number; r: number };
  reward: number; // coins
}

export const QUEST_POOL: QuestDef[] = [
  { id: "mackerel", title: "Fish for the market", text: "The market is out of mackerel. Bring 4.", kind: "deliver", item: "fish", n: 4, reward: 30 },
  { id: "squid", title: "Squid season", text: "Lý Sơn squid is prized on the mainland. Bring 2.", kind: "deliver", item: "squid", n: 2, reward: 45 },
  { id: "tuna", title: "A big one", text: "A trader wants a tuna caught far out at sea.", kind: "deliver", item: "tuna", n: 1, reward: 90 },
  { id: "timber", title: "Timber for the shipwright", text: "Planks for a new boat: bring 10 wood.", kind: "deliver", item: "wood", n: 10, reward: 25 },
  { id: "stone", title: "Mend the seawall", text: "Storm damage at the harbour. Bring 8 stone.", kind: "deliver", item: "stone", n: 8, reward: 25 },
  { id: "ore", title: "Iron for the smithy", text: "The smith needs 4 iron ore from the dark cliff rock.", kind: "deliver", item: "iron_ore", n: 4, reward: 40 },
  { id: "rope", title: "Rigging", text: "Bring 3 rope for the fishing fleet.", kind: "deliver", item: "rope", n: 3, reward: 30 },
  { id: "berries", title: "Ink for the scribe", text: "The cartographer needs 6 berries for ink.", kind: "deliver", item: "berries", n: 6, reward: 15 },
  { id: "hooks", title: "Hooks for the fleet", text: "Smith 2 fish hooks and hand them in.", kind: "deliver", item: "hook", n: 2, reward: 40 },
  { id: "map", title: "Chart the island", text: "Make a map at a crafting table (paper and berry ink), then chart your travels on it at a cartography table.", kind: "have", item: "map", n: 1, reward: 35 },
  { id: "lantern", title: "Night watch", text: "Smith a lantern for the night watch.", kind: "have", item: "lantern", n: 1, reward: 35 },
  { id: "rod", title: "Learn to fish", text: "Craft your own fishing rod.", kind: "have", item: "fishing_rod", n: 1, reward: 25 },
  { id: "hangcau", title: "Survey Hang Câu", text: "Row to the sea cliffs at Hang Câu in the north-east and report back.", kind: "visit", place: { name: "Hang Câu", x: 182, z: -122, r: 40 }, reward: 40 },
  { id: "thoiloi", title: "Climb Thới Lới", text: "Climb to the crater of Núi Thới Lới and report back.", kind: "visit", place: { name: "Núi Thới Lới", x: 92, z: -34, r: 26 }, reward: 30 },
  { id: "gieng", title: "The old crater", text: "Walk to the Giếng Tiền crater in the west and report back.", kind: "visit", place: { name: "Giếng Tiền", x: -132, z: -22, r: 22 }, reward: 30 },
  { id: "be", title: "Sail to Đảo Bé", text: "Row across to the islet of Đảo Bé (An Bình) and report back.", kind: "visit", place: { name: "Đảo Bé", x: -286, z: -262, r: 60 }, reward: 60 },
  { id: "anhai", title: "Message for An Hải", text: "Carry word to the hamlet of An Hải in the east and report back.", kind: "visit", place: { name: "An Hải", x: 120, z: 62, r: 22 }, reward: 20 },
  { id: "hontre", title: "The bamboo island", text: "Row south-east to Hòn Tre and see its bamboo forest.", kind: "visit", place: { name: "Hòn Tre", x: 330, z: 330, r: 90 }, reward: 70 },
  { id: "honden", title: "The black isle", text: "Row south-west to Hòn Đen, the basalt island.", kind: "visit", place: { name: "Hòn Đen", x: -390, z: 290, r: 65 }, reward: 70 },
  { id: "atoll", title: "Coral and palms", text: "Find Bãi San Hô, the coral atoll far to the north-east.", kind: "visit", place: { name: "Bãi San Hô", x: 380, z: -360, r: 75 }, reward: 80 },
  { id: "mainland", title: "Word for Quảng Ngãi", text: "Row west across the strait to the mainland and find the market town of Quảng Ngãi, up the Trà Khúc.", kind: "visit", place: { name: "Quảng Ngãi", x: -1640, z: -330, r: 90 }, reward: 120 },
  { id: "lake", title: "The mountain lake", text: "Row up the Trà Khúc and its stream to Hồ Núi Ngang, the lake in the hills.", kind: "visit", place: { name: "Hồ Núi Ngang", x: -2700, z: 650, r: 160 }, reward: 160 },
  { id: "lagoon", title: "The salt lagoon", text: "Find Đầm An Khê, the lagoon behind the dunes north of the Trà Khúc.", kind: "visit", place: { name: "Đầm An Khê", x: -1400, z: -1150, r: 220 }, reward: 110 },
  { id: "nuian", title: "Climb Núi Ấn", text: "Climb Núi Ấn, the seal mountain above Quảng Ngãi, and look back to sea.", kind: "visit", place: { name: "Núi Ấn", x: -1780, z: -700, r: 40 }, reward: 130 },
  { id: "cuadai", title: "News for Cửa Đại", text: "Carry word to the fishing village of Cửa Đại, where the Trà Khúc meets the sea.", kind: "visit", place: { name: "Cửa Đại", x: -1130, z: -232, r: 40 }, reward: 90 },
  { id: "nuingang", title: "The hill hamlet", text: "Take the west road from Quảng Ngãi, over the bridge, to the hamlet of Núi Ngang by the lake.", kind: "visit", place: { name: "Núi Ngang", x: -2715, z: 400, r: 40 }, reward: 140 },
  { id: "chausa", title: "The old citadel", text: "Walk the road north-west from Quảng Ngãi to Thành Châu Sa, the walled citadel, and see its great hall.", kind: "visit", place: { name: "Thành Châu Sa", x: -2150, z: -700, r: 45 }, reward: 150 },
  { id: "bato", title: "Palace in the highlands", text: "Travel west past Núi Ngang into the hills to Phủ Ba Tơ, the highland palace and trading hub.", kind: "visit", place: { name: "Phủ Ba Tơ", x: -3200, z: 100, r: 45 }, reward: 220 },
  { id: "terraces", title: "The rice terraces", text: "Visit Nghĩa Hành and its rice terraces stepping down the hills.", kind: "visit", place: { name: "Nghĩa Hành", x: -2250, z: 120, r: 50 }, reward: 120 },
  { id: "pirates", title: "Scout the pirate isle", text: "Pirates hold Đảo Hải Tặc off the north coast. Sail close enough to see their fortress, and live to report it. (Bring a sword.)", kind: "visit", place: { name: "Đảo Hải Tặc", x: -800, z: -2300, r: 200 }, reward: 180 },
  { id: "com", title: "Rice for the island", text: "Lý Sơn grows no rice. Harvest it on the mainland, cook it at a hearth, and bring 3 cơm.", kind: "deliver", item: "com", n: 3, reward: 55 },
  { id: "snakehead", title: "River fish", text: "Catch 2 snakehead in the mainland rivers or lakes.", kind: "deliver", item: "snakehead", n: 2, reward: 50 },
  { id: "garlic", title: "Garlic harvest", text: "Help with the harvest: pull 5 garlic from the fields east of An Vĩnh.", kind: "deliver", item: "garlic", n: 5, reward: 25 },
  { id: "bamboo", title: "Bamboo for scaffolding", text: "Bring 6 bamboo from Hòn Tre.", kind: "deliver", item: "bamboo", n: 6, reward: 55 },
  { id: "coconut", title: "Coconut water", text: "Bring 4 coconuts for the market.", kind: "deliver", item: "coconut", n: 4, reward: 35 },
  { id: "boar", title: "Boar trouble", text: "Wild boars are raiding the fields. Bring 2 boar hides.", kind: "deliver", item: "hide", n: 2, reward: 60 },
  { id: "shark", title: "Shark's tooth", text: "A collector wants a shark tooth from the deep water.", kind: "deliver", item: "shark_tooth", n: 1, reward: 70 },
  { id: "pearl", title: "A pearl for the merchant", text: "A merchant from Huế wants a Hòn Đen pearl.", kind: "deliver", item: "pearl", n: 1, reward: 120 },
];

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The board's offer for `day` in `worldId`: 3 different contracts. */
export function dailyQuests(worldId: string, day: number): QuestDef[] {
  const pool = [...QUEST_POOL];
  const out: QuestDef[] = [];
  let h = hash(`${worldId}:${day}`);
  while (out.length < 3 && pool.length) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    out.push(pool.splice(h % pool.length, 1)[0]);
  }
  return out;
}
