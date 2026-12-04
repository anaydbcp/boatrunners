// Vietnamese palaces (in the spirit of Huế's citadel): a walled compound entered through a Ngọ Môn-style gate
// tower, a paved courtyard with lotus ponds and lanterns, side halls, and a great hall on a raised stone terrace
// under a double, upturned roof of glazed tiles held up by red lacquered pillars. Built procedurally (the kit
// has no Asian roofs), with kit stairs, banners and props for detail. Static: one group + fixed colliders.
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import { StaticBatch } from "./Builder";
import { mergeStatic } from "./mergeStatic";

const up = new THREE.Vector3(0, 1, 0);

function tileTexture(base: string, line: string) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = base;
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = line;
  for (let i = 0; i < 4; i++) g.fillRect(0, i * 16 + 13, 64, 3); // tile courses
  for (let i = 0; i < 8; i++) g.fillRect(i * 8, 0, 1, 64); // ridges of the round tiles
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const MAT = {
  roofGold: new THREE.MeshStandardMaterial({ map: tileTexture("#d6a32a", "#9a6c12"), roughness: 0.45, metalness: 0.1, side: THREE.DoubleSide }),
  roofGreen: new THREE.MeshStandardMaterial({ map: tileTexture("#3f7a52", "#244a31"), roughness: 0.5, side: THREE.DoubleSide }),
  ridge: new THREE.MeshStandardMaterial({ color: 0x2e6b45, roughness: 0.4 }),
  red: new THREE.MeshStandardMaterial({ color: 0x9c1d18, roughness: 0.55 }),
  lacquer: new THREE.MeshStandardMaterial({ color: 0x5c1a12, roughness: 0.5 }),
  gold: new THREE.MeshStandardMaterial({ color: 0xd9a63a, roughness: 0.35, metalness: 0.5 }),
  stone: new THREE.MeshStandardMaterial({ color: 0x6f675b, roughness: 0.9 }),
  stoneDark: new THREE.MeshStandardMaterial({ color: 0x6e675d, roughness: 0.95 }),
  paving: new THREE.MeshStandardMaterial({ color: 0xb3a58a, roughness: 0.95 }),
  plaster: new THREE.MeshStandardMaterial({ color: 0xe8dcc0, roughness: 0.9 }),
  water: new THREE.MeshStandardMaterial({ color: 0x3f7f86, roughness: 0.1, metalness: 0.1 }),
  lotus: new THREE.MeshStandardMaterial({ color: 0x4f8f3a, roughness: 0.7, side: THREE.DoubleSide }),
  pink: new THREE.MeshStandardMaterial({ color: 0xe88aa8, roughness: 0.6 }),
};

/**
 * Hip roof with upswept eaves and corners (the Vietnamese silhouette): ridge along x.
 * w,d: footprint incl. overhang; h: rise; lift: how far the eaves/corners curl up.
 */
function roof(w: number, d: number, h: number, lift: number, mat: THREE.Material, segs = 28) {
  const nx = segs, nz = Math.max(8, Math.round((segs * d) / w));
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const hw = w / 2, hd = d / 2;
  for (let j = 0; j <= nz; j++)
    for (let i = 0; i <= nx; i++) {
      const x = -hw + (i / nx) * w, z = -hd + (j / nz) * d;
      const edge = Math.min(hd - Math.abs(z), hw - Math.abs(x)); // distance to the nearest eave
      const e = Math.min(1, edge / hd);
      let y = h * Math.pow(e, 0.85); // slightly concave slopes
      const near = 1 - Math.min(1, edge / (hd * 0.35));
      y += lift * near * near; // eaves curl up
      const cx = Math.abs(x) / hw, cz = Math.abs(z) / hd;
      y += lift * 1.6 * Math.pow(Math.min(cx, cz), 6); // the corners sweep up the most
      pos.push(x, y, z);
      uv.push((x / w) * 6, (z / d) * 4);
    }
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, e = c + 1;
      idx.push(a, c, b, b, c, e);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** Ridge beam with curled ends (stylised dragons). */
function ridge(len: number, mat: THREE.Material) {
  const g = new THREE.Group();
  const beam = new THREE.Mesh(new THREE.BoxGeometry(len, 0.35, 0.35), mat);
  g.add(beam);
  for (const s of [-1, 1]) {
    const curl = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.13, 6, 12, Math.PI * 1.3), mat);
    curl.position.set((s * len) / 2, 0.45, 0);
    curl.rotation.set(0, s > 0 ? 0 : Math.PI, Math.PI * 0.15);
    g.add(curl);
  }
  // a pearl between two dragons at the centre of the great hall's ridge
  const pearl = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), MAT.gold);
  pearl.position.y = 0.45;
  g.add(pearl);
  return g;
}

export interface PalaceSpec {
  name: string;
  x: number;
  z: number;
  y: number;
  yaw: number;
  /** compound size (x along the front, z depth) */
  w: number;
  d: number;
}

export class Palace {
  readonly group = new THREE.Group();
  private body: ReturnType<Physics["world"]["createRigidBody"]> | null = null;
  /** world-space spots for the courtyard market and the notice board */
  readonly spots: { market: THREE.Vector3; board: THREE.Vector3; lanterns: THREE.Vector3[] };

  constructor(
    private spec: PalaceSpec,
    private physics: Physics,
  ) {
    this.group.name = `palace:${spec.name}`;
    this.group.position.set(spec.x, spec.y, spec.z);
    this.group.rotation.y = spec.yaw;
    const L = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyAxisAngle(up, spec.yaw).add(new THREE.Vector3(spec.x, spec.y, spec.z));
    this.spots = { market: L(-14, 0, 8), board: L(13, 0, 12), lanterns: [] };
  }

  private boxes: { c: THREE.Vector3; h: THREE.Vector3 }[] = [];
  private add(o: THREE.Object3D) {
    o.traverse((c) => {
      const m = c as THREE.Mesh;
      if (m.isMesh) m.castShadow = m.receiveShadow = true;
    });
    this.group.add(o);
    return o;
  }
  private box(w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, collide = true) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y + h / 2, z);
    this.add(m);
    if (collide) this.boxes.push({ c: new THREE.Vector3(x, y + h / 2, z), h: new THREE.Vector3(w / 2, h / 2, d / 2) });
    return m;
  }

  /**
   * A kit model placed at (x, z) in the compound: scaled so its length (x) is `len` (or uniformly by `scale`),
   * keeping its height/depth proportions at a 14× blow-up, bottom on the ground.
   */
  private async piece(assets: Assets, path: string, x: number, z: number, len: number, yaw: number, scale = 14) {
    const o = await assets.instance(path);
    const box = new THREE.Box3().setFromObject(o);
    const size = box.getSize(new THREE.Vector3());
    const sx = len > 0 ? len / size.x : scale;
    o.scale.set(sx, scale, len > 0 ? scale : scale);
    const holder = new THREE.Group();
    holder.add(o);
    const c = box.getCenter(new THREE.Vector3());
    o.position.set(-c.x * sx, -box.min.y * scale - 0.3, -c.z * scale);
    holder.position.set(x, 0, z);
    holder.rotation.y = yaw;
    this.add(holder);
  }

  /** A hall: stone terrace, red pillars, lacquered walls with doors, one or two roof tiers. */
  private hall(cx: number, cz: number, w: number, d: number, base: number, tiers: number, roofMat: THREE.Material, pillarsX: number, pillarsZ: number) {
    // terrace + front steps
    this.box(w + 4, base, d + 4, cx, 0, cz, MAT.stone);
    for (let s = 0; s < Math.ceil(base / 0.3); s++) this.box(6, base - s * 0.3, 0.45, cx, 0, cz + (d + 4) / 2 + 0.22 + s * 0.45, MAT.stoneDark, false);
    const wallH = 4.2;
    // pillars (one instanced mesh)
    const pil = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.28, 0.32, wallH, 10), MAT.red, pillarsX * pillarsZ);
    let k = 0;
    const mtx = new THREE.Matrix4();
    for (let i = 0; i < pillarsX; i++)
      for (let j = 0; j < pillarsZ; j++) {
        const px = cx - w / 2 + (i / (pillarsX - 1)) * w, pz = cz - d / 2 + (j / (pillarsZ - 1)) * d;
        pil.setMatrixAt(k++, mtx.makeTranslation(px, base + wallH / 2, pz));
      }
    this.add(pil);
    // walls set back inside the front colonnade; doors of gold lattice in the middle
    this.box(w - 1.5, wallH, 0.3, cx, base, cz - d / 2 + 0.2, MAT.lacquer);
    this.box(0.3, wallH, d - 2.5, cx - w / 2 + 0.2, base, cz - 0.5, MAT.lacquer);
    this.box(0.3, wallH, d - 2.5, cx + w / 2 - 0.2, base, cz - 0.5, MAT.lacquer);
    const front = cz + d / 2 - 2.2;
    const doorW = 3.2;
    this.box((w - 1.5 - doorW) / 2, wallH, 0.3, cx - (doorW + (w - 1.5 - doorW) / 2) / 2, base, front, MAT.lacquer);
    this.box((w - 1.5 - doorW) / 2, wallH, 0.3, cx + (doorW + (w - 1.5 - doorW) / 2) / 2, base, front, MAT.lacquer);
    this.box(doorW, 0.9, 0.3, cx, base + wallH - 0.9, front, MAT.gold, false);
    // a gilded board above the door with the hall's name (blank: the calligraphy is in your imagination)
    this.box(2.2, 0.7, 0.1, cx, base + wallH + 0.15, cz + d / 2 + 0.1, MAT.gold, false);
    // roof tiers
    let y = base + wallH;
    for (let t = 0; t < tiers; t++) {
      const s = t === 0 ? 1 : 0.62;
      const r = roof((w + 5) * s, (d + 5) * s, (t === tiers - 1 ? 3.4 : 1.6) * (0.9 + 0.1 * s), 0.9, roofMat);
      r.position.set(cx, y, cz);
      this.add(r);
      if (t === tiers - 1) {
        const rd = ridge((w + 5) * s - (d + 5) * s * 0.9, MAT.ridge);
        rd.position.set(cx, y + 3.4 * (0.9 + 0.1 * s), cz);
        this.add(rd);
      } else {
        // the clerestory between tiers
        this.box(w * 0.6, 1.4, d * 0.6, cx, y + 0.6, cz, MAT.lacquer, false);
      }
      y += t === 0 ? 2 : 0;
    }
  }

  async build(assets: Assets) {
    const { w, d } = this.spec;
    // courtyard paving and the outer wall (gap for the gate)
    const pave = new THREE.Mesh(new THREE.PlaneGeometry(w, d), MAT.paving);
    pave.rotation.x = -Math.PI / 2;
    pave.position.y = 0.04;
    pave.receiveShadow = true;
    this.group.add(pave);
    // the citadel walls: Quaternius castle pieces (RTS scale) blown up to full size — stone walls with towers,
    // a gatehouse with a portcullis on the front, round-roofed towers at the corners
    const hw = w / 2, hd = d / 2;
    await Promise.all([
      this.piece(assets, "castle/wall_towers_door.glb", 0, hd, 28, 0),
      this.piece(assets, "castle/stone_wall_towers.glb", -(14 + (hw - 14) / 2), hd, hw - 14, 0),
      this.piece(assets, "castle/stone_wall_towers.glb", 14 + (hw - 14) / 2, hd, hw - 14, 0),
      this.piece(assets, "castle/stone_wall_towers.glb", -hw / 2, -hd, hw, 0),
      this.piece(assets, "castle/stone_wall_towers.glb", hw / 2, -hd, hw, 0),
      this.piece(assets, "castle/stone_wall_towers.glb", -hw, -hd / 2, hd, Math.PI / 2),
      this.piece(assets, "castle/stone_wall_towers.glb", -hw, hd / 2, hd, Math.PI / 2),
      this.piece(assets, "castle/stone_wall_towers.glb", hw, -hd / 2, hd, Math.PI / 2),
      this.piece(assets, "castle/stone_wall_towers.glb", hw, hd / 2, hd, Math.PI / 2),
      ...[[-hw, -hd], [hw, -hd], [-hw, hd], [hw, hd]].map(([x, z]) => this.piece(assets, "castle/stone_tower.glb", x, z, 0, 0, 13)),
    ]);
    // wall colliders (the gatehouse leaves a 5 m passage)
    const WH = 8, T = 3.6;
    this.boxes.push({ c: new THREE.Vector3(0, WH / 2, -hd), h: new THREE.Vector3(hw, WH / 2, T / 2) });
    this.boxes.push({ c: new THREE.Vector3(-hw, WH / 2, 0), h: new THREE.Vector3(T / 2, WH / 2, hd) });
    this.boxes.push({ c: new THREE.Vector3(hw, WH / 2, 0), h: new THREE.Vector3(T / 2, WH / 2, hd) });
    for (const s of [-1, 1]) this.boxes.push({ c: new THREE.Vector3(s * (2 + (hw - 2) / 2), WH / 2, hd), h: new THREE.Vector3((hw - 2) / 2, WH / 2, T / 2) });
    const gz = hd;

    // the great hall (two tiers, gold tiles) and two side halls (green tiles)
    this.hall(0, -d / 2 + 15, 22, 12, 1.5, 2, MAT.roofGold, 6, 4);
    this.hall(-w / 2 + 11, -2, 12, 8, 0.8, 1, MAT.roofGreen, 4, 3);
    this.hall(w / 2 - 11, -2, 12, 8, 0.8, 1, MAT.roofGreen, 4, 3);

    // processional way and two lotus ponds
    this.box(5, 0.12, d / 2, 0, 0, d / 4 - 2, MAT.stoneDark, false);
    for (const s of [-1, 1]) {
      this.box(10, 0.4, 7, s * 10, 0, 12, MAT.stone, false);
      const water = new THREE.Mesh(new THREE.PlaneGeometry(9, 6), MAT.water);
      water.rotation.x = -Math.PI / 2;
      water.position.set(s * 10, 0.42, 12);
      this.group.add(water);
      for (let i = 0; i < 9; i++) {
        const pad = new THREE.Mesh(new THREE.CircleGeometry(0.35 + (i % 3) * 0.1, 10), MAT.lotus);
        pad.rotation.x = -Math.PI / 2;
        pad.position.set(s * 10 + Math.cos(i * 2.4) * 3.2 * ((i % 4) / 4 + 0.3), 0.44, 12 + Math.sin(i * 1.7) * 2.2);
        this.group.add(pad);
        if (i % 3 === 0) {
          const bloom = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.3, 6), MAT.pink);
          bloom.position.set(pad.position.x, 0.6, pad.position.z);
          this.group.add(bloom);
        }
      }
    }

    // kit details: banners on the gate, lanterns along the way, crates and stalls of the trading hub
    const batch = new StaticBatch(assets);
    for (const s of [-1, 1]) {
      batch.add("props/Banner_1", new THREE.Vector3(s * 9, 4.2, gz + 2.4), 0, 1.6);
      batch.add("props/Banner_2", new THREE.Vector3(s * 4.2, 4.6, gz + 2.4), 0, 1.3);
    }
    for (const z of [-8, 4, 18]) for (const s of [-1, 1]) {
      batch.add("props/Torch_Metal", new THREE.Vector3(s * 3.6, 0, z), 0, 1.3);
      this.spots.lanterns.push(new THREE.Vector3(s * 3.6, 2, z).applyAxisAngle(up, this.spec.yaw).add(this.group.position));
    }
    batch.add("props/Stall_Empty", new THREE.Vector3(-14, 0, 8), Math.PI / 2, 1);
    batch.add("props/Stall_Cart_Empty", new THREE.Vector3(-14, 0, 2), Math.PI / 2, 1);
    batch.add("props/FarmCrate_Apple", new THREE.Vector3(-12, 0, 10.5), 0.3, 1);
    batch.add("props/Barrel", new THREE.Vector3(-16.5, 0, 11), 0, 1);
    batch.add("props/Crate_Wooden", new THREE.Vector3(-16.5, 0, 5), 0.2, 1);
    try {
      this.group.add(await batch.build("palace-props"));
    } catch (e) {
      console.warn("[palace] props", e);
    }

    mergeStatic(this.group); // dozens of pieces → a few draw calls
    // colliders
    this.group.updateMatrixWorld(true);
    this.body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    const q = new THREE.Quaternion().setFromAxisAngle(up, this.spec.yaw);
    for (const b of this.boxes) {
      const c = b.c.clone().applyQuaternion(q).add(this.group.position);
      this.physics.world.createCollider(R.ColliderDesc.cuboid(b.h.x, b.h.y, b.h.z).setTranslation(c.x, c.y, c.z).setRotation(q), this.body);
    }
  }

  dispose() {
    this.group.removeFromParent();
    if (this.body) this.physics.world.removeRigidBody(this.body);
  }
}
