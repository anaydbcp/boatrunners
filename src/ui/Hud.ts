import { OarGauge } from "./OarGauge";
// In-game HUD: compass, location banner, interaction prompt, online list, chat, toasts, debug coords.
import type { WorldSummary } from "../../shared/protocol";

const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export class Hud {
  readonly el: HTMLElement;
  private compass: HTMLElement;
  private strip: HTMLElement;
  private banner: HTMLElement;
  private prompt: HTMLElement;
  private online: HTMLElement;
  private chatLog: HTMLElement;
  private chatInput: HTMLInputElement;
  private toasts: HTMLElement;
  private debug: HTMLElement;
  private status: HTMLElement;
  private bannerTimer = 0;
  debugOn = false;
  chatOpen = false;
  onChat?: (text: string) => void;
  onChatClosed?: () => void;

  /** rowing: the port / starboard oar gauge */
  readonly oars: OarGauge;

  constructor(parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "hud";
    this.el.innerHTML = `
      <div class="compass"><div class="compass-strip"></div><div class="compass-needle"></div></div>
      <div class="banner"><div class="banner-name"></div><div class="banner-sub"></div></div>
      <div class="prompt"></div>
      <div class="online"></div>
      <div class="chat"><div class="chat-log"></div><input class="chat-input" maxlength="200" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" name="boatrunners-chat" placeholder="Say something… (Enter to send, Esc to cancel)"/></div>
      <div class="toasts"></div>
      <div class="debug"></div>
      <div class="net-status"></div>
      <div class="crosshair"></div>
      <div class="hurt"></div>
      <div class="dodge-flash"></div>
      <div class="vitals full"><div class="heart">❤</div><div class="health"><div class="health-fill"></div><div class="health-shine"></div></div><div class="hp-num">100</div><div class="fed-tag" title="Well fed: health comes back faster">🍲 well fed</div><div class="breath" title="Strength to keep swimming: get to land or a boat before it runs out"><span>🫧</span><div class="breath-track"><div class="breath-fill"></div></div></div></div>
      <div class="drown"></div>
      <div class="click-to-play">Click or move to look around</div>
      <div class="binoculars"></div>
      <div class="held-compass"><div class="rose">${["N", "E", "S", "W"]
        .map((d, i) => `<b style="transform: rotate(${i * 90}deg) translate(-50%, -46px)">${d}</b>`)
        .join("")}</div><div class="needle"></div><div class="deg"></div></div>`;
    parent.appendChild(this.el);
    this.oars = new OarGauge(this.el);
    const q = (s: string) => this.el.querySelector(s) as HTMLElement;
    this.compass = q(".compass");
    this.strip = q(".compass-strip");
    this.banner = q(".banner");
    this.prompt = q(".prompt");
    this.online = q(".online");
    this.chatLog = q(".chat-log");
    this.chatInput = q(".chat-input") as HTMLInputElement;
    this.toasts = q(".toasts");
    this.debug = q(".debug");
    this.status = q(".net-status");
    // compass ticks: 3 full turns so we can scroll seamlessly
    for (let rep = 0; rep < 3; rep++)
      for (let d = 0; d < 360; d += 15) {
        const t = document.createElement("span");
        const major = d % 45 === 0;
        t.className = major ? "tick major" : "tick";
        t.textContent = major ? DIRS[d / 45] : "·";
        if (d === 0) t.classList.add("north");
        this.strip.appendChild(t);
      }
    this.chatInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const v = this.chatInput.value.trim();
        if (v) this.onChat?.(v);
        this.closeChat();
      } else if (e.key === "Escape") this.closeChat();
      e.stopPropagation();
    });
  }

  /** bearing in degrees, clockwise from north. */
  /** Held tool state: the compass shows the dial (and the heading strip), binoculars darken the edges. */
  setHeld(compass: boolean, zoomed: boolean) {
    this.el.classList.toggle("compass-held", compass);
    this.el.classList.toggle("zoomed", zoomed);
  }

  setHeading(bearing: number) {
    const b = ((bearing % 360) + 360) % 360;
    const rose = this.el.querySelector<HTMLElement>(".held-compass .rose");
    if (rose) rose.style.transform = `rotate(${-b}deg)`;
    const deg = this.el.querySelector<HTMLElement>(".held-compass .deg");
    if (deg) deg.textContent = `${Math.round(b)}°`;
    const tickW = 40; // px per 15°
    const offset = (360 + b) * (tickW / 15);
    this.strip.style.transform = `translateX(${-offset + this.compass.clientWidth / 2 - tickW / 2}px)`;
  }

  showLocation(name: string, sub: string) {
    this.banner.querySelector(".banner-name")!.textContent = name;
    this.banner.querySelector(".banner-sub")!.textContent = sub;
    this.banner.classList.add("show");
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => this.banner.classList.remove("show"), 4500);
  }

  /** What you just picked up: big, just under the crosshair, rising and fading. */
  pickup(html: string) {
    const el = document.createElement("div");
    el.className = "pickup";
    el.innerHTML = html;
    this.el.appendChild(el);
    requestAnimationFrame(() => el.classList.add("go"));
    window.setTimeout(() => el.remove(), 1900);
  }

  /** Health bar (bottom left, always shown). */
  setHealth(hp: number, max: number) {
    const v = this.el.querySelector<HTMLElement>(".vitals")!;
    v.querySelector<HTMLElement>(".health-fill")!.style.width = `${Math.max(0, (hp / max) * 100)}%`;
    v.querySelector<HTMLElement>(".hp-num")!.textContent = String(Math.max(0, Math.ceil(hp)));
    v.classList.toggle("low", hp < max * 0.3);
    v.classList.toggle("full", hp >= max);
  }
  private fed = false;
  /** The swimming-strength meter (null: on dry land and fully rested, hidden) and how far under you're going (0..1). */
  setBreath(v: number | null, under = 0) {
    const vit = this.el.querySelector<HTMLElement>(".vitals")!;
    vit.classList.toggle("swimming", v !== null);
    vit.classList.toggle("tiring", v !== null && v < 0.3);
    if (v !== null) this.el.querySelector<HTMLElement>(".breath-fill")!.style.width = `${Math.max(0, v * 100).toFixed(1)}%`;
    this.el.querySelector<HTMLElement>(".drown")!.style.opacity = under.toFixed(3);
  }

  setFed(on: boolean) {
    if (on === this.fed) return;
    this.fed = on;
    this.el.querySelector(".vitals")!.classList.toggle("fed", on);
  }
  private clickToPlay = false;
  setClickToPlay(on: boolean) {
    if (on === this.clickToPlay) return;
    this.clickToPlay = on;
    this.el.classList.toggle("unlocked", on);
  }

  /** Red flash at the screen edges when you take a hit. */
  hurtFlash() {
    const el = this.el.querySelector<HTMLElement>(".hurt")!;
    el.classList.remove("on");
    void el.offsetWidth; // restart the animation
    el.classList.add("on");
  }

  /** A word that pops under the crosshair (a dodge, a counter) or high up (a boss's roar). */
  combatPop(text: string, kind: "dodge" | "counter" | "boss" | "arena" | "count" = "dodge") {
    const el = document.createElement("div");
    el.className = `combat-pop ${kind}`;
    el.textContent = text;
    this.el.appendChild(el);
    window.setTimeout(() => el.remove(), kind === "boss" || kind === "arena" ? 2500 : 900);
    if (kind === "dodge") {
      const f = this.el.querySelector<HTMLElement>(".dodge-flash")!;
      f.classList.remove("on");
      void f.offsetWidth;
      f.classList.add("on");
    }
  }

  /** First person shows a small centre dot. */
  setCrosshair(on: boolean) {
    this.el.classList.toggle("fp", on);
  }

  /** a second action that applies wherever you are (shown after the main prompt) */
  promptExtra: string | null = null;
  setPrompt(text: string | null) {
    if (this.promptExtra && !(text && text.includes(this.promptExtra))) text = text ? `${text} · ${this.promptExtra}` : this.promptExtra;
    this.prompt.textContent = text ?? "";
    this.prompt.classList.toggle("show", !!text);
  }

  setOnline(world: WorldSummary | null, myId: string) {
    if (!world) {
      this.online.innerHTML = `<div class="online-title">Solo test world</div>`;
      return;
    }
    const on = world.members.filter((m) => m.online);
    this.online.innerHTML =
      `<div class="online-title">${esc(world.name)} · ${on.length}/${world.members.length} online</div>` +
      world.members
        .slice()
        .sort((a, b) => Number(b.online) - Number(a.online))
        .map((m) => `<div class="member ${m.online ? "on" : "off"}"><span class="dot"></span>${esc(m.name)}${m.id === myId ? " (you)" : ""}${m.role === "owner" ? " ★" : ""}</div>`)
        .join("") +
      (on.some((m) => m.id !== myId) ? `<div class="online-hint">G — give coins</div>` : "");
  }

  chat(name: string, text: string, system = false) {
    const line = document.createElement("div");
    line.className = system ? "chat-line system" : "chat-line";
    line.innerHTML = system ? esc(text) : `<b>${esc(name)}</b> ${esc(text)}`;
    this.chatLog.appendChild(line);
    while (this.chatLog.children.length > 8) this.chatLog.firstElementChild!.remove();
    setTimeout(() => line.classList.add("old"), 12000);
  }

  openChat() {
    this.chatOpen = true;
    this.el.classList.add("chatting");
    this.chatInput.value = "";
    setTimeout(() => this.chatInput.focus(), 0);
  }
  closeChat() {
    this.chatOpen = false;
    this.el.classList.remove("chatting");
    this.chatInput.blur();
    this.onChatClosed?.();
  }

  toast(text: string) {
    const t = document.createElement("div");
    t.className = "toast";
    t.textContent = text;
    this.toasts.appendChild(t);
    setTimeout(() => t.remove(), 3800);
  }

  setNetStatus(text: string) {
    this.status.textContent = text;
    this.status.classList.toggle("show", !!text);
  }

  setDebug(text: string) {
    this.debug.style.display = this.debugOn ? "block" : "none";
    if (this.debugOn) this.debug.textContent = text;
  }

  dispose() {
    this.el.remove();
  }
}

export function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
