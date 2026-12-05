// A castle, built from Quaternius kit pieces in the spirit of Huế's citadel (plan in castleLayout.ts):
// brick ramparts 9 m high with a walk along the top, crenellations and stairs up from the courts; a gatehouse with a
// two-storey pavilion on it (Ngọ Môn); corner bastions with tower rooms; buttress towers; a moat with causeways;
// the outer court with its flag tower (Kỳ Đài), lotus ponds, nine cannons and long houses; the inner city on a
// raised terrace up a grand stair, with a ceremonial gate, bronze urns, two-storey pavilions with balconies and an
// inner stair, a seven-tier pagoda, a bell pavilion and the great hall on its own platform, double-roofed over a
// red-lacquered colonnade, with a throne inside. Outside: a huge village (village castles) or its burnt ruins and a
// war camp (boss castles). Colours: PALETTES in castleKit.ts (gold/red/jade vs crimson/black/basalt).
//
// Cheap to draw: every kit piece is instanced (one draw call per piece part), procedural roofs are merged, small
// props and the village are hidden with distance (cull()), and colliders exist only where you can walk or bump.
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import type { CastleSpec } from "./mainland";
import { GATE_TOP, HALL, layoutOf, RAMPART, TER, type Layout } from "./castleLayout";
import { houseShell, raisedFooting } from "./Builder";
import type { Home } from "./Interiors";
import { Colliders, KitBatch, kitMaterials, roofRise, roofSeat, tint, tiledRoof, type PaletteId } from "./castleKit";
import { mergeStatic } from "./mergeStatic";
import { mulberry32 } from "./noise";
import { onArenaGrounds } from "./arenaLayout";

const up = new THREE.Vector3(0, 1, 0);
const W = (p: string) => `medieval/${p}`;
const P = (p: string) => `props/${p}`;
const BRICK = W("Wall_UnevenBrick_Straight");

export interface PalaceSpec extends CastleSpec {
  y: number;
}

export class Palace {
  readonly group = new THREE.Group();
  /** small props: hidden from further off */
  private detail = new THREE.Group();
  /** the village outside the walls */
  private village = new THREE.Group();
  private body: ReturnType<Physics["world"]["createRigidBody"]> | null = null;
  private col = new Colliders();
  private L: Layout;
  private boss: boolean;
  /** palettes: the main buildings, the lesser roofs */
  private pal: PaletteId;
  private pal2: PaletteId;
  private rnd: () => number;
  /** procedural roofs collect here, merged at the end */
  private roofs = new THREE.Group();
  private villageRoofs = new THREE.Group();
  private inVillage = false;
  private tiles!: THREE.Material;
  private tiles2!: THREE.Material;
  private tilesTown!: THREE.Material;
  private wood!: THREE.Material;
  built = false;
  /** the village houses you can walk into (Interiors furnishes them, Doors hangs their doors), world frame */
  readonly homes: Home[] = [];
  /** the highest ground under the last site() checked */
  private siteHi = 0;
  /** world-space spots for the courtyard market and the notice board (kept for town.ts) */
  readonly spots: { market: THREE.Vector3; board: THREE.Vector3; lanterns: THREE.Vector3[] };

  constructor(
    readonly spec: PalaceSpec,
    private physics: Physics,
    private heightAt: (x: number, z: number) => number,
  ) {
    this.group.name = `castle:${spec.name}`;
    this.group.position.set(spec.x, spec.y, spec.z);
    this.group.rotation.y = spec.yaw;
    this.group.add(this.detail, this.village, this.roofs);
    this.village.add(this.villageRoofs);
    this.L = layoutOf(spec);
    this.boss = spec.kind === "boss";
    this.pal = this.boss ? "warlord" : "imperial";
    this.pal2 = this.boss ? "ash" : "jade";
    this.rnd = mulberry32([...spec.id].reduce((h, c) => h * 31 + c.charCodeAt(0), 17));
    this.spots = { market: this.world(-14, 0, 8), board: this.world(13, 0, 12), lanterns: [] };
  }

  /** castle-local → world */
  world(x: number, y: number, z: number) {
    return new THREE.Vector3(x, y, z).applyAxisAngle(up, this.spec.yaw).add(this.group.position);
  }
  /** ground height (local y) at a castle-local point */
  private ground(x: number, z: number) {
    const w = this.world(x, 0, z);
    return this.heightAt(w.x, w.z) - this.spec.y;
  }

  // ---------------------------------------------------------------- generic kit helpers

  /** A run of wall pieces from (x0, z0) to (x1, z1) at height y, exterior facing (ox, oz). `pick(k, n)` chooses the piece. */
  private wallRun(b: KitBatch, x0: number, z0: number, x1: number, z1: number, y: number, ox: number, oz: number, pal: PaletteId, pick: (k: number, n: number, x: number, z: number) => string | null = () => BRICK, sy = 1) {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.round(len / 2));
    const dx = (x1 - x0) / n, dz = (z1 - z0) / n;
    const yaw = Math.atan2(ox, oz);
    for (let k = 0; k < n; k++) {
      const x = x0 + dx * (k + 0.5), z = z0 + dz * (k + 0.5);
      const p = pick(k, n, x, z);
      if (p) b.add(p, x, y, z, yaw, pal, (len / n) / 2, sy, 1);
    }
  }

  /** A closed box of walls (rows of `rows` storeys) around a rect, exterior outwards. */
  private ring(b: KitBatch, x0: number, x1: number, z0: number, z1: number, y: number, rows: number, pal: PaletteId, pick?: (side: number, k: number, n: number, row: number) => string | null) {
    for (let r = 0; r < rows; r++) {
      const yy = y + r * 3;
      const p = (s: number) => (k: number, n: number) => (pick ? pick(s, k, n, r) : BRICK);
      this.wallRun(b, x0, z1, x1, z1, yy, 0, 1, pal, p(0)); // front
      this.wallRun(b, x1, z0, x0, z0, yy, 0, -1, pal, p(1)); // back
      this.wallRun(b, x1, z1, x1, z0, yy, 1, 0, pal, p(2)); // right
      this.wallRun(b, x0, z0, x0, z1, yy, -1, 0, pal, p(3)); // left
    }
  }

  /**
   * Carry the walls of a ring (x0..x1, z0..z1, exterior outwards) up from `y` to a sloping roof above (`top(x, z)`,
   * castle-local): a band of 1 m wall pieces, each as tall as the roof is low over it.
   */
  private topUp(b: KitBatch, x0: number, x1: number, z0: number, z1: number, y: number, top: (x: number, z: number) => number, piece = BRICK) {
    for (const [ax, az, bx, bz, ox, oz] of [[x0, z1, x1, z1, 0, 1], [x1, z0, x0, z0, 0, -1], [x1, z1, x1, z0, 1, 0], [x0, z0, x0, z1, -1, 0]]) {
      const len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(len));
      for (let k = 0; k < n; k++) {
        let lo = Infinity;
        for (let j = 0; j <= 4; j++) {
          const t = (k + j / 4) / n;
          lo = Math.min(lo, top(ax + (bx - ax) * t, az + (bz - az) * t));
        }
        const hgt = lo - y + 0.05;
        if (hgt < 0.08) continue;
        const t = (k + 0.5) / n;
        b.add(piece, ax + (bx - ax) * t, y, az + (bz - az) * t, Math.atan2(ox, oz), this.pal, len / n / 2, hgt / 3.12, 1);
      }
    }
  }

  /** Floor tiles over a rect at height y. */
  private floor(b: KitBatch, x0: number, x1: number, z0: number, z1: number, y: number, piece = "Floor_Brick", pal: PaletteId = this.pal) {
    const nx = Math.max(1, Math.round((x1 - x0) / 2)), nz = Math.max(1, Math.round((z1 - z0) / 2));
    const sx = (x1 - x0) / nx / 2, sz = (z1 - z0) / nz / 2;
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) b.add(W(piece), x0 + (i + 0.5) * sx * 2, y, z0 + (j + 0.5) * sz * 2, 0, pal, sx, 1, sz);
  }

  /** Low brick parapet (brick both sides) along a line, `h` m tall, open where `gap(x, z)` says. */
  private parapet(b: KitBatch, x0: number, z0: number, x1: number, z1: number, y: number, ox: number, oz: number, h: number, merlons: boolean, gap?: (x: number, z: number) => boolean) {
    const sy = h / 3.12;
    const pick = (k: number, _n: number, x: number, z: number) => ((merlons && k % 2) || gap?.(x, z) ? null : BRICK);
    this.wallRun(b, x0, z0, x1, z1, y, ox, oz, this.pal, pick, sy);
    // the back face, 0.6 m in
    this.wallRun(b, x1 - ox * 0.6, z1 - oz * 0.6, x0 - ox * 0.6, z0 - oz * 0.6, y, -ox, -oz, this.pal, (k, n, x, z) => pick(n - 1 - k, n, x, z), sy);
  }

  /**
   * A flight of stone stairs: `steps` steps of 1 m up, 2 m each, starting at (x0, z0) on height y0 and climbing
   * towards (dx, dz), `wide` pieces across; solid stone underneath. Adds a ramp collider.
   */
  private flight(b: KitBatch, x0: number, z0: number, dx: number, dz: number, steps: number, y0: number, wide = 1, rise = 1, landing = false) {
    const yaw = Math.atan2(-dx, -dz);
    const px = -dz, pz = dx; // across
    for (let k = 0; k < steps; k++) {
      for (let w = 0; w < wide; w++) {
        const off = (w - (wide - 1) / 2) * 2;
        const x = x0 + dx * (1 + 2 * k) + px * off, z = z0 + dz * (1 + 2 * k) + pz * off;
        b.add(W("Stairs_Exterior_Straight"), x, y0 + k * rise, z, yaw, this.pal, 1, rise, 1);
        for (let j = 0; j < k; j++) b.add(W("Stairs_Exterior_Platform"), x, y0 + j * rise, z, yaw, this.pal, 1, rise, 1);
      }
      // solid under each step
      const cx = x0 + dx * (1 + 2 * k), cz = z0 + dz * (1 + 2 * k);
      if (k > 0) this.col.box(cx, y0 - 0.5, cz, Math.abs(dx) + Math.abs(px) * wide, k * rise / 2 + 0.25, Math.abs(dz) + Math.abs(pz) * wide);
    }
    this.col.ramp(x0, y0, z0, x0 + dx * 2 * steps, y0 + steps * rise, z0 + dz * 2 * steps, wide * 2);
    if (landing) {
      // a solid landing at the top, level with where the stair arrives
      const lx = x0 + dx * (1 + 2 * steps), lz = z0 + dz * (1 + 2 * steps);
      for (let j = 0; j < steps; j++) b.add(W("Stairs_Exterior_Platform"), lx, y0 + j * rise, lz, yaw, this.pal, 1, rise, 1);
      this.col.box(lx, y0, lz, 1, (steps * rise) / 2, 1);
    }
  }

  /** A red-lacquered post (a kit corner post blown up) from y, `h` tall. */
  private post(b: KitBatch, x: number, y: number, z: number, h: number, thick = 2.6) {
    b.add(W("Corner_Exterior_Wood"), x, y, z, 0, this.pal, thick, h / 3, thick);
  }

  /**
   * An upswept tiled roof at (x, y, z). With `seat` (the half extents of the walls or posts under it, in the roof's
   * own frame), `y` is the top of those walls and the roof is set down until it rests on them: no gap under the eaves.
   */
  private roof(x: number, y: number, z: number, w: number, d: number, h: number, lift: number, mat: THREE.Material, yaw = 0, segs = 18, seat?: [number, number]) {
    const r = tiledRoof(w, d, h, lift, mat, segs);
    r.position.set(x, seat ? y - roofSeat(w, d, h, lift, seat[0], seat[1]) : y, z);
    r.rotation.y = yaw;
    this.roofs.add(r);
    return r;
  }

  // ---------------------------------------------------------------- the castle

  async build(assets: Assets) {
    const { tiles, wood } = await kitMaterials(assets);
    this.tiles = tint(tiles, this.pal);
    this.tiles2 = tint(tiles, this.pal2);
    this.tilesTown = this.boss ? tint(tiles, "ruin") : tiles;
    this.wood = tint(wood, this.pal);
    const core = new KitBatch(), props = new KitBatch(), town = new KitBatch();
    this.rampartStairs(core);
    this.ramparts(core);
    this.gatehouse(core, 1);
    if (this.spec.backGate) this.gatehouse(core, -1);
    this.bastions(core);
    this.buttresses(core);
    this.outerCourt(core, props);
    this.innerCity(core, props);
    this.greatHall(core, props);
    for (const s of [-1, 1]) this.pavilion(core, props, s);
    this.pagoda(core);
    this.bellPavilion(core, props);
    this.flagTower(core, props);
    this.moat(core);
    this.inVillage = true;
    if (this.boss) this.ruins(town);
    else this.townOutside(town);
    this.inVillage = false;
    const [a, b, c] = await Promise.all([core.build(assets, "castle-kit"), props.build(assets, "castle-props"), town.build(assets, "castle-village")]);
    this.group.add(a);
    this.detail.add(b);
    this.village.add(c);
    mergeStatic(this.roofs);
    mergeStatic(this.villageRoofs);
    this.group.updateMatrixWorld(true);
    this.body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    const q0 = new THREE.Quaternion().setFromAxisAngle(up, this.spec.yaw);
    for (const bx of this.col.list) {
      const c2 = bx.c.clone().applyQuaternion(q0).add(this.group.position);
      const q = q0.clone().multiply(bx.q);
      this.physics.world.createCollider(R.ColliderDesc.cuboid(bx.h.x, bx.h.y, bx.h.z).setTranslation(c2.x, c2.y, c2.z).setRotation(q), this.body);
    }
    this.built = true;
    console.info(`[castle] ${this.spec.name}: ${core.count + props.count + town.count} kit pieces, ${this.col.list.length} colliders`);
  }

  /** Hide the small stuff and the village with distance (camera distance in m). */
  cull(d: number) {
    this.detail.visible = d < 380;
    this.village.visible = d < 900;
  }

  // ---------------------------------------------------------------- walls

  private ramparts(b: KitBatch) {
    const { hw, hd, hwi, hdi, gateW, backGateW } = this.L;
    const G = gateW / 2, BG = this.spec.backGate ? backGateW / 2 : 0;
    const skipF = (x: number) => Math.abs(x) < G;
    const skipB = (x: number) => Math.abs(x) < BG;
    for (let r = 0; r < 3; r++) {
      const y = r * 3;
      // outer faces
      this.wallRun(b, -hw, hd, hw, hd, y, 0, 1, this.pal, (_k, _n, x) => (skipF(x) ? null : BRICK));
      this.wallRun(b, hw, -hd, -hw, -hd, y, 0, -1, this.pal, (_k, _n, x) => (skipB(x) ? null : BRICK));
      this.wallRun(b, hw, hd, hw, -hd, y, 1, 0, this.pal);
      this.wallRun(b, -hw, -hd, -hw, hd, y, -1, 0, this.pal);
      // inner faces
      this.wallRun(b, hwi, hdi, -hwi, hdi, y, 0, -1, this.pal, (_k, _n, x) => (skipF(x) ? null : BRICK));
      this.wallRun(b, -hwi, -hdi, hwi, -hdi, y, 0, 1, this.pal, (_k, _n, x) => (skipB(x) ? null : BRICK));
      this.wallRun(b, hwi, -hdi, hwi, hdi, y, -1, 0, this.pal);
      this.wallRun(b, -hwi, hdi, -hwi, -hdi, y, 1, 0, this.pal);
    }
    // the walk on top: front/back bands run the full width, the sides between them
    this.floor(b, -hw, -G, hdi, hd, RAMPART);
    this.floor(b, G, hw, hdi, hd, RAMPART);
    if (BG) {
      this.floor(b, -hw, -BG, -hd, -hdi, RAMPART);
      this.floor(b, BG, hw, -hd, -hdi, RAMPART);
    } else this.floor(b, -hw, hw, -hd, -hdi, RAMPART);
    this.floor(b, -hw, -hwi, -hdi, hdi, RAMPART);
    this.floor(b, hwi, hw, -hdi, hdi, RAMPART);
    // crenellations outside, a low parapet inside (open where the stairs come up)
    const stairGap = (x: number, z: number) => this.stairTops.some((s) => Math.abs(x - s.x) < 2.2 && Math.abs(z - s.z) < 2.2);
    const bast = (x: number, z: number) => Math.abs(x) > hw - 8 && Math.abs(z) > hd - 8; // the bastions have their own
    this.parapet(b, -hw, hd, hw, hd, RAMPART, 0, 1, 1.5, true, (x, z) => skipF(x) || bast(x, z));
    this.parapet(b, hw, -hd, -hw, -hd, RAMPART, 0, -1, 1.5, true, (x, z) => skipB(x) || bast(x, z));
    this.parapet(b, hw, hd, hw, -hd, RAMPART, 1, 0, 1.5, true, bast);
    this.parapet(b, -hw, -hd, -hw, hd, RAMPART, -1, 0, 1.5, true, bast);
    const ig = (x: number, z: number) => stairGap(x, z) || (Math.abs(x) > hwi - 2 && Math.abs(z) > hdi - 2);
    this.parapet(b, hwi, hdi, -hwi, hdi, RAMPART, 0, -1, 1, false, (x, z) => skipF(x) || ig(x, z));
    this.parapet(b, -hwi, -hdi, hwi, -hdi, RAMPART, 0, 1, 1, false, (x, z) => skipB(x) || ig(x, z));
    this.parapet(b, hwi, -hdi, hwi, hdi, RAMPART, -1, 0, 1, false, ig);
    this.parapet(b, -hwi, hdi, -hwi, -hdi, RAMPART, 1, 0, 1, false, ig);
    // colliders: the wall mass, and the parapets
    const C = this.col, T = this.L.T;
    C.span(-hw, -G, 0, RAMPART, hdi, hd);
    C.span(G, hw, 0, RAMPART, hdi, hd);
    if (BG) {
      C.span(-hw, -BG, 0, RAMPART, -hd, -hdi);
      C.span(BG, hw, 0, RAMPART, -hd, -hdi);
    } else C.span(-hw, hw, 0, RAMPART, -hd, -hdi);
    C.span(-hw, -hwi, 0, RAMPART, -hdi, hdi);
    C.span(hwi, hw, 0, RAMPART, -hdi, hdi);
    // (the outer parapets stop at the bastions, which have their own round the tower rooms)
    const B = 7;
    C.span(-hw + B, -G, RAMPART, RAMPART + 1.5, hd - 0.6, hd);
    C.span(G, hw - B, RAMPART, RAMPART + 1.5, hd - 0.6, hd);
    if (BG) {
      C.span(-hw + B, -BG, RAMPART, RAMPART + 1.5, -hd, -hd + 0.6);
      C.span(BG, hw - B, RAMPART, RAMPART + 1.5, -hd, -hd + 0.6);
    } else C.span(-hw + B, hw - B, RAMPART, RAMPART + 1.5, -hd, -hd + 0.6);
    for (const s of [-1, 1]) C.span(s * (hw - 0.6), s * hw, RAMPART, RAMPART + 1.5, -hd + B, hd - B);
    void T;
  }

  /** Where flights of stairs reach the wall walk (the parapet opens there). */
  private stairTops: { x: number; z: number }[] = [];

  private rampartStairs(b: KitBatch) {
    const { hwi, hdi, gateW, hd } = this.L;
    const G = gateW / 2;
    for (const s of [-1, 1]) {
      // along the inside of the front wall, climbing away from the gate
      const x0 = s * (G + 4);
      this.flight(b, x0, hdi - 1, s, 0, 9, 0, 1, 1, true);
      this.stairTops.push({ x: x0 + s * 19, z: hdi }, { x: x0 + s * 17, z: hdi });
      // along the back wall
      const bx = s * 14;
      this.flight(b, bx, -hdi + 1, s, 0, 9, 0, 1, 1, true);
      this.stairTops.push({ x: bx + s * 19, z: -hdi }, { x: bx + s * 17, z: -hdi });
      // up the side walls near the front
      const sz = 40;
      this.flight(b, s * (hwi - 1), sz, 0, 1, 9, 0, 1, 1, true);
      this.stairTops.push({ x: s * hwi, z: sz + 19 }, { x: s * hwi, z: sz + 17 });
      // from the wall walk up onto the gatehouse
      this.flight(b, s * (G + 6), hd - 3, -s, 0, 3, RAMPART);
    }
  }

  /** A gatehouse (front: sign 1, back: -1) straddling the wall with a passage through it. */
  private gatehouse(b: KitBatch, sign: number) {
    const { hd, hdi } = this.L;
    const front = sign > 0;
    const G = front ? this.L.gateW / 2 : this.L.backGateW / 2;
    const Pw = front ? 4 : 3; // half the passage
    const zo = sign * (hd + 3), zi = sign * (hdi - 5);
    const z0 = Math.min(zo, zi), z1 = Math.max(zo, zi);
    const PH = 6; // passage height (rows 0 and 3 open over it)
    const inPassage = (x: number, row: number) => row < 2 && Math.abs(x) < Pw;
    for (let r = 0; r < 4; r++) {
      const y = r * 3;
      this.wallRun(b, -G * sign, zo, G * sign, zo, y, 0, sign, this.pal, (_k, _n, x) => (inPassage(x, r) ? null : r === 2 && Math.abs(x) < Pw + 2 ? W("Wall_UnevenBrick_Window_Thin_Round") : BRICK));
      this.wallRun(b, G * sign, zi, -G * sign, zi, y, 0, -sign, this.pal, (_k, _n, x) => (inPassage(x, r) ? null : BRICK));
      for (const s of [-1, 1]) this.wallRun(b, s * G, z0, s * G, z1, y, s, 0, this.pal, (_k, _n, _x, z) => (r < 3 && Math.abs(z) > hdi && Math.abs(z) < hd ? null : BRICK));
    }
    // the passage: brick sides, a vaulted (tiled) ceiling, great doors swung open
    for (const s of [-1, 1]) for (const r of [0, 1]) this.wallRun(b, s * Pw, z0, s * Pw, z1, r * 3, -s, 0, this.pal);
    this.floor(b, -Pw, Pw, z0, z1, PH, "Floor_Brick");
    this.floor(b, -Pw, Pw, z0, z1, 0.03, "Floor_RedBrick");
    for (const s of [-1, 1]) b.add(W("Door_4_Flat"), s * (Pw - 0.15), 0, zo - sign * 0.6, (sign * Math.PI) / 2, this.pal, 1.8, 2.6, 1.8);
    // the top: paving, crenellations on the outer edge
    this.floor(b, -G, G, z0, z1, GATE_TOP);
    this.parapet(b, -G * sign, zo, G * sign, zo, GATE_TOP, 0, sign, 1.4, true);
    this.parapet(b, G * sign, zi, -G * sign, zi, GATE_TOP, 0, -sign, 1, false);
    // banners either side of the passage, torches
    for (const s of [-1, 1]) {
      b.add(P(s < 0 ? "Banner_1" : "Banner_2"), s * (Pw + 3) - (s > 0 ? 1.6 : 0), 8.4, zo + sign * 0.05, sign > 0 ? 0 : Math.PI, this.pal, 2.2);
      b.add(P("Torch_Metal"), s * (Pw + 1), 4.2, zo + sign * 0.05, sign > 0 ? 0 : Math.PI, this.pal, 1.6);
    }
    // the pavilion on top (Lầu Ngũ Phụng): a colonnade of red posts and lattice walls, two roof tiers
    const pw = front ? G - 5 : G - 3, pz0 = z0 + 2, pz1 = z1 - 2, pzc = (pz0 + pz1) / 2;
    this.floor(b, -pw, pw, pz0, pz1, GATE_TOP + 0.02, "Floor_WoodDark");
    for (let i = 0; i <= 8; i++) for (const z of [pz0, pz1]) this.post(b, -pw + (i * pw) / 4, GATE_TOP, z, 4.2);
    for (const z of [pz0 + (pz1 - pz0) / 3, pz0 + (2 * (pz1 - pz0)) / 3]) for (const s of [-1, 1]) this.post(b, s * pw, GATE_TOP, z, 4.2);
    const lw = pw - 4, lz0 = pz0 + 1.5, lz1 = pz1 - 1.5;
    // lattice walls round the inner room (doors front and back)
    this.ring(b, -lw, lw, lz0, lz1, GATE_TOP, 1, this.pal, (side, k, n) => ((side < 2 && k === Math.floor(n / 2)) ? W("Wall_Plaster_Door_Round") : W("Wall_Plaster_WoodGrid")));
    // the lower roof rests on the post tops; the lattice walls are carried up to meet it
    const RW = pw * 2 + 6, RD = pz1 - pz0 + 6;
    const lowY = this.roof(0, GATE_TOP + 4.2, pzc, RW, RD, 1.8, 0.9, this.tiles, 0, 18, [pw, (pz1 - pz0) / 2]).position.y;
    this.topUp(b, -lw, lw, lz0, lz1, GATE_TOP + 3, (x, z) => lowY + roofRise(RW, RD, 1.8, 0.9, x, z - pzc), W("Wall_Plaster_WoodGrid"));
    // upper storey, standing on the lower roof
    const uw = Math.max(4, lw - 4);
    const upY = lowY + roofSeat(RW, RD, 1.8, 0.9, uw, 2) - 0.05;
    this.ring(b, -uw, uw, pzc - 2, pzc + 2, upY, 1, this.pal, () => W("Wall_Plaster_WoodGrid"));
    this.roof(0, upY + 3, pzc, uw * 2 + 6, 10, 3.2, 1, this.tiles, 0, 18, [uw, 2]);
    // colliders: the two blocks either side of the passage, the lintel over it, the parapets, the pavilion walls
    const C = this.col;
    C.span(-G, -Pw, 0, GATE_TOP, z0, z1);
    C.span(Pw, G, 0, GATE_TOP, z0, z1);
    C.span(-Pw, Pw, PH, GATE_TOP, z0, z1);
    C.span(-G, G, GATE_TOP, GATE_TOP + 1.4, sign > 0 ? zo - 0.6 : zo, sign > 0 ? zo : zo + 0.6);
    for (const s of [-1, 1]) {
      C.span(s * lw - 0.25, s * lw + 0.25, GATE_TOP, GATE_TOP + 3.1, lz0, lz1);
      C.span(-lw, -1.2, GATE_TOP, GATE_TOP + 3.1, s > 0 ? lz1 - 0.3 : lz0, s > 0 ? lz1 : lz0 + 0.3);
      C.span(1.2, lw, GATE_TOP, GATE_TOP + 3.1, s > 0 ? lz1 - 0.3 : lz0, s > 0 ? lz1 : lz0 + 0.3);
    }
  }

  /** Square bastions at the corners carrying three-storey towers (a room at wall-walk level). */
  private bastions(b: KitBatch) {
    const { hw, hd } = this.L;
    const C = this.col;
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) {
        const cx = sx * hw, cz = sz * hd;
        for (let r = 0; r < 3; r++) this.ring(b, cx - 7, cx + 7, cz - 7, cz + 7, r * 3, 1, this.pal);
        this.floor(b, cx - 7, cx + 7, cz - 7, cz + 7, RAMPART);
        // crenellations on the two outer edges
        this.parapet(b, cx - 7, cz + 7 * sz, cx + 7, cz + 7 * sz, RAMPART, 0, sz, 1.5, true);
        this.parapet(b, cx + 7 * sx, cz - 7, cx + 7 * sx, cz + 7, RAMPART, sx, 0, 1.5, true);
        C.span(cx - 7, cx + 7, 0, RAMPART, cz - 7, cz + 7);
        C.span(cx - 7, cx + 7, RAMPART, RAMPART + 1.5, sz > 0 ? cz + 6.4 : cz - 7, sz > 0 ? cz + 7 : cz - 6.4);
        C.span(sx > 0 ? cx + 6.4 : cx - 7, sx > 0 ? cx + 7 : cx - 6.4, RAMPART, RAMPART + 1.5, cz - 7, cz + 7);
        // the tower: a door on the side facing along the front/back wall walk
        const doorZ = cz - sz * 3; // the cell nearest the court
        const pick = (side: number, k: number, n: number, row: number) => {
          // side 2 = +x face, 3 = -x face; the door is on the face towards the court (−sx)
          const inner = (sx > 0 && side === 3) || (sx < 0 && side === 2);
          const zCell = side === 2 ? cz + 4 - (k + 0.5) * 2 : cz - 4 + (k + 0.5) * 2;
          if (row === 0 && inner && Math.abs(zCell - doorZ) < 0.5) return W("Wall_UnevenBrick_Door_Round");
          if (row === 1 && k === Math.floor(n / 2)) return W("Wall_UnevenBrick_Window_Thin_Round");
          return BRICK;
        };
        this.ring(b, cx - 4, cx + 4, cz - 4, cz + 4, RAMPART, 3, this.pal, pick);
        this.floor(b, cx - 4, cx + 4, cz - 4, cz + 4, RAMPART + 3, "Floor_WoodDark");
        this.roof(cx, RAMPART + 9, cz, 12, 12, 3.4, 1, this.tiles2, 0, 18, [4, 4]);
        // the room's walls (door gap), its ceiling, the solid tower above
        const fx = cx - sx * 4;
        if (doorZ - 1 > cz - 3.9) C.span(fx - 0.3, fx + 0.3, RAMPART, RAMPART + 3, cz - 4, doorZ - 1);
        if (doorZ + 1 < cz + 3.9) C.span(fx - 0.3, fx + 0.3, RAMPART, RAMPART + 3, doorZ + 1, cz + 4);
        C.span(fx - 0.3, fx + 0.3, RAMPART + 2.4, RAMPART + 3, cz - 4, cz + 4);
        C.span(cx + sx * 4 - 0.3, cx + sx * 4 + 0.3, RAMPART, RAMPART + 3, cz - 4, cz + 4);
        for (const s of [-1, 1]) C.span(cx - 4, cx + 4, RAMPART, RAMPART + 3, cz + s * 4 - 0.3, cz + s * 4 + 0.3);
        C.span(cx - 4, cx + 4, RAMPART + 2.9, RAMPART + 9.1, cz - 4, cz + 4);
        // a lantern by the door
        b.add(P("Lantern_Wall"), fx - sx * 0.05, RAMPART + 1.4, doorZ + sz * 1.6, -sx * Math.PI / 2, this.pal);
      }
  }

  /** Square towers standing out from the walls between the corners. */
  private buttresses(b: KitBatch) {
    const { hw, hd } = this.L;
    const spots: [number, number, number, number][] = []; // x, z, outward x, outward z
    for (const s of [-1, 1]) {
      spots.push([s * Math.round(hw * 0.6), hd + 4, 0, 1]);
      spots.push([s * Math.round(hw * 0.6), -hd - 4, 0, -1]);
      spots.push([hw + 4, s * Math.round(hd * 0.45), 1, 0]);
      spots.push([-hw - 4, s * Math.round(hd * 0.45), -1, 0]);
    }
    for (const [x, z] of spots) {
      this.ring(b, x - 4, x + 4, z - 4, z + 4, 0, 5, this.pal, (_s, k, n, row) => (row >= 3 && k === Math.floor(n / 2) ? W("Wall_UnevenBrick_Window_Thin_Round") : BRICK));
      this.floor(b, x - 4, x + 4, z - 4, z + 4, 14.85);
      this.roof(x, 15, z, 11, 11, 3, 0.9, this.tiles2, 0, 18, [4, 4]);
      this.col.span(x - 4, x + 4, 0, 15.1, z - 4, z + 4);
    }
  }

  // ---------------------------------------------------------------- moat

  private moat(b: KitBatch) {
    const { hw, hd } = this.L;
    const mat = new THREE.MeshStandardMaterial({ color: this.boss ? 0x2c3b34 : 0x3d7c80, roughness: 0.12, metalness: 0.15, transparent: true, opacity: 0.88 });
    const o0 = 6.5, o1 = 25.5;
    const strips: [number, number, number, number][] = [
      [-hw - o1, hw + o1, hd + o0, hd + o1],
      [-hw - o1, hw + o1, -hd - o1, -hd - o0],
      [hw + o0, hw + o1, -hd - o0, hd + o0],
      [-hw - o1, -hw - o0, -hd - o0, hd + o0],
    ];
    for (const [x0, x1, z0, z1] of strips) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set((x0 + x1) / 2, -0.9, (z0 + z1) / 2);
      m.receiveShadow = true;
      this.group.add(m);
    }
    // the causeways: brick balustrades and lamps
    const gates = this.spec.backGate ? [1, -1] : [1];
    for (const sg of gates) {
      const za = sg * (hd + 3), zb = sg * (hd + 27);
      for (const s of [-1, 1]) {
        this.parapet(b, s * 6.6, Math.min(za, zb), s * 6.6, Math.max(za, zb), 0, s, 0, 1, false);
        this.col.span(s * 6.6 - 0.6, s * 6.6, 0, 1, Math.min(za, zb), Math.max(za, zb));
        for (const z of [za + sg * 6, zb - sg * 2]) {
          b.add(W("Corner_Exterior_Wood"), s * 5.6, 0, z, 0, this.pal, 1.4, 0.9, 1.4);
          b.add(P("Lantern_Wall"), s * 5.6, 1.6, z + 0.12, 0, this.pal);
        }
      }
    }
  }

  // ---------------------------------------------------------------- the outer court

  private outerCourt(b: KitBatch, d: KitBatch) {
    const L = this.L;
    const C = this.col;
    // paving: the plaza before the inner city and the processional way to the gate
    this.floor(b, -30, 30, -6, 20, 0.04, this.boss ? "Floor_UnevenBrick" : "Floor_Brick");
    this.floor(b, -4, 4, 20, L.hdi - 6, 0.04, this.boss ? "Floor_UnevenBrick" : "Floor_RedBrick");
    // lamps along the way
    for (let z = 26; z < L.hdi - 8; z += 10)
      for (const s of [-1, 1]) {
        d.add(W("Corner_Exterior_Wood"), s * 5.5, 0, z, 0, this.pal, 1.2, 0.8, 1.2);
        d.add(P("Lantern_Wall"), s * 5.5, 1.5, z + 0.1 * -s, s > 0 ? -Math.PI / 2 : Math.PI / 2, this.pal);
        this.spots.lanterns.push(this.world(s * 5.5, 2, z));
      }
    // the nine holy cannons, on stone plinths, facing across the way
    const xs = [12, 18, 24, 30];
    const cz = L.hdi - 9;
    [...xs.map((x) => -x), -36, ...xs].forEach((x) => {
      b.add(W("Stairs_Exterior_Platform"), x, 0, cz, 0, this.pal, 1.3, 0.5, 1.8);
      b.add("pirate/cannon.glb", x, 0.5, cz, x < 0 ? Math.PI / 2 : -Math.PI / 2, "town", 2.1);
      C.span(x - 1.3, x + 1.3, 0, 1.4, cz - 1.8, cz + 1.8);
    });
    // lotus ponds (village) / stagnant pools (boss): a brick kerb round sunken water
    for (const p of L.ponds) {
      for (const [x0, z0, x1, z1, ox, oz] of [[p.x0, p.z1, p.x1, p.z1, 0, 1], [p.x1, p.z0, p.x0, p.z0, 0, -1], [p.x1, p.z1, p.x1, p.z0, 1, 0], [p.x0, p.z0, p.x0, p.z1, -1, 0]] as const)
        this.parapet(b, x0, z0, x1, z1, 0, ox, oz, 0.8, false);
      const water = new THREE.Mesh(new THREE.PlaneGeometry(p.x1 - p.x0 - 1.2, p.z1 - p.z0 - 1.2), new THREE.MeshStandardMaterial({ color: this.boss ? 0x33402f : 0x3b7a72, roughness: 0.1, metalness: 0.1 }));
      water.rotation.x = -Math.PI / 2;
      water.position.set((p.x0 + p.x1) / 2, 0.55, (p.z0 + p.z1) / 2);
      this.group.add(water);
      const r = mulberry32(Math.round(p.x0 * 7));
      for (let i = 0; i < 9; i++) {
        const x = p.x0 + 1.5 + r() * (p.x1 - p.x0 - 3), z = p.z0 + 1.5 + r() * (p.z1 - p.z0 - 3);
        if (this.boss) d.add("nature/Rock_Medium_" + (1 + (i % 3)), x, 0.1, z, r() * 6, "town", 0.3);
        else {
          d.add("nature/Plant_7_Big", x, 0.45, z, r() * 6, "town", 1.1);
          if (i % 2 === 0) d.add("nature/Flower_4_Single", x + 0.3, 0.4, z, r() * 6, "town", 0.35);
        }
      }
      C.span(p.x0, p.x1, 0, 0.8, p.z0, p.z1);
    }
    // long houses along the side walls; barracks in the side courts by the inner city
    for (const lh of L.longHouses) this.house(b, lh.x, 0, lh.z, lh.x < 0 ? Math.PI / 2 : -Math.PI / 2, 12, 5, 2, this.tiles2, this.pal, true);
    for (const br of L.barracks) this.house(b, br.x, 0, br.z, br.x < 0 ? Math.PI / 2 : -Math.PI / 2, 11, 6, 1, this.tiles2, this.pal, true);
    // trees in the courts
    // trees in the courts: avenues of them either side of the ponds and down the side lawns, hedges between
    const tr = mulberry32(99);
    const clear = (x: number, z: number, r: number) =>
      !L.ponds.some((p) => x > p.x0 - r && x < p.x1 + r && z > p.z0 - r && z < p.z1 + r) &&
      Math.hypot(x - L.flag.x, z - L.flag.z) > 14 + r &&
      !L.longHouses.some((h) => Math.abs(x - h.x) < 8 + r && Math.abs(z - h.z) < 14 + r) &&
      !(Math.abs(x) < 32 + r && z < 21) &&
      !(Math.abs(x) > L.hwi - 6 && z > 32 && z < 62) &&
      z < L.hdi - 14;
    let i = 0;
    for (const ax of [36, 48, 62, 76])
      for (let z = 4; z < L.hdi - 12; z += 9)
        for (const s of [-1, 1]) {
          const x = s * ax + (tr() - 0.5), zz = z + (ax === 48 || ax === 76 ? 4.5 : 0);
          if (!clear(x, zz, 2)) continue;
          i++;
          if (this.boss) d.add(`nature/DeadTree_${1 + (i % 5)}`, x, 0, zz, tr() * 6, "town", 0.55);
          else d.add(i % 3 ? "nature/CommonTree_3" : "nature/CommonTree_5", x, 0, zz, tr() * 6, "town", 0.9 + tr() * 0.25);
        }
    if (!this.boss)
      for (const p of L.ponds)
        for (let x = p.x0 - 2; x <= p.x1 + 2; x += 2.2) for (const z of [p.z0 - 2, p.z1 + 2]) d.add(tr() < 0.3 ? "nature/Bush_Common_Flowers" : "nature/Bush_Common", x, 0, z, tr() * 6, "town", 0.75);
    if (!this.boss) {
      // the market (sellers stand at these: see town.ts sellerSpots) and the well
      b.add(P("Stall_Empty"), -14, 0, 8, Math.PI / 2, "town");
      b.add(P("Stall_Cart_Empty"), -14, 0, 2, Math.PI / 2, "town");
      d.add(P("FarmCrate_Apple"), -12, 0, 10.5, 0.3, "town");
      d.add(P("FarmCrate_Carrot"), -16.5, 0, 9.6, 1.2, "town");
      d.add(P("Barrel_Apples"), -16.5, 0, 11, 0, "town");
      d.add(P("Crate_Wooden"), -16.5, 0, 5, 0.2, "town");
      b.add("castle/market_stand_a.glb", -24, 0, 6, Math.PI / 2, "town", 2.6);
      b.add("castle/market_stand_b.glb", -24, 0, 14, Math.PI / 2, "town", 2.6);
      b.add("castle/well.glb", 24, 0, 2, 0, "town", 2.4);
      C.span(-15, -13, 0, 2.5, 7, 9);
      C.span(24 - 0.9, 24 + 0.9, 0, 2, 1, 3);
    } else {
      // the warlord's court: skulls on posts, cages, powder barrels, a bonfire
      for (let i = 0; i < 6; i++) {
        const z = 24 + i * 8;
        for (const s of [-1, 1]) {
          if (i % 2) continue;
          d.add("pirate/post.glb", s * 6.5, 2, z, 0, "town", 1);
          d.add("pirate/skull.glb", s * 6.5, 3.1, z, s * 0.4, "town", 1.3);
        }
      }
      for (const [x, z] of [[-18, 6], [20, 12], [-26, 16], [16, -2]]) {
        d.add(P("Cage_Small"), x, 0, z, x * 0.1, "town", 2.4);
        d.add("pirate/skeleton.glb", x, 0.1, z, x, "town", 0.5);
      }
      for (const [x, z] of [[-14, 8], [-12, 10], [14, 4], [15, 6.5]]) d.add("pirate/barrel.glb", x, 0, z, x, "town", 1.4);
      d.add("pirate/bomb.glb", 13, 0, 8, 0, "town", 1.2);
      b.add("castle/bonfire.glb", 0, 0.05, 10, 0, "town", 5);
      d.add(P("WeaponStand"), -20, 0, -2, 0.3, "town", 1.4);
      d.add(P("WeaponStand"), 22, 0, -1, -0.3, "town", 1.4);
    }
  }

  // ---------------------------------------------------------------- the inner city

  private innerCity(b: KitBatch, d: KitBatch) {
    const { ix, tz0, tz1 } = this.L;
    const C = this.col;
    // the terrace: brick faces, paved top, low parapet along the front
    this.ring(b, -ix, ix, tz0, tz1, 0, 1, this.pal, (side, _k, _n) => (side === 0 ? BRICK : BRICK));
    this.floor(b, -ix, ix, tz0, tz1, TER, this.boss ? "Floor_UnevenBrick" : "Floor_Brick");
    this.parapet(b, -ix, tz1, ix, tz1, TER, 0, 1, 0.9, false, (x) => Math.abs(x) < 7);
    C.span(-ix, ix, -1, TER, tz0, tz1);
    C.span(-ix, -7, TER, TER + 0.9, tz1 - 0.6, tz1);
    C.span(7, ix, TER, TER + 0.9, tz1 - 0.6, tz1);
    // the grand stair down to the plaza (six pieces wide)
    this.flight(b, 0, tz1 + 6, 0, -1, 3, 0, 6);
    // stairs down the terrace's sides into the side courts
    for (const s of [-1, 1]) this.flight(b, s * (ix + 6), tz1 - 8, -s, 0, 3, 0, 2);
    // bronze dynastic urns and lanterns in the courtyard
    for (const s of [-1, 1]) {
      for (const x of [9, 17]) {
        b.add(W("Stairs_Exterior_Platform"), s * x, TER, -22, 0, this.pal, 0.9, 0.6, 0.9);
        b.add(P("Cauldron"), s * x, TER + 0.6, -22, s, this.pal, 1.9);
        C.span(s * x - 1, s * x + 1, TER, TER + 2, -23, -21);
      }
      for (let z = -22; z > -29; z -= 4) {
        d.add(W("Corner_Exterior_Wood"), s * 6.5, TER, z, 0, this.pal, 1.2, 0.8, 1.2);
        d.add(P("Lantern_Wall"), s * 6.5, TER + 1.5, z, s > 0 ? -Math.PI / 2 : Math.PI / 2, this.pal);
      }
    }
    // the ceremonial gate at the head of the stair: two rows of posts under a golden roof
    for (let x = -9; x <= 9; x += 3) for (const z of [tz1 - 3, tz1 - 7]) if (Math.abs(x) > 1) this.post(b, x, TER, z, 4.4);
    this.roof(0, TER + 4.4, tz1 - 5, 24, 9, 2.2, 0.9, this.tiles, 0, 18, [9, 2]);
    b.add(P(this.boss ? "Banner_2" : "Banner_1"), -1.6, TER + 4, tz1 - 2.9, 0, this.pal, 1.6);
    // the garden behind the great hall
    const gr = mulberry32(7);
    for (let i = 0; i < 10; i++) {
      const x = -20 + i * 4.4 + gr() * 2, z = tz0 + 3 + gr() * 6;
      if (z > this.L.hallP.z0 - 1) continue;
      d.add(this.boss ? `nature/DeadTree_${1 + (i % 5)}` : i % 3 ? `nature/Bush_Common_Flowers` : `nature/CommonTree_${1 + (i % 5)}`, x, TER, z, gr() * 6, "town", this.boss ? 0.4 : i % 3 ? 1 : 0.6);
    }
    if (!this.boss) for (const s of [-1, 1]) d.add("castle/gazebo.glb", s * 32, TER, tz0 + 7, 0, "town", 3.2);
  }

  private greatHall(b: KitBatch, d: KitBatch) {
    const { hallP, hall } = this.L;
    const C = this.col;
    // the platform
    for (const [x0, z0, x1, z1, ox, oz] of [[hallP.x0, hallP.z1, hallP.x1, hallP.z1, 0, 1], [hallP.x1, hallP.z0, hallP.x0, hallP.z0, 0, -1], [hallP.x1, hallP.z1, hallP.x1, hallP.z0, 1, 0], [hallP.x0, hallP.z0, hallP.x0, hallP.z1, -1, 0]] as const)
      this.wallRun(b, x0, z0, x1, z1, HALL - 3.12, ox, oz, this.pal);
    this.floor(b, hallP.x0, hallP.x1, hallP.z0, hallP.z1, HALL, "Floor_RedBrick");
    C.span(hallP.x0, hallP.x1, TER - 0.5, HALL, hallP.z0, hallP.z1);
    this.flight(b, 0, hallP.z1 + 4, 0, -1, 2, TER, 5, 0.75);
    // the colonnade
    const cx0 = hall.x0 - 2, cx1 = hall.x1 + 2, cz0 = hall.z0 - 2, cz1 = hall.z1 + 2;
    for (let x = cx0; x <= cx1 + 0.01; x += (cx1 - cx0) / 9)
      for (const z of [cz0, cz1]) {
        this.post(b, x, HALL, z, 6.1);
        C.span(x - 0.35, x + 0.35, HALL, HALL + 6, z - 0.35, z + 0.35);
      }
    for (let z = cz0 + 4; z < cz1 - 1; z += 4)
      for (const x of [cx0, cx1]) {
        this.post(b, x, HALL, z, 6.1);
        C.span(x - 0.35, x + 0.35, HALL, HALL + 6, z - 0.35, z + 0.35);
      }
    // walls: lattice and three doors across the front, windows above, plaster round the sides and back
    const doorAt = (k: number, n: number) => k === Math.floor(n / 2) - 1 || k === Math.floor(n / 2) || k === 3 || k === n - 4;
    this.ring(b, hall.x0, hall.x1, hall.z0, hall.z1, HALL, 2, this.pal, (side, k, n, row) => {
      if (side === 0) return row === 0 ? (doorAt(k, n) ? W("Wall_Plaster_Door_Round") : W("Wall_Plaster_WoodGrid")) : W("Wall_Plaster_Window_Wide_Round");
      return row === 1 || k % 2 ? W("Wall_Plaster_Window_Wide_Flat") : W("Wall_Plaster_Straight");
    });
    for (const [x, z] of [[hall.x0, hall.z0], [hall.x1, hall.z0], [hall.x0, hall.z1], [hall.x1, hall.z1]]) this.post(b, x, HALL, z, 6.1, 1.6);
    const n = Math.round((hall.x1 - hall.x0) / 2);
    const doors: number[] = [];
    for (let k = 0; k < n; k++) if (doorAt(k, n)) doors.push(hall.x0 + (k + 0.5) * 2);
    for (const x of doors) b.add(W("Door_1_Round"), x - 0.55, HALL, hall.z1 + 0.05, -Math.PI / 2, this.pal);
    // colliders: front wall in pieces between the doors
    const gaps = doors.map((x) => [x - 0.75, x + 0.75]).sort((a, b2) => a[0] - b2[0]);
    let x0 = hall.x0;
    for (const [g0, g1] of gaps) {
      if (g0 > x0 + 0.05) C.span(x0, g0, HALL, HALL + 6, hall.z1 - 0.35, hall.z1);
      x0 = g1;
    }
    C.span(x0, hall.x1, HALL, HALL + 6, hall.z1 - 0.35, hall.z1);
    C.span(hall.x0, hall.x1, HALL, HALL + 6, hall.z0, hall.z0 + 0.35);
    C.span(hall.x0, hall.x0 + 0.35, HALL, HALL + 6, hall.z0, hall.z1);
    C.span(hall.x1 - 0.35, hall.x1, HALL, HALL + 6, hall.z0, hall.z1);
    // the double roof with a clerestory between
    const W0 = hall.x1 - hall.x0, D0 = hall.z1 - hall.z0, zc = (hall.z0 + hall.z1) / 2;
    // (each roof rests on what's under it: the lower on the colonnade, the clerestory on the lower roof)
    const lowY = this.roof(0, HALL + 6.1, zc, W0 + 9, D0 + 9, 2.4, 1.1, this.tiles, 0, 24, [W0 / 2 + 2, D0 / 2 + 2]).position.y;
    const uw = W0 / 2 - 5;
    const clY = lowY + roofSeat(W0 + 9, D0 + 9, 2.4, 1.1, uw, 4) - 0.05;
    this.ring(b, -uw, uw, zc - 4, zc + 4, clY, 1, this.pal, () => W("Wall_Plaster_WoodGrid"));
    const upY = this.roof(0, clY + 3, zc, uw * 2 + 7, 15, 3.8, 1.2, this.tiles, 0, 24, [uw, 4]).position.y;
    b.add(W("Roof_Log"), 0, upY + 3.5 - 3.85 * 1.2, zc, Math.PI / 2, this.pal, 1.2, 1.2, (uw * 2 + 2) / 10.6);
    // inside: the throne on its dais, banners, candle stands, chandeliers, bookcases, a table of state
    for (const x of [-2, 0, 2]) b.add(W("Stairs_Exterior_Platform"), x, HALL, hall.z0 + 4, 0, this.pal);
    for (const x of [-2, 0, 2]) b.add(W("Stairs_Exterior_Straight"), x, HALL, hall.z0 + 6, 0, this.pal, 1, 0.5, 0.5);
    C.span(-3, 3, HALL, HALL + 1, hall.z0 + 3, hall.z0 + 5);
    C.ramp(0, HALL, hall.z0 + 6.6, 0, HALL + 1, hall.z0 + 5, 6);
    b.add(P("Chair_1"), 0, HALL + 1, hall.z0 + 4, 0, this.pal, 2.1);
    // a gilded lattice screen behind the throne (the warlord hides his hoard behind it), a banner across it
    for (const x of [-2, 0, 2]) b.add(W("Wall_Plaster_WoodGrid"), x, HALL + 1, hall.z0 + 2.75, 0, this.pal, 1, 1.15, 1);
    for (const x of [-3, 3]) this.post(b, x, HALL, hall.z0 + 2.6, 4.7, 1.8);
    b.add(P(this.boss ? "Banner_2_Cloth" : "Banner_1_Cloth"), 0, HALL + 4.5, hall.z0 + 2.85, 0, this.pal, 1.8);
    C.span(-3.2, 3.2, HALL, HALL + 4.6, hall.z0 + 2.35, hall.z0 + 2.85);
    // two rows of red-lacquered columns down the hall, a coffered wooden ceiling over it
    for (const x of [-11, -5.5, 5.5, 11])
      for (let z = hall.z0 + 8; z < hall.z1 - 1; z += 4) {
        if (Math.abs(x) > hall.x1 - 2) continue;
        this.post(b, x, HALL, z, 6, 2.2);
        C.span(x - 0.3, x + 0.3, HALL, HALL + 6, z - 0.3, z + 0.3);
      }
    const flip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
    for (let x = hall.x0 + 1; x < hall.x1; x += 2)
      for (let z = hall.z0 + 1; z < hall.z1; z += 2) b.addMatrix(W("Floor_WoodDark"), new THREE.Matrix4().compose(new THREE.Vector3(x, HALL + 6.02, z), flip, new THREE.Vector3(1, 1, 1)), this.pal);
    for (const s of [-1, 1]) {
      d.add(P("Banner_1_Cloth"), s * 2.6, HALL + 5.6, hall.z0 + 0.45, 0, this.pal, 2.2);
      d.add(P("CandleStick_Stand"), s * 3.8, HALL, hall.z0 + 6.5, 0, this.pal, 1.3);
      d.add(P("Bookcase_2"), s * (hall.x1 - 0.5), HALL, hall.z0 + 5, -s * Math.PI / 2, this.pal);
      d.add(P("Bookcase_2"), s * (hall.x1 - 0.5), HALL, hall.z0 + 9, -s * Math.PI / 2, this.pal);
      d.add(P(this.boss ? "WeaponStand" : "Vase_2"), s * 7, HALL, hall.z0 + 1, 0, this.pal, this.boss ? 1.3 : 1.6);
      d.add(P("Vase_4"), s * (hall.x1 - 1.2), HALL, hall.z1 - 1.2, 0, this.pal, 1.8);
    }
    for (const x of [-8, 0, 8]) d.add(P("Chandelier"), x, HALL + 5.9, zc, 0, this.pal, 1.4);
    d.add(P("Table_Large"), 9, HALL, zc + 1, 0, this.pal);
    d.add(P("Chalice"), 8.5, HALL + 0.82, zc + 1, 0, this.pal);
    d.add(P("Coin_Pile_2"), 9.5, HALL + 0.82, zc + 1.1, 0, this.pal, 2);
    d.add(P("Scroll_2"), 10.2, HALL + 0.82, zc + 0.9, 0.4, this.pal);
    C.span(7.6, 10.4, HALL, HALL + 0.85, zc + 0.5, zc + 1.6);
    // a big gilded board over the door
    b.add(P("Shelf_Simple"), 0, HALL + 6.6, hall.z1 + 2.05, 0, this.pal, 3.2);
  }

  /** A two-storey pavilion on the terrace: inner stair, balcony on the court side, a chest upstairs. */
  private pavilion(b: KitBatch, d: KitBatch, s: number) {
    const cx = s * this.L.pavX, cz = this.L.pavZ;
    const at = (u: number, v: number) => ({ x: cx + s * u, z: cz + v });
    const C = this.col;
    const y0 = TER, y1 = TER + 3;
    const x0 = cx - 5, x1 = cx + 5, z0 = cz - 6, z1 = cz + 6;
    const inner = s > 0 ? 3 : 2; // ring side index of the face towards the middle (−s): 3 = −x face, 2 = +x face
    this.ring(b, x0, x1, z0, z1, y0, 1, this.pal, (side, k, n) => {
      const v = side === 2 ? z1 - (k + 0.5) * 2 - cz : side === 3 ? z0 + (k + 0.5) * 2 - cz : 99;
      if (side === inner && Math.abs(v - 3) < 0.5) return W("Wall_Plaster_Door_Round");
      return k % 2 ? W("Wall_Plaster_Window_Wide_Flat") : W("Wall_Plaster_Straight");
    });
    this.ring(b, x0, x1, z0, z1, y1, 1, this.pal, (side, k) => {
      const v = side === 2 ? z1 - (k + 0.5) * 2 - cz : side === 3 ? z0 + (k + 0.5) * 2 - cz : 99;
      if (side === inner && Math.abs(v + 3) < 0.5) return W("Wall_Plaster_Door_Flat");
      return k % 2 ? W("Wall_Plaster_Window_Wide_Round") : W("Wall_Plaster_WoodGrid");
    });
    for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) this.post(b, x, y0, z, 6.1, 1.4);
    // the inner stair against the outer wall, and the upper floor round its stairwell
    const st = at(3.8, 3);
    b.add(W("Stair_Interior_Solid"), st.x, y0, st.z, 0, this.pal);
    const hole = (u: number, v: number) => u > 2.9 && v > -2 && v < 4;
    for (let i = 0; i < 5; i++)
      for (let j = 0; j < 6; j++) {
        const u = -4 + i * 2, v = -5 + j * 2;
        if (hole(u, v)) continue;
        const p = at(u, v);
        b.add(W("Floor_WoodDark"), p.x, y1, p.z, 0, this.pal);
      }
    C.ramp(st.x, y0, st.z, st.x, y1, st.z - 4.4, 1.8);
    const sx = (u0: number, u1: number) => [Math.min(cx + s * u0, cx + s * u1), Math.max(cx + s * u0, cx + s * u1)];
    const slab = (u0: number, u1: number, v0: number, v1: number) => {
      const [a, c] = sx(u0, u1);
      C.span(a, c, y1 - 0.2, y1, cz + v0, cz + v1);
    };
    slab(-5, 5, -6, -2);
    slab(-5, 3, -2, 6);
    slab(3, 5, 4, 6);
    // walls (door gaps: ground floor at v=3, upstairs at v=−3, both on the inner face)
    const wallU = (u: number, v0: number, v1: number, y: number) => {
      const [a, c] = sx(u - 0.2, u + 0.2);
      C.span(a, c, y, y + 3, cz + v0, cz + v1);
    };
    wallU(5, -6, 6, y0);
    wallU(5, -6, 6, y1);
    wallU(-5, -6, 2.2, y0);
    wallU(-5, 3.8, 6, y0);
    wallU(-5, -6, -3.8, y1);
    wallU(-5, -2.2, 6, y1);
    for (const v of [-6, 6]) C.span(x0, x1, y0, y1 + 3, cz + v - 0.2, cz + v + 0.2);
    // the balcony on the inner side, on posts, with a railing
    for (let j = 0; j < 6; j++) {
      const p = at(-6, -5 + j * 2);
      b.add(W("Floor_WoodDark"), p.x, y1, p.z, 0, this.pal);
      b.add(W("Balcony_Cross_Straight"), p.x, y1, p.z, -s * Math.PI / 2, this.pal);
    }
    for (const v of [-6, 0, 6]) {
      const p = at(-7, v);
      this.post(b, p.x, y0, p.z, 3, 1.4);
    }
    slab(-7, -5, -6, 6);
    {
      const [a, c] = sx(-7.1, -6.8);
      C.span(a, c, y1, y1 + 1.1, cz - 6, cz + 6);
    }
    // roof (ridge along z), lesser tiles
    this.roof(cx, y1 + 3, cz, 17, 15, 3, 1, this.tiles2, Math.PI / 2, 18, [6, 5]);
    // furnishings
    const t = at(-2.5, -3);
    d.add(P("Table_Large"), t.x, y0, t.z, Math.PI / 2, this.pal);
    d.add(P("Bench"), at(-1.5, -3).x, y0, t.z, Math.PI / 2, this.pal);
    d.add(P("Barrel"), at(3.5, -5).x, y0, cz - 5, 0, this.pal);
    d.add(P("Crate_Wooden"), at(3.6, -3.6).x, y0, cz - 3.6, 0.3, this.pal);
    d.add(P("Bed_Twin1"), at(-3.2, 4.2).x, y1, cz + 4.2, s > 0 ? -Math.PI / 2 : Math.PI / 2, this.pal);
    d.add(P("Bookcase_2"), at(4.6, -1).x, y1, cz - 1, s > 0 ? -Math.PI / 2 : Math.PI / 2, this.pal);
    d.add(P("CandleStick_Stand"), at(-3.8, -5).x, y1, cz - 5, 0, this.pal);
  }

  /** A seven-tier pagoda (Thiên Mụ's Phước Duyên tower), tiers stepping in, an eave on each. */
  private pagoda(b: KitBatch) {
    const { x, z } = this.L.pagoda;
    const widths = [8, 8, 6, 6, 6, 4, 4];
    let y = TER;
    widths.forEach((w, i) => {
      const h = w / 2;
      this.ring(b, x - h, x + h, z - h, z + h, y, 1, this.pal, (side, k, n) => {
        if (i === 0) return side === 0 && k === Math.floor(n / 2) ? W("Wall_UnevenBrick_Door_Round") : BRICK;
        return k === Math.floor(n / 2) ? W("Wall_Plaster_Window_Thin_Round") : W("Wall_Plaster_Straight");
      });
      y += 3;
      if (i < widths.length - 1) {
        // each eave rests on its tier's walls, and the next tier stands on the eave
        const rw = w + 3.4, rh = 0.9 + w * 0.05;
        const ry = this.roof(x, y, z, rw, rw, rh, 0.6, this.tiles, 0, 12, [h, h]).position.y;
        y = ry + roofSeat(rw, rw, rh, 0.6, widths[i + 1] / 2, widths[i + 1] / 2) - 0.05;
      } else y += 0.6;
    });
    b.add(W("Roof_Tower_RoundTiles"), x, y - 0.5, z, 0, this.pal);
    b.add(W("Door_1_Round"), x - 0.55, TER, z + 4.05, 0, this.pal);
    this.col.span(x - 4, x + 4, TER, y + 6, z - 4, z + 4);
  }

  /** The bell (village) / war-gong (boss) pavilion. */
  private bellPavilion(b: KitBatch, d: KitBatch) {
    const { x, z } = this.L.bell;
    for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) b.add(W("Stairs_Exterior_Platform"), x + i * 2, TER, z + j * 2, 0, this.pal);
    for (const [px, pz] of [[-2.6, -2.6], [2.6, -2.6], [-2.6, 2.6], [2.6, 2.6]]) this.post(b, x + px, TER + 1, z + pz, 4.4, 2);
    this.roof(x, TER + 5.4, z, 9.5, 9.5, 2.6, 0.9, this.tiles2, 0, 18, [2.6, 2.6]);
    d.add("castle/bell.glb", x, TER + 2.6, z, 0, "town", 2.6);
    this.col.span(x - 3, x + 3, TER, TER + 1, z - 3, z + 3);
  }

  /** Kỳ Đài: a stepped brick flag tower in three tiers, stairs along the ledges, a great flag on top. */
  private flagTower(b: KitBatch, d: KitBatch) {
    const { x, z } = this.L.flag;
    const C = this.col;
    const tiers = [10, 7, 4];
    tiers.forEach((h, i) => {
      this.ring(b, x - h, x + h, z - h, z + h, i * 3, 1, this.pal);
      this.floor(b, x - h, x + h, z - h, z + h, (i + 1) * 3 + 0.12);
      C.span(x - h, x + h, -0.5, (i + 1) * 3 + 0.12, z - h, z + h);
    });
    this.flight(b, x, z + 16, 0, -1, 3, 0, 2);
    this.flight(b, x + 7, z + 8, -1, 0, 3, 3.12);
    this.flight(b, x - 6, z + 5, 1, 0, 3, 6.12);
    // parapets round the top
    for (const [x0, z0, x1, z1, ox, oz] of [[x - 4, z + 4, x + 4, z + 4, 0, 1], [x + 4, z - 4, x - 4, z - 4, 0, -1], [x + 4, z + 4, x + 4, z - 4, 1, 0], [x - 4, z - 4, x - 4, z + 4, -1, 0]] as const)
      this.parapet(b, x0, z0, x1, z1, RAMPART, ox, oz, 1, false, (px) => oz > 0 && px < x + 0.1 && px > x - 4.1);
    // the flagpole and the flag
    b.add(W("Corner_Exterior_Wood"), x, RAMPART, z - 1, 0, this.pal, 3.2, 7.5, 3.2);
    b.add(P("Banner_1_Cloth"), x + 0.2, RAMPART + 21.5, z - 1, 0, this.pal, 5.5);
    C.span(x - 0.4, x + 0.4, RAMPART, RAMPART + 22, z - 1.4, z - 0.6);
    void d;
  }

  // ---------------------------------------------------------------- buildings

  /**
   * A house of kit walls under an upswept tiled roof: `wT` × `dT` tiles (2 m), front (+z local) with a door, one or
   * two storeys, posts at the corners. Placed at castle-local (x, y, z) turned yaw. `ruin`: broken walls, no roof.
   */
  private house(b: KitBatch, x: number, y: number, z: number, yaw: number, wT: number, dT: number, floors: number, roofMat: THREE.Material, pal: PaletteId, collide: boolean, ruin = false, rnd = this.rnd, walkIn = false) {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(up, yaw), new THREE.Vector3(1, 1, 1));
    const hw = wT, hd = dT; // half extents in m (tiles are 2 m)
    const add = (path: string, lx: number, ly: number, lz: number, lyaw: number, sx = 1, sy = 1, sz = 1) => {
      const l = new THREE.Matrix4().compose(new THREE.Vector3(lx, ly, lz), new THREE.Quaternion().setFromAxisAngle(up, lyaw), new THREE.Vector3(sx, sy, sz));
      b.addMatrix(path, m.clone().multiply(l), pal);
    };
    const plaster = rnd() < 0.7;
    const kind = plaster ? "Plaster" : "UnevenBrick";
    const door = Math.floor(wT / 2);
    for (let f = 0; f < floors; f++) {
      const fy = f * 3;
      const sides: { out: number; n: number; at: (k: number) => [number, number] }[] = [
        { out: 0, n: wT, at: (k) => [-hw + 1 + k * 2, hd] },
        { out: Math.PI, n: wT, at: (k) => [hw - 1 - k * 2, -hd] },
        { out: Math.PI / 2, n: dT, at: (k) => [hw, hd - 1 - k * 2] },
        { out: -Math.PI / 2, n: dT, at: (k) => [-hw, -hd + 1 + k * 2] },
      ];
      for (const s of sides)
        for (let k = 0; k < s.n; k++) {
          const [lx, lz] = s.at(k);
          if (ruin && (f > 0 || rnd() < 0.3)) {
            if (rnd() < 0.5) add(`medieval/Wall_${kind}_Straight`, lx, fy, lz, s.out, 1, 0.35 + rnd() * 0.4, 1);
            continue;
          }
          let piece = `Wall_${kind}_Straight`;
          const isDoor = f === 0 && s.out === 0 && k === door;
          if (isDoor) piece = `Wall_${kind}_Door_Round`;
          else if (rnd() < 0.5) piece = `Wall_${kind}_Window_Wide_Flat`;
          add(W(piece), lx, fy, lz, s.out);
          if (piece.includes("Window") && !ruin) {
            add(W("Window_Wide_Flat1"), lx, fy, lz, s.out);
            if (rnd() < 0.7) add(W(rnd() < 0.6 ? "WindowShutters_Wide_Flat_Open" : "WindowShutters_Wide_Flat_Closed"), lx, fy, lz, s.out);
          }
          if (isDoor && !ruin) {
            const swing = rnd() < 0.5 ? -1.2 : 0;
            // (a walk-in house's door opens and shuts: world/Doors.ts draws it)
            if (!walkIn) add(W("Door_1_Round"), lx - 0.55, fy, lz - 0.1, s.out + swing);
          }
        }
      for (const [cx, cz] of [[hw, -hd], [-hw, -hd], [-hw, hd], [hw, hd]]) if (!ruin || rnd() < 0.5) add(W("Corner_Exterior_Wood"), cx, fy, cz, 0, 1.4, 1, 1.4);
    }
    const top = floors * 3;
    if (!ruin) {
      // deep eaves all round (the same overhang every side, so the roof rests on the wall tops with no gap), and a
      // front veranda on posts reaching up to them
      const RW = hw * 2 + 5.2, RD = hd * 2 + 5.2, RH = 1.6 + hd * 0.32;
      const ry = top - roofSeat(RW, RD, RH, 0.8, hw, hd);
      for (const px of [-hw + 0.4, hw - 0.4, 0]) if (px !== 0 || wT > 3) add(W("Corner_Exterior_Wood"), px, 0, hd + 1.6, 0, 1.6, (ry + roofRise(RW, RD, RH, 0.8, px, hd + 1.6) - 0.02) / 3, 1.6);
      const r = tiledRoof(RW, RD, RH, 0.8, roofMat, 14);
      r.applyMatrix4(m.clone().multiply(new THREE.Matrix4().makeTranslation(0, ry, 0)));
      (this.inVillage ? this.villageRoofs : this.roofs).add(r);
      if (this.rnd() < 0.35) add(W("Prop_Chimney2"), hw - 1.2, top + 0.4, -hd * 0.4, 0);
      if (!this.inVillage || rnd() < 0.2) add(P("Lantern_Wall"), -hw + 0.6 + door * 2 - 0.9, 1.35, hd + 0.09, 0); // (a heavy model: not on every house)
    } else {
      // rubble and scorched timbers
      for (let i = 0; i < 4; i++) add(P(i % 2 ? "Vase_Rubble_Medium" : "Crate_Wooden"), (rnd() - 0.5) * hw * 1.6, 0, (rnd() - 0.5) * hd * 1.6, rnd() * 6, 1.2, i % 2 ? 1.4 : 0.6, 1.2);
      add(W("Roof_Log"), (rnd() - 0.5) * hw, -3.6, (rnd() - 0.5) * hd, rnd() * 6, 0.8, 0.8, 0.8);
    }
    if (walkIn && !ruin) {
      // boards inside, hollow walls with a doorway, a plinth and steps where the plot slopes away, and a Home for
      // the furniture and the door
      for (let i = 0; i < wT; i++) for (let j = 0; j < dT; j++) add(W("Floor_WoodLight"), -hw + 1 + i * 2, 0.04, -hd + 1 + j * 2, 0);
      const c = Math.cos(yaw), sn = Math.sin(yaw);
      const toCastle = (lx: number, lz: number) => [x + lx * c + lz * sn, z - lx * sn + lz * c] as const;
      const foot = raisedFooting({ w: wT, d: dT }, 0.04, (lx, lz) => {
        const [px, pz] = toCastle(lx, lz);
        return y - this.ground(px, pz);
      });
      for (const p of foot.pieces) add(p.path, p.pos.x, p.pos.y, p.pos.z, p.yaw, p.scale.x, p.scale.y, p.scale.z);
      const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);
      for (const [bx, by, bz, ex, ey, ez] of houseShell({ w: wT, d: dT, floors, floorY: 0.04 })) {
        const [px, pz] = toCastle(bx, bz);
        this.col.box(px, y + by - ey, pz, ex, ey, ez, yaw);
      }
      for (const bx of foot.boxes) {
        const [px, pz] = toCastle(bx.c.x, bx.c.z);
        this.col.list.push({ c: new THREE.Vector3(px, y + bx.c.y, pz), h: bx.h.clone(), q: q.clone().multiply(bx.q) });
      }
      const w = this.world(x, y, z);
      this.homes.push({ key: `${this.spec.id}_h${this.homes.length}`, x: w.x, z: w.z, base: w.y, yaw: this.spec.yaw + yaw, w: wT, d: dT, floors, seed: Math.floor(Math.abs(w.x * 31 + w.z * 17)), floorY: 0.04 });
    } else if (collide) this.col.box(x, y, z, hw, ruin ? 0.8 : top / 2 + 0.5, hd, yaw);
  }

  // ---------------------------------------------------------------- outside the walls

  /** Can a house of half-size (hw, hd) stand at local (x, z)? Returns its ground height, or null. */
  private site(x: number, z: number, yaw: number, hw: number, hd: number): number | null {
    const { hw: W2, hd: D2 } = this.L;
    if (Math.hypot(x, z) > this.spec.flat - 10) return null;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    let lo = Infinity, hi = -Infinity;
    for (const [u, v] of [[0, 0], [hw, hd], [-hw, hd], [hw, -hd], [-hw, -hd]]) {
      const px = x + u * c + v * s, pz = z - u * s + v * c;
      // keep off the moat and its banks, and the arena's grounds
      if (Math.abs(px) < W2 + 30 && Math.abs(pz) < D2 + 30) return null;
      const aw = this.world(px, 0, pz);
      if (onArenaGrounds(aw.x, aw.z, 2)) return null;
      const h = this.ground(px, pz);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
      const w = this.world(px, 0, pz);
      if (this.heightAt(w.x, w.z) < 0.8) return null;
    }
    if (hi - lo > 1.4) return null;
    this.siteHi = hi;
    return lo;
  }

  /** The village round a village castle: market street, two avenues, houses round the moat, a communal house. */
  private townOutside(b: KitBatch) {
    const { hw, hd, avenue } = this.L;
    const r = mulberry32(4711);
    const placed: { x: number; z: number; rr: number }[] = [];
    const free = (x: number, z: number, rr: number) => placed.every((p) => Math.hypot(p.x - x, p.z - z) > p.rr + rr);
    const put = (x: number, z: number, yaw: number) => {
      const wT = 2 + Math.floor(r() * 3), dT = 2 + Math.floor(r() * 2);
      if (!free(x, z, Math.max(wT, dT) * 1.4)) return;
      const lo = this.site(x, z, yaw, wT, dT + 1);
      if (lo === null) return;
      // stood level with the highest ground under it (a plinth and steps make up the fall): every house walk-in
      const y = Math.max(lo, this.siteHi - 0.02);
      placed.push({ x, z, rr: Math.max(wT, dT) * 1.4 });
      this.house(b, x, y, z, yaw, wT, dT, r() < 0.22 ? 2 : 1, this.tilesTown, "town", true, false, r, true);
      // a yard: a tree or bamboo behind, a fence, a cart or barrels in front
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const back = (u: number, v: number) => ({ x: x + u * c + v * s, z: z - u * s + v * c });
      const t = back((r() - 0.5) * wT * 2, -dT * 2 - 3);
      const ty = this.ground(t.x, t.z);
      const k = r();
      b.add(k < 0.25 ? (r() < 0.5 ? "nature/CommonTree_3" : "nature/CommonTree_5") : k < 0.65 ? "tropical/palm_a.glb" : "tropical/bamboo_mid.glb", t.x, ty, t.z, r() * 6, "town", k < 0.25 ? 0.6 : k < 0.65 ? 1 : 1.4);
      const f = back(wT * 2 + 1.2, 0);
      for (let i = -1; i <= 1; i++) {
        const q = back(wT * 2 + 1.2, i * 2);
        b.add(W("Prop_WoodenFence_Single"), q.x, this.ground(q.x, q.z), q.z, yaw + Math.PI / 2, "town");
      }
      void f;
      if (r() < 0.4) {
        const q = back(-wT * 2 + 0.5, dT * 2 + 3);
        const cart = r() < 0.25;
        b.add(cart ? "castle/cart.glb" : P("Barrel"), q.x, this.ground(q.x, q.z), q.z, yaw + r(), "town", cart ? 2 : 1);
      }
    };
    // the market just outside the gate
    for (let i = 0; i < 4; i++)
      for (const s of [-1, 1]) {
        const z = hd + 32 + i * 6;
        b.add(i % 2 ? "castle/market_stand_a.glb" : "castle/market_stand_b.glb", s * 8.5, this.ground(s * 8.5, z), z, s > 0 ? -Math.PI / 2 : Math.PI / 2, "town", 2.6);
        b.add(P(i % 2 ? "FarmCrate_Apple" : "FarmCrate_Carrot"), s * 7, this.ground(s * 7, z + 2), z + 2, 0, "town");
        this.col.box(s * 8.5, this.ground(s * 8.5, z), z, 1.3, 1.5, 1.5);
      }
    // the avenue out of the main gate (and the back one)
    for (let z = hd + 60; z < hd + 30 + avenue; z += 13) for (const s of [-1, 1]) put(s * 14, z + (s > 0 ? 6 : 0), s > 0 ? -Math.PI / 2 : Math.PI / 2);
    for (let z = hd + 34; z < hd + 30 + avenue * 0.7; z += 13) for (const s of [-1, 1]) put(s * 14, -z - (s > 0 ? 6 : 0), s > 0 ? -Math.PI / 2 : Math.PI / 2);
    // lamps along the avenue
    for (let z = hd + 34; z < hd + 30 + avenue; z += 24)
      for (const s of [-1, 1]) {
        const y = this.ground(s * 6, z);
        b.add(W("Corner_Exterior_Wood"), s * 6, y, z, 0, "town");
        b.add(P("Lantern_Wall"), s * 6, y + 1.55, z, s > 0 ? -Math.PI / 2 : Math.PI / 2, "town");
      }
    // houses round the moat, facing it, and a second ring further out
    for (const [off, gap] of [[42, 15], [66, 17]] as const) {
      for (let x = -hw - off; x <= hw + off; x += gap)
        for (const s of [-1, 1]) if (Math.abs(x) > 20) put(x, s * (hd + off), s > 0 ? Math.PI : 0);
      for (let z = -hd - off + gap; z <= hd + off - gap; z += gap) for (const s of [-1, 1]) put(s * (hw + off), z, s > 0 ? -Math.PI / 2 : Math.PI / 2);
    }
    // the communal house (đình) at the head of the avenue, facing the citadel
    const dz = hd + 30 + avenue + 14;
    const dy = this.ground(0, dz);
    if (Math.hypot(0, dz) < this.spec.flat - 8) {
      this.house(b, 0, dy, dz, Math.PI, 6, 4, 1, this.tiles2, this.pal, true, false, r);
      for (const s of [-1, 1]) b.add(W("Corner_Exterior_Wood"), s * 4, dy, dz - 11, 0, this.pal, 2.4, 1.6, 2.4);
    }
    console.info(`[castle] ${this.spec.name}: village of ${placed.length} houses`);
  }

  /** Outside a boss castle: the burnt ruins of its village, dead trees, and a war camp before the gate. */
  private ruins(b: KitBatch) {
    const { hw, hd } = this.L;
    const r = mulberry32(1313);
    let n = 0;
    for (const [off, gap] of [[42, 19], [64, 23]] as const) {
      for (let x = -hw - off; x <= hw + off; x += gap)
        for (const s of [-1, 1]) {
          if (Math.abs(x) < 24) continue;
          const z = s * (hd + off), yaw = s > 0 ? Math.PI : 0;
          const y = this.site(x, z, yaw, 3, 3);
          if (y === null) continue;
          this.house(b, x, y, z, yaw, 2 + Math.floor(r() * 2), 2, 1, this.tilesTown, "ruin", true, true, r);
          n++;
        }
      for (let z = -hd - off + gap; z <= hd + off - gap; z += gap)
        for (const s of [-1, 1]) {
          const x = s * (hw + off), yaw = s > 0 ? -Math.PI / 2 : Math.PI / 2;
          const y = this.site(x, z, yaw, 3, 3);
          if (y === null) continue;
          this.house(b, x, y, z, yaw, 2 + Math.floor(r() * 2), 2, 1, this.tilesTown, "ruin", true, true, r);
          n++;
        }
    }
    for (let i = 0; i < 40; i++) {
      const a = r() * Math.PI * 2, d = 140 + r() * 50;
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      if (Math.abs(x) < 10 && z > 0) continue;
      const w = this.world(x, 0, z);
      if (this.heightAt(w.x, w.z) < 0.8) continue;
      b.add(`nature/DeadTree_${1 + (i % 5)}`, x, this.ground(x, z), z, r() * 6, "town", 0.5 + r() * 0.3);
    }
    // the war camp: palisades either side of the causeway, watch towers, tents and fires
    const cz = hd + 34;
    for (const s of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const x = s * (12 + k * 11.5);
        b.add("castle/wooden_wall.glb", x, this.ground(x, cz), cz, 0, "town", 6);
        this.col.box(x, this.ground(x, cz), cz, 5.8, 2, 0.9);
      }
      const tx = s * 48;
      b.add("castle/watch_tower.glb", tx, this.ground(tx, cz), cz, 0, "town", 8);
      this.col.box(tx, this.ground(tx, cz), cz, 2, 6, 2);
      const ex = s * 30, ez = cz + 22;
      b.add("castle/wooden_encampment.glb", ex, this.ground(ex, ez), ez, s, "town", 7);
      b.add("castle/bonfire.glb", s * 14, this.ground(s * 14, cz + 12), cz + 12, 0, "town", 4);
      for (const k of [0, 1]) {
        const px = s * (7 + k * 2.5), pz = cz + 8 + k * 4;
        b.add("pirate/post.glb", px, this.ground(px, pz) + 2, pz, 0, "town");
        b.add("pirate/skull.glb", px, this.ground(px, pz) + 3.1, pz, 0, "town", 1.3);
      }
    }
    console.info(`[castle] ${this.spec.name}: ${n} ruined houses`);
  }

  dispose() {
    this.group.removeFromParent();
    if (this.body) this.physics.world.removeRigidBody(this.body);
  }
}
