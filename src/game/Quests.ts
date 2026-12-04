import * as THREE from "three";
import { DAY_LENGTH_MS } from "../../shared/protocol";
import { ITEMS, rankFor } from "../../shared/items";
import { dailyQuests, QUEST_POOL, type QuestDef } from "../../shared/quests";
import { prefGet, prefSet } from "../net/identity";
import { PLACES } from "../world/island";
import type { Inventory } from "./Inventory";

interface Active {
  id: string;
  day: number;
  visited?: boolean;
}

interface TutorialStep {
  text: string;
  done: (q: Quests) => boolean;
}

/** First-steps checklist for new players (skippable from the pause menu). */
const TUTORIAL: TutorialStep[] = [
  { text: "Walk to An Vĩnh's village square (WASD, mouse to look)", done: (q) => q.nearVillage },
  { text: "Gather 3 wood: press E next to a tree", done: (q) => q.inv.count("wood") >= 3 },
  { text: "Gather 4 fiber from bushes, ferns and tall grass", done: (q) => q.inv.count("fiber") >= 4 },
  { text: "Open your bag (Tab)", done: (q) => q.flags.has("bag") },
  { text: "Twist a rope at the crafting table in the square (E)", done: (q) => q.inv.count("rope") >= 1 || q.flags.has("crafted") },
  { text: "Read the guild's quest board in the square (E)", done: (q) => q.flags.has("board") },
  { text: "Row out in your boat: E at the dock, W/S to row, A/D to steer", done: (q) => q.flags.has("boat") },
];

/**
 * Guild contracts (accepted per world, kept in this browser), coins + renown rewards, and the tutorial.
 * Renders a small tracker in the HUD.
 */
export class Quests {
  active: Active[] = [];
  doneToday = new Set<string>(); // `${day}:${id}`
  flags = new Set<string>();
  tutorial = -1; // step index, -1 = not running
  nearVillage = false;
  private tracker: HTMLElement;
  private key: string;
  onToast: (msg: string) => void = () => {};

  constructor(
    hudEl: HTMLElement,
    readonly inv: Inventory,
    private worldId: string,
    private createdAt: number,
    private now: () => number,
    firstTimeHere: boolean,
  ) {
    this.key = `quests_${worldId}`;
    try {
      const s = JSON.parse(prefGet(this.key) ?? "{}");
      this.active = Array.isArray(s.active) ? s.active.filter((a: Active) => QUEST_POOL.some((q) => q.id === a.id)) : [];
      this.doneToday = new Set(Array.isArray(s.done) ? s.done : []);
    } catch {
      /* fresh */
    }
    const t = prefGet("tutorial_step");
    if (t === null && firstTimeHere) this.tutorial = 0;
    else if (t !== null && Number(t) >= 0 && Number(t) < TUTORIAL.length) this.tutorial = Number(t);
    this.tracker = document.createElement("div");
    this.tracker.className = "tracker";
    hudEl.appendChild(this.tracker);
  }

  get day() {
    return Math.floor((this.now() - this.createdAt) / DAY_LENGTH_MS);
  }
  get offers(): QuestDef[] {
    return dailyQuests(this.worldId, this.day);
  }
  get rank() {
    return rankFor(this.inv.count("renown"));
  }
  def(id: string) {
    return QUEST_POOL.find((q) => q.id === id)!;
  }
  isActive(id: string) {
    return this.active.some((a) => a.id === id);
  }
  isDone(id: string) {
    return this.doneToday.has(`${this.day}:${id}`);
  }

  progress(a: Active): { have: number; need: number; ready: boolean } {
    const q = this.def(a.id);
    if (q.kind === "visit") return { have: a.visited ? 1 : 0, need: 1, ready: !!a.visited };
    const have = this.inv.count(q.item!);
    return { have: Math.min(have, q.n!), need: q.n!, ready: have >= q.n! };
  }

  accept(id: string) {
    if (this.isActive(id) || this.isDone(id) || this.active.length >= 5) return;
    this.active.push({ id, day: this.day });
    this.save();
  }

  turnIn(id: string): boolean {
    const a = this.active.find((x) => x.id === id);
    if (!a || !this.progress(a).ready) return false;
    const q = this.def(id);
    if (q.kind === "deliver" && !this.inv.remove(q.item!, q.n!)) return false;
    this.active = this.active.filter((x) => x !== a);
    this.doneToday.add(`${this.day}:${id}`);
    this.inv.add("coin", q.reward);
    this.inv.add("renown", 1);
    this.save();
    const rank = this.rank;
    this.onToast(`✔ ${q.title}: 🪙 +${q.reward}${rank !== rankFor(this.inv.count("renown") - 1) ? ` · New guild rank: ${rank}!` : ""}`);
    return true;
  }

  flag(f: string) {
    this.flags.add(f);
  }

  skipTutorial() {
    this.tutorial = -1;
    prefSet("tutorial_step", String(TUTORIAL.length));
  }

  /** Per frame: visit checks, tutorial progress, tracker text. */
  update(pos: THREE.Vector3) {
    this.nearVillage = Math.hypot(pos.x - PLACES.village.x, pos.z - PLACES.village.z) < 10;
    for (const a of this.active) {
      const q = this.def(a.id);
      if (q.kind === "visit" && !a.visited && Math.hypot(pos.x - q.place!.x, pos.z - q.place!.z) < q.place!.r) {
        a.visited = true;
        this.save();
        this.onToast(`📍 ${q.place!.name} surveyed. Report back to the quest board.`);
      }
    }
    if (this.tutorial >= 0) {
      while (this.tutorial < TUTORIAL.length && TUTORIAL[this.tutorial].done(this)) {
        this.tutorial++;
        prefSet("tutorial_step", String(this.tutorial));
        if (this.tutorial === TUTORIAL.length) {
          this.inv.add("coin", 20);
          this.onToast("🎉 Tutorial complete: 🪙 +20. Pick up contracts at the quest board for more.");
          this.tutorial = -1;
        }
      }
    }
    this.render();
  }

  private lastHtml = "";
  private render() {
    const parts: string[] = [];
    if (this.tutorial >= 0) {
      const steps = TUTORIAL.map((s, i) => `<li class="${i < this.tutorial ? "done" : i === this.tutorial ? "now" : ""}">${s.text}</li>`).join("");
      parts.push(`<div class="t-head">First steps · ${this.tutorial}/${TUTORIAL.length}</div><ol>${steps}</ol>`);
    }
    if (this.active.length) {
      parts.push(
        `<div class="t-head">Contracts</div><ul>${this.active
          .map((a) => {
            const q = this.def(a.id);
            const p = this.progress(a);
            const what = q.kind === "visit" ? (p.ready ? "report back" : q.place!.name) : `${ITEMS[q.item!].icon} ${p.have}/${p.need}`;
            return `<li class="${p.ready ? "ready" : ""}">${q.title} <span>${what}</span></li>`;
          })
          .join("")}</ul>`,
      );
    }
    const html = parts.join("");
    if (html !== this.lastHtml) {
      this.tracker.innerHTML = html;
      this.tracker.classList.toggle("hidden", !html);
      this.lastHtml = html;
    }
  }

  private save() {
    const day = this.day;
    const done = [...this.doneToday].filter((k) => Number(k.split(":")[0]) >= day - 1);
    prefSet(this.key, JSON.stringify({ active: this.active, done }));
  }

  dispose() {
    this.tracker.remove();
  }
}
