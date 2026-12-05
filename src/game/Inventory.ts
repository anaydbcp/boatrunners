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
  /** selected hotbar slot, or -1 for empty hands */
  selected = 0;
  /** the bag's order (drag to rearrange); items not listed go at the end */
  order: ItemId[] = [];
  /** tools the player took off the hotbar on purpose (don't auto-equip them again) */
  private stowed = new Set<ItemId>();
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
    this.selected = Math.min(HOTBAR_SLOTS - 1, Math.max(-1, Number(prefGet("hotbar_sel") ?? 0) || 0));
    try {
      this.order = (JSON.parse(prefGet("bag_order") ?? "[]") as unknown[]).filter(isItem);
      this.stowed = new Set((JSON.parse(prefGet("bag_stowed") ?? "[]") as unknown[]).filter(isItem));
    } catch {
      /* default order */
    }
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

  /** Put tool `id` into hotbar slot `slot` (moving it if it's already elsewhere; what was there swaps into its old slot). */
  equip(id: ItemId, slot = this.selected, select = true) {
    if (slot < 0) slot = Math.max(0, this.hotbar.findIndex((h) => !h || this.count(h) <= 0));
    if (this.count(id) <= 0 || ITEMS[id].kind !== "tool") return;
    const was = this.hotbar.indexOf(id);
    if (was >= 0) this.hotbar[was] = this.hotbar[slot];
    else if (this.hotbar[slot]) this.stowed.add(this.hotbar[slot]!); // bumped back into the bag
    this.hotbar[slot] = id;
    this.stowed.delete(id);
    if (select) this.selected = slot;
    this.saveLayout();
    this.onChange();
  }

  /** Swap two hotbar slots (drag one onto another). */
  swapSlots(a: number, b: number) {
    if (a === b) return;
    [this.hotbar[a], this.hotbar[b]] = [this.hotbar[b], this.hotbar[a]];
    if (this.selected === a) this.selected = b;
    else if (this.selected === b) this.selected = a;
    this.saveLayout();
    this.onChange();
  }

  /** Take a tool off the hotbar and keep it in the bag. */
  unequip(slot: number) {
    const id = this.hotbar[slot];
    if (!id) return;
    this.hotbar[slot] = null;
    this.stowed.add(id);
    this.saveLayout();
    this.onChange();
  }

  /** Everything in the bag (not the purse), in the player's order. */
  bagItems(): ItemId[] {
    const owned = (Object.keys(this.items) as ItemId[]).filter((id) => ITEMS[id].kind !== "currency" && this.count(id) > 0);
    const known = this.order.filter((id) => owned.includes(id));
    return [...known, ...owned.filter((id) => !known.includes(id))];
  }

  /** Move `id` to just before `before` in the bag (or to the end). */
  moveInBag(id: ItemId, before: ItemId | null) {
    if (id === before) return;
    const list = this.bagItems().filter((x) => x !== id);
    const at = before ? list.indexOf(before) : -1;
    list.splice(at < 0 ? list.length : at, 0, id);
    this.order = list;
    this.saveLayout();
    this.onChange();
  }

  private saveLayout() {
    prefSet("hotbar", JSON.stringify(this.hotbar));
    prefSet("hotbar_sel", String(this.selected));
    prefSet("bag_order", JSON.stringify(this.order));
    prefSet("bag_stowed", JSON.stringify([...this.stowed]));
  }

  private toldFull = new Set<ItemId>();
  /** set when a tool was added but every hotbar slot is taken */
  onHotbarFull: (id: ItemId) => void = () => {};

  /** Select slot `i` (wrapping round), or -1 to put everything away (empty hands). */
  select(i: number) {
    this.selected = i === -1 ? -1 : ((i % HOTBAR_SLOTS) + HOTBAR_SLOTS) % HOTBAR_SLOTS;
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

  /** The server's word for the whole bag (a gift arrived): take it as it is. */
  replace(items: Record<string, number>) {
    for (const k of Object.keys(this.items)) delete (this.items as Record<string, number>)[k];
    for (const [k, n] of Object.entries(items)) if (k in ITEMS && n > 0) (this.items as Record<string, number>)[k] = n;
    this.commit();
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
      if (this.hotbar.includes(id) || this.stowed.has(id)) continue;
      const free = this.hotbar.indexOf(null);
      if (free < 0) {
        if (!this.toldFull.has(id)) this.onHotbarFull(id); // say it once per tool, not on every change
        this.toldFull.add(id);
        continue;
      }
      this.hotbar[free] = id;
    }
    for (const id of this.stowed) if (this.count(id) <= 0) this.stowed.delete(id); // used up / sold: a new one is new
    this.saveLayout();
  }

  private commit() {
    this.tidy();
    this.send({ ...(this.items as Record<string, number>) });
    this.onChange();
  }
}
