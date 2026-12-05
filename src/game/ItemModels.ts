// A physical 3D model for every item: Quaternius props where the kit has one (sword, axe, pickaxe, rope, scroll,
// coin…), small procedural meshes for the rest. The same model is what you hold in your hands (first person and on
// other players) and what's rendered into the item's icon, so icons always look like the thing itself.
// Convention: grip at the origin, the item's length along +y, real-world size in metres.
import * as THREE from "three";
import type { Assets } from "../assets/Assets";
import { ITEMS, type ItemId } from "../../shared/items";
import { makeThungChai } from "../boats/ThungChai";

const M = (color: number, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...extra });
const WOOD = M(0x7a5532), DARKWOOD = M(0x4a321e), IRON = M(0x8e939a, { metalness: 0.6, roughness: 0.35 }), BRASS = M(0xc9a043, { metalness: 0.7, roughness: 0.3 });
const ROPE = M(0xc2a36b), PAPER = M(0xeadcb4, { roughness: 0.95 }), LEAF = M(0x5f9a3c), BAMBOO = M(0x9cbf4a);

function mesh(g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const o = new THREE.Mesh(g, m);
  o.position.set(x, y, z);
  o.rotation.set(rx, ry, rz);
  return o;
}
function group(...children: THREE.Object3D[]) {
  const g = new THREE.Group();
  g.add(...children);
  return g;
}
const cyl = (r: number, h: number, seg = 8) => new THREE.CylinderGeometry(r, r, h, seg);

/** A fish: body, tail and fin, coloured per species. */
function fish(len: number, body: number, belly: number, opts: { whiskers?: boolean; slim?: boolean } = {}) {
  const g = new THREE.Group();
  const b = mesh(new THREE.SphereGeometry(0.5, 14, 10), M(body, { roughness: 0.4 }));
  b.scale.set(opts.slim ? 0.18 : 0.26, 1, opts.slim ? 0.16 : 0.22);
  const under = mesh(new THREE.SphereGeometry(0.5, 12, 8), M(belly, { roughness: 0.5 }), 0, 0, 0.02);
  under.scale.set(0.2, 0.9, 0.18);
  const tail = mesh(new THREE.ConeGeometry(0.16, 0.25, 4), M(body), 0, -0.55, 0, Math.PI);
  tail.scale.z = 0.25;
  const fin = mesh(new THREE.ConeGeometry(0.08, 0.2, 3), M(body), -0.1, 0.05, 0, 0, 0, Math.PI / 2);
  fin.scale.z = 0.2;
  const eye = mesh(new THREE.SphereGeometry(0.03, 6, 4), M(0x111111), 0.07, 0.34, 0.07);
  g.add(b, under, tail, fin, eye);
  if (opts.whiskers) for (const s of [-1, 1]) g.add(mesh(cyl(0.006, 0.22, 4), M(0x222222), s * 0.07, 0.5, 0.05, 0, 0, s * 0.6));
  g.scale.setScalar(len);
  return g;
}

function compassModel() {
  const g = new THREE.Group();
  const caseM = mesh(new THREE.CylinderGeometry(0.045, 0.048, 0.018, 24), BRASS);
  g.add(caseM);
  // face: only N E S W, as the card asked
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const x = c.getContext("2d")!;
  x.fillStyle = "#efe6cf";
  x.beginPath();
  x.arc(128, 128, 126, 0, Math.PI * 2);
  x.fill();
  x.strokeStyle = "#5a4a30";
  x.lineWidth = 4;
  x.stroke();
  x.fillStyle = "#2b2116";
  x.font = "bold 46px Georgia, serif";
  x.textAlign = "center";
  x.textBaseline = "middle";
  const lbl: [string, number, number][] = [["N", 128, 34], ["E", 222, 128], ["S", 128, 222], ["W", 34, 128]];
  for (const [t, px, py] of lbl) x.fillText(t, px, py);
  const face = mesh(new THREE.CircleGeometry(0.042, 32), new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(c), roughness: 0.6 }), 0, 0.0095, 0, -Math.PI / 2);
  (face.material as THREE.MeshStandardMaterial).map!.colorSpace = THREE.SRGBColorSpace;
  // the face is printed on the case: it stays put in your hand, and only the needle turns to north
  g.add(face);
  // the needle: red tip to north (rotated each frame by its owner)
  const needle = new THREE.Group();
  needle.name = "needle";
  const red = mesh(new THREE.ConeGeometry(0.007, 0.034, 4), M(0xc8261e, { emissive: 0x400000 }), 0, 0, -0.017, -Math.PI / 2);
  const white = mesh(new THREE.ConeGeometry(0.007, 0.034, 4), M(0xf2f2f2), 0, 0, 0.017, Math.PI / 2);
  needle.add(red, white, mesh(cyl(0.004, 0.004), BRASS));
  needle.position.y = 0.013;
  g.add(needle);
  const glass = mesh(new THREE.CircleGeometry(0.044, 24), new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.12, roughness: 0.05 }), 0, 0.016, 0, -Math.PI / 2);
  g.add(glass);
  // held resting on the fingertips, clear of the palm: the grip point is well under the case (closer and the
  // thumb pokes up through the face)
  g.position.set(0, 0.06, -0.03);
  return group(g);
}

/** The map: a parchment sheet; its texture is swapped for the live map by whoever holds it. */
function mapModel() {
  // held by its bottom-right corner: the sheet sits up and to the left of the grip
  const sheet = mesh(new THREE.PlaneGeometry(0.4, 0.4), M(0xe9dcb8, { roughness: 0.95, side: THREE.DoubleSide }), -0.17, 0.19, 0);
  sheet.name = "sheet";
  const rollT = mesh(cyl(0.011, 0.41), M(0xd8c79a), -0.17, 0.39, -0.006, 0, 0, Math.PI / 2);
  const rollB = mesh(cyl(0.011, 0.41), M(0xd8c79a), -0.17, -0.01, -0.006, 0, 0, Math.PI / 2);
  return group(sheet, rollT, rollB);
}

const BUILDERS: Partial<Record<ItemId, (a: Assets) => Promise<THREE.Object3D> | THREE.Object3D>> = {
  compass: compassModel,
  map: mapModel,
  binoculars: () => {
    const body = M(0x2b2b2b, { roughness: 0.5 });
    return group(mesh(cyl(0.028, 0.12, 12), body, -0.036, 0, 0, Math.PI / 2), mesh(cyl(0.028, 0.12, 12), body, 0.036, 0, 0, Math.PI / 2), mesh(new THREE.BoxGeometry(0.04, 0.02, 0.05), BRASS), mesh(cyl(0.031, 0.02, 12), BRASS, -0.036, 0, -0.06, Math.PI / 2), mesh(cyl(0.031, 0.02, 12), BRASS, 0.036, 0, -0.06, Math.PI / 2));
  },
  fishing_rod: () => group(mesh(new THREE.CylinderGeometry(0.006, 0.016, 2.1, 6), WOOD, 0, 0.95, 0), mesh(cyl(0.03, 0.02, 10), DARKWOOD, 0.03, 0.12, 0, 0, 0, Math.PI / 2), mesh(cyl(0.02, 0.16), DARKWOOD, 0, -0.05, 0)),
  bamboo_rod: () => group(mesh(new THREE.CylinderGeometry(0.008, 0.02, 2.3, 6), BAMBOO, 0, 1.05, 0), ...[0.3, 0.7, 1.1, 1.5].map((y) => mesh(cyl(0.02, 0.012), M(0x7a9a36), 0, y, 0)), mesh(cyl(0.03, 0.02, 10), DARKWOOD, 0.03, 0.12, 0, 0, 0, Math.PI / 2)),
  lantern: () => {
    const g = group(mesh(new THREE.BoxGeometry(0.12, 0.16, 0.12), M(0x2a2a2a, { metalness: 0.5 }), 0, 0.12, 0), mesh(new THREE.BoxGeometry(0.1, 0.13, 0.1), M(0xffc060, { emissive: 0xff9a30, emissiveIntensity: 1.6 }), 0, 0.12, 0), mesh(new THREE.ConeGeometry(0.09, 0.06, 4), M(0x2a2a2a), 0, 0.23, 0, 0, Math.PI / 4), mesh(new THREE.TorusGeometry(0.03, 0.006, 4, 12), M(0x2a2a2a), 0, 0.28, 0));
    return g;
  },
  hammer: () => group(mesh(cyl(0.014, 0.34), WOOD, 0, 0.17, 0), mesh(new THREE.BoxGeometry(0.14, 0.05, 0.05), IRON, 0, 0.34, 0)),
  sickle: () => group(mesh(cyl(0.015, 0.16), WOOD, 0, 0.08, 0), mesh(new THREE.TorusGeometry(0.1, 0.012, 4, 16, Math.PI * 1.1), IRON, 0.08, 0.2, 0, 0, 0, -0.4)),
  spear: () => group(mesh(cyl(0.016, 1.9), WOOD, 0, 0.6, 0), mesh(new THREE.ConeGeometry(0.035, 0.22, 4), IRON, 0, 1.66, 0), mesh(cyl(0.022, 0.05), ROPE, 0, 1.54, 0)),
  sword: (a) => asset(a, "props/Sword_Bronze", 0.78),
  axe: (a) => asset(a, "props/Axe_Bronze", 0.6),
  pickaxe: (a) => asset(a, "props/Pickaxe_Bronze", 0.6),
  sail: () => {
    const s = new THREE.Shape();
    s.moveTo(0, 0);
    s.lineTo(0, 0.5);
    s.lineTo(0.3, 0);
    s.lineTo(0, 0);
    return group(mesh(new THREE.ShapeGeometry(s), M(0xe8dcc0, { side: THREE.DoubleSide }), 0.02, 0, 0), mesh(cyl(0.012, 0.55), WOOD, 0, 0.27, 0));
  },
  sailboat: async (a) => {
    const g = await asset(a, "pirate/sail_boat.glb", 0.5);
    return g;
  },
  basket_boat: () => {
    const b = makeThungChai();
    b.scale.setScalar(0.06);
    return group(b); // (the holder's own scale is driven by the viewmodel)
  },
  // materials
  wood: () => group(...[-0.05, 0.05, 0].map((x, i) => mesh(cyl(0.045, 0.4, 8), WOOD, x, i === 2 ? 0.08 : 0, 0, Math.PI / 2, 0, 0.2 * i))),
  stone: () => mesh(new THREE.DodecahedronGeometry(0.1, 0), M(0x8c8a84, { flatShading: true })),
  iron_ore: () => group(mesh(new THREE.DodecahedronGeometry(0.1, 0), M(0x3a3634, { flatShading: true })), ...[[0.06, 0.03, 0.05], [-0.04, 0.06, 0.04], [0.02, -0.05, 0.07]].map(([x, y, z]) => mesh(new THREE.OctahedronGeometry(0.025), M(0xc0682a, { metalness: 0.4 }), x, y, z))),
  iron_ingot: () => mesh(new THREE.BoxGeometry(0.18, 0.05, 0.08), IRON),
  // a little pyramid of shot, as stacked by a ship's gun
  cannonball: () => group(...[[-0.055, 0, 0.03], [0.055, 0, 0.03], [0, 0, -0.065], [0, 0.085, 0]].map(([x, y, z]) => mesh(new THREE.SphereGeometry(0.06, 16, 12), M(0x2b2b2e, { metalness: 0.6, roughness: 0.45 }), x, y, z))),
  hook: () => group(mesh(new THREE.TorusGeometry(0.04, 0.006, 4, 16, Math.PI * 1.4), IRON, 0, 0, 0, 0, 0, Math.PI * 0.8), mesh(cyl(0.006, 0.1), IRON, 0.04, 0.05, 0)),
  fiber: () => group(...Array.from({ length: 9 }, (_, i) => mesh(cyl(0.006, 0.3, 3), LEAF, (i % 3) * 0.015 - 0.015, 0, Math.floor(i / 3) * 0.015 - 0.015, 0, 0, (i - 4) * 0.05)), mesh(cyl(0.03, 0.03), ROPE)),
  rope: (a) => asset(a, "props/Rope_1", 0.3),
  paper: (a) => asset(a, "props/Scroll_1", 0.3),
  bamboo: () => group(...[-0.03, 0.03].map((x) => mesh(cyl(0.025, 0.6, 8), BAMBOO, x, 0, 0, 0, 0, x)), ...[-0.15, 0.1].map((y) => mesh(cyl(0.028, 0.02), M(0x7a9a36), -0.03, y, 0))),
  berries: () => group(...Array.from({ length: 7 }, (_, i) => mesh(new THREE.SphereGeometry(0.028, 8, 6), M(0x3d3fa8, { roughness: 0.35 }), Math.cos(i) * 0.03, (i % 3) * 0.025, Math.sin(i) * 0.03)), mesh(new THREE.SphereGeometry(0.03, 6, 4), LEAF, 0, 0.07, 0)),
  coconut: () => group(mesh(new THREE.SphereGeometry(0.1, 12, 10), M(0x6b4524, { roughness: 1 })), mesh(new THREE.CircleGeometry(0.01, 6), M(0x2a1a0e), 0, 0.02, 0.099)),
  pearl: () => mesh(new THREE.SphereGeometry(0.03, 16, 12), M(0xf6f1ea, { roughness: 0.15, metalness: 0.2 })),
  shark_tooth: () => mesh(new THREE.ConeGeometry(0.03, 0.08, 3), M(0xf2ead8, { roughness: 0.3 })),
  hide: () => {
    const m = mesh(new THREE.CircleGeometry(0.16, 7), M(0x7b5232, { side: THREE.DoubleSide, roughness: 1 }), 0, 0, 0, -Math.PI / 2.4);
    m.scale.set(1, 0.7, 1);
    return m;
  },
  meat: () => group(mesh(new THREE.SphereGeometry(0.08, 10, 8), M(0xb4413a, { roughness: 0.6 }), 0, 0.05, 0), mesh(cyl(0.014, 0.12), M(0xf0e6d0), 0, -0.06, 0)),
  rice: () => group(...Array.from({ length: 12 }, (_, i) => mesh(cyl(0.004, 0.36, 3), M(0xc9b24a), Math.cos(i) * 0.02, 0, Math.sin(i) * 0.02, 0, 0, Math.cos(i * 2) * 0.08)), ...Array.from({ length: 8 }, (_, i) => mesh(new THREE.SphereGeometry(0.012, 5, 4), M(0xe0c45c), Math.cos(i) * 0.03, 0.17 + (i % 3) * 0.02, Math.sin(i) * 0.03)), mesh(cyl(0.026, 0.03), ROPE)),
  garlic: () => {
    const g = new THREE.Group();
    for (let i = 0; i < 6; i++) {
      const c = mesh(new THREE.SphereGeometry(0.03, 8, 6), M(0xf3eee2, { roughness: 0.6 }), Math.cos(i) * 0.022, 0, Math.sin(i) * 0.022);
      c.scale.y = 1.2;
      g.add(c);
    }
    g.add(mesh(new THREE.ConeGeometry(0.014, 0.05, 6), M(0xe7dfcc), 0, 0.05, 0));
    return g;
  },
  com: () => group(mesh(new THREE.SphereGeometry(0.08, 14, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), M(0x6b8fb8, { side: THREE.DoubleSide, roughness: 0.4 }), 0, 0.05, 0), mesh(new THREE.SphereGeometry(0.07, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), M(0xfbfaf4, { roughness: 0.9 }), 0, 0.045, 0)),
  grilled_fish: () => group(fish(0.24, 0x8a5a2a, 0xc08a4a), mesh(cyl(0.006, 0.4), WOOD, 0, -0.05, 0)),
  fish: () => fish(0.26, 0x4c6f8a, 0xdfe6ea),
  tuna: () => fish(0.42, 0x23405e, 0xc8d2da),
  squid: () => group(mesh(new THREE.ConeGeometry(0.05, 0.18, 8), M(0xe9c3b2, { roughness: 0.5 }), 0, 0.12, 0), ...Array.from({ length: 6 }, (_, i) => mesh(cyl(0.007, 0.14, 4), M(0xe0b5a2), Math.cos(i) * 0.025, -0.02, Math.sin(i) * 0.025))),
  snakehead: () => fish(0.32, 0x3b4430, 0x8a8f6a, { slim: true }),
  catfish: () => fish(0.3, 0x4a4036, 0x9a8f7a, { whiskers: true }),
  coin: (a) => asset(a, "props/Coin", 0.06),
  renown: () => mesh(new THREE.OctahedronGeometry(0.06), M(0xf1c232, { metalness: 0.6, roughness: 0.3, emissive: 0x332200 })),
};

/** A kit prop scaled so its longest side is `len`, its long axis along +y, grip (lower end) at the origin. */
async function asset(a: Assets, path: string, len: number): Promise<THREE.Object3D> {
  const o = await a.instance(path);
  const box = new THREE.Box3().setFromObject(o);
  const size = box.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z);
  const g = new THREE.Group();
  g.add(o);
  if (size.x === longest) o.rotation.z = Math.PI / 2;
  else if (size.z === longest) o.rotation.x = Math.PI / 2;
  o.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(o);
  const c = b2.getCenter(new THREE.Vector3());
  o.position.set(-c.x, -b2.min.y, -c.z);
  g.scale.setScalar(len / longest);
  return g;
}

const cache = new Map<ItemId, Promise<THREE.Object3D>>();
/** A fresh copy of `id`'s model (async the first time while kit props load). */
export async function itemModel(assets: Assets, id: ItemId): Promise<THREE.Object3D> {
  let p = cache.get(id);
  if (!p) {
    const b = BUILDERS[id];
    p = Promise.resolve(b ? b(assets) : mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), M(0x999999)));
    cache.set(id, p);
  }
  const o = (await p).clone(true);
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.frustumCulled = false;
    }
  });
  return o;
}

// ------------------------------------------------------------------ icons

const icons = new Map<ItemId, string>();
let iconsReady: Promise<void> | null = null;

/** Render every item's model into a small transparent icon (once, with a throwaway renderer). */
export function renderIcons(assets: Assets): Promise<void> {
  iconsReady ??= (async () => {
    const S = 96;
    const r = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    r.setSize(S, S);
    r.setPixelRatio(1);
    r.outputColorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    // bright, with a rim from behind: dark wood and iron must still read against the dark hotbar slots
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7458, 3.0));
    const key = new THREE.DirectionalLight(0xfff2dd, 3.0);
    key.position.set(1, 2, 2.5);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xfff4d8, 2.2);
    rim.position.set(-1.5, 1, -2);
    scene.add(rim);
    const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 50);
    for (const id of Object.keys(ITEMS) as ItemId[]) {
      try {
        const o = await itemModel(assets, id);
        const holder = new THREE.Group();
        holder.add(o);
        // a pleasing three-quarter view; long things lie diagonally
        holder.rotation.set(0.35, -0.6, -0.7);
        scene.add(holder);
        holder.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(holder);
        const c = box.getCenter(new THREE.Vector3());
        const rad = box.getSize(new THREE.Vector3()).length() / 2;
        cam.position.set(c.x, c.y, c.z + rad / Math.tan((15 * Math.PI) / 180) * 1.02);
        cam.lookAt(c);
        cam.near = rad * 0.1;
        cam.far = rad * 10;
        cam.updateProjectionMatrix();
        // fill the icon: long thin things (a spear, a rod) would otherwise be a sliver in a mostly empty square
        const corner = new THREE.Vector3();
        let ext = 0;
        for (let i = 0; i < 8; i++) {
          corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(cam);
          ext = Math.max(ext, Math.abs(corner.x), Math.abs(corner.y));
        }
        if (ext > 0.05) {
          const d = cam.position.z - c.z;
          cam.position.z = c.z + d * (ext / 0.9);
          cam.updateProjectionMatrix();
        }
        r.render(scene, cam);
        icons.set(id, r.domElement.toDataURL("image/png"));
        scene.remove(holder);
      } catch (e) {
        console.warn("[icons]", id, e);
      }
    }
    r.dispose();
    r.forceContextLoss();
    window.dispatchEvent(new Event("br-icons"));
  })();
  return iconsReady;
}

/** <img> for the item's rendered icon (falls back to its emoji before icons are ready). */
export function iconHtml(id: ItemId, cls = "ico"): string {
  const src = icons.get(id);
  return src ? `<img class="${cls}" src="${src}" alt="" draggable="false">` : `<span class="${cls}">${ITEMS[id].icon}</span>`;
}
