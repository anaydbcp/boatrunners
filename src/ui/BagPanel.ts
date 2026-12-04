import { ITEMS, type ItemId, FOOD } from "../../shared/items";
import { iconHtml } from "../game/ItemModels";
import type { Inventory } from "../game/Inventory";
import { esc } from "./Hud";

/** What's being dragged: a bag tile or a hotbar slot. */
export type Drag = { from: "bag"; id: ItemId } | { from: "slot"; slot: number };
let dragging: Drag | null = null;
export const dragState = {
  get: () => dragging,
  set: (d: Drag | null) => (dragging = d),
};

/**
 * Your bag (Tab / I): every item as a tile, in your own order, opening just above the hotbar so the two read as
 * one inventory. Drag tiles to rearrange them; drag a tool onto a hotbar slot to put it in your hand there; drag a
 * hotbar slot back here to stow it. Click a tool to put it in the selected slot, click food to eat it.
 */
export class BagPanel {
  readonly el: HTMLElement;
  /** drag-and-drop wiring for the HUD hotbar (set by the game) */
  onToggle: (open: boolean) => void = () => {};
  onEat: (id: ItemId) => void = () => {};
  constructor(
    parent: HTMLElement,
    private inv: Inventory,
  ) {
    this.el = document.createElement("div");
    this.el.className = "bag hidden";
    parent.appendChild(this.el);
  }
  get visible() {
    return !this.el.classList.contains("hidden");
  }
  toggle(on = !this.visible) {
    if (on) this.render();
    this.el.classList.toggle("hidden", !on);
    this.onToggle(on);
  }

  render() {
    const inv = this.inv;
    const tiles = inv
      .bagItems()
      .map((id) => {
        const def = ITEMS[id];
        const slot = inv.hotbar.indexOf(id);
        const n = inv.count(id);
        const cls = ["tile", def.kind, slot >= 0 ? "equipped" : "", FOOD[id] ? "food" : ""].join(" ");
        return `<div class="${cls}" draggable="true" data-id="${id}" data-tip="${esc(`${def.name}: ${def.desc}${FOOD[id] ? ` (❤ +${FOOD[id]!.heal})` : ""}`)}">
          <span class="icon">${iconHtml(id)}</span>${n > 1 ? `<span class="n">${n}</span>` : ""}${slot >= 0 ? `<span class="in-slot">${slot + 1}</span>` : ""}</div>`;
      })
      .join("");
    this.el.innerHTML = `<div class="panel">
      <div class="bag-head"><h2>Bag</h2><span class="purse-inline">🪙 ${inv.count("coin")} đồng</span><button class="ghost small" data-act="close">Close (Tab)</button></div>
      <div class="bag-grid">${tiles || `<p class="muted">Empty.</p>`}</div>
      <div class="bag-tip muted small">Drag to rearrange · drag a tool onto the hotbar below · drag it back to stow it · click food to eat</div>
    </div>`;
    this.wire();
  }

  private wire() {
    const tip = this.el.querySelector<HTMLElement>(".bag-tip")!;
    const defaultTip = tip.textContent;
    this.el.querySelector<HTMLButtonElement>("[data-act=close]")?.addEventListener("click", () => this.toggle(false));
    const grid = this.el.querySelector<HTMLElement>(".bag-grid")!;
    grid.querySelectorAll<HTMLElement>(".tile").forEach((el) => {
      const id = el.dataset.id as ItemId;
      el.addEventListener("mouseenter", () => (tip.textContent = el.dataset.tip ?? ""));
      el.addEventListener("mouseleave", () => (tip.textContent = defaultTip));
      el.addEventListener("click", () => {
        if (FOOD[id]) this.onEat(id);
        else if (ITEMS[id].kind === "tool") this.inv.equip(id);
      });
      el.addEventListener("dragstart", (e) => {
        dragState.set({ from: "bag", id });
        e.dataTransfer?.setData("text/plain", id);
        el.classList.add("dragging");
      });
      el.addEventListener("dragend", () => {
        dragState.set(null);
        el.classList.remove("dragging");
      });
      el.addEventListener("dragover", (e) => {
        e.preventDefault();
        el.classList.add("over");
      });
      el.addEventListener("dragleave", () => el.classList.remove("over"));
      el.addEventListener("drop", (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.classList.remove("over");
        this.dropOnBag(id);
      });
    });
    // dropping on empty bag space: to the end (bag tile) or stow (hotbar slot)
    grid.addEventListener("dragover", (e) => e.preventDefault());
    grid.addEventListener("drop", (e) => {
      e.preventDefault();
      this.dropOnBag(null);
    });
  }

  private dropOnBag(before: ItemId | null) {
    const d = dragState.get();
    dragState.set(null);
    if (!d) return;
    if (d.from === "bag") this.inv.moveInBag(d.id, before);
    else {
      const id = this.inv.hotbar[d.slot];
      this.inv.unequip(d.slot);
      if (id) this.inv.moveInBag(id, before);
    }
  }

  dispose() {
    this.el.remove();
  }
}
