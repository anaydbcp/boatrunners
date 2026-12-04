// Sea traffic: fishing junks (ghe) sailing fixed routes around Lý Sơn, across the strait and along the mainland
// coast. Their positions are a pure function of the shared clock, so every player sees the same boat in the same
// place. Scenery only (no colliders).
import * as THREE from "three";
import { coastX } from "./mainland";
import { waveHeight } from "./waves";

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
  return g;
}

interface Junk {
  route: number;
  offset: number;
  obj: THREE.Group;
}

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
  update(nowMs: number, t: number, cam: THREE.Vector3) {
    const sec = nowMs / 1000;
    for (const j of this.list) {
      const r = ROUTES[j.route];
      const p = this.at(j.route, sec * r.speed + j.offset);
      const far = Math.hypot(p.x - cam.x, p.z - cam.z) > 2200;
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
