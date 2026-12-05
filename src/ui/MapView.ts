import * as THREE from "three";
import { NAMED_AREAS } from "../world/island";
import type { Terrain } from "../world/Terrain";
import type { StationSpot } from "../world/Dressing";
import { HARBOUR } from "../../shared/harbour";
import { prefGet, prefSet } from "../net/identity";
import { classify } from "../world/MainlandTerrain";
import { LAKES, mainlandCoast, mainlandHeight, RIVERS, ROADS, TOWN, VILLAGES } from "../world/mainland";

/** The coast chart: Lý Sơn and the mainland together, 8 m per pixel, painted a few rows per frame. */
const C0X = -3000, C0Z = -1650, CS = 3300, CPX = 412;

/** World rectangle the map covers (the whole sea: Lý Sơn, Đảo Bé and the outer islands), metres. */
const X0 = -500, X1 = 500, Z0 = -500, Z1 = 500;

/** Parchment map of the island, painted once from the terrain, with a live "you are here" arrow. */
export class MapView {
  readonly el: HTMLElement;
  private arrow: HTMLElement;
  private painted = false;
  /** false: Lý Sơn close up · true: the coast chart with the mainland */
  private chart = false;
  /** the chart was switched by hand (right click): don't switch it back by itself until the map is put away */
  private chartPinned = false;
  private last = new THREE.Vector3();
  private chartRow = 0;
  private chartImg: ImageData | null = null;
  private chartCv: HTMLCanvasElement;
  // ---- the map you hold in your hands (a texture), blank where you haven't been
  private out = document.createElement("canvas");
  readonly texture: THREE.CanvasTexture;
  private explored = new Set<string>();
  private exploredKey = "";
  private exploredVer = 0;
  private fog = document.createElement("canvas");
  private fogFor = "";
  private saveTimer = 0;
  private static EC = 40; // exploration cell (m)
  /** things to draw on the chart: "x" is a treasure X, anything else an emoji */
  marks: (() => { x: number; z: number; icon: string }[]) | null = null;
  constructor(
    parent: HTMLElement,
    private terrain: Terrain,
    private stations: StationSpot[],
  ) {
    this.el = document.createElement("div");
    this.el.className = "mapview hidden";
    this.el.innerHTML = `<div class="sheet"><div class="inner"><canvas class="isle" width="${X1 - X0}" height="${Z1 - Z0}"></canvas><canvas class="chart hidden" width="${CPX}" height="${CPX}"></canvas><div class="arrow"></div></div><div class="legend">Lý Sơn · Quảng Ngãi <span class="muted">· right click: switch chart</span></div></div>`;
    parent.appendChild(this.el);
    this.chartCv = this.el.querySelector("canvas.chart")!;
    this.arrow = this.el.querySelector(".arrow")!;
    this.out.width = this.out.height = this.fog.width = this.fog.height = 512;
    this.texture = new THREE.CanvasTexture(this.out);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
  }

  /** Which world's exploration to load/save. */
  setWorld(id: string) {
    this.exploredKey = `explored_${id}`;
    this.explored = new Set((prefGet(this.exploredKey) ?? "").split(";").filter(Boolean));
    this.exploredVer++;
  }

  /** Mark the ground around `p` as seen (the map fills in where you've been). */
  explore(p: THREE.Vector3, radius = 110) {
    const C = MapView.EC;
    let changed = false;
    for (let j = Math.floor((p.z - radius) / C); j <= Math.floor((p.z + radius) / C); j++)
      for (let i = Math.floor((p.x - radius) / C); i <= Math.floor((p.x + radius) / C); i++) {
        if (Math.hypot((i + 0.5) * C - p.x, (j + 0.5) * C - p.z) > radius) continue;
        const k = `${i},${j}`;
        if (!this.explored.has(k)) {
          this.explored.add(k);
          changed = true;
        }
      }
    if (!changed) return;
    this.exploredVer++;
    if (this.exploredKey && performance.now() > this.saveTimer) {
      this.saveTimer = performance.now() + 5000;
      prefSet(this.exploredKey, [...this.explored].join(";"));
    }
  }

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

  /** Paint the coast chart a little at a time while the game is idle, so it's ready before you first look at it. */
  private backgroundPaint = () => {
    if (this.chartRow >= CPX) return;
    this.paintChart(3);
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void) => number }).requestIdleCallback;
    if (ric) ric(this.backgroundPaint);
    else window.setTimeout(this.backgroundPaint, 50);
  };

  /**
   * Redraw the held map: the painted chart, parchment where you haven't explored, N/E/S/W, and an arrow for you
   * pointing the way you face (`yaw`: the camera's, 0 = north).
   */
  drawHeld(p: THREE.Vector3, yaw = 0) {
    if (!this.painted) {
      this.paint();
      this.backgroundPaint();
    }
    this.autoChart(p, false); // sail or ride off the edge of one and it turns to the other
    if (this.chart && this.chartRow < CPX) this.paintChart();
    const [x0, z0, w] = this.chart ? [C0X, C0Z, CS] : [X0, Z0, X1 - X0];
    const src = this.chart ? this.chartCv : this.el.querySelector<HTMLCanvasElement>("canvas.isle")!;
    const S = 512, ctx = this.out.getContext("2d")!;
    ctx.fillStyle = "#e6d6ad";
    ctx.fillRect(0, 0, S, S);
    ctx.drawImage(src, 0, 0, S, S);
    // fog of the unexplored (rebuilt only when exploration or the chart changes)
    const fogKey = `${this.exploredVer}|${this.chart}`;
    if (fogKey !== this.fogFor) {
      this.fogFor = fogKey;
      const f = this.fog.getContext("2d")!;
      f.globalCompositeOperation = "source-over";
      f.fillStyle = "#e6d6ad";
      f.fillRect(0, 0, S, S);
      f.globalCompositeOperation = "destination-out";
      const C = MapView.EC, px = S / w;
      const r = Math.max(2, C * px * 0.85);
      for (const k of this.explored) {
        const [i, j] = k.split(",").map(Number);
        const cx = ((i + 0.5) * C - x0) * px, cz = ((j + 0.5) * C - z0) * px;
        if (cx < -r || cz < -r || cx > S + r || cz > S + r) continue;
        const g = f.createRadialGradient(cx, cz, 0, cx, cz, r);
        g.addColorStop(0, "rgba(0,0,0,1)");
        g.addColorStop(0.6, "rgba(0,0,0,0.9)");
        g.addColorStop(1, "rgba(0,0,0,0)");
        f.fillStyle = g;
        f.fillRect(cx - r, cz - r, r * 2, r * 2);
      }
    }
    ctx.drawImage(this.fog, 0, 0);
    // worn edges
    const v = ctx.createRadialGradient(S / 2, S / 2, S * 0.3, S / 2, S / 2, S * 0.72);
    v.addColorStop(0, "rgba(90,60,20,0)");
    v.addColorStop(1, "rgba(90,60,20,0.45)");
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, S, S);
    // N E S W (no arrow: use your compass to know which way you face)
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
    // you are here: an arrow the way you're facing (north is up the sheet)
    const dx = ((p.x - x0) / w) * S, dz = ((p.z - z0) / w) * S;
    if (dx >= 0 && dz >= 0 && dx <= S && dz <= S) {
      ctx.save();
      ctx.translate(dx, dz);
      ctx.rotate(-yaw);
      ctx.beginPath();
      ctx.moveTo(0, -15);
      ctx.lineTo(10, 10);
      ctx.lineTo(0, 4);
      ctx.lineTo(-10, 10);
      ctx.closePath();
      ctx.fillStyle = "#c8261e";
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#fff6e0";
      ctx.stroke();
      ctx.restore();
    } else {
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
    for (const s of this.stations) ctx.fillText(s.kind === "ferry" ? "⛴" : s.kind === "shipwright" ? "⚓" : s.kind === "smithing" ? "⚒" : s.kind === "cartography" ? "✎" : s.kind === "cooking" ? "🍲" : "🛠", s.x - X0, s.z - Z0 + 14);
  }

  toggleChart() {
    this.chart = !this.chart;
    this.el.querySelector("canvas.isle")!.classList.toggle("hidden", this.chart);
    this.chartCv.classList.toggle("hidden", !this.chart);
  }

  /** Paint more of the coast chart (time-sliced: the mainland is computed, not cached). */
  private paintChart(budgetMs = 6) {
    if (this.chartRow >= CPX) return;
    const ctx = this.chartCv.getContext("2d")!;
    this.chartImg ??= ctx.createImageData(CPX, CPX);
    const img = this.chartImg;
    const t0 = performance.now();
    const c = new THREE.Color();
    const paper = new THREE.Color("#e9dcb8"), sea = new THREE.Color("#a9c6c0"), deep = new THREE.Color("#7fa5a8");
    const cell = CS / CPX;
    const H = (x: number, z: number) => (x < -512 || x >= 512 || z < -512 || z >= 512 ? mainlandHeight(x, z) : this.terrain.heightAt(x, z));
    while (this.chartRow < CPX && performance.now() - t0 < budgetMs) {
      const j = this.chartRow++;
      for (let i = 0; i < CPX; i++) {
        const x = C0X + (i + 0.5) * cell, z = C0Z + (j + 0.5) * cell;
        const h = H(x, z);
        const isle = !(x < -512 || x >= 512 || z < -512 || z >= 512);
        if (h < 0) c.copy(sea).lerp(deep, Math.min(1, -h / 12));
        else {
          if (isle) this.terrain.colorAt(x, z, c);
          else classify(x, z, h, Math.abs(H(x + cell, z) - h) / cell, mainlandCoast(x, z), c);
          c.lerp(paper, 0.45).multiplyScalar(0.92 + Math.min(0.25, h * 0.004));
        }
        const h2 = H(x + cell, z), h3 = H(x, z + cell);
        if (h >= 0 !== h2 >= 0 || h >= 0 !== h3 >= 0) c.setRGB(0.32, 0.24, 0.15);
        else if (h > 1 && (Math.floor(h / 20) !== Math.floor(h2 / 20) || Math.floor(h / 20) !== Math.floor(h3 / 20))) c.multiplyScalar(0.82);
        const k = (j * CPX + i) * 4;
        img.data[k] = c.r * 255;
        img.data[k + 1] = c.g * 255;
        img.data[k + 2] = c.b * 255;
        img.data[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    if (this.chartRow < CPX) return;
    // names over the finished chart
    const P = (x: number, z: number) => [((x - C0X) / CS) * CPX, ((z - C0Z) / CS) * CPX] as const;
    ctx.fillStyle = "#3b2a14";
    ctx.textAlign = "center";
    ctx.font = "600 12px 'Be Vietnam Pro', sans-serif";
    for (const [name, x, z] of [["Lý Sơn", 0, 0], ["Đảo Bé", -286, -262], [TOWN.name, TOWN.x, TOWN.z - 40], ["Núi Ấn", -1780, -700], ["Trường Sơn", -2750, 300]] as const) ctx.fillText(name, ...P(x, z));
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
  }

  get visible() {
    return !this.el.classList.contains("hidden");
  }

  show(on: boolean) {
    // opening the map off Lý Sơn's waters shows the coast chart
    if (on && !this.visible && this.chart !== (Math.abs(this.last.x) > 520 || Math.abs(this.last.z) > 520)) this.toggleChart();
    if (on && !this.painted) this.paint();
    if (on && this.chart && this.chartRow < CPX) this.paintChart();
    this.el.classList.toggle("hidden", !on);
  }

  /** Update the "you are here" arrow: world position + heading in degrees (0 = north). */
  setPlayer(p: THREE.Vector3, headingDeg: number) {
    this.last.copy(p);
    if (!this.visible) return;
    const [x0, z0, w, h] = this.chart ? [C0X, C0Z, CS, CS] : [X0, Z0, X1 - X0, Z1 - Z0];
    this.arrow.style.left = `${Math.min(100, Math.max(0, ((p.x - x0) / w) * 100))}%`;
    this.arrow.style.top = `${Math.min(100, Math.max(0, ((p.z - z0) / h) * 100))}%`;
    this.arrow.style.transform = `translate(-50%, -50%) rotate(${headingDeg}deg)`;
  }

  dispose() {
    this.el.remove();
  }
}
