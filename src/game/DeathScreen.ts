// The death screen: when your health runs out the world fades to red-black over where you fell, and you're told
// what got you and what you lost; after a short count you can wake up (or do after a few more seconds anyway).
import { esc } from "../ui/Hud";
import "../ui/combat.css";

/** How long before you can wake up, and before you wake up by yourself (s). */
const READY = 3;
const AUTO = 9;

export interface DeathInfo {
  /** what got you, e.g. "Cut down by a pirate" */
  cause: string;
  /** what you lost, e.g. ["🪙 −10"] */
  lost: string[];
  /** where you'll wake up */
  where: string;
}

/** "pirate" → "Cut down by a pirate", by what hit you last. */
export function causeOfDeath(what: string | undefined, swimming: boolean): string {
  if (!what) return swimming ? "You went under" : "You were knocked out";
  const a = /^[aeiou]/i.test(what) ? "an" : "a";
  if (/shark/.test(what)) return `Taken by ${a} ${what}`;
  if (/boar|buffalo/.test(what)) return `Gored by ${a} ${what}`;
  if (/pirate|crew|drowned/.test(what)) return `Cut down by ${a} ${what}`;
  if (/kraken|tentacle/.test(what)) return "Dragged down by the kraken";
  return `Struck down by ${a} ${what}`;
}

export class DeathScreen {
  private el: HTMLElement;
  private btn: HTMLButtonElement | null = null;
  private at = 0;
  private onWake: (() => void) | null = null;
  private shownCount = -1;

  constructor(parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "death";
    parent.appendChild(this.el);
  }

  /** You're down (and not yet back up). */
  get active() {
    return this.onWake !== null;
  }

  show(info: DeathInfo, onWake: () => void) {
    this.onWake = onWake;
    this.at = performance.now();
    this.shownCount = -1;
    this.el.innerHTML = `<div class="death-card">
      <h1>You fell</h1>
      <div class="death-cause">${esc(info.cause)}</div>
      ${info.lost.length ? `<div class="death-lost">${info.lost.map((l) => `<span>${esc(l)}</span>`).join("")}</div>` : `<div class="death-lost"><span>Nothing lost</span></div>`}
      <div class="death-where">${esc(info.where)}</div>
      <button disabled>Wake up</button>
    </div>`;
    this.btn = this.el.querySelector("button");
    this.btn?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (performance.now() - this.at >= READY * 1000) this.wake();
    });
    requestAnimationFrame(() => this.el.classList.add("show"));
    this.update();
  }

  /** Per frame while down: the countdown, then waking up by yourself. */
  update() {
    if (!this.onWake) return;
    const s = (performance.now() - this.at) / 1000;
    if (s >= AUTO) return this.wake();
    const n = s < READY ? Math.ceil(READY - s) : Math.ceil(AUTO - s);
    if (n === this.shownCount || !this.btn) return;
    this.shownCount = n;
    this.btn.disabled = s < READY;
    this.btn.textContent = s < READY ? `Wake up in ${n}…` : `Wake up (${n})`;
  }

  private wake() {
    const cb = this.onWake;
    this.onWake = null;
    this.el.classList.remove("show");
    cb?.();
  }

  dispose() {
    this.el.remove();
  }
}
