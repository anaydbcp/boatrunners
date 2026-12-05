// Life in the towns and villages: a seller behind every market stall, glowing markers over the stalls and stations
// so it's clear which is which, the tracker's waypoint (where the tutorial step or a contract wants you to go), and
// the village music fading in as you walk into a settlement and out again at sea.
import * as THREE from "three";
import { LOOKS, type LookStyle } from "../../shared/protocol";
import { STATION_NAMES, type Station } from "../../shared/items";
import type { StationSpot } from "../world/Dressing";
import { PLACES } from "../world/island";
import { PALACES, TOWN, VILLAGES } from "../world/mainland";
import { sellerSpots } from "../world/town";
import type { GameAudio } from "./Audio";
import type { Npcs } from "./Npcs";
import type { Quests, Waypoint } from "./Quests";
import "../ui/towns.css";

const SELLER_NAMES = ["Cô Lài", "Bà Tám", "Chị Diệu", "Ông Hai", "Cô Út", "Bà Năm", "Chị Bông", "Anh Lộc", "Bà Chín", "Chú Tài", "Cô Xuân", "Bà Sáu", "Chị Hạnh", "Ông Bảy"];

const ICONS: Record<string, [string, string]> = {
  market: ["🪙", "Market"],
  quests: ["📋", "Quest board"],
  crafting: ["🛠", STATION_NAMES.crafting],
  smithing: ["⚒", STATION_NAMES.smithing],
  cartography: ["✎", STATION_NAMES.cartography],
  cooking: ["🍲", STATION_NAMES.cooking],
  ferry: ["⛴", "Ferry"],
  shipwright: ["⚓", "Shipyard"],
  bigmap: ["🗺", "Great map"],
};

/** Extra spots to mark (stables …). */
export interface Mark {
  x: number;
  y: number;
  z: number;
  icon: string;
  label: string;
}

/** Settlements the music plays in: centre, radius, and whether it's a castle (statelier tune). */
const MUSIC_SPOTS = [
  { x: PLACES.village.x, z: PLACES.village.z, r: 48, castle: false },
  { x: PLACES.anHai.x, z: PLACES.anHai.z, r: 34, castle: false },
  { x: PLACES.be.x + 6, z: PLACES.be.z + 14, r: 26, castle: false },
  { x: TOWN.x + 20, z: TOWN.z, r: 115, castle: false },
  ...VILLAGES.map((v) => ({ x: v.x, z: v.z, r: v.kind === "palace" ? 62 : v.r, castle: v.kind === "palace" })),
  ...PALACES.map((p) => ({ x: p.x, z: p.z, r: 62, castle: true })),
];

export interface TownCtx {
  camera: THREE.PerspectiveCamera;
  stations: StationSpot[];
  /** An Vĩnh's sellers (from Dressing) */
  islandSellers: { x: number; z: number; yaw: number }[];
  npcs: () => Npcs | null;
  quests: () => Quests | null;
  audio: GameAudio;
  heightAt: (x: number, z: number) => number;
  extraMarks: () => Mark[];
}

export class TownLife {
  private sellers: { id: string; x: number; z: number; yaw: number; spawned: boolean }[] = [];
  private root: HTMLElement | null = null;
  private pool: HTMLElement[] = [];
  private wp: HTMLElement | null = null;
  private v = new THREE.Vector3();
  private lv = new THREE.Vector3();

  constructor(private ctx: TownCtx) {}

  /** Per frame while playing (`player` null: back on the title screen). `ui` = a panel or menu is open. */
  update(dt: number, player: THREE.Vector3 | null, hudEl: HTMLElement | null, ui: boolean) {
    this.updateSellers(player);
    this.updateMusic(player);
    if (!player || !hudEl) return this.detach();
    if (this.root?.parentElement !== hudEl) this.attach(hudEl);
    this.root!.style.display = ui ? "none" : "";
    if (ui) return;
    this.updateMarks(player);
    this.updateWaypoint(player);
    void dt;
  }

  // ------------------------------------------------------------------ sellers
  private updateSellers(player: THREE.Vector3 | null) {
    if (!this.sellers.length) {
      this.sellers = [
        ...this.ctx.islandSellers.map((s, i) => ({ id: `av_${i}`, ...s, spawned: false })),
        ...sellerSpots().map((s) => ({ ...s, spawned: false })),
      ];
    }
    const npcs = this.ctx.npcs();
    if (!npcs) return;
    const at = player ?? new THREE.Vector3(PLACES.village.x, 0, PLACES.village.z);
    this.sellers.forEach((s, i) => {
      if (s.spawned || Math.hypot(s.x - at.x, s.z - at.z) > 260) return;
      s.spawned = true;
      const look = LOOKS[(i * 5 + 1) % LOOKS.length];
      const style: LookStyle = [(i * 3) % 7, (i * 5 + 2) % 7, i % 5];
      void npcs.addSeller(SELLER_NAMES[i % SELLER_NAMES.length], new THREE.Vector3(s.x, this.ctx.heightAt(s.x, s.z), s.z), s.yaw, look, style);
    });
  }

  // ------------------------------------------------------------------ music
  private updateMusic(player: THREE.Vector3 | null) {
    if (!player) return this.ctx.audio.setMusic(0);
    let level = 0, castle = false;
    for (const s of MUSIC_SPOTS) {
      const d = Math.hypot(player.x - s.x, player.z - s.z);
      const l = 1 - THREE.MathUtils.smoothstep(d, s.r * 0.85, s.r * 2);
      if (l > level) {
        level = l;
        castle = s.castle;
      }
    }
    this.ctx.audio.setMusic(level, castle ? "castle" : "village");
  }

  // ------------------------------------------------------------------ markers
  private attach(hudEl: HTMLElement) {
    this.detach();
    this.root = document.createElement("div");
    this.root.className = "town-marks";
    this.wp = document.createElement("div");
    this.wp.className = "waypoint";
    this.wp.innerHTML = `<div class="wp-gem"></div><div class="wp-arrow"></div><div class="wp-text"></div>`;
    this.root.appendChild(this.wp);
    hudEl.appendChild(this.root);
  }

  private detach() {
    this.root?.remove();
    this.root = null;
    this.wp = null;
    this.pool = [];
  }

  /** Screen position of a world point, or null when it's behind the camera. */
  private project(x: number, y: number, z: number) {
    const v = this.v.set(x, y, z).project(this.ctx.camera);
    if (v.z > 1 || v.z < -1) return null;
    return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (-v.y * 0.5 + 0.5) * innerHeight };
  }

  private updateMarks(player: THREE.Vector3) {
    const marks: (Mark & { d: number })[] = [];
    for (const s of this.ctx.stations) {
      const d = Math.hypot(s.x - player.x, s.z - player.z);
      if (d > 26) continue;
      const [icon, label] = ICONS[s.kind] ?? ["✦", STATION_NAMES[s.kind as Station] ?? s.kind];
      marks.push({ x: s.x, y: s.y + 2.7, z: s.z, icon, label, d });
    }
    for (const m of this.ctx.extraMarks()) {
      const d = Math.hypot(m.x - player.x, m.z - player.z);
      if (d < 30) marks.push({ ...m, d });
    }
    marks.sort((a, b) => a.d - b.d);
    let n = 0;
    for (const m of marks.slice(0, 10)) {
      const p = this.project(m.x, m.y, m.z);
      if (!p) continue;
      let el = this.pool[n];
      if (!el) {
        el = document.createElement("div");
        el.className = "st-mark";
        el.innerHTML = `<div class="st-icon"></div><div class="st-name"></div>`;
        this.root!.appendChild(el);
        this.pool.push(el);
      }
      n++;
      const key = `${m.icon}|${m.label}`;
      if (el.dataset.k !== key) {
        el.dataset.k = key;
        (el.firstElementChild as HTMLElement).textContent = m.icon;
        (el.lastElementChild as HTMLElement).textContent = m.label;
      }
      el.style.display = "";
      el.classList.toggle("near", m.d < 2.8);
      el.classList.toggle("far", m.d > 13); // from across the square just the icons, so a busy one doesn't clutter
      el.style.opacity = String(1 - THREE.MathUtils.smoothstep(m.d, 15, 26));
      el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -100%)`;
    }
    for (let i = n; i < this.pool.length; i++) this.pool[i].style.display = "none";
  }

  /** Resolve a waypoint to a world point: a fixed place, or the nearest station of a kind. */
  private resolve(w: Waypoint, player: THREE.Vector3): { x: number; z: number } | null {
    if (w.station) {
      const ref = w.near ?? player;
      let best: StationSpot | null = null, bd = Infinity;
      for (const s of this.ctx.stations) {
        if (s.kind !== w.station) continue;
        const d = Math.hypot(s.x - ref.x, s.z - ref.z);
        if (d < bd) {
          bd = d;
          best = s;
        }
      }
      if (best && (!w.near || bd < 200)) return best;
      return w.near ?? null;
    }
    return w.x !== undefined && w.z !== undefined ? { x: w.x, z: w.z } : null;
  }

  private updateWaypoint(player: THREE.Vector3) {
    const el = this.wp!;
    const q = this.ctx.quests();
    const w = q?.trackerOpen ? q.waypoint() : null;
    const at = w ? this.resolve(w, player) : null;
    const d = at ? Math.hypot(at.x - player.x, at.z - player.z) : 0;
    if (!w || !at || d < 3.5) {
      el.classList.remove("show");
      return;
    }
    el.classList.add("show");
    const text = `${w.label} · ${d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(1)} km`}`;
    const label = el.lastElementChild as HTMLElement;
    if (label.textContent !== text) label.textContent = text;
    const y = this.ctx.heightAt(at.x, at.z) + 2.2;
    // where is it relative to the view? in front and on screen: mark the spot; otherwise an arrow on the edge
    const cam = this.ctx.camera;
    const local = this.lv.set(at.x, y, at.z).applyMatrix4(cam.matrixWorldInverse);
    const W = innerWidth, H = innerHeight, m = 60;
    if (local.z < 0) {
      const p = this.project(at.x, y, at.z);
      if (p && p.x > m && p.x < W - m && p.y > m && p.y < H - m) {
        el.classList.remove("edge");
        el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`;
        return;
      }
    }
    // off screen (or behind): pin to the screen edge in its direction, the arrow pointing at it
    let dx = local.x, dy = -local.y;
    if (local.z > 0) dy = Math.abs(dy) + 0.0001; // behind you: show at the bottom
    const a = Math.atan2(dy, dx);
    const cx = W / 2, cy = H / 2;
    const sx = Math.cos(a), sy = Math.sin(a);
    const k = Math.min((W / 2 - m) / Math.max(1e-4, Math.abs(sx)), (H / 2 - m) / Math.max(1e-4, Math.abs(sy)));
    el.classList.add("edge");
    (el.children[1] as HTMLElement).style.transform = `rotate(${a + Math.PI / 2}rad)`;
    el.style.transform = `translate(${cx + sx * k}px, ${cy + sy * k}px) translate(-50%, -50%)`;
  }

  dispose() {
    this.detach();
    this.ctx.audio.setMusic(0);
  }
}
