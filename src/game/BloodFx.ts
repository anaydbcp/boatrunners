// Blood: what a blow that lands on flesh looks like. Droplets fly off along the cut (stretched by their speed,
// wet and lit like the rest of the world) and fall; where they land they leave small splats, and a bigger splash
// lands behind whoever was hit. A fine mist puffs out at the wound. A killing blow leaves a pool spreading under
// the body. Splats darken as they dry and fade away after a while. The drowned bleed a murky green-black ichor.
import * as THREE from "three";

/** Per-instance opacity for an instanced material (attribute `aAlpha`). */
function withInstanceAlpha<M extends THREE.Material>(m: M, key: string): M {
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = "attribute float aAlpha;\nvarying float vAlpha;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvAlpha = aAlpha;");
    sh.fragmentShader = "varying float vAlpha;\n" + sh.fragmentShader.replace("#include <alphamap_fragment>", "#include <alphamap_fragment>\ndiffuseColor.a *= vAlpha;");
  };
  m.customProgramCacheKey = () => key;
  return m;
}

/** A splat's shape: a ragged blob with a few satellite drops (white, in alpha), drawn once. */
function splatTexture(seed: number) {
  const S = 128;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  let r = seed;
  const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  const blob = (x: number, y: number, rad: number, a: number) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, `rgba(255,255,255,${a})`);
    gr.addColorStop(0.7, `rgba(255,255,255,${a * 0.9})`);
    gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr;
    g.beginPath();
    g.arc(x, y, rad, 0, Math.PI * 2);
    g.fill();
  };
  // the body of it: overlapping lobes round the middle
  for (let i = 0; i < 9; i++) {
    const a = rnd() * Math.PI * 2, d = rnd() * S * 0.12;
    blob(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, S * (0.14 + rnd() * 0.12), 0.95);
  }
  // flicked-out drops and short streaks
  for (let i = 0; i < 14; i++) {
    const a = rnd() * Math.PI * 2, d = S * (0.25 + rnd() * 0.2);
    blob(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, S * (0.015 + rnd() * 0.035), 1);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A soft round puff (the mist). */
function puffTexture() {
  const S = 64;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, "rgba(255,255,255,0.9)");
  gr.addColorStop(0.5, "rgba(255,255,255,0.4)");
  gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, S, S);
  return new THREE.CanvasTexture(c);
}

interface Drop {
  p: THREE.Vector3;
  v: THREE.Vector3;
  life: number;
  size: number;
  /** where it lands (null: over water, it just falls away) */
  ground: number | null;
  c: THREE.Color;
}
interface Puff {
  p: THREE.Vector3;
  v: THREE.Vector3;
  life: number;
  max: number;
  size: number;
  c: THREE.Color;
}
interface Splat {
  p: THREE.Vector3;
  yaw: number;
  /** full size (x, z), seconds to spread to it, age, how long it stays */
  sx: number;
  sz: number;
  grow: number;
  age: number;
  life: number;
  c: THREE.Color;
  tex: number;
}

/** Fresh blood and the drowned's ichor. */
export const BLOOD_RED = 0x7a0909, ICHOR = 0x24402a;

export class BloodFx {
  private static DROPS = 360;
  private static PUFFS = 80;
  private static SPLATS = 120;
  private drops: Drop[] = [];
  private puffs: Puff[] = [];
  private splats: Splat[] = [];
  private dropMesh: THREE.InstancedMesh;
  private puffMesh: THREE.InstancedMesh;
  private puffAlpha: THREE.InstancedBufferAttribute;
  /** splats come in two shapes (two meshes, one texture each) */
  private splatMeshes: { mesh: THREE.InstancedMesh; alpha: THREE.InstancedBufferAttribute }[] = [];
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private fwd = new THREE.Vector3(0, 0, 1);
  private tmp = new THREE.Vector3();
  private col = new THREE.Color();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene) {
    // droplets: small wet beads (lit, a little glossy)
    const dropMat = new THREE.MeshStandardMaterial({ roughness: 0.25, metalness: 0 });
    this.dropMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 6, 4), dropMat, BloodFx.DROPS);
    this.dropMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(BloodFx.DROPS * 3), 3);
    this.dropMesh.count = 0;
    this.dropMesh.frustumCulled = false;
    scene.add(this.dropMesh);
    // mist: soft camera-facing puffs, fading out
    // (lit like everything else, so it doesn't glow at night)
    const puffMat = withInstanceAlpha(new THREE.MeshLambertMaterial({ map: puffTexture(), transparent: true, depthWrite: false }), "blood-puff");
    this.puffMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), puffMat, BloodFx.PUFFS);
    this.puffMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(BloodFx.PUFFS * 3), 3);
    this.puffAlpha = new THREE.InstancedBufferAttribute(new Float32Array(BloodFx.PUFFS), 1);
    this.puffMesh.geometry.setAttribute("aAlpha", this.puffAlpha);
    this.puffMesh.count = 0;
    this.puffMesh.frustumCulled = false;
    this.puffMesh.renderOrder = 3;
    scene.add(this.puffMesh);
    // splats: flat on the ground, wet (glossy), drawn over it without fighting it
    for (const seed of [7, 4242]) {
      const mat = withInstanceAlpha(
        new THREE.MeshStandardMaterial({ map: splatTexture(seed), transparent: true, depthWrite: false, roughness: 0.3, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }),
        "blood-splat",
      );
      const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
      const mesh = new THREE.InstancedMesh(geo, mat, BloodFx.SPLATS);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(BloodFx.SPLATS * 3), 3);
      const alpha = new THREE.InstancedBufferAttribute(new Float32Array(BloodFx.SPLATS), 1);
      geo.setAttribute("aAlpha", alpha);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      mesh.renderOrder = 2;
      scene.add(mesh);
      this.splatMeshes.push({ mesh, alpha });
    }
  }

  /**
   * A blow lands at `p` (the wound), struck along `dir` (horizontal). `ground`: the height of the ground under
   * the one hit (null over water: no splats). `amount` 1 = an ordinary cut; a counter or a killing blow more.
   */
  spill(p: THREE.Vector3, dir: THREE.Vector3, ground: number | null, amount = 1, color = BLOOD_RED) {
    const base = new THREE.Color(color);
    const n = Math.round(16 * amount);
    for (let i = 0; i < n; i++) {
      // mostly onward with the blade, fanned out and thrown up a little
      const v = new THREE.Vector3((Math.random() - 0.5) * 1.6, Math.random() * 1.1 + 0.2, (Math.random() - 0.5) * 1.6);
      v.addScaledVector(dir, 1.3 + Math.random()).normalize().multiplyScalar(2.2 + Math.random() * 3.8 * Math.min(1.6, amount));
      if (this.drops.length >= BloodFx.DROPS) this.drops.shift();
      this.drops.push({
        p: p.clone().add(this.tmp.set((Math.random() - 0.5) * 0.15, (Math.random() - 0.5) * 0.2, (Math.random() - 0.5) * 0.15)),
        v,
        life: 1.6,
        size: 0.0035 + Math.random() * 0.006,
        ground,
        c: base.clone().offsetHSL(0, 0, (Math.random() - 0.5) * 0.06),
      });
    }
    // a fine mist from the wound
    for (let i = 0; i < Math.round(4 * amount); i++) {
      if (this.puffs.length >= BloodFx.PUFFS) this.puffs.shift();
      const v = dir.clone().multiplyScalar(0.6 + Math.random() * 0.8).add(this.tmp.set((Math.random() - 0.5) * 0.5, Math.random() * 0.4, (Math.random() - 0.5) * 0.5));
      this.puffs.push({ p: p.clone(), v, life: 0.3 + Math.random() * 0.2, max: 0.5, size: 0.14 + Math.random() * 0.12, c: base.clone().multiplyScalar(0.75) });
    }
    // the splash that lands behind them
    if (ground !== null) {
      const d = 0.5 + Math.random() * 0.8;
      this.splat(new THREE.Vector3(p.x + dir.x * d, ground, p.z + dir.z * d), 0.35 + 0.25 * Math.min(2, amount), 0.25, 14, base, Math.atan2(dir.x, dir.z), 1.6);
    }
  }

  /** A pool spreading out under a body (over `grow` seconds). */
  pool(p: THREE.Vector3, ground: number, color = BLOOD_RED, size = 1.5) {
    this.splat(new THREE.Vector3(p.x, ground, p.z), size, 2.5, 26, new THREE.Color(color).multiplyScalar(0.85), Math.random() * 6.28, 1.15);
  }

  private splat(p: THREE.Vector3, size: number, grow: number, life: number, c: THREE.Color, yaw = Math.random() * 6.28, stretch = 1) {
    if (this.splats.length >= BloodFx.SPLATS * 2) this.splats.shift();
    this.splats.push({ p: p.clone().setY(p.y + 0.015 + Math.random() * 0.01), yaw, sx: size, sz: size * stretch, grow, age: 0, life, c: c.clone(), tex: Math.random() < 0.5 ? 0 : 1 });
  }

  update(dt: number, camera: THREE.Camera) {
    // droplets: fly, fall, and leave a little splat where they land
    let w = 0;
    for (const d of this.drops) {
      d.life -= dt;
      d.v.y -= 16 * dt;
      d.v.multiplyScalar(Math.exp(-0.6 * dt));
      d.p.addScaledVector(d.v, dt);
      if (d.ground !== null && d.p.y <= d.ground) {
        if (Math.random() < 0.55) this.splat(this.tmp.set(d.p.x, d.ground, d.p.z), d.size * 14 + Math.random() * 0.07, 0.08, 9 + Math.random() * 5, d.c);
        continue;
      }
      if (d.life <= 0) continue;
      const sp = d.v.length();
      if (sp > 0.01) this.q.setFromUnitVectors(this.fwd, this.tmp.copy(d.v).divideScalar(sp));
      this.s.set(d.size, d.size, d.size * (1.5 + Math.min(5, sp * 0.7)));
      this.m4.compose(d.p, this.q, this.s);
      this.dropMesh.setMatrixAt(w, this.m4);
      this.dropMesh.setColorAt(w, d.c);
      this.drops[w++] = d;
    }
    this.drops.length = w;
    this.dropMesh.count = w;
    this.dropMesh.instanceMatrix.needsUpdate = true;
    if (this.dropMesh.instanceColor) this.dropMesh.instanceColor.needsUpdate = true;

    // mist: swells and fades, always facing you
    w = 0;
    for (const pf of this.puffs) {
      pf.life -= dt;
      if (pf.life <= 0) continue;
      pf.p.addScaledVector(pf.v, dt);
      pf.v.multiplyScalar(Math.exp(-3 * dt));
      const f = pf.life / pf.max;
      const sz = pf.size * (1.8 - f);
      this.s.set(sz, sz, sz);
      this.m4.compose(pf.p, camera.quaternion, this.s);
      this.puffMesh.setMatrixAt(w, this.m4);
      this.puffMesh.setColorAt(w, pf.c);
      this.puffAlpha.setX(w, 0.32 * f);
      this.puffs[w++] = pf;
    }
    this.puffs.length = w;
    this.puffMesh.count = w;
    this.puffMesh.instanceMatrix.needsUpdate = true;
    if (this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true;
    this.puffAlpha.needsUpdate = true;

    // splats: spread out quickly, darken as they dry, fade at the end
    const counts = [0, 0];
    w = 0;
    for (const sp of this.splats) {
      sp.age += dt;
      if (sp.age >= sp.life) continue;
      this.splats[w++] = sp;
      const sm = this.splatMeshes[sp.tex];
      const i = counts[sp.tex];
      if (i >= BloodFx.SPLATS) continue;
      counts[sp.tex]++;
      const g = Math.min(1, sp.age / sp.grow);
      const k = 1 - (1 - g) * (1 - g);
      this.q.setFromAxisAngle(this.up, sp.yaw);
      this.s.set(sp.sx * k, 1, sp.sz * k);
      this.m4.compose(sp.p, this.q, this.s);
      sm.mesh.setMatrixAt(i, this.m4);
      const dry = Math.min(1, sp.age / 8);
      sm.mesh.setColorAt(i, this.col.copy(sp.c).multiplyScalar(1 - 0.45 * dry));
      sm.alpha.setX(i, 0.92 * Math.min(1, (sp.life - sp.age) / 3));
    }
    this.splats.length = w;
    for (const [t, sm] of this.splatMeshes.entries()) {
      sm.mesh.count = counts[t];
      sm.mesh.instanceMatrix.needsUpdate = true;
      if (sm.mesh.instanceColor) sm.mesh.instanceColor.needsUpdate = true;
      sm.alpha.needsUpdate = true;
    }
  }
}
