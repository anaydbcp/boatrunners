import { ITEMS } from "../../shared/items";
import { iconHtml } from "../game/ItemModels";
import { HOTBAR_SLOTS, type Inventory } from "../game/Inventory";
import { esc } from "./Hud";
import { dragState } from "./BagPanel";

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
      return `<div class="slot ${i === inv.selected ? "sel" : ""}" data-slot="${i}" draggable="${id ? "true" : "false"}" title="${def ? esc(`${def.name}: ${def.desc}`) : ""}">
        <span class="key">${i + 1}</span>${def ? `<span class="icon">${iconHtml(id!)}</span>${n > 1 ? `<span class="n">${n}</span>` : ""}` : ""}</div>`;
    }).join("");
    this.wire();
  }

  /** While the bag is open the slots take drops: tools from the bag, or another slot (swap). */
  setEditing(on: boolean) {
    this.el.classList.toggle("editing", on);
  }

  private wire() {
    const inv = this.inv;
    this.el.querySelectorAll<HTMLElement>(".slot").forEach((el) => {
      const i = Number(el.dataset.slot);
      el.addEventListener("click", () => {
        inv.select(inv.selected === i ? -1 : i);
        this.flashName();
      });
      el.addEventListener("dragstart", (e) => {
        dragState.set({ from: "slot", slot: i });
        e.dataTransfer?.setData("text/plain", String(i));
      });
      el.addEventListener("dragend", () => dragState.set(null));
      el.addEventListener("dragover", (e) => {
        const d = dragState.get();
        if (!d || (d.from === "bag" && ITEMS[d.id].kind !== "tool")) return;
        e.preventDefault();
        el.classList.add("over");
      });
      el.addEventListener("dragleave", () => el.classList.remove("over"));
      el.addEventListener("drop", (e) => {
        e.preventDefault();
        el.classList.remove("over");
        const d = dragState.get();
        dragState.set(null);
        if (!d) return;
        if (d.from === "slot") inv.swapSlots(d.slot, i);
        else inv.equip(d.id, i, false);
      });
    });
  }

  /** Show the selected item's name for a moment. */
  flashName() {
    const id = this.inv.held;
    this.label.textContent = id ? ITEMS[id].name : this.inv.selected < 0 ? "Empty hands" : "";
    this.label.classList.add("show");
    clearTimeout(this.labelTimer);
    this.labelTimer = window.setTimeout(() => this.label.classList.remove("show"), 1400);
  }

  dispose() {
    this.el.remove();
    this.label.remove();
  }
}
