// The journal (sổ tay): everything you've found in this world — places, things you've held (catches, crops,
// crafts), animals you've seen up close, and what you've built — with a few coins for each first discovery.
import { BLUEPRINTS, type BlueprintId } from "../../shared/buildings";
import { ITEMS, type ItemId } from "../../shared/items";
import { prefGet, prefSet } from "../net/identity";
import { NAMED_AREAS } from "../world/island";
import { Panel } from "../ui/GuildPanels";
import { esc } from "../ui/Hud";
import type { Inventory } from "./Inventory";

export type JournalCat = "places" | "finds" | "animals" | "built";

const ANIMALS: Record<string, { name: string; icon: string }> = {
  buffalo: { name: "Water buffalo (trâu)", icon: "🐃" },
  boar: { name: "Wild boar (heo rừng)", icon: "🐗" },
  shark: { name: "Shark", icon: "🦈" },
  egret: { name: "Little egret (cò trắng)", icon: "🕊️" },
  pirate: { name: "Pirate", icon: "🏴‍☠️" },
  skeleton: { name: "Drowned crewman", icon: "💀" },
};
const PLACE_NAMES = [...new Set(NAMED_AREAS.map((a) => a.name))];
const FIND_IDS = (Object.keys(ITEMS) as ItemId[]).filter((id) => id !== "coin" && id !== "renown");
const REWARD: Record<JournalCat, number> = { places: 5, finds: 2, animals: 5, built: 3 };
const TITLES: Record<JournalCat, string> = { places: "Places", finds: "Finds", animals: "Wildlife", built: "Built" };

export class Journal {
  private seen: Record<JournalCat, Set<string>> = { places: new Set(), finds: new Set(), animals: new Set(), built: new Set() };
  private key: string;
  onToast: (msg: string) => void = () => {};

  constructor(
    worldId: string,
    private inv: Inventory,
  ) {
    this.key = `journal_${worldId}`;
    try {
      const s = JSON.parse(prefGet(this.key) ?? "{}");
      for (const c of Object.keys(this.seen) as JournalCat[]) if (Array.isArray(s[c])) this.seen[c] = new Set(s[c]);
    } catch {
      /* fresh */
    }
    // whatever you already carry counts, quietly (no reward for the starter kit)
    for (const id of FIND_IDS) if (inv.count(id) > 0) this.seen.finds.add(id);
    this.save();
  }

  has(cat: JournalCat, id: string) {
    return this.seen[cat].has(id);
  }

  /** Record a first discovery (returns true if it was new). */
  discover(cat: JournalCat, id: string): boolean {
    if (this.seen[cat].has(id)) return false;
    this.seen[cat].add(id);
    this.save();
    const r = REWARD[cat];
    this.inv.add("coin", r);
    this.onToast(`📓 New in your journal: ${this.label(cat, id)} · 🪙 +${r}`);
    return true;
  }

  /** Inventory changed: anything newly held is a find. */
  checkFinds() {
    for (const id of FIND_IDS) if (!this.seen.finds.has(id) && this.inv.count(id) > 0) this.discover("finds", id);
  }

  label(cat: JournalCat, id: string) {
    if (cat === "finds") return `${ITEMS[id as ItemId].icon} ${ITEMS[id as ItemId].name}`;
    if (cat === "animals") return `${ANIMALS[id]?.icon ?? "🐾"} ${ANIMALS[id]?.name ?? id}`;
    if (cat === "built") return `${BLUEPRINTS[id as BlueprintId].icon} ${BLUEPRINTS[id as BlueprintId].name}`;
    return `📍 ${id}`;
  }

  all(cat: JournalCat): string[] {
    if (cat === "places") return PLACE_NAMES;
    if (cat === "finds") return FIND_IDS;
    if (cat === "animals") return Object.keys(ANIMALS);
    return Object.keys(BLUEPRINTS);
  }

  total() {
    const cats = Object.keys(this.seen) as JournalCat[];
    return { have: cats.reduce((n, c) => n + this.seen[c].size, 0), of: cats.reduce((n, c) => n + this.all(c).length, 0) };
  }

  private save() {
    prefSet(this.key, JSON.stringify(Object.fromEntries((Object.keys(this.seen) as JournalCat[]).map((c) => [c, [...this.seen[c]]]))));
  }
}

/** J: the journal pages. */
export class JournalPanel extends Panel {
  constructor(
    parent: HTMLElement,
    private j: Journal,
  ) {
    super(parent);
  }
  protected render() {
    const t = this.j.total();
    const sections = (Object.keys(TITLES) as JournalCat[])
      .map((c) => {
        const all = this.j.all(c);
        const n = all.filter((id) => this.j.has(c, id)).length;
        const items = all.map((id) => (this.j.has(c, id) ? `<span class="jent">${esc(this.j.label(c, id))}</span>` : `<span class="jent unknown">？</span>`)).join("");
        return `<h3>${TITLES[c]} <span class="muted small">${n}/${all.length}</span></h3><div class="jgrid">${items}</div>`;
      })
      .join("");
    this.el.innerHTML = `<div class="panel journal"><h2>📓 Sổ tay · Journal</h2>
      <div class="muted small">${t.have} of ${t.of} discovered. Explore new places, catch and gather new things, get close to wildlife and build: every first discovery pays a few coins.</div>
      ${sections}<div class="row"><button data-act="close">Close <span class="key-hint">Esc</span></button></div></div>`;
    this.wire(() => {});
  }
}
