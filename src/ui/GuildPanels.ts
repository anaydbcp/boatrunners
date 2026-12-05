import { ITEMS, MARKETS, TRADES, type ItemId, type MarketId, type TradeId } from "../../shared/items";
import { iconHtml } from "../game/ItemModels";
import type { Inventory } from "../game/Inventory";
import type { Quests } from "../game/Quests";
import { esc } from "./Hud";

/** Shared overlay shell for the quest board and the market (same look as the crafting tables). */
export abstract class Panel {
  readonly el: HTMLElement;
  private onClose: (() => void) | null = null;
  constructor(parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "overlay crafting hidden";
    parent.appendChild(this.el);
    // clicking the dimmed world around the panel closes it too
    this.el.addEventListener("mousedown", (e) => e.target === this.el && this.close());
  }
  get visible() {
    return !this.el.classList.contains("hidden");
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
  protected abstract render(): void;
  protected wire(handler: (b: HTMLButtonElement) => void) {
    this.el.querySelectorAll<HTMLButtonElement>("button").forEach((b) =>
      b.addEventListener("click", () => (b.dataset.act === "close" ? this.close() : (handler(b), this.render()))),
    );
  }
  dispose() {
    this.el.remove();
  }
}

/** The An Vĩnh guild's quest board: today's contracts, yours in progress, rank and purse. */
export class QuestBoardPanel extends Panel {
  constructor(
    parent: HTMLElement,
    private q: Quests,
  ) {
    super(parent);
  }
  protected render() {
    const q = this.q;
    const offers = q.offers;
    const rows = offers
      .map((d) => {
        const active = q.active.find((a) => a.id === d.id);
        const done = q.isDone(d.id);
        const p = active ? q.progress(active) : null;
        const need = d.kind === "visit" ? `📍 ${esc(d.place!.name)}` : `${iconHtml(d.item!)} ${d.n} ${esc(ITEMS[d.item!].name)}${d.kind === "have" ? " (keep it)" : ""}`;
        const btn = done
          ? `<button class="small" disabled>Done ✓</button>`
          : active
            ? `<button class="small" data-turnin="${d.id}" ${p!.ready ? "" : "disabled"}>${p!.ready ? "Turn in" : `${p!.have}/${p!.need}`}</button>`
            : `<button class="small ghost" data-accept="${d.id}">Accept</button>`;
        return `<div class="recipe"><div class="out"><span class="icon">📜</span><div><b>${esc(d.title)}</b><div class="muted small">${esc(d.text)}</div></div></div>
          <div class="inputs"><span class="need">${need}</span><span class="need ok">🪙 ${d.reward}</span></div>${btn}</div>`;
      })
      .join("");
    // contracts accepted on earlier days stay valid until handed in
    const older = q.active.filter((a) => !offers.some((o) => o.id === a.id));
    const olderRows = older
      .map((a) => {
        const d = q.def(a.id);
        const p = q.progress(a);
        return `<div class="recipe"><div class="out"><span class="icon">📜</span><div><b>${esc(d.title)}</b><div class="muted small">${esc(d.text)}</div></div></div>
          <div class="inputs"><span class="need ok">🪙 ${d.reward}</span></div><button class="small" data-turnin="${d.id}" ${p.ready ? "" : "disabled"}>${p.ready ? "Turn in" : `${p.have}/${p.need}`}</button></div>`;
      })
      .join("");
    this.el.innerHTML = `<div class="panel">
      <h2>Guild quest board</h2>
      <div class="muted small">Rank: <b>${esc(q.rank)}</b> · ⭐ ${q.inv.count("renown")} contracts done · 🪙 ${q.inv.count("coin")} · new contracts every in-game day</div>
      <div class="recipes">${rows}${olderRows}</div>
      <div class="row"><button data-act="close">Done <span class="key-hint">Esc</span></button></div></div>`;
    this.wire((b) => {
      if (b.dataset.accept) q.accept(b.dataset.accept);
      if (b.dataset.turnin) q.turnIn(b.dataset.turnin);
    });
  }
}

/** The market stall: sell your catch and forage, buy what you can't make yet. */
export class MarketPanel extends Panel {
  /** which market's prices (set before open) */
  market: MarketId = "anvinh";
  /** a single stall's line of goods (null: the whole market) */
  trade: TradeId | null = null;
  onSell: () => void = () => {};
  constructor(
    parent: HTMLElement,
    private inv: Inventory,
  ) {
    super(parent);
  }
  protected render() {
    const inv = this.inv;
    const M = MARKETS[this.market];
    const T = this.trade ? TRADES[this.trade] : null;
    const deals = (id: string) => !T || T.items.includes(id as ItemId);
    const SELL_PRICES = M.sell, BUY_PRICES = M.buy;
    const sell = (Object.entries(SELL_PRICES) as [ItemId, number][]).filter(([id]) => inv.count(id) > 0 && deals(id));
    const buy = (Object.entries(BUY_PRICES) as [ItemId, number][]).filter(([id]) => deals(id));
    const wants = (Object.keys(SELL_PRICES) as ItemId[]).filter(deals).map((id) => ITEMS[id].name.toLowerCase());
    this.el.innerHTML = `<div class="panel">
      <h2>${esc(T ? `${T.name} · ${M.name}` : M.name)}</h2>
      <div class="muted small">${esc(T ? T.note : M.note)}</div>
      <h3>Sell</h3>
      <div class="recipes">${
        sell.length
          ? sell
              .map(
                ([id, p]) => `<div class="recipe"><div class="out"><span class="icon">${iconHtml(id)}</span><div><b>${esc(ITEMS[id].name)}</b><div class="muted small">You have ${inv.count(id)} · 🪙 ${p} each</div></div></div>
            <div class="inputs"></div><div class="row tight"><button class="small ghost" data-sell="${id}" data-n="1">Sell 1</button><button class="small" data-sell="${id}" data-n="all">Sell all</button></div></div>`,
              )
              .join("")
          : `<div class="muted">${T ? `Nothing this stall wants. It buys ${esc(wants.join(", "))}.` : "Nothing the market wants. Fish, squid, tuna, berries, ore, wood and stone all sell."}</div>`
      }</div>
      <h3>Buy</h3>
      <div class="recipes">${buy.length ? "" : `<div class="muted">Nothing for sale at this stall.</div>`}${buy
        .map(([id, p]) => {
          const full = inv.count(id) >= ITEMS[id].stack;
          return `<div class="recipe ${inv.count("coin") >= p && !full ? "" : "locked"}"><div class="out"><span class="icon">${iconHtml(id)}</span><div><b>${esc(ITEMS[id].name)}</b><div class="muted small">${esc(ITEMS[id].desc)}</div></div></div>
            <div class="inputs"><span class="need">🪙 ${p}</span></div><button class="small" data-buy="${id}" ${inv.count("coin") >= p && !full ? "" : "disabled"}>${full ? "Have it" : "Buy"}</button></div>`;
        })
        .join("")}</div>
      <div class="row"><button data-act="close">Done <span class="key-hint">Esc</span></button></div></div>
      <div class="purse-big" title="Your purse"><span class="coin">🪙</span><b>${inv.count("coin").toLocaleString()}</b><span>đồng</span></div>`;
    this.wire((b) => {
      if (b.dataset.sell) {
        const id = b.dataset.sell as ItemId;
        const n = b.dataset.n === "all" ? inv.count(id) : 1;
        if (inv.remove(id, n)) {
          inv.add("coin", n * (SELL_PRICES[id] ?? 0));
          this.onSell();
        }
      }
      if (b.dataset.buy) {
        const id = b.dataset.buy as ItemId;
        const p = BUY_PRICES[id] ?? 0;
        if (inv.count("coin") >= p && inv.add(id, 1)) inv.remove("coin", p);
      }
    });
  }
}
