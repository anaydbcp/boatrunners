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

export class Lanterns {
  readonly group = new THREE.Group();
  private strings: Str[] = [];
  private mat = new THREE.MeshStandardMaterial({ color: 0xc8231b, emissive: 0xff3a1a, emissiveIntensity: 0.25, roughness: 0.7 });
  private glowMat = new THREE.PointsMaterial({ map: glow(), size: 1.1, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
  private builtQN = false;

  constructor(scene: THREE.Scene) {
    this.group.name = "lanterns";
    scene.add(this.group);
  }

  private add(a: THREE.Vector3, b: THREE.Vector3, n: number, posts: boolean) {
    this.strings.push({ a, b, n, posts });
  }

  /** Strings criss-crossing An Vĩnh's square on four posts. */
  buildAnVinh(terrain: { heightAt(x: number, z: number): number }) {
    const { x, z } = PLACES.village;
    const H = 4.4;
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

  /** Across Quảng Ngãi's main street, from house front to house front. */
  build(terrain: { heightAt(x: number, z: number): number }) {
    if (this.builtQN) return;
    this.builtQN = true;
    for (let i = 0; i < 7; i++) {
      const x = TOWN.x - 48 + i * 15 + 3;
      const y = terrain.heightAt(x, TOWN.z) + 3.4;
      this.add(new THREE.Vector3(x - 1.5, y, TOWN.z - 8), new THREE.Vector3(x + 1.5, y, TOWN.z + 8), 6, true);
    }
    // and one long string down the middle of the street
    const y0 = terrain.heightAt(TOWN.x - 50, TOWN.z) + 4.2, y1 = terrain.heightAt(TOWN.x + 50, TOWN.z) + 4.2;
    this.add(new THREE.Vector3(TOWN.x - 50, y0, TOWN.z), new THREE.Vector3(TOWN.x + 50, y1, TOWN.z), 24, true);
    this.commit();
  }

  /** (Re)build the meshes from all strings. */
  private commit() {
    for (const c of [...this.group.children]) {
      c.removeFromParent();
      (c as THREE.Mesh).geometry?.dispose();
    }
    const lanterns: THREE.Vector3[] = [], cord: number[] = [], posts: THREE.Vector3[] = [];
    const at = (s: Str, t: number) => new THREE.Vector3().lerpVectors(s.a, s.b, t).add(new THREE.Vector3(0, -SAG * 4 * t * (1 - t) * (s.a.distanceTo(s.b) / 12), 0));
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
    uniq.forEach((p, i) => pm.setMatrixAt(i, m.compose(p.clone().add(new THREE.Vector3(0, 0.2, 0)), new THREE.Quaternion(), new THREE.Vector3(1, 4.8, 1))));
    pm.computeBoundingSphere();
    this.group.add(pm);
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
