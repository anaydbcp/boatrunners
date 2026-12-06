import * as THREE from "three";
import { DAY_LENGTH_MS } from "../../shared/protocol";
import { ITEMS, rankFor } from "../../shared/items";
import { dailyQuests, QUEST_POOL, type QuestDef } from "../../shared/quests";
import { prefGet, prefSet } from "../net/identity";
import { PLACES } from "../world/island";
import { TOWN } from "../world/mainland";
import { TOWN_SQUARE } from "../world/town";
import type { Inventory } from "./Inventory";

interface Active {
  id: string;
  day: number;
  visited?: boolean;
}

/**
 * Where the tracker's marker points: a place, or (with `station`) the nearest station of that kind to `near` (or to
 * you, without it). See TownLife, which draws it.
 */
export interface Waypoint {
  label: string;
  x?: number;
  z?: number;
  station?: "market" | "quests" | "crafting" | "cooking" | "ferry";
  near?: { x: number; z: number };
}

interface TutorialStep {
  text: string;
  done: (q: Quests) => boolean;
  /** where to go for this step (a marker shows the way) */
  at?: Waypoint;
}

/** First-steps checklist for new players (skippable from the pause menu). */
const FIRST_STEPS: TutorialStep[] = [
  { text: "Walk to An Vĩnh's village square (WASD, mouse to look)", done: (q) => q.nearVillage, at: { label: "An Vĩnh square", ...PLACES.village } },
  { text: "Snap dry branches off a dead tree and pick up pebbles (E): 2 wood and 2 stone", done: (q) => (q.inv.count("wood") >= 2 && q.inv.count("stone") >= 2) || q.inv.count("axe") > 0 },
  { text: "Gather 4 fiber from the red-leaved bushes", done: (q) => q.inv.count("fiber") >= 4 },
  { text: "Open your bag (Tab)", done: (q) => q.flags.has("bag") },
  { text: "Make an axe at the crafting table in the square (E), then hold it and left click trees to chop them", done: (q) => q.inv.count("axe") > 0, at: { label: "Crafting table", station: "crafting", near: PLACES.village } },
  { text: "Read the guild's quest board in the square (E)", done: (q) => q.flags.has("board"), at: { label: "Quest board", station: "quests", near: PLACES.village } },
  { text: "Row out in your boat: E at the dock, then tap A and D to stroke the left and right oars (alternate them to go straight)", done: (q) => q.flags.has("boat"), at: { label: "Your boat at the dock", ...PLACES.harbour } },
];

/** Chapter 2: across the strait to the mainland, and the rice economy. */
const TO_THE_MAINLAND: TutorialStep[] = [
  { text: "Cross the strait to the mainland: take the ferry at the end of An Vĩnh's dock (🪙 15), or row west", done: (q) => q.pos.x < -950, at: { label: "Ferry", station: "ferry", near: PLACES.harbour } },
  { text: "Find Quảng Ngãi, the market town up the Trà Khúc river (chart the trip at its cartography table to put it on your map)", done: (q) => Math.hypot(q.pos.x - TOWN.x, q.pos.z - TOWN.z) < 100, at: { label: "Quảng Ngãi", x: TOWN.x, z: TOWN.z } },
  { text: "Get a sickle: buy one at the Quảng Ngãi market, or smith one", done: (q) => q.inv.count("sickle") > 0, at: { label: "Market", station: "market", near: TOWN_SQUARE } },
  { text: "Harvest 3 rice in the paddies: hold the sickle and left click", done: (q) => q.inv.count("rice") >= 3 || q.inv.count("com") > 0 },
  { text: "Cook cơm at the hearth in Quảng Ngãi's square", done: (q) => q.inv.count("com") > 0 || q.flags.has("cooked"), at: { label: "Hearth", station: "cooking", near: TOWN_SQUARE } },
  { text: "Sell something at a market: cơm fetches far more back home in An Vĩnh", done: (q) => q.flags.has("sold"), at: { label: "Market", station: "market" } },
  { text: "Open your journal (J) to see what you've discovered", done: (q) => q.flags.has("journal") },
];

const CHAPTERS = [
  { title: "First steps", steps: FIRST_STEPS, reward: 20 },
  { title: "To the mainland", steps: TO_THE_MAINLAND, reward: 50 },
];
/** All steps in order; the saved "tutorial_step" indexes into this (so finishing chapter 1 leads into chapter 2). */
const TUTORIAL: TutorialStep[] = CHAPTERS.flatMap((c) => c.steps);
function chapterOf(i: number) {
  let start = 0;
  for (const c of CHAPTERS) {
    if (i < start + c.steps.length) return { ...c, start };
    start += c.steps.length;
  }
  return null;
}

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
  /** where the player is (for the tutorial steps) */
  pos = new THREE.Vector3();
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
    this.tracker.className = "tracker hidden"; // (until there is something to track)
    hudEl.appendChild(this.tracker);
    this.trackerClosed = prefGet("tracker_closed") === "1";
    this.tracker.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-t=toggle]")) this.toggleTracker();
    });
  }

  /** The top-left tracker folds down to a small tab (H, or click it) and opens again the same way. */
  private trackerClosed = false;
  toggleTracker() {
    this.trackerClosed = !this.trackerClosed;
    prefSet("tracker_closed", this.trackerClosed ? "1" : "0");
    this.render();
  }

  get day() {
    return Math.floor((this.now() - this.createdAt) / DAY_LENGTH_MS);
  }
  get offers(): QuestDef[] {
    return dailyQuests(this.worldId, this.day);
  }
  /** The tracker is unfolded (H folds it, and its marker with it). */
  get trackerOpen() {
    return !this.trackerClosed;
  }

  /** Where to go next: the current tutorial step's spot, else an unvisited survey, else the board to report back. */
  waypoint(): Waypoint | null {
    if (this.tutorial >= 0 && this.tutorial < TUTORIAL.length) return TUTORIAL[this.tutorial].at ?? null;
    for (const a of this.active) {
      const q = this.def(a.id);
      if (q.kind === "visit" && !a.visited) return { label: q.place!.name, x: q.place!.x, z: q.place!.z };
    }
    if (this.active.some((a) => this.progress(a).ready)) return { label: "Quest board · report back", station: "quests" };
    return null;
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
    this.pos.copy(pos);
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
      while (this.tutorial >= 0 && this.tutorial < TUTORIAL.length && TUTORIAL[this.tutorial].done(this)) {
        const ch = chapterOf(this.tutorial)!;
        this.tutorial++;
        prefSet("tutorial_step", String(this.tutorial));
        if (this.tutorial === ch.start + ch.steps.length) {
          this.inv.add("coin", ch.reward);
          const next = chapterOf(this.tutorial);
          this.onToast(next ? `🎉 ${ch.title} complete: 🪙 +${ch.reward}. Next: ${next.title}.` : `🎉 ${ch.title} complete: 🪙 +${ch.reward}. Pick up contracts at the quest boards for more.`);
          if (!next) this.tutorial = -1;
        }
      }
    }
    this.render();
  }

  private lastHtml = "";
  private render() {
    const parts: string[] = [];
    if (this.trackerClosed && (this.tutorial >= 0 || this.active.length)) {
      const ch = this.tutorial >= 0 ? chapterOf(this.tutorial) : null;
      const what = ch ? `${ch.title} · ${this.tutorial - ch.start}/${ch.steps.length}` : `Contracts · ${this.active.filter((a) => this.progress(a).ready).length}/${this.active.length} ready`;
      const html = `<button class="t-pill" data-t="toggle">📜 ${what} <kbd>H</kbd></button>`;
      if (html !== this.lastHtml) {
        this.tracker.innerHTML = html;
        this.tracker.classList.remove("hidden");
        this.tracker.classList.add("closed");
        this.lastHtml = html;
      }
      return;
    }
    this.tracker.classList.remove("closed");
    if (this.tutorial >= 0) {
      const ch = chapterOf(this.tutorial)!;
      const steps = ch.steps.map((s, k) => {
        const i = ch.start + k;
        return `<li class="${i < this.tutorial ? "done" : i === this.tutorial ? "now" : ""}">${s.text}</li>`;
      }).join("");
      parts.push(`<div class="t-head">${ch.title} · ${this.tutorial - ch.start}/${ch.steps.length}</div><ol>${steps}</ol>`);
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
    const html = parts.length ? `<button class="t-close" data-t="toggle" title="Hide (H)">H · hide</button>${parts.join("")}` : "";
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
