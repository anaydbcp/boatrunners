import { ITEMS, type ItemId, FOOD } from "../../shared/items";
import { iconHtml } from "../game/ItemModels";
import type { Inventory } from "../game/Inventory";
import { esc } from "./Hud";

/** Everything you're carrying (Tab / I), grouped by kind, with where things come from. */
export class BagPanel {
  readonly el: HTMLElement;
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
    if (on) {
      this.render();
      this.wire();
    }
    this.el.classList.toggle("hidden", !on);
  }
  render() {
    const ids = Object.keys(this.inv.items) as ItemId[];
    const group = (kind: string, title: string) => {
      const list = ids.filter((id) => ITEMS[id].kind === kind);
      if (!list.length) return "";
      return `<h3>${title}</h3><div class="bag-grid">${list
        .map(
          (id) =>
            `<div class="bag-item ${kind === "tool" ? "tool" : ""} ${FOOD[id] ? "food" : ""} ${this.inv.hotbar.includes(id) ? "equipped" : ""}" data-id="${id}" title="${esc(ITEMS[id].desc)}"><span class="icon">${iconHtml(id)}</span><span>${esc(ITEMS[id].name)}</span><b>${kind === "tool" ? (this.inv.hotbar.includes(id) ? `slot ${this.inv.hotbar.indexOf(id) + 1}` : "click to equip") : this.inv.count(id)}</b>${FOOD[id] ? `<i class="heal">❤ +${FOOD[id]!.heal}</i>` : ""}</div>`,
        )
        .join("")}</div>`;
    };
    // (clicks are wired after render)
    this.el.innerHTML = `<div class="panel"><h2>Bag</h2>${group("currency", "Purse") + group("tool", "Tools") + group("material", "Materials") + group("food", "Food & catch") || `<p class="muted">Empty.</p>`}
      <p class="muted small">Click a tool to put it in the selected hotbar slot (${this.inv.selected + 1}). Click food to eat it (or press F to eat your best food); cooked food keeps you well fed. Gather with E at trees, rocks, bushes and tall plants · craft at the tables in An Vĩnh's square · fish from the dock or your boat.</p></div>`;
  }
  /** Tool clicks equip into the selected hotbar slot. */
  onEat: (id: ItemId) => void = () => {};
  wire() {
    this.el.querySelectorAll<HTMLElement>(".bag-item.food").forEach((el) =>
      el.addEventListener("click", () => {
        this.onEat(el.dataset.id as ItemId);
        this.render();
        this.wire();
      }),
    );
    this.el.querySelectorAll<HTMLElement>(".bag-item.tool").forEach((el) =>
      el.addEventListener("click", () => {
        this.inv.equip(el.dataset.id as never);
        this.render();
        this.wire();
      }),
    );
  }

  dispose() {
    this.el.remove();
  }
}
