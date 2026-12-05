import * as THREE from "three";
import { ISLES, NAMED_AREAS } from "../world/island";
import type { Terrain } from "../world/Terrain";
import type { StationSpot } from "../world/Dressing";
import { HARBOUR } from "../../shared/harbour";
import type { ItemId } from "../../shared/items";
import { prefGet, prefSet } from "../net/identity";
import { classify } from "../world/MainlandTerrain";
import { LAKES, mainlandCoast, mainlandHeight, PIRATE_ISLE, RIVERS, ROADS, TOWN, VILLAGES } from "../world/mainland";
import "./maps.css";

/** The coast chart: Lý Sơn and the mainland together, 8 m per pixel, painted a few rows per frame. */
const C0X = -3000, C0Z = -1650, CS = 3300, CPX = 412;

/** World rectangle the island close-up covers (Lý Sơn, Đảo Bé and the outer islands), metres. */
const X0 = -500, X1 = 500, Z0 = -500, Z1 = 500;

/**
 * The whole world (the great village map, and the record of where you've been): Lý Sơn and its isles, the strait,
 * the mainland from the Trường Sơn foothills to the coast, the pirates' isle and both boss citadels. 40 m cells.
 */
const EC = 40;
const WX0 = -4400, WZ0 = -3600, NX = 130, NZ = 180; // x −4400…800, z −3600…3600
/** the great map's picture: 3 px per cell (13⅓ m per pixel) */
const GPC = 3, GW = NX * GPC, GH = NZ * GPC;

const PARCHMENT = "#e6d6ad";

// ---- bitsets over the world's cells
type Bits = Uint8Array;
const newBits = (): Bits => new Uint8Array(Math.ceil((NX * NZ) / 8));
const has = (b: Bits, k: number) => (b[k >> 3] & (1 << (k & 7))) !== 0;
const put = (b: Bits, k: number) => (b[k >> 3] |= 1 << (k & 7));
function popcount(b: Bits) {
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    let v = b[i];
    while (v) {
      v &= v - 1;
      n++;
    }
  }
  return n;
}
/** how many cells `a` has that `b` doesn't */
function newIn(a: Bits, b: Bits) {
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    let v = a[i] & ~b[i];
    while (v) {
      v &= v - 1;
      n++;
    }
  }
  return n;
}
function encode(b: Bits) {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}
function decode(s: unknown): Bits | null {
  if (typeof s !== "string") return null;
  try {
    const raw = atob(s);
    const b = newBits();
    if (raw.length !== b.length) return null;
    for (let i = 0; i < b.length; i++) b[i] = raw.charCodeAt(i);
    return b;
  } catch {
    return null;
  }
}
/** cell index of a world point (−1 off the world) */
function cellAt(x: number, z: number) {
  const i = Math.floor((x - WX0) / EC), j = Math.floor((z - WZ0) / EC);
  return i < 0 || j < 0 || i >= NX || j >= NZ ? -1 : j * NX + i;
}

/** One chart picture, painted from the terrain a few rows at a time (the mainland is computed, not cached). */
class ChartPainter {
  readonly cv = document.createElement("canvas");
  row = 0;
  private img: ImageData | null = null;
  /** (world painter) cells with dry land in them */
  readonly land: Uint8Array | null;
  constructor(
    readonly w: number,
    readonly h: number,
    readonly x0: number,
    readonly z0: number,
    readonly cell: number,
    private terrain: Terrain,
    private labels: (ctx: CanvasRenderingContext2D, P: (x: number, z: number) => [number, number]) => void,
    trackLand = false,
  ) {
    this.cv.width = w;
    this.cv.height = h;
    this.land = trackLand ? new Uint8Array(NX * NZ) : null;
  }
  get done() {
    return this.row >= this.h;
  }
  paint(budgetMs = 6) {
    if (this.done) return;
    const ctx = this.cv.getContext("2d")!;
    this.img ??= ctx.createImageData(this.w, this.h);
    const img = this.img;
    const t0 = performance.now();
    const c = new THREE.Color();
    const paper = new THREE.Color("#e9dcb8"), sea = new THREE.Color("#a9c6c0"), deep = new THREE.Color("#7fa5a8");
    const cell = this.cell;
    const isle = (x: number, z: number) => !(x < -512 || x >= 512 || z < -512 || z >= 512);
    const H = (x: number, z: number) => (isle(x, z) ? this.terrain.heightAt(x, z) : mainlandHeight(x, z));
    while (!this.done && performance.now() - t0 < budgetMs) {
      const j = this.row++;
      for (let i = 0; i < this.w; i++) {
        const x = this.x0 + (i + 0.5) * cell, z = this.z0 + (j + 0.5) * cell;
        const h = H(x, z);
        if (h < 0) c.copy(sea).lerp(deep, Math.min(1, -h / 12));
        else {
          if (isle(x, z)) this.terrain.colorAt(x, z, c);
          else classify(x, z, h, Math.abs(H(x + cell, z) - h) / cell, mainlandCoast(x, z), c);
          c.lerp(paper, 0.45).multiplyScalar(0.92 + Math.min(0.25, h * 0.004));
          if (this.land) {
            const k = cellAt(x, z);
            if (k >= 0) this.land[k] = 1;
          }
        }
        const h2 = H(x + cell, z), h3 = H(x, z + cell);
        if (h >= 0 !== h2 >= 0 || h >= 0 !== h3 >= 0) c.setRGB(0.32, 0.24, 0.15);
        else if (h > 1 && (Math.floor(h / 20) !== Math.floor(h2 / 20) || Math.floor(h / 20) !== Math.floor(h3 / 20))) c.multiplyScalar(0.82);
        const k = (j * this.w + i) * 4;
        img.data[k] = c.r * 255;
        img.data[k + 1] = c.g * 255;
        img.data[k + 2] = c.b * 255;
        img.data[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    if (this.done) {
      this.img = null;
      this.labels(ctx, (x, z) => [(x - this.x0) / this.cell, (z - this.z0) / this.cell]);
    }
  }
}

/** Names, roads and villages over a finished chart (`world`: the great map also names the isles and the pirates' isle). */
function chartLabels(world: boolean) {
  return (ctx: CanvasRenderingContext2D, P: (x: number, z: number) => [number, number]) => {
    ctx.fillStyle = "#3b2a14";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.font = "600 12px 'Be Vietnam Pro', sans-serif";
    const names: [string, number, number][] = [["Lý Sơn", 0, 0], ["Đảo Bé", -286, -262], [TOWN.name, TOWN.x, TOWN.z - 40], ["Núi Ấn", -1780, -700], ["Trường Sơn", -2750, 300]];
    if (world) names.push([PIRATE_ISLE.name, PIRATE_ISLE.x, PIRATE_ISLE.z - 30]);
    for (const [name, x, z] of names) ctx.fillText(name, ...P(x, z));
    if (world) {
      ctx.font = "italic 9px 'Be Vietnam Pro', sans-serif";
      for (const s of ISLES) ctx.fillText(s.name, ...P(s.x, s.z + s.rz + 40));
    }
    // roads as dashed brown lines, villages as dots
    ctx.strokeStyle = "rgba(110,70,30,.85)";
    ctx.setLineDash([3, 2]);
    ctx.lineWidth = 1.4;
    for (const r of ROADS) {
      ctx.beginPath();
      r.forEach(([x, z], i) => (i ? ctx.lineTo(...P(x, z)) : ctx.moveTo(...P(x, z))));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.font = "600 10px 'Be Vietnam Pro', sans-serif";
    for (const v of VILLAGES) {
      const [px, pz] = P(v.x, v.z);
      ctx.beginPath();
      ctx.arc(px, pz, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText(v.name, px, pz - 6);
    }
    ctx.font = "italic 10px 'Be Vietnam Pro', sans-serif";
    for (const l of LAKES) ctx.fillText(l.name, ...P(l.x, l.z));
    for (const r of RIVERS.slice(0, 3)) {
      const [x, z] = r.pts[Math.floor(r.pts.length / 2)];
      ctx.fillText(r.name, ...P(x, z - 40));
    }
    ctx.font = "14px sans-serif";
    ctx.fillText("⚓", ...P(HARBOUR.x, HARBOUR.z0 + HARBOUR.len));
    ctx.fillText("🏮", ...P(TOWN.x + 62, TOWN.z + 14));
  };
}

/** A soft hole in the fog for every cell set in `bits` (radial gradients: rounded, hand-inked edges). */
function cutFog(f: CanvasRenderingContext2D, bits: Bits, x0: number, z0: number, w: number, S: number) {
  const px = S / w, r = Math.max(2, EC * px * 0.85);
  const i0 = Math.max(0, Math.floor((x0 - WX0) / EC) - 1), i1 = Math.min(NX - 1, Math.ceil((x0 + w - WX0) / EC) + 1);
  const j0 = Math.max(0, Math.floor((z0 - WZ0) / EC) - 1), j1 = Math.min(NZ - 1, Math.ceil((z0 + w - WZ0) / EC) + 1);
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      if (!has(bits, j * NX + i)) continue;
      const cx = (WX0 + (i + 0.5) * EC - x0) * px, cz = (WZ0 + (j + 0.5) * EC - z0) * px;
      const g = f.createRadialGradient(cx, cz, 0, cx, cz, r);
      g.addColorStop(0, "rgba(0,0,0,1)");
      g.addColorStop(0.6, "rgba(0,0,0,0.9)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      f.fillStyle = g;
      f.fillRect(cx - r, cz - r, r * 2, r * 2);
    }
}

/** "You are here": a plain dot (no heading: the compass tells you which way you face). */
function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = "#c8261e";
  ctx.fill();
  ctx.lineWidth = Math.max(2, r * 0.35);
  ctx.strokeStyle = "#fff6e0";
  ctx.stroke();
}

/**
 * Your maps. Where you've been is remembered as you go (`seen`), but nothing inks itself: sit at a cartography table
 * to chart your travels onto the map you carry (`charted`), and at any village's great map put what you've charted
 * on the wall (`great`, one record for every village). All three are kept between sessions.
 */
export class MapView {
  readonly el: HTMLElement;
  private painted = false;
  /** false: Lý Sơn close up · true: the coast chart with the mainland */
  private chart = false;
  /** the chart was switched by hand (right click): don't switch it back by itself until the map is put away */
  private chartPinned = false;
  private coast: ChartPainter;
  private world: ChartPainter;
  // ---- the map you hold in your hands (a texture), blank where you haven't charted
  private out = document.createElement("canvas");
  readonly texture: THREE.CanvasTexture;
  private fog = document.createElement("canvas");
  private fogFor = "";
  // ---- what you know
  private seen = newBits();
  private charted = newBits();
  private great = newBits();
  private chartedVer = 0;
  private greatVer = 0;
  private key = "";
  private dirty = false;
  private saveTimer = 0;
  // ---- the great map (on the village boards, and in the view)
  private greatOut = document.createElement("canvas");
  readonly greatTexture: THREE.CanvasTexture;
  private greatFor = "";
  private worth: Uint8Array | null = null;
  private worthN = 0;
  readonly greatPanel: GreatMapPanel;
  /** things to draw on the chart: "x" is a treasure X, anything else an emoji */
  marks: (() => { x: number; z: number; icon: string }[]) | null = null;
  constructor(
    parent: HTMLElement,
    private terrain: Terrain,
    private stations: StationSpot[],
  ) {
    this.el = document.createElement("div");
    this.el.className = "mapview hidden";
    this.el.innerHTML = `<div class="sheet"><div class="inner"><canvas class="isle" width="${X1 - X0}" height="${Z1 - Z0}"></canvas></div></div>`;
    parent.appendChild(this.el);
    this.coast = new ChartPainter(CPX, CPX, C0X, C0Z, CS / CPX, terrain, chartLabels(false));
    this.world = new ChartPainter(GW, GH, WX0, WZ0, EC / GPC, terrain, chartLabels(true), true);
    this.out.width = this.out.height = this.fog.width = this.fog.height = 512;
    this.texture = new THREE.CanvasTexture(this.out);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.greatOut.width = GW;
    this.greatOut.height = GH;
    this.greatTexture = new THREE.CanvasTexture(this.greatOut);
    this.greatTexture.colorSpace = THREE.SRGBColorSpace;
    this.greatTexture.anisotropy = 4;
    this.greatPanel = new GreatMapPanel(parent, this);
    addEventListener("pagehide", this.flush);
  }

  // ------------------------------------------------------------------ what you know, and keeping it

  /**
   * Which world (and whose maps) to load. A first visit starts with the ground around `start` (An Vĩnh's harbour)
   * already seen, charted and on the great map, so the first map isn't a blank sheet.
   */
  setWorld(id: string, who: string, start: THREE.Vector3) {
    this.flush();
    this.key = `maps_${id}_${who}`;
    this.seen = newBits();
    this.charted = newBits();
    this.great = newBits();
    let fresh = true;
    try {
      const s = JSON.parse(prefGet(this.key) ?? "null") as { s?: string; c?: string; g?: string } | null;
      const [a, b, c] = [decode(s?.s), decode(s?.c), decode(s?.g)];
      if (a && b && c) [this.seen, this.charted, this.great, fresh] = [a, b, c, false];
    } catch {
      /* fresh */
    }
    if (fresh) {
      // before charting at a table was a thing, the map filled in as you walked: keep what you'd explored then
      for (const k of (prefGet(`explored_${id}`) ?? "").split(";")) {
        const [i, j] = k.split(",").map(Number);
        const c = Number.isFinite(i) && Number.isFinite(j) ? cellAt((i + 0.5) * EC, (j + 0.5) * EC) : -1;
        if (c >= 0) (put(this.seen, c), put(this.charted, c));
      }
      this.explore(start, 140);
      for (let i = 0; i < this.seen.length; i++) this.charted[i] |= this.seen[i];
      this.great.set(this.charted);
      this.dirty = true;
      this.flush();
    }
    this.chartedVer++;
    this.greatVer++;
    this.composeGreat(true); // (the boards show it straight away; the world's picture fills in as it's painted)
    this.startPainting();
  }

  /** Write it all down now (also on leaving the page). */
  flush = () => {
    if (!this.dirty || !this.key) return;
    this.dirty = false;
    prefSet(this.key, JSON.stringify({ v: 1, s: encode(this.seen), c: encode(this.charted), g: encode(this.great) }));
  };

  /** Remember the ground around `p` as seen (it goes on your map when you next chart at a cartography table). */
  explore(p: THREE.Vector3, radius = 110) {
    let changed = false;
    for (let z = Math.floor((p.z - radius) / EC) * EC; z <= p.z + radius; z += EC)
      for (let x = Math.floor((p.x - radius) / EC) * EC; x <= p.x + radius; x += EC) {
        if (Math.hypot(x + EC / 2 - p.x, z + EC / 2 - p.z) > radius) continue;
        const k = cellAt(x + EC / 2, z + EC / 2);
        if (k >= 0 && !has(this.seen, k)) {
          put(this.seen, k);
          changed = true;
        }
      }
    if (!changed) return;
    this.dirty = true;
    if (performance.now() > this.saveTimer) {
      this.saveTimer = performance.now() + 5000;
      this.flush();
    }
  }

  /** Cells seen but not yet charted on your map. */
  get unchartedCells() {
    return newIn(this.seen, this.charted);
  }
  /** Cells on your map but not yet on the great map. */
  get ungreatCells() {
    return newIn(this.charted, this.great);
  }

  /** Ink everything you've seen onto your map; how many cells were new. */
  chartTravels() {
    const n = this.unchartedCells;
    if (!n) return 0;
    for (let i = 0; i < this.seen.length; i++) this.charted[i] |= this.seen[i];
    this.chartedVer++;
    this.dirty = true;
    this.flush();
    return n;
  }

  /** Copy your map onto the great map (every village's); how many cells were new. */
  updateGreat() {
    const n = this.ungreatCells;
    if (!n) return 0;
    for (let i = 0; i < this.charted.length; i++) this.great[i] |= this.charted[i];
    this.greatVer++;
    this.dirty = true;
    this.flush();
    this.composeGreat();
    return n;
  }

  /** Area in km² of `cells` 40 m cells. */
  static km2(cells: number) {
    return (cells * EC * EC) / 1e6;
  }

  /** Share of the world's land and coastal water on the great map (null until the world chart is surveyed). */
  greatShare(): number | null {
    if (!this.world.done || !this.world.land) return null;
    if (!this.worth) {
      // land, and the water a cell out from it: the open sea between doesn't count against you
      const land = this.world.land, w = new Uint8Array(NX * NZ);
      for (let j = 0; j < NZ; j++)
        for (let i = 0; i < NX; i++) {
          if (!land[j * NX + i]) continue;
          for (let dj = -1; dj <= 1; dj++)
            for (let di = -1; di <= 1; di++) {
              const a = i + di, b = j + dj;
              if (a >= 0 && b >= 0 && a < NX && b < NZ) w[b * NX + a] = 1;
            }
        }
      this.worth = w;
      this.worthN = w.reduce((s, v) => s + v, 0);
    }
    let n = 0;
    for (let k = 0; k < NX * NZ; k++) if (this.worth[k] && has(this.great, k)) n++;
    return n / Math.max(1, this.worthN);
  }

  // ------------------------------------------------------------------ the map in your hands

  /** Pick the island map near Lý Sơn, the coast chart elsewhere (`fresh`: the map was just taken out). */
  autoChart(p: THREE.Vector3, fresh = true) {
    if (fresh) this.chartPinned = false;
    if (this.chartPinned) return;
    const want = Math.abs(p.x) > 470 || Math.abs(p.z) > 470;
    if (want !== this.chart) this.toggleChart();
  }

  /** Right click with the map up: the other chart (and keep it). */
  switchChart() {
    this.toggleChart();
    this.chartPinned = true;
  }

  /** Paint the charts a little at a time while the game is idle, so they're ready before you first look at them. */
  private backgroundPaint = () => {
    if (this.coast.done && this.world.done) return this.composeGreat();
    (this.coast.done ? this.world : this.coast).paint(4);
    // (a busy game is rarely idle: don't wait more than a few frames for a turn)
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(this.backgroundPaint, { timeout: 50 });
    else window.setTimeout(this.backgroundPaint, 50);
  };
  /** Start the background painting (once). */
  private started = false;
  startPainting() {
    if (this.started) return;
    this.started = true;
    this.backgroundPaint();
  }

  /** Redraw the held map: the painted chart, parchment where you haven't charted, N/E/S/W, marks, and a dot for you. */
  drawHeld(p: THREE.Vector3) {
    if (!this.painted) this.paint();
    this.startPainting();
    this.autoChart(p, false); // sail or ride off the edge of one and it turns to the other
    if (this.chart && !this.coast.done) this.coast.paint();
    const [x0, z0, w] = this.chart ? [C0X, C0Z, CS] : [X0, Z0, X1 - X0];
    const src = this.chart ? this.coast.cv : this.el.querySelector<HTMLCanvasElement>("canvas.isle")!;
    const S = 512, ctx = this.out.getContext("2d")!;
    ctx.fillStyle = PARCHMENT;
    ctx.fillRect(0, 0, S, S);
    ctx.drawImage(src, 0, 0, S, S);
    // fog where you haven't charted (rebuilt only when your map or the chart changes)
    const fogKey = `${this.chartedVer}|${this.chart}`;
    if (fogKey !== this.fogFor) {
      this.fogFor = fogKey;
      const f = this.fog.getContext("2d")!;
      f.globalCompositeOperation = "source-over";
      f.fillStyle = PARCHMENT;
      f.fillRect(0, 0, S, S);
      f.globalCompositeOperation = "destination-out";
      cutFog(f, this.charted, x0, z0, w, S);
      f.globalCompositeOperation = "source-over";
    }
    ctx.drawImage(this.fog, 0, 0);
    // worn edges
    const v = ctx.createRadialGradient(S / 2, S / 2, S * 0.3, S / 2, S / 2, S * 0.72);
    v.addColorStop(0, "rgba(90,60,20,0)");
    v.addColorStop(1, "rgba(90,60,20,0.45)");
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, S, S);
    // N E S W
    ctx.fillStyle = "#3b2a14";
    ctx.font = "bold 30px Georgia, serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", S / 2, 22);
    ctx.fillText("S", S / 2, S - 22);
    ctx.fillText("W", 20, S / 2);
    ctx.fillText("E", S - 20, S / 2);
    // marks: a treasure X in red ink, emoji for the rest
    for (const m of this.marks?.() ?? []) {
      const mx = ((m.x - x0) / w) * S, mz = ((m.z - z0) / w) * S;
      if (mx < 8 || mz < 8 || mx > S - 8 || mz > S - 8) continue;
      if (m.icon === "x") {
        ctx.strokeStyle = "#b3140c";
        ctx.lineWidth = 5;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(mx - 9, mz - 9);
        ctx.lineTo(mx + 9, mz + 9);
        ctx.moveTo(mx + 9, mz - 9);
        ctx.lineTo(mx - 9, mz + 9);
        ctx.stroke();
      } else {
        ctx.font = "22px serif";
        ctx.fillText(m.icon, mx, mz);
      }
    }
    // you are here
    const dx = ((p.x - x0) / w) * S, dz = ((p.z - z0) / w) * S;
    if (dx >= 0 && dz >= 0 && dx <= S && dz <= S) dot(ctx, dx, dz, 8);
    else {
      ctx.fillStyle = "#3b2a14";
      ctx.font = "italic 18px Georgia, serif";
      ctx.fillText("(you are off this chart)", S / 2, S - 50);
    }
    this.texture.needsUpdate = true;
  }

  private paint() {
    this.painted = true;
    const cv = this.el.querySelector<HTMLCanvasElement>("canvas.isle")!;
    const ctx = cv.getContext("2d")!;
    const W = cv.width, H = cv.height;
    const img = ctx.createImageData(W, H);
    const c = new THREE.Color();
    const paper = new THREE.Color("#e9dcb8"), sea = new THREE.Color("#a9c6c0"), deep = new THREE.Color("#7fa5a8");
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const x = X0 + i, z = Z0 + j;
        const h = this.terrain.heightAt(x, z);
        if (h < 0) c.copy(sea).lerp(deep, Math.min(1, -h / 12));
        else {
          this.terrain.colorAt(x, z, c);
          c.lerp(paper, 0.45).multiplyScalar(0.92 + Math.min(0.25, h * 0.012)); // hills a touch lighter
        }
        // contour lines every 5 m and a crisp coastline
        const h2 = this.terrain.heightAt(x + 1, z), h3 = this.terrain.heightAt(x, z + 1);
        if (h >= 0 !== h2 >= 0 || h >= 0 !== h3 >= 0) c.setRGB(0.32, 0.24, 0.15);
        else if (h > 1 && (Math.floor(h / 5) !== Math.floor(h2 / 5) || Math.floor(h / 5) !== Math.floor(h3 / 5))) c.multiplyScalar(0.82);
        const k = (j * W + i) * 4;
        img.data[k] = c.r * 255;
        img.data[k + 1] = c.g * 255;
        img.data[k + 2] = c.b * 255;
        img.data[k + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
    ctx.fillStyle = "#3b2a14";
    ctx.textAlign = "center";
    for (const a of NAMED_AREAS) {
      if (a.name === "Lý Sơn") continue;
      ctx.font = "600 17px 'Be Vietnam Pro', sans-serif";
      ctx.fillText(a.name, a.x - X0, a.z - Z0);
    }
    ctx.font = "16px sans-serif";
    ctx.fillText("⚓", HARBOUR.x - X0, HARBOUR.z0 + HARBOUR.len - Z0);
    const ICON: Partial<Record<StationSpot["kind"], string>> = { ferry: "⛴", shipwright: "⚓", smithing: "⚒", cartography: "✎", cooking: "🍲", crafting: "🛠", bigmap: "🗺" };
    for (const s of this.stations) {
      const icon = ICON[s.kind];
      if (icon) ctx.fillText(icon, s.x - X0, s.z - Z0 + 14);
    }
  }

  toggleChart() {
    this.chart = !this.chart;
  }

  // ------------------------------------------------------------------ the great map

  /** Ensure the world chart is (being) painted; true once it's finished. */
  surveyGreat(budgetMs = 10) {
    this.startPainting();
    if (!this.world.done) {
      this.world.paint(budgetMs);
      if (this.world.done) this.composeGreat();
    }
    return this.world.done;
  }

  /** Redraw the great map's picture (its texture is on every village board) when it or the painting changed. */
  composeGreat(force = false) {
    const key = `${this.greatVer}|${this.world.row}`;
    if (!force && key === this.greatFor) return;
    this.greatFor = key;
    const ctx = this.greatOut.getContext("2d")!;
    ctx.fillStyle = PARCHMENT;
    ctx.fillRect(0, 0, GW, GH);
    ctx.drawImage(this.world.cv, 0, 0);
    // the fog: parchment with a soft-edged hole for every charted cell
    const fog = document.createElement("canvas");
    fog.width = GW;
    fog.height = GH;
    const f = fog.getContext("2d")!;
    f.fillStyle = PARCHMENT;
    f.fillRect(0, 0, GW, GH);
    f.globalCompositeOperation = "destination-out";
    const mask = document.createElement("canvas");
    mask.width = NX;
    mask.height = NZ;
    const m = mask.getContext("2d")!;
    const img = m.createImageData(NX, NZ);
    for (let k = 0; k < NX * NZ; k++) img.data[k * 4 + 3] = has(this.great, k) ? 255 : 0;
    m.putImageData(img, 0, 0);
    f.imageSmoothingEnabled = true;
    f.filter = "blur(2px)";
    f.drawImage(mask, 0, 0, GW, GH);
    f.filter = "none";
    ctx.drawImage(fog, 0, 0);
    // worn edges and a north mark
    const v = ctx.createRadialGradient(GW / 2, GH / 2, GH * 0.3, GW / 2, GH / 2, GH * 0.66);
    v.addColorStop(0, "rgba(90,60,20,0)");
    v.addColorStop(1, "rgba(90,60,20,0.4)");
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, GW, GH);
    ctx.fillStyle = "#3b2a14";
    ctx.font = "bold 22px Georgia, serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", GW - 26, 24);
    ctx.font = "16px Georgia, serif";
    ctx.fillText("↑", GW - 26, 44);
    this.greatTexture.needsUpdate = true;
  }

  /** The great map's picture with you on it (for the view). */
  drawGreatView(ctx: CanvasRenderingContext2D, p: THREE.Vector3) {
    this.composeGreat();
    ctx.drawImage(this.greatOut, 0, 0);
    const x = (p.x - WX0) / (EC / GPC), y = (p.z - WZ0) / (EC / GPC);
    if (x >= 0 && y >= 0 && x <= GW && y <= GH) dot(ctx, x, y, 6);
  }

  static readonly GREAT_SIZE = [GW, GH] as const;

  dispose() {
    this.flush();
    removeEventListener("pagehide", this.flush);
    this.greatPanel.dispose();
    this.el.remove();
  }
}

/** The great map, read up close at a village board: the whole world, only what you've put on it filled in. */
export class GreatMapPanel {
  readonly el: HTMLElement;
  private cv: HTMLCanvasElement;
  private share: HTMLElement;
  private onClose: (() => void) | null = null;
  private raf = 0;
  /** where you are (set by the game) */
  pos: () => THREE.Vector3 = () => new THREE.Vector3();
  constructor(
    parent: HTMLElement,
    private maps: MapView,
  ) {
    const [w, h] = MapView.GREAT_SIZE;
    this.el = document.createElement("div");
    this.el.className = "greatmap hidden";
    this.el.innerHTML = `<div class="gm-sheet"><div class="gm-title">Bản đồ lớn · The great map</div><canvas width="${w}" height="${h}"></canvas><div class="gm-foot"><span class="gm-share"></span><span class="muted">E or Esc — step back</span></div></div>`;
    parent.appendChild(this.el);
    this.cv = this.el.querySelector("canvas")!;
    this.share = this.el.querySelector(".gm-share")!;
    this.el.addEventListener("mousedown", (e) => e.target === this.el && this.close());
  }

  get visible() {
    return !this.el.classList.contains("hidden");
  }

  open(onClose: () => void) {
    this.onClose = onClose;
    this.el.classList.remove("hidden");
    const tick = () => {
      if (!this.visible) return;
      const ready = this.maps.surveyGreat(12);
      this.maps.drawGreatView(this.cv.getContext("2d")!, this.pos());
      const s = this.maps.greatShare();
      this.share.textContent = ready && s !== null ? `${(s * 100).toFixed(s < 0.1 ? 1 : 0)}% of the world charted` : "Surveying the sheet…";
      this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  close() {
    if (!this.visible) return;
    this.el.classList.add("hidden");
    cancelAnimationFrame(this.raf);
    const f = this.onClose;
    this.onClose = null;
    f?.();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.el.remove();
  }
}

/** Charting your travels onto your map at a cartography table (paper, and berries for ink). */
export const CHART_COST: Partial<Record<ItemId, number>> = { paper: 1, berries: 1 };
/** Copying your map onto the great map in a village. */
export const GREAT_COST: Partial<Record<ItemId, number>> = { paper: 2, berries: 2 };
