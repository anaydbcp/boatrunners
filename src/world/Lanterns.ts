// Strings of red paper lanterns (đèn lồng) sagging between posts or house fronts: one instanced mesh of lanterns,
// one line set for the cords, one point set for the night glow, so a whole street costs three draw calls.
import * as THREE from "three";
import { PLACES } from "./island";
import { TOWN } from "./mainland";

interface Str {
  a: THREE.Vector3;
  b: THREE.Vector3;
  n: number;
  posts: boolean;
}

/** Post tops (m above the ground): high enough that the lowest lantern clears a rider on a horse (~3 m). */
const POST_H = 6.4;

let glowTex: THREE.Texture | null = null;
function glow() {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,190,120,1)");
  grad.addColorStop(0.35, "rgba(255,90,50,.45)");
  grad.addColorStop(1, "rgba(255,60,30,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return (glowTex = new THREE.CanvasTexture(c));
}

const SAG = 0.7;
/** most a string sags at its middle (m), however long */
const MAX_SAG = 1;
/** how far a string sags at its middle */
const sagOf = (s: Str) => Math.min(MAX_SAG, SAG * (s.a.distanceTo(s.b) / 12));

export class Lanterns {
  readonly group = new THREE.Group();
  private strings: Str[] = [];
  private mat = new THREE.MeshStandardMaterial({ color: 0xc8231b, emissive: 0xff3a1a, emissiveIntensity: 0.25, roughness: 0.7 });
  private glowMat = new THREE.PointsMaterial({ map: glow(), size: 1.1, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
  private builtQN = false;
  private ground: (x: number, z: number) => number = () => 0;

  constructor(scene: THREE.Scene) {
    this.group.name = "lanterns";
    scene.add(this.group);
  }

  private add(a: THREE.Vector3, b: THREE.Vector3, n: number, posts: boolean) {
    this.strings.push({ a, b, n, posts });
  }

  /** Strings criss-crossing An Vĩnh's square on four posts. */
  buildAnVinh(terrain: { heightAt(x: number, z: number): number }) {
    this.ground = (x, z) => terrain.heightAt(x, z);
    const { x, z } = PLACES.village;
    const H = POST_H - 0.6;
    const corner = (i: number) => {
      const a = Math.PI / 4 + (i * Math.PI) / 2;
      const px = x + Math.cos(a) * 10.5, pz = z + Math.sin(a) * 10.5;
      return new THREE.Vector3(px, terrain.heightAt(px, pz) + H, pz);
    };
    const c = [0, 1, 2, 3].map(corner);
    for (let i = 0; i < 4; i++) this.add(c[i], c[(i + 1) % 4], 6, true);
    this.add(c[0], c[2], 9, true);
    this.add(c[1], c[3], 9, true);
    this.commit();
  }

  /**
   * Across Quảng Ngãi's main street, high overhead: tall posts stand against the house fronts in the gaps between
   * houses (never in the street or a doorway), and a string runs down the middle from one cross string to the next.
   * Houses on the north side sit at TOWN.x − 48 + 15i, the south side 6 m further east (see townLayout); fronts at z ±8..9.
   */
  build(terrain: { heightAt(x: number, z: number): number }) {
    if (this.builtQN) return;
    this.builtQN = true;
    this.ground = (x, z) => terrain.heightAt(x, z);
    const top = (x: number, z: number) => new THREE.Vector3(x, terrain.heightAt(x, z) + POST_H, z);
    const cross: Str[] = [];
    for (let i = 0; i < 6; i++) {
      const xn = TOWN.x - 48 + i * 15 + 7.5; // the gap between north houses i and i+1
      const xs = xn + 6; // and between south houses i and i+1
      this.add(top(xn, TOWN.z - 8.6), top(xs, TOWN.z + 8.6), 6, true);
      cross.push(this.strings[this.strings.length - 1]);
    }
    // down the middle, hung from the cross strings' low points (no posts in the street)
    for (let i = 0; i + 1 < cross.length; i++) this.add(this.at(cross[i], 0.5), this.at(cross[i + 1], 0.5), 4, false);
    this.commit();
  }

  /** A point along a string (t 0..1), sagging in the middle. */
  private at(s: Str, t: number) {
    return new THREE.Vector3().lerpVectors(s.a, s.b, t).add(new THREE.Vector3(0, -sagOf(s) * 4 * t * (1 - t), 0));
  }

  /** (Re)build the meshes from all strings. */
  private commit() {
    for (const c of [...this.group.children]) {
      c.removeFromParent();
      (c as THREE.Mesh).geometry?.dispose();
    }
    const lanterns: THREE.Vector3[] = [], cord: number[] = [], posts: THREE.Vector3[] = [];
    const at = (s: Str, t: number) => this.at(s, t);
    for (const s of this.strings) {
      const seg = 16;
      for (let i = 0; i < seg; i++) cord.push(...at(s, i / seg).toArray(), ...at(s, (i + 1) / seg).toArray());
      for (let i = 1; i <= s.n; i++) lanterns.push(at(s, i / (s.n + 1)).add(new THREE.Vector3(0, -0.32, 0)));
      if (s.posts) posts.push(s.a, s.b);
    }
    // lanterns: a squashed sphere with gold caps
    const body = new THREE.SphereGeometry(0.2, 10, 8);
    body.scale(1, 1.25, 1);
    const im = new THREE.InstancedMesh(body, this.mat, lanterns.length);
    const m = new THREE.Matrix4();
    lanterns.forEach((p, i) => im.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
    im.computeBoundingSphere();
    this.group.add(im);
    const lines = new THREE.BufferGeometry();
    lines.setAttribute("position", new THREE.Float32BufferAttribute(cord, 3));
    this.group.add(new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: 0x2a1c10 })));
    const pts = new THREE.BufferGeometry();
    pts.setFromPoints(lanterns);
    const glowPts = new THREE.Points(pts, this.glowMat);
    glowPts.renderOrder = 3;
    this.group.add(glowPts);
    // posts: dark wooden poles down to the ground at each string end
    const uniq = posts.filter((p, i) => posts.findIndex((q) => q.distanceToSquared(p) < 0.01) === i);
    const pole = new THREE.CylinderGeometry(0.07, 0.09, 1, 6);
    pole.translate(0, -0.5, 0);
    const pm = new THREE.InstancedMesh(pole, new THREE.MeshStandardMaterial({ color: 0x4a3322, roughness: 0.9 }), uniq.length);
    // (each pole reaches from just over its string down into the ground)
    uniq.forEach((p, i) => pm.setMatrixAt(i, m.compose(p.clone().add(new THREE.Vector3(0, 0.2, 0)), new THREE.Quaternion(), new THREE.Vector3(1, p.y + 0.4 - this.ground(p.x, p.z), 1))));
    pm.computeBoundingSphere();
    this.group.add(pm);
  }

  /** Extra strings (an arena's, strung between its own poles: no posts drawn). */
  addStrings(list: { a: THREE.Vector3; b: THREE.Vector3; n: number }[]) {
    for (const s of list) this.add(s.a, s.b, s.n, false);
    this.commit();
  }

  setNight(n: number) {
    this.mat.emissiveIntensity = 0.25 + 2.2 * n;
    this.glowMat.opacity = n * 0.9;
  }

  dispose() {
    this.group.removeFromParent();
    this.strings = [];
  }
}
