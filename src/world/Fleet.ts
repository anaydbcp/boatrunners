// The pirate fleet: crewed pirate ships of every size patrolling fixed routes out of Đảo Hải Tặc, plus the raiding
// ship that anchors off a town during a raid. Positions are a pure function of the shared clock, so every player
// sees the same ship in the same place. Each hull has a kinematic box collider, so boats and swimmers bump into
// them instead of passing through. Every ship carries a visible crew standing on
// its deck; there's no crewless traffic at sea.
import * as THREE from "three";
import { waveHeight } from "./waves";
import { mergeStatic } from "./mergeStatic";
import { RAPIER as R, type Physics } from "../engine/physics";
import type RAPIER from "@dimforge/rapier3d-compat";

type P = [number, number];

function circle(cx: number, cz: number, r: number, n = 24): P[] {
  return Array.from({ length: n + 1 }, (_, i) => [cx + Math.cos((i / n) * Math.PI * 2) * r, cz + Math.sin((i / n) * Math.PI * 2) * r] as P);
}
/** Out and back along a polyline. */
function pingPong(pts: P[]): P[] {
  return [...pts, ...pts.slice(0, -1).reverse()];
}

/**
 * Pirate ship classes (Quaternius ship pack + Pirate Kit), smallest to biggest: model, scale, waterline, crew size,
 * heading fix (bow to +z). `flag` paints the sails black so pirates read as pirates at a glance.
 */
export const PIRATE_SHIPS = [
  { name: "raft", path: "pirate/raft.glb", scale: 0.22, sink: 0.1, crew: 2, yaw: 0, flag: false },
  { name: "cutter", path: "pirate/sail_boat.glb", scale: 7.5, sink: -0.25, crew: 2, yaw: 0, flag: true },
  { name: "sloop", path: "pirate/small_ship.glb", scale: 1.6, sink: -0.15, crew: 3, yaw: Math.PI / 2, flag: false },
  { name: "longship", path: "pirate/viking_boat.glb", scale: 2.6, sink: -0.2, crew: 4, yaw: 0, flag: true },
  { name: "galleon", path: "pirate/sail_ship.glb", scale: 4.2, sink: -0.4, crew: 5, yaw: 0, flag: true },
  { name: "flagship", path: "pirate/ship.glb", scale: 1.5, sink: -1.7, crew: 6, yaw: Math.PI / 2, flag: false },
] as const;
const SHIP = (name: (typeof PIRATE_SHIPS)[number]["name"]) => PIRATE_SHIPS.findIndex((s) => s.name === name);

// every route is checked to stay in water at least 3 m deep (sample the terrain along it when changing one)
const PIRATE_ROUTES: { pts: P[]; speed: number; ship: number }[] = [
  // the big ships patrol around their island and out into the open sea
  { pts: circle(-600, -1500, 600, 20), speed: 4.2, ship: SHIP("galleon") }, // (clear of the mainland coast and the isle)
  { pts: pingPong([[-800, -2080], [-500, -1500], [-200, -900], [300, -700], [700, -300]]), speed: 4.5, ship: SHIP("flagship") },
  { pts: circle(-800, -2300, 330, 16), speed: 3.4, ship: SHIP("galleon") },
  // longships and cutters range wide: round Lý Sơn's outer waters and down toward the mainland
  { pts: circle(150, 150, 760, 24), speed: 5, ship: SHIP("longship") },
  { pts: pingPong([[-820, -2100], [-950, -1700], [-1050, -1200], [-1000, -600]]), speed: 3.2, ship: SHIP("sloop") },
  { pts: pingPong([[-600, -2000], [-200, -1600], [400, -1500], [900, -900], [1000, -200]]), speed: 5.5, ship: SHIP("cutter") },
  { pts: circle(-300, -1100, 420, 18), speed: 4.8, ship: SHIP("cutter") },
  { pts: pingPong([[-640, -2060], [-300, -2400], [200, -2300], [500, -1900]]), speed: 4, ship: SHIP("longship") },
  // a raft of scouts skulking off Đảo Bé
  { pts: circle(-450, 650, 260, 16), speed: 2.2, ship: SHIP("raft") },
];

/** Beyond this the crew is a couple of pixels tall: hide them. Inside ANIM_DIST they're animated. */
const CREW_DIST = 700;
const ANIM_DIST = 260;
const FAR = 1500;

type Ship = {
  obj: THREE.Group;
  sink: number;
  mixers: THREE.AnimationMixer[];
  crew: THREE.Object3D;
  body: RAPIER.RigidBody | null;
  /** class (index into PIRATE_SHIPS) */
  cls: number;
  /** hull box in the ship's own frame (bow toward +z): centre, half beam / half length, deck height */
  cx: number;
  cz: number;
  hx: number;
  hz: number;
  deck: number;
  chest: THREE.Object3D | null;
};

/** A ship taken off its route by the naval combat (hunting, struck, sinking, or out of sight for a while). */
export interface ShipCtl {
  x: number;
  z: number;
  yaw: number;
  mode: "sail" | "struck" | "sinking" | "hidden";
  /** sinking: 0 → 1 */
  sink: number;
}
/** Hulls only collide within this range of the camera (parked far below the sea otherwise). */
const COLLIDE_DIST = 300;

/** Up-facing surfaces under (x, z) of a model, lowest first: decks and floors (hull bottoms face down; sails are vertical). */
function deckAt(meshes: THREE.Object3D[], x: number, z: number, top: number): number | null {
  const ray = new THREE.Raycaster(new THREE.Vector3(x, top + 1, z), new THREE.Vector3(0, -1, 0));
  const n = new THREE.Vector3();
  let best: number | null = null;
  for (const h of ray.intersectObjects(meshes, true)) {
    if (!h.face) continue;
    n.copy(h.face.normal).transformDirection(h.object.matrixWorld);
    if (n.y > 0.6 && (best === null || h.point.y < best)) best = h.point.y;
  }
  return best;
}

export class Fleet {
  readonly group = new THREE.Group();
  private pirates: (Ship & { route: (typeof PIRATE_ROUTES)[number]; cum: number[] })[] = [];
  private raider: Ship | null = null;
  /** the raiders' landing boat (rows the party from the raiding ship to the beach) */
  private lifeboat: THREE.Object3D | null = null;
  private loaded = false;
  private chestModel: THREE.Object3D | null = null;
  /** ships the naval combat is steering (by index) */
  readonly ctl = new Map<number, ShipCtl>();
  /** ships whose standing crew is hidden (boarders fight on the deck instead) */
  readonly crewHidden = new Set<number>();

  get count() {
    return this.pirates.length;
  }
  /** Ship `i`'s model, class and hull box (null until the fleet has loaded). */
  ship(i: number): Ship | null {
    return this.pirates[i] ?? null;
  }
  /** Where ship `i`'s patrol route has it at `nowMs`: [x, z, yaw]. */
  routePose(i: number, nowMs: number): [number, number, number] {
    const p = this.pirates[i];
    const L = p.cum[p.cum.length - 1];
    const along = (d: number) => {
      d = ((d % L) + L) % L;
      let k = 1;
      while (k < p.cum.length - 1 && p.cum[k] < d) k++;
      const f = (d - p.cum[k - 1]) / Math.max(1e-6, p.cum[k] - p.cum[k - 1]);
      const [ax, az] = p.route.pts[k - 1], [bx, bz] = p.route.pts[k];
      return [ax + (bx - ax) * f, az + (bz - az) * f];
    };
    const sec = nowMs / 1000;
    const [x, z] = along(sec * p.route.speed);
    const [ax, az] = along(sec * p.route.speed + 15);
    return [x, z, Math.atan2(ax - x, az - z)];
  }
  /** The captain's chest on ship `i`'s deck (by the stern), shown while she can be looted. */
  setChest(i: number, on: boolean) {
    const p = this.pirates[i];
    if (!p || !!p.chest === on) return;
    if (!on) {
      p.chest!.removeFromParent();
      p.chest = null;
      return;
    }
    if (!this.chestModel) return;
    const c = this.chestModel.clone(true);
    c.scale.setScalar(0.9);
    c.position.set(p.cx, p.deck, p.cz - p.hz * 0.55);
    p.obj.add(c);
    p.chest = c;
  }

  constructor(scene: THREE.Scene) {
    this.group.name = "fleet";
    scene.add(this.group);
  }

  /** Load the pirate fleet (models + crew standing on deck). */
  async addPirates(assets: import("../assets/Assets").Assets, physics: Physics | null, crewTemplates: { obj: THREE.Object3D; clips: Map<string, THREE.AnimationClip> }[]) {
    const { clone } = await import("three/examples/jsm/utils/SkeletonUtils.js");
    const blackSail = new THREE.MeshStandardMaterial({ color: 0x24201c, roughness: 0.95, side: THREE.DoubleSide });
    let seq = 0;
    const makeShip = async (k: number): Promise<Ship> => {
      const spec = PIRATE_SHIPS[k];
      const m = await assets.instance(spec.path);
      if (spec.flag)
        m.traverse((o) => {
          const mesh = o as THREE.Mesh;
          const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
          // the sail cloth (the "…Sail" meshes); a longship keeps its red stripes
          const inSail = /sail/i.test(`${mesh.name} ${mesh.parent?.name ?? ""}`) || /^(sail|fabric)$/i.test(mat?.name ?? "");
          if (mesh.isMesh && mat && !Array.isArray(mat) && inSail && !/red/i.test(mat.name)) mesh.material = blackSail;
        });
      const box = new THREE.Box3().setFromObject(m);
      const c = box.getCenter(new THREE.Vector3());
      const g = new THREE.Group();
      const inner = new THREE.Group();
      inner.add(m);
      m.position.set(-c.x, 0, -c.z);
      inner.scale.setScalar(spec.scale);
      inner.rotation.y = spec.yaw;
      g.add(inner);
      mergeStatic(inner);
      g.updateMatrixWorld(true);
      // the crew: pirates standing about on the deck, spread along the hull
      const hull = new THREE.Box3().setFromObject(inner);
      const len = hull.max.z - hull.min.z, beam = hull.max.x - hull.min.x;
      const mixers: THREE.AnimationMixer[] = [];
      const crew = new THREE.Group();
      crew.name = "crew";
      g.add(crew);
      for (let i = 0; i < spec.crew && crewTemplates.length; i++) {
        const t = crewTemplates[(k + i + seq) % crewTemplates.length];
        const f = i / Math.max(1, spec.crew - 1);
        const z = hull.min.z + len * (0.3 + 0.4 * f);
        const x = (i % 2 ? 1 : -1) * beam * (spec.crew > 2 ? 0.16 : 0.08);
        const y = deckAt([inner], x, z, hull.max.y) ?? hull.min.y + (hull.max.y - hull.min.y) * 0.25;
        const p = clone(t.obj);
        p.position.set(x, y, z);
        p.rotation.y = i * 2.1 + seq;
        crew.add(p);
        const mx = new THREE.AnimationMixer(p);
        const idle = t.clips.get("Idle") ?? [...t.clips.values()][0];
        if (idle) mx.clipAction(idle).play();
        mx.update(Math.random() * 3);
        mixers.push(mx);
      }
      seq++;
      g.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : 0));
      this.group.add(g);
      // the hull (up to its deck, not the masts) as a box collider
      let body: RAPIER.RigidBody | null = null;
      if (physics) {
        const deck = deckAt([inner], 0, (hull.min.z + hull.max.z) / 2, hull.max.y) ?? hull.min.y + (hull.max.y - hull.min.y) * 0.3;
        const h = Math.max(0.6, deck - hull.min.y + 0.08); // (the top is her deck: you can stand on a struck ship)
        body = physics.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -500, 0));
        physics.world.createCollider(
          R.ColliderDesc.cuboid(beam * 0.42, h / 2, len * 0.46).setTranslation((hull.min.x + hull.max.x) / 2, hull.min.y + h / 2, (hull.min.z + hull.max.z) / 2).setFriction(0.6),
          body,
        );
      }
      const deckY = deckAt([inner], 0, (hull.min.z + hull.max.z) / 2, hull.max.y) ?? hull.min.y + (hull.max.y - hull.min.y) * 0.3;
      return { obj: g, sink: spec.sink, mixers, crew, body, cls: k, cx: (hull.min.x + hull.max.x) / 2, cz: (hull.min.z + hull.max.z) / 2, hx: beam * 0.42, hz: len * 0.46, deck: deckY, chest: null };
    };
    this.chestModel = await assets.instance("pirate/chest.glb").catch(() => null);
    for (const r of PIRATE_ROUTES) {
      const cum = [0];
      for (let i = 1; i < r.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
      const s = await makeShip(r.ship);
      this.pirates.push({ route: r, cum, ...s });
    }
    this.raider = await makeShip(SHIP("galleon"));
    this.raider.obj.visible = false;
    // the landing boat: a big wooden rowboat (the Pirate Kit's "lifeboat" is a rubber dinghy), about 5.5 m long
    const lb = await assets.instance("boats/rowboat").catch(() => null);
    if (lb) {
      const box = new THREE.Box3().setFromObject(lb);
      const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
      const along = size.z >= size.x;
      const k = 5.5 / Math.max(1e-4, Math.max(size.x, size.z));
      const inner = new THREE.Group();
      lb.position.set(-c.x, -box.min.y - size.y * 0.35, -c.z); // (sitting in the water up to a third of her side)
      inner.add(lb);
      inner.scale.setScalar(k);
      if (!along) inner.rotation.y = Math.PI / 2;
      const g = new THREE.Group();
      g.add(inner);
      g.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : 0));
      g.visible = false;
      this.group.add(g);
      this.lifeboat = g;
    }
    this.loaded = true;
  }

  /**
   * The raiding ship where the raid's choreography has her (sailing in, at anchor, sailing off; null: out of
   * sight), and the landing boat rowing to and from the beach (null: hoisted aboard). See game/RaidDirector.
   */
  setRaid(ship: { x: number; z: number; yaw: number } | null, boat: { x: number; z: number; yaw: number } | null, t: number) {
    if (!this.raider) return;
    this.raider.obj.visible = !!ship;
    if (ship) {
      this.raider.obj.position.set(ship.x, waveHeight(ship.x, ship.z, t) + this.raider.sink, ship.z);
      this.raider.obj.rotation.set(Math.sin(t * 0.5) * 0.03, ship.yaw, Math.sin(t * 0.7) * 0.04, "YXZ");
    }
    const lb = this.lifeboat;
    if (!lb) return;
    lb.visible = !!boat;
    if (boat) {
      lb.position.set(boat.x, this.boatY(boat.x, boat.z, t), boat.z);
      lb.rotation.set(Math.sin(t * 1.1 + boat.x) * 0.04, boat.yaw, Math.sin(t * 0.9) * 0.05, "YXZ");
    }
  }
  /** Height the landing boat rides at (on the swell; settled on the sand once grounded). */
  boatY(x: number, z: number, t: number) {
    return waveHeight(x, z, t) - 0.12;
  }

  private q = new THREE.Quaternion();
  /** Move a hull's collider with its ship (or park it out of the way when far off or hidden). */
  private syncBody(s: Ship, near: boolean) {
    if (!s.body) return;
    if (!near || !s.obj.visible) {
      if (s.body.translation().y > -400) s.body.setNextKinematicTranslation({ x: s.obj.position.x, y: -500, z: s.obj.position.z });
      return;
    }
    const p = s.obj.position;
    this.q.setFromEuler(s.obj.rotation);
    s.body.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z });
    s.body.setNextKinematicRotation({ x: this.q.x, y: this.q.y, z: this.q.z, w: this.q.w });
  }

  /** `nowMs`: shared world clock; `t`: wave time. */
  update(nowMs: number, t: number, cam: THREE.Vector3, dt = 0.016) {
    if (!this.loaded) return;
    const sec = nowMs / 1000;
    this.pirates.forEach((p, i) => {
      const c = this.ctl.get(i);
      if (c) return this.updateControlled(p, c, i, cam, t, dt);
      const L = p.cum[p.cum.length - 1];
      const along = (d: number) => {
        d = ((d % L) + L) % L;
        let i = 1;
        while (i < p.cum.length - 1 && p.cum[i] < d) i++;
        const k = (d - p.cum[i - 1]) / Math.max(1e-6, p.cum[i] - p.cum[i - 1]);
        const [ax, az] = p.route.pts[i - 1], [bx, bz] = p.route.pts[i];
        return [ax + (bx - ax) * k, az + (bz - az) * k];
      };
      const [x, z] = along(sec * p.route.speed);
      const dist = Math.hypot(x - cam.x, z - cam.z);
      const far = dist > FAR;
      p.obj.visible = !far;
      if (far) {
        this.syncBody(p, false);
        return;
      }
      p.crew.visible = dist < CREW_DIST && !this.crewHidden.has(i);
      const [ax, az] = along(sec * p.route.speed + 15);
      p.obj.position.set(x, waveHeight(x, z, t) + p.sink, z);
      p.obj.rotation.set(Math.sin(t * 0.6 + x) * 0.03, Math.atan2(ax - x, az - z), Math.sin(t * 0.8 + z) * 0.05, "YXZ");
      this.syncBody(p, dist < COLLIDE_DIST);
      // skinned crew are the expensive part: only animate them up close (far off they hold their pose)
      if (dist < ANIM_DIST) for (const m of p.mixers) m.update(dt);
    });
    if (this.raider) {
      this.syncBody(this.raider, this.raider.obj.position.distanceTo(cam) < COLLIDE_DIST);
      if (this.raider.obj.visible) for (const m of this.raider.mixers) m.update(dt);
    }
  }

  /** A ship out of its route: sailing where the combat says, listing once struck, going down when sunk. */
  private updateControlled(p: Ship, c: ShipCtl, i: number, cam: THREE.Vector3, t: number, dt: number) {
    const dist = Math.hypot(c.x - cam.x, c.z - cam.z);
    p.obj.visible = c.mode !== "hidden" && dist < FAR;
    if (!p.obj.visible) {
      // still keep her pose current: the host simulates (aims guns, places her deck crew) far from its own camera
      p.obj.position.set(c.x, p.sink, c.z);
      p.obj.rotation.set(0, c.yaw, 0, "YXZ");
      p.obj.updateMatrixWorld(true);
      return this.syncBody(p, false);
    }
    p.crew.visible = dist < CREW_DIST && !this.crewHidden.has(i);
    let y = waveHeight(c.x, c.z, t) + p.sink, roll = Math.sin(t * 0.8 + c.z) * 0.05, pitch = Math.sin(t * 0.6 + c.x) * 0.03;
    if (c.mode === "struck") {
      // colours struck, dead in the water and listing
      y -= 0.25;
      roll += 0.14;
    } else if (c.mode === "sinking") {
      y -= 0.25 + c.sink * c.sink * 9;
      roll += 0.14 + c.sink * 0.5;
      pitch += c.sink * 0.35;
    }
    p.obj.position.set(c.x, y, c.z);
    p.obj.rotation.set(pitch, c.yaw, roll, "YXZ");
    this.syncBody(p, dist < COLLIDE_DIST && c.mode !== "sinking");
    if (dist < ANIM_DIST) for (const m of p.mixers) m.update(dt);
  }

  dispose() {
    this.group.removeFromParent();
  }
}
