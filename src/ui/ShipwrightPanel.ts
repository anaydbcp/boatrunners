// The shipwright's yard (An Vĩnh and Quảng Ngãi): build a new hull, lay ships up out of the water and launch them
// again, repair, and insure. Payment comes out of your bag like the market; the server records the ship's state.
import type { BoatKind, BoatState } from "../../shared/protocol";
import { ITEMS, type ItemId } from "../../shared/items";
import { insurancePremium, maxHull, repairCost, SHIP_PRICE, SHIP_STATS } from "../../shared/ships";
import type { Inventory } from "../game/Inventory";
import { iconHtml } from "../game/ItemModels";
import { Panel } from "./GuildPanels";
import { esc } from "./Hud";

export interface Yard {
  name: string;
  /** who keeps the yard */
  wright: string;
  x: number;
  z: number;
  /** where new and laid-up ships are put in the water (deep enough for a war junk), and their heading */
  berths: { x: number; z: number; yaw: number }[];
}

export interface ShipwrightHost {
  /** every boat you own (laid up or afloat) */
  ships(): BoatState[];
  /** where one of your afloat ships is now (null if it isn't loaded) */
  where(id: string): { x: number; z: number; aboard: boolean } | null;
  send(msg: { t: "store" | "insure" | "repair"; id: string }): void;
  launch(kind: BoatKind, yard: Yard): void;
  toast(text: string): void;
}

/** How far out a ship can be for the yard to work on her (row her in to be repaired or laid up). */
export const YARD_REACH = 90;

const ICON: Record<BoatKind, string> = { rowboat: "🛶", thung_chai: "🧺", sailboat: "⛵", sloop: "🏴", junk: "⛵", war_junk: "⚓" };
const BLURB: Partial<Record<BoatKind, string>> = {
  junk: "Ghe bầu: the strait's trading junk. Quick to turn, room for three, a swivel gun either side of the bow.",
  war_junk: "Thuyền chiến: the war junk. Slow to answer the helm, but three guns a side and a crew of four.",
};

export class ShipwrightPanel extends Panel {
  yard: Yard | null = null;
  constructor(
    parent: HTMLElement,
    private inv: Inventory,
    private host: ShipwrightHost,
  ) {
    super(parent);
  }

  private costHtml(c: Partial<Record<ItemId, number>>) {
    return Object.entries(c)
      .map(([id, n]) => `<span class="need ${this.inv.count(id as ItemId) >= (n ?? 0) ? "ok" : ""}">${id === "coin" ? "🪙" : iconHtml(id as ItemId)} ${n}${id === "coin" ? "" : ` ${esc(ITEMS[id as ItemId].name.toLowerCase())}`}</span>`)
      .join("");
  }

  private canPay(c: Partial<Record<ItemId, number>>) {
    return Object.entries(c).every(([id, n]) => this.inv.count(id as ItemId) >= (n ?? 0));
  }

  private pay(c: Partial<Record<ItemId, number>>) {
    if (!this.canPay(c)) return false;
    for (const [id, n] of Object.entries(c)) this.inv.remove(id as ItemId, n ?? 0);
    return true;
  }

  protected render() {
    const y = this.yard;
    if (!y) return;
    const ships = this.host.ships().filter((s) => s.kind !== "thung_chai");
    const rows = ships
      .map((s) => {
        const st = SHIP_STATS[s.kind];
        const max = maxHull(s.kind);
        const hp = s.hp ?? max;
        const w = s.stored ? null : this.host.where(s.id);
        const dist = w ? Math.hypot(w.x - y.x, w.z - y.z) : Infinity;
        const here = !!s.stored || dist < YARD_REACH;
        const where = s.stored ? "laid up in the yard" : !w ? "afloat, far away" : here ? "alongside" : `afloat, ${Math.round(dist)} m off`;
        const buttons: string[] = [];
        if (hp < max) {
          const c = repairCost(max - hp);
          buttons.push(`<button class="small ghost" data-repair="${s.id}" ${here && this.inv.count("coin") >= c ? "" : "disabled"} title="${here ? "" : "Bring it in to the yard"}">Repair 🪙 ${c}</button>`);
        }
        if (s.kind !== "rowboat" && !s.ins) {
          const p = insurancePremium(s.kind);
          buttons.push(`<button class="small ghost" data-insure="${s.id}" ${this.inv.count("coin") >= p ? "" : "disabled"}>Insure 🪙 ${p}</button>`);
        }
        if (s.kind !== "rowboat" && s.stored) buttons.push(`<button class="small" data-launch="${s.kind}">Launch</button>`);
        else if (s.kind !== "rowboat") buttons.push(`<button class="small ghost" data-store="${s.id}" ${here && !w?.aboard ? "" : "disabled"} title="${here ? "Step ashore first" : "Bring it in to the yard"}">Lay up</button>`);
        const tags = [`🛡 ${Math.round(hp)}/${max} hull`, st.guns ? `💣 ${st.guns * 2} guns` : "", s.ins ? `<span class="ok">insured</span>` : s.kind === "rowboat" ? "free: always replaced" : "uninsured"].filter(Boolean).join(" · ");
        return `<div class="recipe"><div class="out"><span class="icon">${ICON[s.kind]}</span><div><b>${esc(st.name)}</b><div class="muted small">${where} · ${tags}</div></div></div>
          <div class="inputs"></div><div class="row tight">${buttons.join("")}</div></div>`;
      })
      .join("");
    const owned = new Set(ships.map((s) => s.kind));
    const build = (Object.entries(SHIP_PRICE) as [BoatKind, NonNullable<(typeof SHIP_PRICE)[BoatKind]>][])
      .map(([kind, c]) => {
        const st = SHIP_STATS[kind];
        const have = owned.has(kind);
        const ok = !have && this.canPay(c);
        return `<div class="recipe ${ok ? "" : "locked"}"><div class="out"><span class="icon">${ICON[kind]}</span><div><b>${esc(st.name)}</b> <span class="muted small">tier ${st.tier} · 🛡 ${st.hp} hull · 💣 ${st.guns * 2} guns</span><div class="muted small">${esc(BLURB[kind] ?? "")}</div></div></div>
          <div class="inputs">${this.costHtml(c)}</div><button class="small" data-build="${kind}" ${ok ? "" : "disabled"}>${have ? "You have one" : "Build it"}</button></div>`;
      })
      .join("");
    this.el.innerHTML = `<div class="panel">
      <h2>${esc(y.name)}</h2>
      <div class="muted small">${esc(y.wright)} builds hulls, patches them and keeps ships you aren't sailing out of the weather. Insurance covers one sinking: the ship is raised and waits for you here.</div>
      <h3>Your ships</h3>
      <div class="recipes">${rows || `<div class="muted">No ships yet. Your rowboat is free, and always replaced.</div>`}</div>
      <h3>Build a new hull</h3>
      <div class="recipes">${build}</div>
      <div class="row"><button data-act="close">Done <span class="key-hint">Esc</span></button></div></div>
      <div class="purse-big" title="Your purse"><span class="coin">🪙</span><b>${this.inv.count("coin").toLocaleString()}</b><span>đồng</span></div>`;
    this.wire((b) => {
      const ship = (id?: string) => ships.find((s) => s.id === id);
      if (b.dataset.repair) {
        const s = ship(b.dataset.repair);
        if (s && this.inv.remove("coin", repairCost(maxHull(s.kind) - (s.hp ?? maxHull(s.kind))))) {
          this.host.send({ t: "repair", id: s.id });
          s.hp = undefined; // (the server's word follows)
          this.host.toast(`🔨 ${y.wright} and his men make the hull good as new.`);
        }
      }
      if (b.dataset.insure) {
        const s = ship(b.dataset.insure);
        if (s && this.inv.remove("coin", insurancePremium(s.kind))) {
          this.host.send({ t: "insure", id: s.id });
          s.ins = true;
          this.host.toast(`📜 Your ${SHIP_STATS[s.kind].name} is insured. If it goes down, it'll be raised and laid up here.`);
        }
      }
      if (b.dataset.store) {
        const s = ship(b.dataset.store);
        if (s) {
          this.host.send({ t: "store", id: s.id });
          s.stored = true;
          this.host.toast(`⚓ Your ${SHIP_STATS[s.kind].name} is hauled out and laid up in the yard.`);
        }
      }
      if (b.dataset.launch) {
        this.host.launch(b.dataset.launch as BoatKind, y);
        this.close();
      }
      if (b.dataset.build) {
        const kind = b.dataset.build as BoatKind;
        const c = SHIP_PRICE[kind];
        if (c && !owned.has(kind) && this.pay(c)) {
          this.host.launch(kind, y);
          this.host.toast(`🎉 ${y.wright} launches your new ${SHIP_STATS[kind].name}! It's waiting in the water off the yard.`);
          this.close();
        }
      }
    });
  }
}
