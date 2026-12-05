import { ITEMS, RECIPES, STATION_NAMES, type ItemId, type Recipe, type Station } from "../../shared/items";
import { iconHtml } from "../game/ItemModels";
import type { Inventory } from "../game/Inventory";
import { esc } from "./Hud";

/** Recipe list for one workstation: what each needs, what you have, and a Craft button. */
export class CraftingPanel {
  readonly el: HTMLElement;
  private station: Station | null = null;
  onCraft: () => void = () => {};
  private onClose: (() => void) | null = null;
  constructor(
    parent: HTMLElement,
    private inv: Inventory,
  ) {
    this.el = document.createElement("div");
    this.el.className = "overlay crafting hidden";
    parent.appendChild(this.el);
    this.el.addEventListener("mousedown", (e) => e.target === this.el && this.close());
  }

  get visible() {
    return !this.el.classList.contains("hidden");
  }

  open(station: Station, onClose: () => void) {
    this.station = station;
    this.onClose = onClose;
    this.render();
    this.el.classList.remove("hidden");
  }

  close() {
    if (!this.visible) return;
    this.el.classList.add("hidden");
    const f = this.onClose;
    this.onClose = null;
    f?.();
  }

  private canCraft(r: Recipe) {
    return (Object.entries(r.inputs) as [ItemId, number][]).every(([id, n]) => this.inv.count(id) >= n);
  }

  private craft(r: Recipe) {
    if (!this.canCraft(r)) return;
    const out = ITEMS[r.out];
    if (this.inv.count(r.out) + r.n > out.stack) return;
    for (const [id, n] of Object.entries(r.inputs) as [ItemId, number][]) this.inv.remove(id, n);
    this.inv.add(r.out, r.n);
    this.onCraft();
    this.render();
  }

  private render() {
    if (!this.station) return;
    const list = RECIPES.filter((r) => r.station === this.station);
    const have = (Object.keys(this.inv.items) as ItemId[]).filter((id) => ITEMS[id].kind !== "tool");
    this.el.innerHTML = `<div class="panel">
      <h2>${esc(STATION_NAMES[this.station])}</h2>
      <div class="recipes">${list
        .map((r) => {
          const out = ITEMS[r.out];
          const full = this.inv.count(r.out) + r.n > out.stack;
          const ok = this.canCraft(r) && !full;
          const inputs = (Object.entries(r.inputs) as [ItemId, number][])
            .map(([id, n]) => `<span class="need ${this.inv.count(id) >= n ? "ok" : "short"}">${iconHtml(id)} ${this.inv.count(id)}/${n} ${esc(ITEMS[id].name)}</span>`)
            .join("");
          return `<div class="recipe ${ok ? "" : "locked"}">
            <div class="out"><span class="icon">${iconHtml(r.out)}</span><div><b>${esc(out.name)}${r.n > 1 ? ` ×${r.n}` : ""}</b><div class="muted small">${esc(out.desc)}</div></div></div>
            <div class="inputs">${inputs}</div>
            <button class="small" data-r="${r.id}" ${ok ? "" : "disabled"}>${full ? "Full" : "Craft"}</button>
          </div>`;
        })
        .join("")}</div>
      <div class="muted small">You carry: ${have.length ? have.map((id) => `${iconHtml(id)} ${this.inv.count(id)}`).join(" · ") : "no materials yet. Press E at bushes, tall plants, dry trees and pebbles to gather; left click trees and rocks with an axe or pickaxe."}</div>
      <div class="row"><button data-act="close">Done <span class="key-hint">Esc</span></button></div>
    </div>`;
    this.el.querySelectorAll<HTMLButtonElement>("button").forEach((b) =>
      b.addEventListener("click", () => {
        if (b.dataset.act === "close") return this.close();
        const r = RECIPES.find((x) => x.id === b.dataset.r);
        if (r) this.craft(r);
      }),
    );
  }

  dispose() {
    this.el.remove();
  }
}
