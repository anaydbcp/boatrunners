// Give coins to another player (G, or /give name amount in chat). The coins leave your purse at once; the server
// puts them in theirs (online players only) and says so, or hands them back if they couldn't be delivered.
import type { Inventory } from "../game/Inventory";
import { Panel } from "./GuildPanels";
import { esc } from "./Hud";

export interface GiveHost {
  /** players online now (not you), nearest first: id, name, and how far off (null: far away / unknown) */
  others(): { id: string; name: string; dist: number | null }[];
  give(to: string, n: number): void;
}

export class GivePanel extends Panel {
  private to: string | null = null;
  private amount = 10;
  constructor(
    parent: HTMLElement,
    private inv: Inventory,
    private host: GiveHost,
  ) {
    super(parent);
  }

  /** Open with player `to` picked (the one in front of you, or whoever you named). */
  show(onClose: () => void, to: string | null = null) {
    this.to = to;
    this.open(onClose);
  }

  protected render() {
    const others = this.host.others();
    if (!this.to || !others.some((o) => o.id === this.to)) this.to = others[0]?.id ?? null;
    const purse = this.inv.count("coin");
    this.amount = Math.max(1, Math.min(this.amount, purse || 1));
    const who = others
      .map(
        (o) =>
          `<button class="small ${o.id === this.to ? "" : "ghost"}" data-to="${esc(o.id)}">${esc(o.name)}${o.dist !== null ? ` <span class="muted small">${Math.round(o.dist)} m</span>` : ""}</button>`,
      )
      .join("");
    const quick = [1, 10, 50, 100, 500].filter((n) => n <= Math.max(1, purse)).map((n) => `<button class="small ghost" data-amt="${n}">${n}</button>`).join("");
    const name = others.find((o) => o.id === this.to)?.name ?? "";
    this.el.innerHTML = `<div class="panel give-panel">
      <h2>🪙 Give coins</h2>
      ${
        others.length
          ? `<div class="muted small">Coins go straight into their purse, wherever they are in the world.</div>
      <h3>To</h3><div class="row tight wrap">${who}</div>
      <h3>How much</h3>
      <div class="row tight wrap">${quick}<button class="small ghost" data-amt="${purse}">All (${purse})</button></div>
      <div class="row tight give-amount"><button class="small ghost" data-step="-1">−</button><input type="number" min="1" max="${purse}" value="${this.amount}" class="give-input"/><button class="small ghost" data-step="1">+</button></div>
      <div class="row"><button data-give="1" ${purse >= 1 && this.to ? "" : "disabled"}>Give ${name ? esc(name) : ""} 🪙 <span class="give-n">${this.amount}</span></button><button class="ghost" data-act="close">Cancel <span class="key-hint">Esc</span></button></div>`
          : `<div class="muted">Nobody else is online in this world right now.</div><div class="row"><button data-act="close">Close <span class="key-hint">Esc</span></button></div>`
      }</div>
      <div class="purse-big" title="Your purse"><span class="coin">🪙</span><b>${purse.toLocaleString()}</b><span>đồng</span></div>`;
    const input = this.el.querySelector<HTMLInputElement>(".give-input");
    if (input) {
      input.addEventListener("keydown", (e) => {
        e.stopPropagation(); // typing digits mustn't switch hotbar slots
        if (e.key === "Enter") this.el.querySelector<HTMLButtonElement>("[data-give]")?.click();
        if (e.key === "Escape") this.close();
      });
      input.addEventListener("input", () => {
        this.amount = Math.max(1, Math.min(purse, Math.floor(Number(input.value) || 1)));
        const n = this.el.querySelector(".give-n");
        if (n) n.textContent = String(this.amount);
      });
    }
    this.wire((b) => {
      if (b.dataset.to) this.to = b.dataset.to;
      if (b.dataset.amt) this.amount = Number(b.dataset.amt);
      if (b.dataset.step) this.amount += Number(b.dataset.step);
      if (b.dataset.give && this.to) {
        const n = Math.max(1, Math.min(this.inv.count("coin"), Math.floor(this.amount)));
        if (n >= 1 && this.inv.remove("coin", n)) {
          this.host.give(this.to, n);
          this.close();
        }
      }
    });
  }
}
