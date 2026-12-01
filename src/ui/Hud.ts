// In-game HUD: compass, location banner, interaction prompt, breath, online list, chat, toasts, debug coords.
import type { WorldSummary } from "../../shared/protocol";

const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export class Hud {
  readonly el: HTMLElement;
  private compass: HTMLElement;
  private strip: HTMLElement;
  private banner: HTMLElement;
  private prompt: HTMLElement;
  private breath: HTMLElement;
  private breathFill: HTMLElement;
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

  constructor(parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "hud";
    this.el.innerHTML = `
      <div class="compass"><div class="compass-strip"></div><div class="compass-needle"></div></div>
      <div class="banner"><div class="banner-name"></div><div class="banner-sub"></div></div>
      <div class="prompt"></div>
      <div class="breath"><div class="breath-fill"></div></div>
      <div class="online"></div>
      <div class="chat"><div class="chat-log"></div><input class="chat-input" maxlength="200" placeholder="Say something… (Enter to send, Esc to cancel)"/></div>
      <div class="toasts"></div>
      <div class="debug"></div>
      <div class="net-status"></div>
      <div class="hint">WASD move · Shift sprint · Space jump · E board/leave boat · C dive · T chat · Esc menu · F3 coords</div>`;
    parent.appendChild(this.el);
    const q = (s: string) => this.el.querySelector(s) as HTMLElement;
    this.compass = q(".compass");
    this.strip = q(".compass-strip");
    this.banner = q(".banner");
    this.prompt = q(".prompt");
    this.breath = q(".breath");
    this.breathFill = q(".breath-fill");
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
  setHeading(bearing: number) {
    const b = ((bearing % 360) + 360) % 360;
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

  setPrompt(text: string | null) {
    this.prompt.textContent = text ?? "";
    this.prompt.classList.toggle("show", !!text);
  }

  setBreath(frac: number) {
    this.breath.classList.toggle("show", frac < 0.999);
    this.breathFill.style.width = `${Math.max(0, frac) * 100}%`;
    this.breathFill.classList.toggle("low", frac < 0.3);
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
        .join("");
  }

  chat(name: string, text: string, system = false) {
    const line = document.createElement("div");
    line.className = system ? "chat-line system" : "chat-line";
    line.innerHTML = system ? esc(text) : `<b>${esc(name)}</b> ${esc(text)}`;
    this.chatLog.appendChild(line);
    while (this.chatLog.children.length > 8) this.chatLog.firstElementChild!.remove();
    setTimeout(() => line.classList.add("fade"), 12000);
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
