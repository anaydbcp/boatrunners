// Sea traffic: fishing junks (ghe) sailing fixed routes around Lý Sơn, across the strait and along the mainland
// coast. Their positions are a pure function of the shared clock, so every player sees the same boat in the same
// place. Scenery only (no colliders).
import * as THREE from "three";
import { coastX } from "./mainland";
import { waveHeight } from "./waves";
import { mergeStatic } from "./mergeStatic";

type P = [number, number];

function circle(cx: number, cz: number, r: number, n = 24): P[] {
  return Array.from({ length: n + 1 }, (_, i) => [cx + Math.cos((i / n) * Math.PI * 2) * r, cz + Math.sin((i / n) * Math.PI * 2) * r] as P);
}
/** Out and back along a polyline. */
function pingPong(pts: P[]): P[] {
  return [...pts, ...pts.slice(0, -1).reverse()];
}

const ROUTES: { pts: P[]; speed: number; boats: number }[] = [
  { pts: circle(0, 0, 640), speed: 3.2, boats: 3 },
  { pts: pingPong([[-70, 175], [-420, 90], [-760, -40], [-975, -120]]), speed: 3.6, boats: 2 },
  { pts: pingPong(Array.from({ length: 13 }, (_, i) => { const z = -2400 + i * 400; return [coastX(z) + 260, z] as P; })), speed: 4, boats: 3 },
];

function makeJunk(seed: number): THREE.Group {
  const g = new THREE.Group();
  const hullCol = [0x2f5d8a, 0x3a6e4e, 0x2c4f7a][seed % 3];
  // hull: a plan-view shape (pointed bow at +z) extruded upward, then trimmed with a red gunwale
  const s = new THREE.Shape();
  s.moveTo(-1.3, -4.6);
  s.lineTo(1.3, -4.6);
  s.quadraticCurveTo(1.75, -0.5, 1.2, 3.0);
  s.quadraticCurveTo(0.6, 4.6, 0, 5.2);
  s.quadraticCurveTo(-0.6, 4.6, -1.2, 3.0);
  s.quadraticCurveTo(-1.75, -0.5, -1.3, -4.6);
  const hullGeo = new THREE.ExtrudeGeometry(s, { depth: 1.1, bevelEnabled: true, bevelThickness: 0.25, bevelSize: 0.2, bevelSegments: 2, curveSegments: 10 });
  hullGeo.rotateX(-Math.PI / 2); // extrusion now goes up (+y), shape's y becomes -z
  hullGeo.rotateY(Math.PI); // bow to +z
  const hull = new THREE.Mesh(hullGeo, new THREE.MeshStandardMaterial({ color: hullCol, roughness: 0.7 }));
  hull.position.y = -0.55;
  g.add(hull);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 4, 24), new THREE.MeshStandardMaterial({ color: 0xa8321e }));
  rim.rotation.x = Math.PI / 2;
  rim.scale.set(1.5, 4.7, 1);
  rim.position.set(0, 0.78, 0.2);
  g.add(rim);
  // a thatched cabin roof aft
  const roof = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 2.6, 10, 1, false, 0, Math.PI), new THREE.MeshStandardMaterial({ color: 0x8b6b3c, roughness: 1 }));
  roof.rotation.z = Math.PI / 2;
  roof.rotation.y = Math.PI / 2;
  roof.position.set(0, 0.8, -2.6);
  g.add(roof);
  // two masts with fan-shaped batten sails (rust-red cloth)
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x5a4028 });
  const sailMat = new THREE.MeshStandardMaterial({ color: [0xb5562e, 0xc0723a, 0x9e4a2a][seed % 3], roughness: 0.9, side: THREE.DoubleSide });
  const battenMat = new THREE.MeshStandardMaterial({ color: 0x3a2a1a });
  for (const [z, h] of [[1.6, 7.5], [-0.9, 6]] as [number, number][]) {
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, h, 6), mastMat);
    mast.position.set(0, 0.8 + h / 2, z);
    g.add(mast);
    const sh = new THREE.Shape();
    const w = h * 0.55;
    sh.moveTo(0, 0);
    sh.lineTo(w, 0.2);
    sh.lineTo(w * 1.15, h * 0.82);
    sh.lineTo(0.15, h * 0.88);
    sh.lineTo(0, 0);
    const sail = new THREE.Mesh(new THREE.ShapeGeometry(sh), sailMat);
    sail.rotation.y = -Math.PI / 2 + 0.35; // set slightly across the wind
    sail.position.set(0, 1.4, z - 0.05);
    sail.name = "sail";
    for (let k = 1; k <= 4; k++) {
      const y = (h * 0.85 * k) / 5;
      const bat = new THREE.Mesh(new THREE.BoxGeometry(w * 1.08, 0.05, 0.05), battenMat);
      bat.position.set(w * 0.54, y, 0.02);
      sail.add(bat);
    }
    g.add(sail);
  }
  g.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : 0));
  return mergeStatic(g) as THREE.Group;
}

interface Junk {
  route: number;
  offset: number;
  obj: THREE.Group;
  /** vertical offset of the model (kit ships sit at their own waterline) */
  sink?: number;
}

/** Pirate ships of all sizes (Quaternius Pirate Kit / boats): model, scale, waterline, crew size, heading fix. */
const PIRATE_SHIPS = [
  { path: "pirate/sail_ship.glb", scale: 4.2, sink: -0.4, crew: 4, yaw: 0 },
  { path: "pirate/ship.glb", scale: 1.25, sink: -1.4, crew: 3, yaw: Math.PI / 2 },
  { path: "pirate/viking_boat.glb", scale: 2.6, sink: -0.2, crew: 2, yaw: 0 },
  { path: "pirate/small_ship.glb", scale: 1.3, sink: -0.1, crew: 2, yaw: Math.PI / 2 },
  { path: "pirate/raft.glb", scale: 0.22, sink: 0.1, crew: 1, yaw: 0 },
];
const PIRATE_ROUTES: { pts: P[]; speed: number; ship: number }[] = [
  // the big ships patrol between their island, the open sea and the outer islands
  { pts: circle(-650, -1700, 700, 20), speed: 4.2, ship: 0 },
  { pts: pingPong([[-800, -2080], [-500, -1500], [-200, -900], [300, -700], [700, -300]]), speed: 4.5, ship: 1 },
  { pts: circle(150, 150, 760, 24), speed: 5, ship: 2 },
  { pts: pingPong([[-820, -2100], [-950, -1700], [-1050, -1200], [-1000, -600]]), speed: 3.2, ship: 3 },
  { pts: circle(-450, 650, 260, 16), speed: 2.2, ship: 4 },
];

export class Junks {
  readonly group = new THREE.Group();
  private list: Junk[] = [];
  private lengths: number[][] = [];

  constructor(scene: THREE.Scene) {
    this.group.name = "junks";
    scene.add(this.group);
    let seed = 0;
    ROUTES.forEach((r, ri) => {
      const cum = [0];
      for (let i = 1; i < r.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
      this.lengths.push(cum);
      for (let b = 0; b < r.boats; b++) {
        const obj = makeJunk(seed++);
        this.group.add(obj);
        this.list.push({ route: ri, offset: (b / r.boats) * cum[cum.length - 1], obj });
      }
    });
  }

  private pirates: { route: (typeof PIRATE_ROUTES)[number]; cum: number[]; obj: THREE.Group; sink: number; mixers: THREE.AnimationMixer[] }[] = [];
  private raider: { obj: THREE.Group; sink: number; mixers: THREE.AnimationMixer[] } | null = null;
  private loaded = false;

  /** Load the pirate fleet (models + crew standing on deck). */
  async addPirates(assets: import("../assets/Assets").Assets, crewTemplates: { obj: THREE.Object3D; clips: Map<string, THREE.AnimationClip> }[]) {
    const { clone } = await import("three/examples/jsm/utils/SkeletonUtils.js");
    const makeShip = async (k: number) => {
      const spec = PIRATE_SHIPS[k];
      const m = await assets.instance(spec.path);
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
      const mixers: THREE.AnimationMixer[] = [];
      const crew = new THREE.Group();
      crew.name = "crew";
      g.add(crew);
      // the crew: a few pirates standing about on deck
      const deckY = (box.max.y - box.min.y) * spec.scale * (k === 0 ? 0.16 : k === 1 ? 0.3 : 0.25);
      for (let i = 0; i < spec.crew && crewTemplates.length; i++) {
        const t = crewTemplates[(k + i) % crewTemplates.length];
        const p = clone(t.obj);
        p.position.set(((i % 2) - 0.5) * 1.2, deckY, (i - spec.crew / 2) * 1.6);
        p.rotation.y = i * 1.3;
        crew.add(p);
        const mx = new THREE.AnimationMixer(p);
        const idle = t.clips.get("Idle") ?? [...t.clips.values()][0];
        if (idle) mx.clipAction(idle).play();
        mx.update(Math.random() * 3);
        mixers.push(mx);
      }
      g.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : 0));
      this.group.add(g);
      return { obj: g, sink: spec.sink, mixers };
    };
    for (const r of PIRATE_ROUTES) {
      const cum = [0];
      for (let i = 1; i < r.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
      const s = await makeShip(r.ship);
      this.pirates.push({ route: r, cum, ...s });
    }
    this.raider = await makeShip(0);
    this.raider.obj.visible = false;
    this.loaded = true;
  }

  /** The raiding ship at anchor off the target (or hidden when there's no raid). */
  setRaid(anchor: [number, number] | null, land: [number, number] | null, t: number) {
    if (!this.raider) return;
    this.raider.obj.visible = !!anchor;
    if (!anchor || !land) return;
    const yaw = Math.atan2(land[0] - anchor[0], land[1] - anchor[1]) + Math.PI / 2; // broadside to the shore
    this.raider.obj.position.set(anchor[0], waveHeight(anchor[0], anchor[1], t) + this.raider.sink, anchor[1]);
    this.raider.obj.rotation.set(Math.sin(t * 0.5) * 0.03, yaw, Math.sin(t * 0.7) * 0.04, "YXZ");
  }

  /** Position on a route at distance `d` along it (wrapping), plus heading. */
  private at(ri: number, d: number): { x: number; z: number; yaw: number } {
    const pts = ROUTES[ri].pts, cum = this.lengths[ri];
    const L = cum[cum.length - 1];
    d = ((d % L) + L) % L;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const t = (d - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
    return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, yaw: Math.atan2(bx - ax, bz - az) };
  }

  /** `nowMs`: shared world clock; `t`: wave time. */
  update(nowMs: number, t: number, cam: THREE.Vector3, dt = 0.016) {
    const sec = nowMs / 1000;
    if (this.loaded)
      for (const p of this.pirates) {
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
        const far = dist > 1500;
        p.obj.visible = !far;
        if (far) continue;
        // the crew only matters up close (skinned meshes are the expensive part)
        const crew = p.obj.getObjectByName("crew");
        if (crew) crew.visible = dist < 260;
        const [ax, az] = along(sec * p.route.speed + 15);
        p.obj.position.set(x, waveHeight(x, z, t) + p.sink, z);
        p.obj.rotation.set(Math.sin(t * 0.6 + x) * 0.03, Math.atan2(ax - x, az - z), Math.sin(t * 0.8 + z) * 0.05, "YXZ");
        if (dist < 260) for (const m of p.mixers) m.update(dt);
      }
    if (this.raider?.obj.visible) for (const m of this.raider.mixers) m.update(dt);
    for (const j of this.list) {
      const r = ROUTES[j.route];
      const p = this.at(j.route, sec * r.speed + j.offset);
      const far = Math.hypot(p.x - cam.x, p.z - cam.z) > 1300;
      j.obj.visible = !far;
      if (far) continue;
      // ease the heading so corners turn smoothly (look a little ahead)
      const ahead = this.at(j.route, sec * r.speed + j.offset + 12);
      const yaw = Math.atan2(ahead.x - p.x, ahead.z - p.z);
      const y = waveHeight(p.x, p.z, t);
      j.obj.position.set(p.x, y + 0.05, p.z);
      j.obj.rotation.set(Math.sin(t * 0.7 + j.offset) * 0.04, yaw, Math.sin(t * 0.9 + j.offset * 0.3) * 0.06, "YXZ");
    }
  }

  dispose() {
    this.group.removeFromParent();
  }
}
