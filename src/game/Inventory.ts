import { ITEMS, isItem, sanitizeInv, type ItemId } from "../../shared/items";
import { prefGet, prefSet } from "../net/identity";

export const HOTBAR_SLOTS = 6;

/**
 * The player's items (synced to the world server as a whole inventory on each change) plus a client-side hotbar:
 * which item sits in which of the 6 slots and which slot is selected (kept per browser).
 */
export class Inventory {
  items: Partial<Record<ItemId, number>> = {};
  hotbar: (ItemId | null)[] = Array(HOTBAR_SLOTS).fill(null);
  selected = 0;
  onChange: () => void = () => {};

  constructor(
    initial: Record<string, number> | undefined,
    private send: (inv: Record<string, number>) => void,
  ) {
    this.items = sanitizeInv(initial ?? {}) ?? {};
    try {
      const saved = JSON.parse(prefGet("hotbar") ?? "[]") as unknown[];
      saved.slice(0, HOTBAR_SLOTS).forEach((v, i) => (this.hotbar[i] = isItem(v) ? v : null));
    } catch {
      /* default layout */
    }
    this.selected = Math.min(HOTBAR_SLOTS - 1, Math.max(0, Number(prefGet("hotbar_sel") ?? 0) || 0));
    this.tidy();
  }

  count(id: ItemId) {
    return this.items[id] ?? 0;
  }

  /** Item in the selected hotbar slot (if you still have it). */
  get held(): ItemId | null {
    const id = this.hotbar[this.selected];
    return id && this.count(id) > 0 ? id : null;
  }

  /** Put tool `id` into hotbar slot `slot` (moving it if it's already elsewhere). */
  equip(id: ItemId, slot = this.selected) {
    if (this.count(id) <= 0 || ITEMS[id].kind !== "tool") return;
    const was = this.hotbar.indexOf(id);
    if (was >= 0) this.hotbar[was] = this.hotbar[slot];
    this.hotbar[slot] = id;
    this.selected = slot;
    prefSet("hotbar", JSON.stringify(this.hotbar));
    prefSet("hotbar_sel", String(slot));
    this.onChange();
  }

  private toldFull = new Set<ItemId>();
  /** set when a tool was added but every hotbar slot is taken */
  onHotbarFull: (id: ItemId) => void = () => {};

  select(i: number) {
    this.selected = ((i % HOTBAR_SLOTS) + HOTBAR_SLOTS) % HOTBAR_SLOTS;
    prefSet("hotbar_sel", String(this.selected));
    this.onChange();
  }

  add(id: ItemId, n = 1): number {
    const have = this.count(id);
    const next = Math.min(ITEMS[id].stack, have + n);
    if (next === have) return 0;
    this.items[id] = next;
    this.commit();
    return next - have;
  }

  remove(id: ItemId, n = 1): boolean {
    if (this.count(id) < n) return false;
    const left = this.count(id) - n;
    if (left > 0) this.items[id] = left;
    else delete this.items[id];
    this.commit();
    return true;
  }

  /** Drop slots for items you no longer have; put new tools in the first free slots (materials stay in the bag). */
  private tidy() {
    this.hotbar = this.hotbar.map((id) => (id && this.count(id) > 0 && ITEMS[id].kind === "tool" ? id : null));
    const owned = (Object.keys(this.items) as ItemId[]).filter((id) => ITEMS[id].kind === "tool");
    for (const id of owned) {
      if (this.hotbar.includes(id)) continue;
      const free = this.hotbar.indexOf(null);
      if (free < 0) {
        if (!this.toldFull.has(id)) this.onHotbarFull(id); // say it once per tool, not on every change
        this.toldFull.add(id);
        continue;
      }
      this.hotbar[free] = id;
    }
    prefSet("hotbar", JSON.stringify(this.hotbar));
  }

  private commit() {
    this.tidy();
    this.send({ ...(this.items as Record<string, number>) });
    this.onChange();
  }
}
