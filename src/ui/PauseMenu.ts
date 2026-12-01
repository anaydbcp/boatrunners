import type { WorldSummary } from "../../shared/protocol";
import { esc } from "./Hud";
import { api } from "../net/api";
import { loadIdentity } from "../net/identity";

export interface PauseOpts {
  worldName: string;
  summary: WorldSummary | null;
  myId: string;
  offline: boolean;
  onResume: () => void;
  onLeave: () => void;
  onRespawn: () => void;
}

export class PauseMenu {
  readonly el: HTMLElement;
  visible = false;
  constructor(
    parent: HTMLElement,
    private o: PauseOpts,
  ) {
    this.el = document.createElement("div");
    this.el.className = "overlay pause hidden";
    parent.appendChild(this.el);
    this.render();
  }

  setSummary(s: WorldSummary) {
    this.o.summary = s;
    if (this.visible) this.render();
  }

  private render() {
    const s = this.o.summary;
    const owner = s?.role === "owner";
    this.el.innerHTML = `
      <div class="panel">
        <h2>${esc(this.o.worldName)}</h2>
        ${
          s
            ? `<div class="invite">Invite friends with code <code>${esc(s.invite)}</code> <button class="ghost small" data-act="copy">Copy</button></div>
               <div class="members">${s.members
                 .map(
                   (m) =>
                     `<div class="member ${m.online ? "on" : "off"}"><span class="dot"></span>${esc(m.name)}${m.role === "owner" ? " ★" : ""}${
                       owner && m.id !== this.o.myId ? ` <button class="ghost small danger" data-revoke="${esc(m.id)}">Remove</button>` : ""
                     }</div>`,
                 )
                 .join("")}</div>`
            : `<p class="muted">Solo test world — nothing is shared. Create or join an SMP world from the main menu to play with friends.</p>`
        }
        <div class="row">
          <button data-act="resume">Resume</button>
          <button class="ghost" data-act="respawn">Return to spawn</button>
          <button class="ghost" data-act="leave">Leave world</button>
        </div>
      </div>`;
    this.el.querySelectorAll<HTMLButtonElement>("button").forEach((b) =>
      b.addEventListener("click", async () => {
        const act = b.dataset.act;
        if (act === "resume") this.o.onResume();
        else if (act === "leave") this.o.onLeave();
        else if (act === "respawn") this.o.onRespawn();
        else if (act === "copy" && s) {
          await navigator.clipboard?.writeText(s.invite).catch(() => {});
          b.textContent = "Copied!";
        } else if (b.dataset.revoke && s) {
          b.disabled = true;
          try {
            this.setSummary(await api.revoke(s.id, loadIdentity(), b.dataset.revoke));
          } catch (e) {
            b.textContent = String((e as Error).message);
          }
        }
      }),
    );
  }

  show() {
    this.visible = true;
    this.render();
    this.el.classList.remove("hidden");
  }
  hide() {
    this.visible = false;
    this.el.classList.add("hidden");
  }
  dispose() {
    this.el.remove();
  }
}
