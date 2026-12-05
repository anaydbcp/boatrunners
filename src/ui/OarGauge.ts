// The oars at a glance while you row: how hard each side is pulling (port on the left, starboard on the right) and
// how many hands are on them. A side's bar fills at a full bench of rowers; backing water shows amber.
import type { Oars } from "../boats/Boat";

export class OarGauge {
  private el: HTMLElement;
  private fill: [HTMLElement, HTMLElement];
  private mid: HTMLElement;
  private shown = false;

  constructor(parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "oar-gauge";
    this.el.innerHTML = `<div class="oar-side"><b>A</b><span>port</span><div class="oar-bar"><i></i></div></div>
      <div class="oar-mid"></div>
      <div class="oar-side stbd"><div class="oar-bar"><i></i></div><span>starboard</span><b>D</b></div>`;
    parent.appendChild(this.el);
    const bars = this.el.querySelectorAll<HTMLElement>(".oar-bar i");
    this.fill = [bars[0], bars[1]];
    this.mid = this.el.querySelector(".oar-mid")!;
  }

  /** power: each side, in full benches (negative backing); note: the middle line */
  update(power: Oars | null, note = "") {
    const show = !!power;
    if (show !== this.shown) this.el.classList.toggle("show", (this.shown = show));
    if (!power) return;
    [power.port, power.stbd].forEach((v, i) => {
      const f = this.fill[i];
      f.style.width = `${Math.min(1, Math.abs(v)) * 100}%`;
      f.classList.toggle("back", v < 0);
      f.classList.toggle("over", Math.abs(v) > 1.01);
    });
    if (this.mid.textContent !== note) this.mid.textContent = note;
  }
}
