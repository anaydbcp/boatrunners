import { settings, type CameraView, type Quality } from "../game/Settings";

/** Settings overlay, opened from the main menu or the pause menu. Changes apply live and are saved. */
export class SettingsPanel {
  readonly el: HTMLElement;
  private onClose: (() => void) | null = null;

  constructor(parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "overlay settings hidden";
    parent.appendChild(this.el);
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.close();
      }
    });
  }

  get visible() {
    return !this.el.classList.contains("hidden");
  }

  open(onClose?: () => void) {
    this.onClose = onClose ?? null;
    this.render();
    this.el.classList.remove("hidden");
  }

  close() {
    this.el.classList.add("hidden");
    const f = this.onClose;
    this.onClose = null;
    f?.();
  }

  private render() {
    const s = settings.value;
    const q = (v: Quality, label: string) => `<button class="${s.quality === v ? "" : "ghost"} small" data-q="${v}">${label}</button>`;
    const cam = (v: CameraView, label: string) => `<button class="${s.camera === v ? "" : "ghost"} small" data-cam="${v}">${label}</button>`;
    this.el.innerHTML = `
      <div class="panel">
        <h2>Settings</h2>
        <h3>Controls</h3>
        <label class="field"><span class="lbl">Look sensitivity <span class="val" data-for="sens">${s.sensitivity.toFixed(2)}×</span></span>
          <input type="range" id="s-sens" min="0.2" max="3" step="0.05" value="${s.sensitivity}"/></label>
        <label class="check"><input type="checkbox" id="s-inv" ${s.invertY ? "checked" : ""}/> Invert vertical look</label>
        <div class="field">Camera
          <div class="row tight">${cam("first", "First person")}${cam("third", "Third person")}</div>
          <div class="muted small">Press V in game to switch.</div>
        </div>
        <h3>Graphics</h3>
        <label class="field"><span class="lbl">Field of view <span class="val" data-for="fov">${s.fov}°</span></span>
          <input type="range" id="s-fov" min="50" max="90" step="1" value="${s.fov}"/></label>
        <div class="field">Quality
          <div class="row tight">${q("low", "Low")}${q("medium", "Medium")}${q("high", "High")}</div>
          <div class="muted small">Low turns off shadows and thins the grass — try it if the game stutters.</div>
        </div>
        <h3>Sound</h3>
        <label class="field"><span class="lbl">Volume <span class="val" data-for="vol">${Math.round(s.volume * 100)}%</span></span>
          <input type="range" id="s-vol" min="0" max="1" step="0.05" value="${s.volume}"/></label>
        <div class="row">
          <button data-act="close">Done</button>
          <button class="ghost" data-act="reset">Reset to defaults</button>
        </div>
      </div>`;
    const $ = <T extends HTMLElement>(sel: string) => this.el.querySelector(sel) as T;
    const val = (k: string, t: string) => ($(`[data-for="${k}"]`).textContent = t);
    $<HTMLInputElement>("#s-sens").addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      settings.set({ sensitivity: v });
      val("sens", `${v.toFixed(2)}×`);
    });
    $<HTMLInputElement>("#s-inv").addEventListener("change", (e) => settings.set({ invertY: (e.target as HTMLInputElement).checked }));
    $<HTMLInputElement>("#s-fov").addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      settings.set({ fov: v });
      val("fov", `${v}°`);
    });
    $<HTMLInputElement>("#s-vol").addEventListener("input", (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      settings.set({ volume: v });
      val("vol", `${Math.round(v * 100)}%`);
    });
    this.el.querySelectorAll<HTMLButtonElement>("button").forEach((b) =>
      b.addEventListener("click", () => {
        if (b.dataset.q) {
          settings.set({ quality: b.dataset.q as Quality });
          this.render();
        } else if (b.dataset.cam) {
          settings.set({ camera: b.dataset.cam as CameraView });
          this.render();
        } else if (b.dataset.act === "close") this.close();
        else if (b.dataset.act === "reset") {
          settings.reset();
          this.render();
        }
      }),
    );
  }
}
