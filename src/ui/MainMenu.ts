import { DYE_COLORS, HAIR_COLORS, LOOKS, SKIN_TONES, type LookId, type LookStyle, type PlayerIdentity, type WorldSummary } from "../../shared/protocol";
import type { CharacterAsset } from "../assets/Assets";
import { api, SERVER_URL } from "../net/api";
import { clearCharacter, exportIdentity, importIdentity, loadLook, loadStyle, prefGet, prefSet, saveIdentity, saveLook, saveStyle } from "../net/identity";
import { esc } from "./Hud";
import { LookPreview } from "./LookPreview";

export interface MenuCallbacks {
  onPlay: (world: WorldSummary) => void;
  onOffline: () => void;
  /** Load a character for the appearance preview. */
  loadLook: (look: LookId) => Promise<CharacterAsset | null>;
  onSettings: () => void;
}

const LOOK_LABELS: Record<LookId, string> = {
  villager_m: "Farmer",
  villager_f: "Farmer",
  fisher_m: "Fisherman",
  fisher_f: "Fisherwoman",
  ranger_m: "Ranger",
  ranger_f: "Ranger",
};

/** Title screen over the live Lý Sơn backdrop: name, SMP worlds (create / join / continue), art style sampler. */
export class MainMenu {
  readonly el: HTMLElement;
  worlds: WorldSummary[] = [];
  private err = "";
  private busy = false;
  private serverDown = false;
  private look: LookId;
  private style: LookStyle = loadStyle();
  private status: string | null = "Preparing the island…";
  /** two-step confirmation for destructive world actions: which world, and leave or delete */
  private confirm: { id: string; act: "leave" | "delete" } | null = null;
  private account: "closed" | "backup" | "restore" | "clear" = "closed";

  /** Shown under the title while the island is still loading behind the menu. */
  setStatus(msg: string | null) {
    this.status = msg;
    const el = this.el.querySelector(".menu-status");
    if (el) {
      el.textContent = msg ?? "";
      el.classList.toggle("hidden", !msg);
    }
  }
  private preview: LookPreview | null = null;

  constructor(
    parent: HTMLElement,
    private me: PlayerIdentity,
    private cb: MenuCallbacks,
  ) {
    this.el = document.createElement("div");
    this.el.className = "overlay menu";
    parent.appendChild(this.el);
    this.look = loadLook(me.id);
    try {
      this.preview = new LookPreview();
      this.showLook();
    } catch (e) {
      console.warn("[menu] no look preview", e); // WebGL context limit etc.: the picker still works by name
    }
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
    const swatches = (label: string, slot: number, cols: readonly string[]) =>
      `<div class="swatches"><span class="muted small">${label}</span>${cols
        .map(
          (c, i) =>
            `<button class="swatch ${this.style[slot] === i ? "on" : ""} ${i === 0 ? "auto" : ""}" data-style="${slot},${i}" title="${i === 0 ? "Default" : c}" aria-label="${label} ${i === 0 ? "default" : i}" style="--c:${c}"></button>`,
        )
        .join("")}</div>`;
    const last = prefGet("last_world");
    const lastWorld = this.worlds.find((w) => w.id === last) ?? null;
    const worldRow = (w: WorldSummary) => {
      const on = w.members.filter((m) => m.online);
      return `<div class="world">
        <div class="world-main"><b>${esc(w.name)}</b> <span class="muted small">${w.role === "owner" ? "yours" : `by ${esc(w.ownerName)}`}</span>
          <div class="muted small"><span class="dot ${on.length ? "on" : ""}"></span>${on.length ? `${on.length} online: ${on.map((m) => esc(m.name)).join(", ")}` : "nobody online"} · ${w.members.length} member${w.members.length === 1 ? "" : "s"} · <code>${esc(w.invite)}</code></div></div>
        <div class="world-actions">${
          this.confirm?.id === w.id
            ? `<button class="small danger" data-confirm="${esc(w.id)}">${this.confirm.act === "delete" ? "Delete for everyone?" : "Leave world?"}</button><button class="small ghost" data-act="cancel">No</button>`
            : `<button class="small" data-play="${esc(w.id)}">Play</button><button class="small ghost" data-${w.role === "owner" ? "delete" : "leave"}="${esc(w.id)}" title="${w.role === "owner" ? "Delete this world" : "Leave this world"}">${w.role === "owner" ? "🗑" : "⎋"}</button>`
        }</div></div>`;
    };
    this.el.innerHTML = `
      <div class="menu-col">
        <div class="title">
          <h1>Boatrunners</h1>
          <div class="subtitle">Ra khơi · set out to sea</div>
          <div class="menu-status muted small ${this.status ? "" : "hidden"}">${esc(this.status ?? "")}</div>
        </div>
        <div class="panel you">
          <label class="field">Your name
            <input id="m-name" maxlength="20" value="${esc(this.me.name)}" placeholder="e.g. Minh"/>
          </label>
          <div class="look-picker">
            <div class="look-canvas"></div>
            <div class="look-ctl">
              <div class="muted small">Your look</div>
              <div class="row">
                <button class="ghost small" data-look="-1" aria-label="Previous look">◀</button>
                <b class="look-name">${LOOK_LABELS[this.look]} ${this.look.endsWith("_f") ? "♀" : "♂"}</b>
                <button class="ghost small" data-look="1" aria-label="Next look">▶</button>
              </div>
              ${swatches("Hair", 0, HAIR_COLORS)}${swatches("Clothes", 1, DYE_COLORS)}${swatches("Skin", 2, SKIN_TONES)}
            </div>
          </div>
          ${named ? "" : `<div class="row"><button data-act="name">Continue</button></div>`}
        </div>
        ${this.err ? `<div class="error">${esc(this.err)}</div>` : ""}
        ${
          named
            ? `<div class="panel worlds-panel">
          <button class="big" data-act="global" ${this.busy ? "disabled" : ""}>▶ Play</button>
          ${this.serverDown ? `<div class="muted small">Can't reach the world server right now. You can still explore the solo world.</div>` : ""}
          <div class="row">
            <button class="ghost small" data-act="offline">🏝 Solo world (offline)</button>
            <button class="ghost small" data-act="settings">⚙ Settings</button>
          </div>
        </div>`
            : ""
        }
        ${named ? this.accountHtml() : ""}
        <div class="credits muted small">WASD to move, left click to use what you hold, E to interact, Tab for your bag</div>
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
    if (this.preview) this.el.querySelector(".look-canvas")!.appendChild(this.preview.canvas);
  }

  private accountHtml() {
    if (this.account === "closed")
      return `<div class="row account-row"><button class="ghost small" data-act="account">💾 Save your character</button><button class="ghost small" data-act="restore">📂 Load a character</button><button class="ghost small" data-act="clear">🗑 Clear character</button></div>`;
    if (this.account === "clear")
      return `<div class="panel account"><b>Clear character data</b>
        <div class="muted small">This wipes the character from this browser: name, look, solo save and local progress (journal, quests, treasure maps, looted chests). You start over as a new character. Your settings stay. To keep this character, save its code first (💾): it can be loaded again later.</div>
        <div class="row"><button class="ghost small danger" data-act="clear-go">Clear it</button><button class="ghost small" data-act="account-close">Cancel</button></div></div>`;
    if (this.account === "backup")
      return `<div class="panel account"><b>Save your character</b>
        <div class="muted small">This code is your character: your worlds and saves go with it. Copy it somewhere safe, and use "Load a character" on another browser or device to carry on there. Anyone with it can play as you, so don't share it.</div>
        <div class="row"><input id="m-backup" readonly value="${esc(exportIdentity(this.me))}"/><button class="small" data-act="copycode">Copy</button></div>
        <div class="row"><button class="ghost small" data-act="account-close">Done</button></div></div>`;
    return `<div class="panel account"><b>Load a character</b>
      <div class="muted small">Paste a saved character's code. It replaces the character in this browser, so save this one first if you want to keep it.</div>
      <div class="row"><input id="m-restore" placeholder="BR1.…"/><button class="small" data-act="restore-go">Load</button></div>
      <div class="row"><button class="ghost small" data-act="account-close">Cancel</button></div></div>`;
  }

  private showLook() {
    const want = this.look;
    void this.cb.loadLook(want).then((a) => {
      if (this.look === want) this.preview?.setCharacter(a, this.style);
    });
    this.preview?.start();
  }

  private async click(b: HTMLButtonElement) {
    const act = b.dataset.act;
    this.err = "";
    if (b.dataset.leave || b.dataset.delete) {
      this.confirm = { id: (b.dataset.leave ?? b.dataset.delete)!, act: b.dataset.leave ? "leave" : "delete" };
      return this.render();
    }
    if (act === "cancel") {
      this.confirm = null;
      return this.render();
    }
    if (b.dataset.confirm && this.confirm) {
      const { id, act: what } = this.confirm;
      this.confirm = null;
      try {
        if (what === "delete") await api.deleteWorld(id, this.me);
        else await api.leave(id, this.me);
        if (prefGet("last_world") === id) prefSet("last_world", "");
      } catch (e) {
        this.err = (e as Error).message;
      }
      return this.refresh();
    }
    if (act === "account" || act === "restore" || act === "clear" || act === "account-close") {
      this.account = act === "account" ? "backup" : act === "restore" ? "restore" : act === "clear" ? "clear" : "closed";
      return this.render();
    }
    if (act === "clear-go") {
      clearCharacter();
      location.reload();
      return;
    }
    if (act === "copycode") {
      await navigator.clipboard?.writeText(exportIdentity(this.me)).catch(() => {});
      b.textContent = "Copied!";
      return;
    }
    if (act === "restore-go") {
      const id = importIdentity(this.el.querySelector<HTMLInputElement>("#m-restore")?.value ?? "");
      if (!id) {
        this.err = "That doesn't look like a saved Boatrunners character (the code starts with BR1.).";
        return this.render();
      }
      Object.assign(this.me, id, { name: id.name || this.me.name });
      saveIdentity(this.me);
      this.account = "closed";
      this.err = "";
      return this.refresh();
    }
    if (b.dataset.style) {
      const [slot, i] = b.dataset.style.split(",").map(Number);
      this.style = [...this.style] as LookStyle;
      this.style[slot] = i;
      saveStyle(this.style);
      this.showLook();
      return this.render();
    }
    if (b.dataset.look) {
      const i = LOOKS.indexOf(this.look);
      this.look = LOOKS[(i + Number(b.dataset.look) + LOOKS.length) % LOOKS.length];
      saveLook(this.look);
      this.showLook();
      return this.render();
    }
    if (b.dataset.play) {
      const w = this.worlds.find((x) => x.id === b.dataset.play);
      if (w) {
        prefSet("last_world", w.id);
        this.cb.onPlay(w);
      }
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
    if (act === "global") {
      this.busy = true;
      this.render();
      try {
        const w = await api.joinGlobal(this.me);
        this.busy = false;
        return this.cb.onPlay(w);
      } catch (e) {
        this.busy = false;
        this.err = `Couldn't join the world: ${(e as Error).message}`;
        return this.render();
      }
    }
    if (act === "settings") return this.cb.onSettings();
    this.busy = true;
    try {
      if (act === "create") {
        const wn = this.el.querySelector<HTMLInputElement>("#m-wname")!.value.trim() || `${this.me.name}'s Sea`;
        const w = await api.create({ player: this.me, worldName: wn.slice(0, 32) });
        prefSet("last_world", w.id);
        this.busy = false;
        return this.cb.onPlay(w);
      }
      if (act === "join") {
        const code = this.el.querySelector<HTMLInputElement>("#m-code")!.value.trim();
        if (!code) throw new Error("Enter an invite code.");
        const w = await api.join({ player: this.me, invite: code });
        prefSet("last_world", w.id);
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
    this.preview?.start();
    void this.refresh();
  }
  hide() {
    this.el.classList.add("hidden");
    this.preview?.stop();
  }
}
