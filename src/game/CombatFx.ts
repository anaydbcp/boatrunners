// Combat feedback shared by everything you can hit: damage numbers that pop up off the target and drift away,
// glowing sparks and mist (additive particles), and the bosses' telegraphs: an expanding shockwave ring (a wall of
// fire or water you have to slide through) and the lane a charge will come down.
import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import "../ui/combat.css";
import { BloodFx } from "./BloodFx";

/** A damage number over `pos` (world), rising and fading (`kind`: a killing blow is bigger and gold; a counter is bigger still). */
export function damageNumber(scene: THREE.Scene, pos: THREE.Vector3, n: number, kind: "hit" | "kill" | "hurt" | "crit" = "hit") {
  const wrap = document.createElement("div");
  const el = document.createElement("div");
  el.className = `dmg-num ${kind}`;
  el.textContent = String(Math.max(1, Math.round(n)));
  // a little sideways jitter so a flurry of blows doesn't stack into one number
  el.style.setProperty("--dx", `${Math.round((Math.random() - 0.5) * 36)}px`);
  wrap.appendChild(el);
  const o = new CSS2DObject(wrap);
  o.position.set(pos.x, pos.y + 1.9, pos.z);
  scene.add(o);
  window.setTimeout(() => o.removeFromParent(), 900);
}

/** A vertical alpha gradient (bright at the bottom, gone at the top) for the shockwave's wall. */
function gradientTexture(stops: [number, string][], w = 4, h = 64, horizontal = false) {
  const c = document.createElement("canvas");
  c.width = horizontal ? h : w;
  c.height = horizontal ? w : h;
  const g = c.getContext("2d")!;
  const grad = horizontal ? g.createLinearGradient(0, 0, h, 0) : g.createLinearGradient(0, h, 0, 0);
  for (const [o, col] of stops) grad.addColorStop(o, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Particle {
  p: THREE.Vector3;
  v: THREE.Vector3;
  life: number;
  max: number;
  size: number;
  /** how far it stretches along its motion (sparks streak, mist doesn't) */
  stretch: number;
  grav: number;
  drag: number;
  c: THREE.Color;
}

/** A ring handle: place it and set its radius each frame, dispose when done. */
export interface RingFx {
  set(x: number, y: number, z: number, r: number, alpha: number): void;
  dispose(): void;
}
/** A charge lane handle: from (x, y, z) along `yaw` for `len` metres, `width` wide. */
export interface LaneFx {
  set(x: number, y: number, z: number, yaw: number, len: number, width: number, alpha: number): void;
  dispose(): void;
}

export class CombatFx {
  private static CAP = 420;
  private mesh: THREE.InstancedMesh;
  private parts: Particle[] = [];
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private fwd = new THREE.Vector3(0, 0, 1);
  private dir = new THREE.Vector3();
  private col = new THREE.Color();
  private wallTex = gradientTexture([[0, "rgba(255,255,255,1)"], [0.25, "rgba(255,255,255,0.75)"], [1, "rgba(255,255,255,0)"]]);
  private laneTex = gradientTexture([[0, "rgba(255,255,255,0.95)"], [0.12, "rgba(255,255,255,0.25)"], [0.5, "rgba(255,255,255,0.12)"], [0.88, "rgba(255,255,255,0.25)"], [1, "rgba(255,255,255,0.95)"]], 4, 64, true);

  /** droplets, mist, splats and pools */
  readonly blood: BloodFx;

  constructor(private scene: THREE.Scene) {
    this.blood = new BloodFx(scene);
    const mat = new THREE.MeshBasicMaterial({ blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false });
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, CombatFx.CAP);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CombatFx.CAP * 3), 3);
    scene.add(this.mesh);
  }

  private add(p: THREE.Vector3, v: THREE.Vector3, life: number, size: number, stretch: number, grav: number, drag: number, color: THREE.Color) {
    if (this.parts.length >= CombatFx.CAP) this.parts.shift();
    this.parts.push({ p: p.clone(), v, life, max: life, size, stretch, grav, drag, c: color.clone() });
  }

  /**
   * Bright sparks flying off a blow at `p` (mostly along `dir`, if given). `n` sparks at about `speed` m/s; a
   * killing blow or a counter passes a bigger `n`.
   */
  sparks(p: THREE.Vector3, color: number, n = 14, speed = 7, dir?: THREE.Vector3) {
    const c = new THREE.Color(color);
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9 - 0.15, Math.random() - 0.5).normalize();
      if (dir) v.addScaledVector(dir, 0.9).normalize();
      v.multiplyScalar(speed * (0.45 + Math.random() * 0.8));
      const tint = c.clone().offsetHSL((Math.random() - 0.5) * 0.04, 0, (Math.random() - 0.3) * 0.2);
      this.add(p, v, 0.18 + Math.random() * 0.26, 0.012 + Math.random() * 0.012, 7, 14, 2.5, tint);
    }
    // a quick white-hot flash at the point of contact
    this.add(p, new THREE.Vector3(), 0.07, 0.22, 1, 0, 0, new THREE.Color(1, 0.95, 0.8));
  }

  /** Soft glowing mist (a ghost's vanishing, a wave's spray) rising from `p` over radius `r`. */
  mist(p: THREE.Vector3, color: number, n = 24, r = 1.2, rise = 1.6) {
    const c = new THREE.Color(color);
    const at = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * r;
      at.set(p.x + Math.cos(a) * d, p.y + Math.random() * 1.6, p.z + Math.sin(a) * d);
      const v = new THREE.Vector3(Math.cos(a) * 0.6, rise * (0.5 + Math.random() * 0.7), Math.sin(a) * 0.6);
      this.add(at, v, 0.6 + Math.random() * 0.6, 0.12 + Math.random() * 0.14, 1, -0.4, 1.4, c.clone().multiplyScalar(0.55));
    }
  }

  /** Embers / spray thrown up along a shockwave's front (call each frame with a few). */
  spray(x: number, y: number, z: number, r: number, color: number, n = 6) {
    const c = new THREE.Color(color);
    const at = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      at.set(x + Math.cos(a) * r, y + 0.1, z + Math.sin(a) * r);
      const v = new THREE.Vector3(Math.cos(a) * 1.5, 2.5 + Math.random() * 3, Math.sin(a) * 1.5);
      this.add(at, v, 0.3 + Math.random() * 0.3, 0.05 + Math.random() * 0.05, 2.5, 9, 1, c);
    }
  }

  /** An expanding wall (a shockwave of fire or water). `solid`: painted on (reads on bright sand), not glowing. */
  ring(color: number, height = 1.9, solid = false): RingFx {
    const g = new THREE.Group();
    const blending = solid ? THREE.NormalBlending : THREE.AdditiveBlending;
    const wallMat = new THREE.MeshBasicMaterial({ color, map: this.wallTex, transparent: true, blending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 72, 1, true).translate(0, 0.5, 0), wallMat);
    wall.scale.y = height;
    const floorMat = new THREE.MeshBasicMaterial({ color, transparent: true, blending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const floor = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 72).rotateX(-Math.PI / 2), floorMat);
    floor.position.y = 0.06;
    g.add(wall, floor);
    g.renderOrder = 4;
    this.scene.add(g);
    return {
      set: (x, y, z, r, alpha) => {
        g.position.set(x, y, z);
        const rr = Math.max(0.05, r);
        wall.scale.set(rr, height, rr);
        floor.scale.set(rr, 1, rr);
        wallMat.opacity = alpha;
        floorMat.opacity = alpha * 0.8;
        g.visible = alpha > 0.01;
      },
      dispose: () => {
        g.removeFromParent();
        wall.geometry.dispose();
        floor.geometry.dispose();
        wallMat.dispose();
        floorMat.dispose();
      },
    };
  }

  /** A glowing strip on the ground: where a charge is about to come. */
  lane(color: number, solid = false): LaneFx {
    const mat = new THREE.MeshBasicMaterial({ color, map: this.laneTex, transparent: true, blending: solid ? THREE.NormalBlending : THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const geo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0).rotateX(Math.PI / 2);
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 4;
    this.scene.add(m);
    return {
      set: (x, y, z, yaw, len, width, alpha) => {
        m.position.set(x, y + 0.07, z);
        m.rotation.set(0, yaw, 0);
        m.scale.set(width, 1, len);
        mat.opacity = alpha;
        m.visible = alpha > 0.01;
      },
      dispose: () => {
        m.removeFromParent();
        geo.dispose();
        mat.dispose();
      },
    };
  }

  update(dt: number, camera: THREE.Camera) {
    this.blood.update(dt, camera);
    const ps = this.parts;
    let w = 0;
    for (let i = 0; i < ps.length; i++) {
      const pt = ps[i];
      pt.life -= dt;
      if (pt.life <= 0) continue;
      pt.v.y -= pt.grav * dt;
      pt.v.multiplyScalar(Math.exp(-pt.drag * dt));
      pt.p.addScaledVector(pt.v, dt);
      const f = pt.life / pt.max;
      const sp = pt.v.length();
      if (sp > 0.01) this.q.setFromUnitVectors(this.fwd, this.dir.copy(pt.v).divideScalar(sp));
      else this.q.identity();
      const sz = pt.size * (0.35 + 0.65 * f);
      this.s.set(sz, sz, sz * (1 + Math.min(pt.stretch, sp * pt.stretch * 0.12)));
      this.m4.compose(pt.p, this.q, this.s);
      this.mesh.setMatrixAt(w, this.m4);
      this.mesh.setColorAt(w, this.col.copy(pt.c).multiplyScalar(Math.min(1, f * 1.6)));
      ps[w++] = pt;
    }
    ps.length = w;
    this.mesh.count = w;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
