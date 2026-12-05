// The death screen: when your health runs out the world slowly fades to red, then to full black over where you
// fell; you're told what got you and what you lost, and you wake up when you press the button (no countdown).
import { esc } from "../ui/Hud";
import "../ui/combat.css";

/** When the card appears (and the button can be pressed), s after you fall. */
const READY = 2.6;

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
  if (what === "drowning") return "You drowned";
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
  private keyWake = (e: KeyboardEvent) => {
    if ((e.code === "Enter" || e.code === "Space") && this.ready) {
      e.preventDefault();
      this.wake();
    }
  };

  constructor(_parent: HTMLElement) {
    // on top of everything (toasts, event banners, panels): it's mounted on the page, not inside the HUD
    this.el = document.createElement("div");
    this.el.className = "death";
    document.body.appendChild(this.el);
  }

  /** You're down (and not yet back up). */
  get active() {
    return this.onWake !== null;
  }

  private get ready() {
    return performance.now() - this.at >= READY * 1000;
  }

  show(info: DeathInfo, onWake: () => void) {
    this.onWake = onWake;
    this.at = performance.now();
    this.el.innerHTML = `<div class="death-card">
      <h1>You fell</h1>
      <div class="death-cause">${esc(info.cause)}</div>
      ${info.lost.length ? `<div class="death-lost">${info.lost.map((l) => `<span>${esc(l)}</span>`).join("")}</div>` : `<div class="death-lost"><span>Nothing lost</span></div>`}
      <div class="death-where">${esc(info.where)}</div>
      <button>Wake up</button>
    </div>`;
    this.btn = this.el.querySelector("button");
    this.btn?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.ready) this.wake();
    });
    window.addEventListener("keydown", this.keyWake);
    this.el.classList.remove("show");
    void this.el.offsetWidth; // restart the fade
    this.el.classList.add("show");
  }

  /** Per frame while down (nothing to count down: you wake up when you choose to). */
  update() {}

  private wake() {
    const cb = this.onWake;
    this.onWake = null;
    window.removeEventListener("keydown", this.keyWake);
    this.el.classList.remove("show");
    cb?.();
  }

  dispose() {
    window.removeEventListener("keydown", this.keyWake);
    this.el.remove();
  }
}
