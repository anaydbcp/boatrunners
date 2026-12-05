// A fighting arena (võ đài, plan in arenaLayout.ts), built from Quaternius kit pieces like the castles: a ring of
// packed earth behind a low brick barrier with torches; three tiers of benches for the crowd; a crenellated outer
// wall hung with gold and crimson banners, buttressed, torch-lit; two gates through the stands under upswept tiled
// roofs; a royal box with its own roof, chairs and banners; lantern strings criss-crossing the sky over the ring
// from tall poles. Outside: the forecourt (the arena master's table, food stalls, braziers, flag poles, the bell),
// a training yard (dummies, weapon racks, shields, an anvil), the champions' camp behind the far gate, palms and
// bamboo all round.
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import { Colliders, KitBatch, kitMaterials, tint, tiledRoof, type PaletteId } from "./castleKit";
import { mergeStatic } from "./mergeStatic";
import { mulberry32 } from "./noise";
import { BARRIER, BARRIER_H, GATE_HW, OUTER, OUTER_H, TIER0, TIER_D, TIER_H, TIERS, type ArenaPlace } from "./arenaLayout";

const up = new THREE.Vector3(0, 1, 0);
const W = (p: string) => `medieval/${p}`;
const P = (p: string) => `props/${p}`;
const BRICK = W("Wall_UnevenBrick_Straight");
const WALL_H = 3.123;
const PAL: PaletteId = "imperial";

/** A seat in the stands (world): where a spectator sits, facing the ring. */
export interface Seat {
  pos: THREE.Vector3;
  yaw: number;
  tier: number;
}

/** (r, a) in the arena frame: a = 0 looks out of the main gate (+z), a = π/2 is +x. */
const pol = (r: number, a: number) => ({ x: r * Math.sin(a), z: r * Math.cos(a) });
/** Is angle `a` in a gate's opening at radius r (the main gate at 0, the champions' at π)? */
const inGate = (r: number, a: number, pad = 0) => Math.abs(r * Math.sin(a)) < GATE_HW + pad;

export class Arena {
  readonly group = new THREE.Group();
  /** small props: hidden from further off */
  private detail = new THREE.Group();
  private roofs = new THREE.Group();
  private col = new Colliders();
  private body: ReturnType<Physics["world"]["createRigidBody"]> | null = null;
  private rnd: () => number;
  readonly seats: Seat[] = [];
  /** lantern strings over the ring (world): pairs of pole tops and how many lanterns on each */
  readonly strings: { a: THREE.Vector3; b: THREE.Vector3; n: number }[] = [];
  /** world spots the game needs: the arena master, the bell, the champions' entrance */
  readonly spots: { master: THREE.Vector3; masterYaw: number; bell: THREE.Vector3; champGate: THREE.Vector3; playerGate: THREE.Vector3 };
  built = false;

  constructor(
    readonly place: ArenaPlace,
    private physics: Physics,
  ) {
    this.group.name = `arena:${place.spec.name}`;
    this.group.position.set(place.x, place.y, place.z);
    this.group.rotation.y = place.yaw;
    this.group.add(this.detail, this.roofs);
    this.rnd = mulberry32([...place.spec.id].reduce((h, c) => h * 31 + c.charCodeAt(0), 101));
    this.spots = {
      master: this.world(5.2, 0, OUTER + 3.9),
      masterYaw: place.yaw + Math.PI,
      bell: this.world(-6.5, 0, OUTER + 5),
      champGate: this.world(0, 0, -(BARRIER - 0.8)),
      playerGate: this.world(0, 0, BARRIER - 0.8),
    };
  }

  /** arena-local → world */
  world(x: number, y: number, z: number) {
    return new THREE.Vector3(x, y, z).applyAxisAngle(up, this.place.yaw).add(this.group.position);
  }

  async build(assets: Assets) {
    const { tiles, wood } = await kitMaterials(assets);
    const gold = tint(tiles, "imperial"), jade = tint(tiles, "jade"), lacquer = tint(wood, "imperial");
    const core = new KitBatch(), props = new KitBatch();
    this.barrier(core, props);
    this.stands(core, props);
    this.outerWall(core, props);
    for (const s of [1, -1]) this.gate(core, props, s, s > 0 ? gold : jade, lacquer);
    this.royalBox(core, props, gold, lacquer);
    this.ringFloor(props);
    this.lanternPoles(core);
    this.forecourt(core, props);
    this.trainingYard(core, props);
    this.champCamp(core, props);
    this.greenery(props);
    const [a, b] = await Promise.all([core.build(assets, "arena-kit"), props.build(assets, "arena-props")]);
    this.group.add(a);
    this.detail.add(b);
    mergeStatic(this.roofs);
    this.group.updateMatrixWorld(true);
    this.body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    const q0 = new THREE.Quaternion().setFromAxisAngle(up, this.place.yaw);
    for (const bx of this.col.list) {
      const c2 = bx.c.clone().applyQuaternion(q0).add(this.group.position);
      const q = q0.clone().multiply(bx.q);
      this.physics.world.createCollider(R.ColliderDesc.cuboid(bx.h.x, bx.h.y, bx.h.z).setTranslation(c2.x, c2.y, c2.z).setRotation(q), this.body);
    }
    this.built = true;
    console.info(`[arena] ${this.place.spec.name}: ${core.count + props.count} kit pieces, ${this.col.list.length} colliders, ${this.seats.length} seats`);
  }

  /** Hide the small stuff with distance (camera distance in m). */
  cull(d: number) {
    this.detail.visible = d < 260;
  }

  // ---------------------------------------------------------------- pieces round a circle

  /**
   * Wall pieces round a circle of radius r (their faces on it), from y up `h` metres, the outside facing out
   * (`out`) or in towards the ring. Skips the gates. Calls `each` with every piece's angle and arc length.
   */
  private circle(b: KitBatch, r: number, y: number, h: number, out: boolean, piece = BRICK, pad = 0, each?: (a: number, arc: number, k: number) => void) {
    const n = Math.max(8, Math.round((2 * Math.PI * r) / 2));
    const arc = (2 * Math.PI * r) / n;
    for (let k = 0; k < n; k++) {
      const a = ((k + 0.5) / n) * Math.PI * 2;
      if (inGate(r, a, pad) && Math.cos(a) * Math.cos(a) > 0.5) continue;
      const p = pol(r, a);
      b.add(piece, p.x, y, p.z, out ? a : a + Math.PI, PAL, (arc / 2) * 1.02, h / WALL_H, 1);
      each?.(a, arc, k);
    }
  }

  // ---------------------------------------------------------------- the ring and the stands

  /** The low barrier round the ring, its posts and torches (and its collider). */
  private barrier(b: KitBatch, d: KitBatch) {
    const r = BARRIER + 0.2;
    this.circle(b, r, 0, BARRIER_H, false, BRICK, 0.2, (a, arc, k) => {
      const c = pol(r, a);
      this.col.box(c.x, 0, c.z, arc / 2 + 0.05, BARRIER_H / 2, 0.3, a);
      if (k % 5 === 0) {
        const t = pol(BARRIER - 0.02, a);
        d.add(P("Torch_Metal"), t.x, BARRIER_H - 0.25, t.z, a + Math.PI, PAL);
      }
    });
    // stout posts and torches either side of both gates
    for (const s of [1, -1])
      for (const side of [-1, 1]) {
        const x = side * (GATE_HW + 0.15), z = s * Math.sqrt(r * r - x * x);
        b.add(W("Corner_Exterior_Brick"), x, 0, z, s > 0 ? 0 : Math.PI, PAL, 1.6, 0.62, 1.6);
        d.add(P("Torch_Metal"), x, 1.55, z - s * 0.4, s > 0 ? Math.PI : 0, PAL);
      }
  }

  /** Three tiers of benches: a brick riser and a paved floor each, benches along the front; the seats. */
  private stands(b: KitBatch, d: KitBatch) {
    for (let t = 0; t < TIERS; t++) {
      const ri = TIER0 + t * TIER_D, ro = ri + TIER_D, rm = (ri + ro) / 2, h = (t + 1) * TIER_H;
      // the riser (its face towards the ring)
      this.circle(b, ri, 0, h, false, BRICK, 0.3);
      // the floor: paving round the tier (sized to the outer arc so there are no gaps)
      const n = Math.max(8, Math.round((2 * Math.PI * rm) / 2));
      for (let k = 0; k < n; k++) {
        const a = ((k + 0.5) / n) * Math.PI * 2;
        if (inGate(rm, a, 0.3) && Math.cos(a) * Math.cos(a) > 0.5) continue;
        const p = pol(rm, a);
        const arcO = (2 * Math.PI * ro) / n;
        b.add(W("Floor_Brick"), p.x, h + (k % 2) * 0.004, p.z, a, PAL, arcO / 2, 1, TIER_D / 2);
        this.col.box(p.x, 0, p.z, arcO / 2, h / 2, TIER_D / 2, a);
        // a bench on every other piece of the tier (none in the royal box)
        const royal = t === TIERS - 1 && Math.abs(Math.sin(a) + 1) < 0.06;
        if (k % 2 === 0 && !royal) {
          const bp = pol(ri + 0.95, a);
          d.add(P("Bench"), bp.x, h, bp.z, a + Math.PI, PAL, 0.92);
          // two seats per bench (the crowd picks from these)
          for (const off of [-0.55, 0.55]) {
            const tx = Math.cos(a) * off, tz = -Math.sin(a) * off;
            const sp = pol(ri + 0.95, a);
            this.seats.push({ pos: this.world(sp.x + tx, h, sp.z + tz), yaw: this.place.yaw + a, tier: t });
          }
        }
      }
    }
  }

  /** The outer wall: full height, crenellated, buttressed, hung with banners, torches on the buttresses. */
  private outerWall(b: KitBatch, d: KitBatch) {
    const r = OUTER;
    this.circle(b, r, 0, OUTER_H, true, BRICK, 0.4, (a, arc, k) => {
      const c = pol(r + 0.15, a);
      this.col.box(c.x, 0, c.z, arc / 2 + 0.05, (OUTER_H + 0.6) / 2, 0.35, a);
      // merlons
      if (k % 2 === 0) b.add(BRICK, pol(r, a).x, OUTER_H, pol(r, a).z, a, PAL, 0.5, 0.28, 1.05);
      // buttresses with torches, banners between them (gold and crimson by turns), banners hung inside too
      if (k % 4 === 0) {
        const bp = pol(r + 0.45, a);
        b.add(W("Corner_Exterior_Brick"), bp.x, 0, bp.z, a, PAL, 1.5, (OUTER_H + 0.9) / 3, 1.5);
        const tp = pol(r + 0.75, a);
        d.add(P("Torch_Metal"), tp.x, OUTER_H - 1.1, tp.z, a, PAL);
      } else if (k % 4 === 2) {
        const bn = pol(r + 0.16, a);
        d.add(P("Banner_1_Cloth"), bn.x, OUTER_H - 0.15, bn.z, a, k % 8 === 2 ? "imperial" : "warlord", 1.2);
      }
      if (k % 6 === 3) {
        const bi = pol(r - 0.12, a);
        d.add(P("Banner_2_Cloth"), bi.x, OUTER_H - 0.1, bi.z, a + Math.PI, k % 12 === 3 ? "warlord" : "imperial");
      }
    });
    // the parapet walk behind the top tier: a little lip so the crowd doesn't step off
    this.col.box(0, 0, 0, 0.01, 0.01, 0.01);
  }

  /** A gate through the stands (s = 1: the main gate, −1: the champions'), under an upswept tiled roof. */
  private gate(b: KitBatch, d: KitBatch, s: number, roofMat: THREE.Material, beam: THREE.Material) {
    const z0 = s * BARRIER, z1 = s * (OUTER + 0.5);
    // the passage walls, full height, faces into the passage
    for (const side of [-1, 1]) {
      const x = side * (GATE_HW + 0.2);
      const n = Math.round(Math.abs(z1 - z0) / 2);
      for (let k = 0; k < n; k++) {
        const z = z0 + ((z1 - z0) * (k + 0.5)) / n;
        b.add(BRICK, x, 0, z, side > 0 ? -Math.PI / 2 : Math.PI / 2, PAL, Math.abs(z1 - z0) / n / 2 * 1.02, OUTER_H / WALL_H, 1);
      }
      this.col.box(x + side * 0.15, 0, (z0 + z1) / 2, 0.3, OUTER_H / 2, Math.abs(z1 - z0) / 2);
      // great pillars at the mouth, and a torch on each
      const pz = s * (OUTER + 0.8);
      b.add(W("Corner_Exterior_Brick"), side * (GATE_HW + 0.5), 0, pz, s > 0 ? 0 : Math.PI, PAL, 2.2, 2.0, 2.2);
      this.col.box(side * (GATE_HW + 0.5), 0, pz, 0.6, 3, 0.6);
      d.add(P("Torch_Metal"), side * (GATE_HW + 0.5), 3.1, pz + s * 0.5, s > 0 ? 0 : Math.PI, PAL);
      // banners down the pillars' faces
      d.add(P("Banner_1_Cloth"), side * (GATE_HW + 0.5), 5.6, pz + s * 0.55, s > 0 ? 0 : Math.PI, side > 0 ? "warlord" : "imperial", 1.15);
    }
    // the lintel over the passage and the roof on top
    b.add(BRICK, 0, 3.7, s * (OUTER + 0.6), s > 0 ? 0 : Math.PI, PAL, GATE_HW + 0.7, 0.5, 1.3);
    b.add(BRICK, 0, 3.7, s * (OUTER - 0.9), s > 0 ? Math.PI : 0, PAL, GATE_HW + 0.4, 0.5, 1.3);
    const roof = tiledRoof(GATE_HW * 2 + 4.4, 5.4, 1.7, 0.55, roofMat);
    roof.position.set(0, OUTER_H + 0.75, s * (OUTER + 0.1));
    this.roofs.add(roof);
    // carved beams under the eaves
    for (const side of [-1, 1]) {
      const bm = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.28, 5.2), beam);
      bm.position.set(side * (GATE_HW + 1.6), OUTER_H + 0.65, s * (OUTER + 0.1));
      this.roofs.add(bm);
    }
    // a banner hung either side under the lintel, facing out
    for (const side of [-1, 1]) d.add(P("Banner_2_Cloth"), side * 1.2, 3.65, s * (OUTER + 1.3), s > 0 ? 0 : Math.PI, s > 0 ? "imperial" : "warlord", 0.9);
  }

  /** The royal box on the top tier at −x: lacquered posts, a gold roof, chairs, a table, banners, a gong-bell. */
  private royalBox(b: KitBatch, d: KitBatch, roofMat: THREE.Material, beam: THREE.Material) {
    const a = -Math.PI / 2, t = TIERS - 1;
    const h = (t + 1) * TIER_H, rIn = TIER0 + t * TIER_D + 0.15, rOut = OUTER - 0.25;
    const tan = (r: number, u: number) => ({ x: r * Math.sin(a) + u * Math.cos(a), z: r * Math.cos(a) - u * Math.sin(a) });
    for (const u of [-3.4, 3.4])
      for (const r of [rIn, rOut]) {
        const p = tan(r, u);
        b.add(W("Corner_Exterior_Wood"), p.x, h, p.z, 0, "imperial", 1.6, 1.15, 1.6);
      }
    const roof = tiledRoof(9.2, 4.6, 1.5, 0.5, roofMat);
    const c = tan((rIn + rOut) / 2, 0);
    roof.position.set(c.x, h + 3.45, c.z);
    roof.rotation.y = a;
    this.roofs.add(roof);
    const front = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.3, 0.22), beam);
    const fp = tan(rIn, 0);
    front.position.set(fp.x, h + 3.3, fp.z);
    front.rotation.y = a;
    this.roofs.add(front);
    // the lord's chairs, a table behind with wine, banners off the front beam
    for (const u of [-1.4, 0, 1.4]) {
      const p = tan(rIn + 0.9, u);
      d.add(P("Chair_1"), p.x, h, p.z, a + Math.PI, PAL, u === 0 ? 1.25 : 1);
    }
    const tp = tan(rOut - 0.7, 0);
    d.add(P("Table_Large"), tp.x, h, tp.z, a, PAL);
    for (const [u, m] of [[-0.6, "Chalice"], [0.4, "Bottle_1"], [0.9, "Coin_Pile"]] as const) {
      const q = tan(rOut - 0.7, u);
      d.add(P(m), q.x, h + 0.82, q.z, a, PAL);
    }
    for (const u of [-2.6, 2.6]) {
      const q = tan(rIn - 0.05, u);
      d.add(P("Banner_1_Cloth"), q.x, h + 3.15, q.z, a + Math.PI, "imperial", 0.75);
    }
    const bell = tan(rOut - 0.5, -2.6);
    d.add("castle/bell.glb", bell.x, h, bell.z, a, "town", 1.6);
  }

  /** The ring's floor: a circle of stones marking the middle, and the starting marks. */
  private ringFloor(d: KitBatch) {
    const n = 10;
    for (let k = 0; k < n; k++) {
      const a = ((k + 0.5) / n) * Math.PI * 2;
      const p = pol(3.2, a);
      d.add(W("Prop_ExteriorBorder_Straight1"), p.x, 0.01, p.z, a + Math.PI, PAL, 1.0, 0.6, 0.5);
    }
  }

  /** Eight tall lacquered poles round the outer wall, lantern strings strung between them over the ring. */
  private lanternPoles(b: KitBatch) {
    const tops: THREE.Vector3[] = [];
    for (let k = 0; k < 8; k++) {
      const a = Math.PI / 8 + (k * Math.PI) / 4;
      const p = pol(OUTER + 0.9, a);
      b.add(W("Corner_Exterior_Wood"), p.x, 0, p.z, a, "imperial", 1.4, 2.55, 1.4);
      tops.push(this.world(p.x, 7.5, p.z));
    }
    for (let k = 0; k < 8; k++) this.strings.push({ a: tops[k], b: tops[(k + 1) % 8], n: 7 });
    for (let k = 0; k < 4; k++) this.strings.push({ a: tops[k], b: tops[k + 4], n: 15 });
  }

  // ---------------------------------------------------------------- outside

  /** Before the main gate: the arena master's table, food stalls, braziers, flag poles and the bell. */
  private forecourt(b: KitBatch, d: KitBatch) {
    const z = OUTER + 5.6;
    // the arena master's table (he stands behind it, facing the road): ledger, scrolls, the purse
    const tz = OUTER + 5;
    d.add(P("Table_Large"), 5.2, 0, tz, 0, PAL);
    this.col.box(5.2, 0, tz, 1.4, 0.45, 0.55);
    for (const [x, m] of [[4.3, "Book_5"], [5.0, "Scroll_2"], [5.8, "Coin_Pile_2"], [6.3, "Scroll_1"]] as const) d.add(P(m), x, 0.82, tz, 0.3, PAL);
    d.add(P("Chair_1"), 5.2, 0, OUTER + 3.1, 0, PAL);
    d.add(P("WeaponStand"), 8.4, 0, OUTER + 3.6, Math.PI / 2, PAL);
    // flag poles flanking the gate, crimson and gold
    for (const side of [-1, 1]) {
      const x = side * 6.2, fz = OUTER + 2.4;
      b.add(W("Corner_Exterior_Wood"), x, 0, fz, 0, "imperial", 1.5, 2.7, 1.5);
      d.add(P("Banner_1_Cloth"), x, 7.9, fz + 0.2, 0, side > 0 ? "warlord" : "imperial", 1.3);
      this.col.box(x, 0, fz, 0.2, 4, 0.2);
    }
    // braziers either side of the road
    for (const side of [-1, 1]) d.add("castle/bonfire.glb", side * 7.5, 0.05, OUTER + 9.5, this.rnd() * 6, "town", 2.6);
    // food and drink stalls along the forecourt, crates and barrels about them
    for (const side of [-1, 1]) {
      const x = side * 12.5, sz = OUTER + 4.5;
      d.add(P("Stall_Empty"), x, 0, sz, Math.PI, side > 0 ? "warlord" : "imperial", 1.4);
      this.col.box(x, 0, sz, 1.3, 1.4, 0.7);
      d.add(P(side > 0 ? "FarmCrate_Apple" : "FarmCrate_Carrot"), x - 0.7, 0.95, sz + 0.1, Math.PI, PAL);
      d.add(P("Mug"), x + 0.5, 0.95, sz + 0.1, 0, PAL);
      d.add(P("Barrel"), x + side * 1.8, 0, sz + 0.3, this.rnd() * 6, PAL);
      d.add(P("Barrel"), x + side * 2.5, 0, sz - 0.4, this.rnd() * 6, PAL);
      d.add(P("Crate_Wooden"), x - side * 1.9, 0, sz - 0.2, this.rnd() * 6, PAL);
      b.add(side > 0 ? "castle/market_stand_a.glb" : "castle/market_stand_b.glb", side * 18.5, 0, OUTER + 2.5, side > 0 ? -0.5 : 0.5, "town", 2.4);
      this.col.box(side * 18.5, 0, OUTER + 2.5, 1.3, 1.5, 1.5);
    }
    // the bell that starts a bout
    d.add("castle/bell.glb", -6.5, 0, OUTER + 5, Math.PI, "town", 2.2);
    this.col.box(-6.5, 0, OUTER + 5, 0.9, 1.5, 0.9);
    // benches for the queue
    for (const x of [-10, -14]) d.add(P("Bench"), x, 0, OUTER + 8.5, 0, PAL, 0.9);
  }

  /** The training yard off +x: dummies, weapon racks, shields on a fence, the armourer's anvil. */
  private trainingYard(b: KitBatch, d: KitBatch) {
    const x0 = OUTER + 2.5;
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 2; j++) {
        const x = x0 + 3 + i * 3.2, z = -4 + j * 6;
        d.add(P("Dummy"), x, 0, z, -Math.PI / 2 + (this.rnd() - 0.5) * 0.4, PAL);
        this.col.box(x, 0, z, 0.3, 0.95, 0.3);
      }
    // a fence round the yard's far sides with shields hung on it
    for (let k = 0; k < 6; k++) {
      const x = x0 + 1.5 + k * 2;
      for (const s of [-1, 1]) {
        b.add(W("Prop_WoodenFence_Single"), x, 0, s * 9, 0, PAL);
        if (k % 2 === 1) d.add(P("Shield_Wooden"), x, 1.0, s * 9 - s * 0.12, s > 0 ? Math.PI : 0, PAL);
      }
      this.col.box(x, 0, 9, 1, 0.6, 0.1);
      this.col.box(x, 0, -9, 1, 0.6, 0.1);
    }
    for (const z of [-6.5, 6.5]) d.add(P("WeaponStand"), x0 + 12.5, 0, z, -Math.PI / 2, PAL);
    d.add(P("Anvil"), x0 + 12.4, 0, 0, Math.PI / 2, PAL);
    d.add(P("Whetstone"), x0 + 12.5, 0, 2, Math.PI / 2, PAL);
    d.add(P("Barrel"), x0 + 13.2, 0, -1.6, 0, PAL);
    d.add(P("Crate_Wooden"), x0 + 13.3, 0, -2.6, 0.4, PAL);
    d.add(P("Chain_Coil"), x0 + 12, 0, 1, 0, PAL);
    this.col.box(x0 + 12.6, 0, 0, 0.7, 0.4, 1.8);
  }

  /** Behind the champions' gate: their tents, a fire, weapon racks, their banner. */
  private champCamp(b: KitBatch, d: KitBatch) {
    const z = -(OUTER + 9);
    for (const side of [-1, 1]) {
      b.add("castle/wooden_encampment.glb", side * 9, 0, z - 1, side * 0.4 + Math.PI, "town", 2.6);
      this.col.box(side * 9, 0, z - 1, 1.8, 1.2, 1.8);
      d.add(P("WeaponStand"), side * 4.2, 0, -(OUTER + 3), Math.PI, PAL);
      d.add(P("Barrel"), side * 5.6, 0, -(OUTER + 4.2), this.rnd() * 6, PAL);
    }
    d.add("castle/bonfire.glb", 0, 0.05, z + 1, 0, "town", 3);
    for (const side of [-1, 1]) d.add(P("Bench"), side * 2.6, 0, z + 1, Math.PI / 2, PAL, 0.8);
    b.add(W("Corner_Exterior_Wood"), 0, 0, z - 5.5, 0, "imperial", 1.5, 2.6, 1.5);
    d.add(P("Banner_1_Cloth"), 0, 7.6, z - 5.3, Math.PI, "warlord", 1.3);
  }

  /** Palms and bamboo round the outside (clear of the forecourt, the yard and the camp). */
  private greenery(d: KitBatch) {
    for (let k = 0; k < 26; k++) {
      const a = (k / 26) * Math.PI * 2 + (this.rnd() - 0.5) * 0.15;
      const r = OUTER + 4 + this.rnd() * 6;
      const p = pol(r, a);
      if (p.z > OUTER - 4 && Math.abs(p.x) < 22) continue; // forecourt
      if (p.x > OUTER - 3 && Math.abs(p.z) < 12) continue; // training yard
      if (p.z < -(OUTER - 2) && Math.abs(p.x) < 16) continue; // champions' camp
      const palm = this.rnd() < 0.6;
      d.add(palm ? "tropical/palm_a.glb" : "tropical/bamboo_mid.glb", p.x, 0, p.z, this.rnd() * 6, "town", palm ? 0.9 + this.rnd() * 0.3 : 1.3);
    }
  }

  dispose() {
    this.group.removeFromParent();
    if (this.body) this.physics.world.removeRigidBody(this.body);
    this.body = null;
  }
}
