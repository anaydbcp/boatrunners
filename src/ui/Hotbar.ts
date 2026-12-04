import { ITEMS } from "../../shared/items";
import { iconHtml } from "../game/ItemModels";
import { HOTBAR_SLOTS, type Inventory } from "../game/Inventory";
import { esc } from "./Hud";

/** Bottom-centre item slots (1–6 / mouse wheel in first person), with the held item's name fading in on change. */
export class Hotbar {
  readonly el: HTMLElement;
  private label: HTMLElement;
  private labelTimer = 0;
  constructor(
    parent: HTMLElement,
    private inv: Inventory,
  ) {
    this.el = document.createElement("div");
    this.el.className = "hotbar";
    parent.appendChild(this.el);
    this.label = document.createElement("div");
    this.label.className = "hotbar-label";
    parent.appendChild(this.label);
    this.render();
  }

  render() {
    const inv = this.inv;
    this.el.innerHTML = Array.from({ length: HOTBAR_SLOTS }, (_, i) => {
      const id = inv.hotbar[i];
      const n = id ? inv.count(id) : 0;
      const def = id ? ITEMS[id] : null;
      return `<div class="slot ${i === inv.selected ? "sel" : ""}" title="${def ? esc(`${def.name} — ${def.desc}`) : ""}">
        <span class="key">${i + 1}</span>${def ? `<span class="icon">${iconHtml(id!)}</span>${n > 1 ? `<span class="n">${n}</span>` : ""}` : ""}</div>`;
    }).join("");
  }

  /** Show the selected item's name for a moment. */
  flashName() {
    const id = this.inv.held;
    this.label.textContent = id ? ITEMS[id].name : "";
    this.label.classList.add("show");
    clearTimeout(this.labelTimer);
    this.labelTimer = window.setTimeout(() => this.label.classList.remove("show"), 1400);
  }

  dispose() {
    this.el.remove();
    this.label.remove();
  }
}
