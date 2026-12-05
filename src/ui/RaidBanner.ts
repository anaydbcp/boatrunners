// The raid notice: "Pirate sails sighted off An Vĩnh — raid in 42s" in the minute before a raid (everyone sees it:
// it comes from the shared schedule), then a small tracker while the raid is on.
import "./combat.css";

export class RaidBanner {
  private el: HTMLElement;
  private title: HTMLElement;
  private sub: HTMLElement;
  private last = "";

  constructor(parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "raid-banner";
    this.el.innerHTML = `<div class="rb-title"></div><div class="rb-sub"></div>`;
    this.title = this.el.querySelector(".rb-title")!;
    this.sub = this.el.querySelector(".rb-sub")!;
    parent.appendChild(this.el);
  }

  /** Show `title`/`sub` (null: hide). `compact`: the small in-raid tracker; `urgent`: the last seconds. */
  set(title: string | null, sub = "", o: { compact?: boolean; urgent?: boolean } = {}) {
    const key = title === null ? "" : `${title}|${sub}|${o.compact ? 1 : 0}|${o.urgent ? 1 : 0}`;
    if (key === this.last) return;
    const wasCompact = this.el.classList.contains("compact");
    this.last = key;
    this.el.classList.toggle("show", title !== null);
    if (title === null) return;
    this.title.textContent = title;
    this.sub.textContent = sub;
    this.el.classList.toggle("compact", !!o.compact);
    this.el.classList.toggle("urgent", !!o.urgent);
    if (!!o.compact !== wasCompact) this.pulse();
  }

  /** A ring of light round the banner (the horn sounding). */
  pulse() {
    this.el.classList.remove("pulse");
    void this.el.offsetWidth;
    this.el.classList.add("pulse");
  }

  dispose() {
    this.el.remove();
  }
}
