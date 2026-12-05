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
  onSettings: () => void;
  onRecall: () => void;
  onSkipTutorial: () => void;
  tutorialActive: () => boolean;
}

export class PauseMenu {
  readonly el: HTMLElement;
  visible = false;
  private confirmRevoke: string | null = null;
  constructor(
    parent: HTMLElement,
    private o: PauseOpts,
  ) {
    this.el = document.createElement("div");
    this.el.className = "overlay pause hidden";
    parent.appendChild(this.el);
    this.el.addEventListener("mousedown", (e) => e.target === this.el && this.o.onResume());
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
            ? `${s.invite ? `<div class="invite">Invite friends with code <code>${esc(s.invite)}</code> <button class="ghost small" data-act="copy">Copy</button></div>` : `<div class="invite muted">Everyone plays in this one world · ${s.members.filter((m) => m.online).length} here now</div>`}
               <div class="members">${s.members
                 .map(
                   (m) =>
                     `<div class="member ${m.online ? "on" : "off"}"><span class="dot"></span>${esc(m.name)}${m.role === "owner" ? " ★" : ""}${
                       owner && m.id !== this.o.myId
                         ? this.confirmRevoke === m.id
                           ? ` <button class="small danger" data-revoke-yes="${esc(m.id)}">Remove ${esc(m.name)} for good?</button> <button class="ghost small" data-revoke-no="1">No</button>`
                           : ` <button class="ghost small danger" data-revoke="${esc(m.id)}">Remove</button>`
                         : ""
                     }</div>`,
                 )
                 .join("")}</div>`
            : `<p class="muted">Solo test world — nothing is shared. Create or join an SMP world from the main menu to play with friends.</p>`
        }
        <div class="row">
          <button data-act="resume">Resume <span class="key-hint">Esc</span></button>
          <button class="ghost" data-act="settings">Settings</button>
          <button class="ghost" data-act="respawn">Go to the nearest village</button>
          <button class="ghost" data-act="recall">Recall my boat</button>
          ${this.o.tutorialActive() ? `<button class="ghost" data-act="skiptut">Skip tutorial</button>` : ""}
          <button class="ghost" data-act="leave">Leave world</button>
        </div>
      </div>`;
    this.el.querySelectorAll<HTMLButtonElement>("button").forEach((b) =>
      b.addEventListener("click", async () => {
        const act = b.dataset.act;
        if (act === "resume") this.o.onResume();
        else if (act === "leave") this.o.onLeave();
        else if (act === "respawn") this.o.onRespawn();
        else if (act === "settings") this.o.onSettings();
        else if (act === "recall") this.o.onRecall();
        else if (act === "skiptut") {
          this.o.onSkipTutorial();
          this.render();
        }
        else if (act === "copy" && s) {
          await navigator.clipboard?.writeText(s.invite).catch(() => {});
          b.textContent = "Copied!";
        } else if (b.dataset.revoke) {
          // removing someone can't be undone: ask first
          this.confirmRevoke = b.dataset.revoke;
          this.render();
        } else if (b.dataset.revokeNo) {
          this.confirmRevoke = null;
          this.render();
        } else if (b.dataset.revokeYes && s) {
          b.disabled = true;
          this.confirmRevoke = null;
          try {
            this.setSummary(await api.revoke(s.id, loadIdentity(), b.dataset.revokeYes));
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
