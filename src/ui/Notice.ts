import { esc } from "./Hud";

export interface NoticeAction {
  label: string;
  primary?: boolean;
  run: () => void;
}

/** Blocking centred notice (disconnected, update available, confirmations). */
export class Notice {
  readonly el: HTMLElement;
  constructor(parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "overlay notice hidden";
    parent.appendChild(this.el);
  }
  get visible() {
    return !this.el.classList.contains("hidden");
  }
  show(title: string, body: string, actions: NoticeAction[]) {
    this.el.innerHTML = `<div class="panel"><h2>${esc(title)}</h2><p>${esc(body)}</p><div class="row">${actions
      .map((a, i) => `<button class="${a.primary ? "" : "ghost"}" data-i="${i}">${esc(a.label)}</button>`)
      .join("")}</div></div>`;
    this.el.querySelectorAll<HTMLButtonElement>("button").forEach((b) =>
      b.addEventListener("click", () => {
        this.hide();
        actions[Number(b.dataset.i)].run();
      }),
    );
    this.el.classList.remove("hidden");
  }
  hide() {
    this.el.classList.add("hidden");
  }
  dispose() {
    this.el.remove();
  }
}
