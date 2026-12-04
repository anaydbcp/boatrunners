import { BLUEPRINTS, type BlueprintId } from "../../shared/buildings";
import { iconHtml } from "../game/ItemModels";
import { ITEMS, type ItemId } from "../../shared/items";
import type { Inventory } from "../game/Inventory";
import { esc } from "./Hud";

/** Blueprint picker for the builder's hammer: costs vs what you carry; pick one to start placing it. */
export class BuildPanel {
  readonly el: HTMLElement;
  private onClose: (() => void) | null = null;
  onPick: (kind: BlueprintId) => void = () => {};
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
  afford(kind: BlueprintId) {
    return (Object.entries(BLUEPRINTS[kind].cost) as [ItemId, number][]).every(([id, n]) => this.inv.count(id) >= n);
  }
  open(onClose: () => void) {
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
  private render() {
    const rows = (Object.keys(BLUEPRINTS) as BlueprintId[])
      .filter((k) => !(BLUEPRINTS[k] as { hidden?: boolean }).hidden)
      .map((k) => {
        const bp = BLUEPRINTS[k];
        const ok = this.afford(k);
        const cost = (Object.entries(bp.cost) as [ItemId, number][])
          .map(([id, n]) => `<span class="need ${this.inv.count(id) >= n ? "ok" : "short"}">${iconHtml(id)} ${this.inv.count(id)}/${n}</span>`)
          .join("");
        return `<div class="recipe ${ok ? "" : "locked"}"><div class="out"><span class="icon">${bp.icon}</span><div><b>${esc(bp.name)}</b><div class="muted small">${esc(bp.desc)}</div></div></div>
          <div class="inputs">${cost}</div><button class="small" data-bp="${k}" ${ok ? "" : "disabled"}>Place</button></div>`;
      })
      .join("");
    this.el.innerHTML = `<div class="panel"><h2>Blueprints</h2>
      <div class="muted small">Pick something to build, then aim where it goes: <b>left click</b> builds it, <b>R</b> rotates, <b>right click</b> cancels. E next to your own building with the hammer takes it down (half the materials back).</div>
      <div class="recipes">${rows}</div><div class="row"><button data-act="close">Done <span class="key-hint">Esc</span></button></div></div>`;
    this.el.querySelectorAll<HTMLButtonElement>("button").forEach((b) =>
      b.addEventListener("click", () => {
        if (b.dataset.act === "close") return this.close();
        if (b.dataset.bp) {
          const k = b.dataset.bp as BlueprintId;
          this.close();
          this.onPick(k);
        }
      }),
    );
  }
  dispose() {
    this.el.remove();
  }
}
