// What harvesting looks like: wood chips / stone dust / leaves bursting off what you hit, trees that topple and
// leave a stump (the bottom of the tree's own trunk, so it always matches), rocks that break apart. Everything here is temporary decoration in the main scene.
import * as THREE from "three";
import type { Assets } from "../assets/Assets";

interface Bit {
  v: THREE.Vector3;
  life: number;
  spin: THREE.Vector3;
}

export class HarvestFx {
  private bits: { mesh: THREE.InstancedMesh; data: Bit[]; pos: THREE.Vector3[]; rot: THREE.Euler[] } | null = null;
  private falling: { obj: THREE.Object3D; t: number; axis: THREE.Vector3; pivot: THREE.Vector3 }[] = [];
  private stumps = new Map<number, THREE.Object3D>();
  private static CAP = 240;

  constructor(
    private scene: THREE.Scene,
    private assets: Assets,
  ) {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 0.05, 0.11), new THREE.MeshStandardMaterial({ roughness: 0.9 }), HarvestFx.CAP);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(HarvestFx.CAP * 3), 3);
    scene.add(mesh);
    this.bits = { mesh, data: [], pos: [], rot: [] };
  }

  /** A burst of chips at `p` (colour: wood, stone, leaves…). */
  burst(p: THREE.Vector3, color: number, n = 14, power = 3) {
    const b = this.bits!;
    const c = new THREE.Color(color);
    for (let i = 0; i < n && b.data.length < HarvestFx.CAP; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * power, Math.random() * power * 0.9 + 1, (Math.random() - 0.5) * power);
      b.data.push({ v, life: 0.9 + Math.random() * 0.5, spin: new THREE.Vector3(Math.random() * 8, Math.random() * 8, Math.random() * 8) });
      b.pos.push(p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.4, Math.random() * 0.4, (Math.random() - 0.5) * 0.4)));
      b.rot.push(new THREE.Euler(Math.random() * 6, Math.random() * 6, 0));
      b.mesh.setColorAt(b.data.length - 1, c.clone().offsetHSL(0, 0, (Math.random() - 0.5) * 0.15));
    }
    if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
  }

  /**
   * The tree (model `path` at matrix `m`) topples away from `from`; a stump stays until it grows back: the bottom
   * `stumpH` metres of the same model (bamboo: short cut stalks), so bark, colour and girth all match.
   */
  async fell(id: number, path: string, m: THREE.Matrix4, from: THREE.Vector3, stumpH = 0.45) {
    const model = await this.assets.model(path);
    const obj = model.template.clone(true);
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    m.decompose(pos, q, s);
    const pivot = new THREE.Group();
    pivot.position.copy(pos);
    obj.quaternion.copy(q);
    obj.scale.copy(s);
    pivot.add(obj);
    this.scene.add(pivot);
    // fall away from the woodcutter
    const away = new THREE.Vector3(pos.x - from.x, 0, pos.z - from.z).normalize();
    const axis = new THREE.Vector3(away.z, 0, -away.x);
    this.falling.push({ obj: pivot, t: 0, axis, pivot: pos });
    const stump = model.template.clone(true);
    stump.position.copy(pos);
    stump.quaternion.copy(q);
    stump.scale.copy(s);
    // everything above the cut is clipped away (both faces drawn, so the cut reads as a solid trunk end)
    const cut = [new THREE.Plane(new THREE.Vector3(0, -1, 0), pos.y + stumpH)];
    stump.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((mt) => {
        const c = mt.clone();
        c.clippingPlanes = cut;
        c.clipShadows = true;
        c.side = THREE.DoubleSide;
        return c;
      });
      mesh.material = Array.isArray(mesh.material) ? mats : mats[0];
    });
    const holder = new THREE.Group();
    holder.add(stump);
    // the trunk is a hollow shell: close the cut with pale fresh wood, as wide as the trunk is at that height
    stump.updateMatrixWorld(true);
    const cutY = pos.y + stumpH, v = new THREE.Vector3();
    const ring: THREE.Vector3[] = [];
    let bark: THREE.Color | null = null, barkN = 0;
    stump.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const at = mesh.geometry.getAttribute("position");
      let n = 0;
      for (let i = 0; i < at.count; i++) {
        v.fromBufferAttribute(at, i).applyMatrix4(mesh.matrixWorld);
        if (Math.abs(v.y - cutY) < 0.12) {
          ring.push(v.clone());
          n++;
        }
      }
      const mt = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
      if (n > barkN && mt.color) {
        barkN = n;
        bark = mt.color.clone();
      }
    });
    if (ring.length >= 3) {
      const c = ring.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(ring.length);
      const rs = ring.map((p) => Math.hypot(p.x - c.x, p.z - c.z)).sort((a, b) => a - b);
      const r = rs[Math.floor(rs.length * 0.8)];
      if (r > 0.02 && r < 1.5) {
        const wood = new THREE.Color(0xa87a48).lerp(bark ?? new THREE.Color(0x6b4a2b), 0.3);
        const cap = new THREE.Mesh(new THREE.CircleGeometry(r * 0.98, 14), new THREE.MeshStandardMaterial({ color: wood, roughness: 0.95 }));
        cap.rotation.x = -Math.PI / 2;
        cap.position.set(c.x, cutY - 0.005, c.z);
        cap.receiveShadow = true;
        holder.add(cap);
      }
    }
    this.scene.add(holder);
    this.stumps.get(id)?.removeFromParent();
    this.stumps.set(id, holder);
  }

  /** Grown back: the stump goes. */
  regrow(id: number) {
    this.stumps.get(id)?.removeFromParent();
    this.stumps.delete(id);
  }

  update(dt: number) {
    const b = this.bits!;
    const tmp = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
    for (let i = b.data.length - 1; i >= 0; i--) {
      const d = b.data[i];
      d.life -= dt;
      if (d.life <= 0) {
        // swap-remove
        const last = b.data.length - 1;
        b.data[i] = b.data[last];
        b.pos[i] = b.pos[last];
        b.rot[i] = b.rot[last];
        b.data.pop();
        b.pos.pop();
        b.rot.pop();
        continue;
      }
      d.v.y -= 9.8 * dt;
      b.pos[i].addScaledVector(d.v, dt);
      b.rot[i].x += d.spin.x * dt;
      b.rot[i].y += d.spin.y * dt;
    }
    b.data.forEach((d, i) => b.mesh.setMatrixAt(i, tmp.compose(b.pos[i], q.setFromEuler(b.rot[i]), one.setScalar(Math.min(1, d.life * 2)))));
    b.mesh.count = b.data.length;
    b.mesh.instanceMatrix.needsUpdate = true;
    for (let i = this.falling.length - 1; i >= 0; i--) {
      const f = this.falling[i];
      f.t += dt;
      // tip over with gravity (ease-in), then sink away
      const k = Math.min(1, f.t / 1.4);
      f.obj.quaternion.setFromAxisAngle(f.axis, (Math.PI / 2) * k * k);
      if (f.t > 2.2) f.obj.position.y = f.pivot.y - (f.t - 2.2) * 1.5;
      if (f.t > 4) {
        f.obj.removeFromParent();
        this.falling.splice(i, 1);
      }
    }
  }
}
