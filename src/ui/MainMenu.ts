import type { PlayerIdentity, WorldSummary } from "../../shared/protocol";
import { api, SERVER_URL } from "../net/api";
import { saveIdentity } from "../net/identity";
import { esc } from "./Hud";

export interface MenuCallbacks {
  onPlay: (world: WorldSummary) => void;
  onOffline: () => void;
}

/** Title screen over the live Lý Sơn backdrop: name, SMP worlds (create / join / continue), art style sampler. */
export class MainMenu {
  readonly el: HTMLElement;
  worlds: WorldSummary[] = [];
  private err = "";
  private busy = false;
  private serverDown = false;

  constructor(
    parent: HTMLElement,
    private me: PlayerIdentity,
    private cb: MenuCallbacks,
  ) {
    this.el = document.createElement("div");
    this.el.className = "overlay menu";
    parent.appendChild(this.el);
    this.render();
    if (me.name) void this.refresh();
  }

  async refresh() {
    try {
      this.worlds = await api.mine(this.me);
      this.serverDown = false;
    } catch (e) {
      this.serverDown = true;
      console.warn("[menu] server unreachable", SERVER_URL, e);
    }
    this.render();
  }

  private render() {
    const named = !!this.me.name;
    this.el.innerHTML = `
      <div class="menu-col">
        <div class="title">
          <h1>Boatrunners</h1>
          <div class="subtitle">Ra khơi · set out to sea</div>
        </div>
        <div class="panel">
          <label class="field">Your name
            <input id="m-name" maxlength="20" value="${esc(this.me.name)}" placeholder="e.g. Minh"/>
          </label>
          ${this.err ? `<div class="error">${esc(this.err)}</div>` : ""}
          ${
            named
              ? `
          <h3>Your worlds</h3>
          <div class="worlds">${
            this.serverDown
              ? `<div class="muted">Can't reach the world server. You can still try the solo test world.</div>`
              : this.worlds.length
                ? this.worlds
                    .map((w) => {
                      const on = w.members.filter((m) => m.online);
                      return `<div class="world">
                        <div><b>${esc(w.name)}</b> <span class="muted">${w.role === "owner" ? "owner" : `by ${esc(w.ownerName)}`}</span>
                        <div class="muted small">${on.length} online${on.length ? `: ${on.map((m) => esc(m.name)).join(", ")}` : ""} · ${w.members.length} members · code <code>${esc(w.invite)}</code></div></div>
                        <button data-play="${esc(w.id)}">Play</button></div>`;
                    })
                    .join("")
                : `<div class="muted">No worlds yet — create one and invite friends, or join with a code.</div>`
          }</div>
          <div class="row">
            <input id="m-wname" maxlength="32" placeholder="New world name" value="${esc(this.me.name)}'s Sea"/>
            <button data-act="create" ${this.busy ? "disabled" : ""}>Create world</button>
          </div>
          <div class="row">
            <input id="m-code" maxlength="20" placeholder="Invite code (e.g. LYSON-7Q2K)"/>
            <button data-act="join" class="ghost" ${this.busy ? "disabled" : ""}>Join</button>
          </div>
          <div class="row"><button class="ghost small" data-act="offline">Solo test world (offline)</button></div>`
              : `<div class="row"><button data-act="name">Continue</button></div>`
          }
        </div>
      </div>`;
    const name = this.el.querySelector<HTMLInputElement>("#m-name")!;
    const commitName = () => {
      const v = name.value.trim().slice(0, 20);
      if (v && v !== this.me.name) {
        this.me.name = v;
        saveIdentity(this.me);
        return true;
      }
      return false;
    };
    name.addEventListener("change", () => {
      if (commitName()) void this.refresh();
    });
    name.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && commitName()) void this.refresh();
    });
    this.el.querySelectorAll<HTMLButtonElement>("button").forEach((b) =>
      b.addEventListener("click", () => this.click(b)),
    );
  }

  private async click(b: HTMLButtonElement) {
    const act = b.dataset.act;
    this.err = "";
    if (b.dataset.play) {
      const w = this.worlds.find((x) => x.id === b.dataset.play);
      if (w) this.cb.onPlay(w);
      return;
    }
    if (act === "name") {
      const v = this.el.querySelector<HTMLInputElement>("#m-name")!.value.trim().slice(0, 20);
      if (!v) {
        this.err = "Pick a name first.";
        return this.render();
      }
      this.me.name = v;
      saveIdentity(this.me);
      this.render();
      return this.refresh();
    }
    if (act === "offline") return this.cb.onOffline();
    this.busy = true;
    try {
      if (act === "create") {
        const wn = this.el.querySelector<HTMLInputElement>("#m-wname")!.value.trim() || `${this.me.name}'s Sea`;
        const w = await api.create({ player: this.me, worldName: wn.slice(0, 32) });
        this.busy = false;
        return this.cb.onPlay(w);
      }
      if (act === "join") {
        const code = this.el.querySelector<HTMLInputElement>("#m-code")!.value.trim();
        if (!code) throw new Error("Enter an invite code.");
        const w = await api.join({ player: this.me, invite: code });
        this.busy = false;
        return this.cb.onPlay(w);
      }
    } catch (e) {
      this.err = (e as Error).message;
    }
    this.busy = false;
    this.render();
  }

  setError(msg: string) {
    this.err = msg;
    this.render();
  }
  show() {
    this.el.classList.remove("hidden");
    void this.refresh();
  }
  hide() {
    this.el.classList.add("hidden");
  }
}
