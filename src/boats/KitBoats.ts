// Boats built from Quaternius models: a craftable sailboat and the pirates' sail ship (taken from Đảo Hải Tặc).
import * as THREE from "three";
import type { BoatSpec } from "./Boat";

/** Centre a kit model on its hull, bottom at y=0, scaled, bow toward -z (the game's forward). */
function prep(model: THREE.Object3D, scale: number, flip: boolean | number) {
  const box = new THREE.Box3().setFromObject(model);
  const c = box.getCenter(new THREE.Vector3());
  const inner = new THREE.Group();
  model.position.set(-c.x, -box.min.y, -c.z);
  inner.add(model);
  inner.scale.setScalar(scale);
  if (typeof flip === "number") inner.rotation.y = flip;
  else if (flip) inner.rotation.y = Math.PI;
  const g = new THREE.Group();
  g.add(inner);
  return g;
}

/** A small sailing boat: fast before the wind, slower to turn, two aboard. */
export function sailboatSpec(model: THREE.Object3D): BoatSpec {
  const base = prep(model, 6, true);
  const pts: [number, number, number][] = [];
  for (const z of [-2.2, -0.8, 0.8, 2.2]) for (const x of [-0.55, 0.55]) pts.push([x * (Math.abs(z) > 2 ? 0.6 : 1), 0.08, z]);
  return {
    kind: "sailboat",
    label: "sailboat",
    radius: 0.9,
    halfHeight: 0.35,
    box: [0.85, 0.35, 2.7],
    density: 45,
    buoyancyPoints: pts,
    buoyancyK: 1900,
    pointDamping: 220,
    dragLin: 40,
    dragQuad: 16,
    angDrag: 420,
    thrust: 1500,
    reverse: 500,
    turnTorque: 520,
    boostMul: 1.35,
    lateralDrag: 900,
    seat: [0, 0.95, 1.6],
    passengerSeats: [[0, 0.95, 0.2]],
    waterMask: { y: 0.55, rx: 0.96, rz: 2.1, cz: 0.38, pow: 2 }, // the hull at its waterline (the stern runs longer than the bow)
    build: () => base.clone(true),
  };
}

/** Two cannons a side on deck, barrels out over the rail (the Quaternius pirate kit's cannon). */
function mountGuns(base: THREE.Object3D, cannon: THREE.Object3D | null, guns: [number, number, number][], scale: number) {
  // (these models' cannons are mounted level on deck: the muzzle sits ~0.55 of the scale in from x, ~0.62 above the base)
  if (!cannon) return;
  for (const [x, y, z] of guns) {
    const c = cannon.clone(true);
    c.scale.setScalar(scale);
    // the model's barrel points along its +z: turn it out to its side
    c.rotation.y = x > 0 ? Math.PI / 2 : -Math.PI / 2;
    c.position.set(x - Math.sign(x) * 0.55 * scale, y - 0.62 * scale, z);
    base.add(c);
  }
}

/** The pirates' sail ship: big, heavy, fast once under way; a crew of four can ride along. Four guns. */
export function sloopSpec(model: THREE.Object3D, cannon: THREE.Object3D | null = null): BoatSpec {
  const base = prep(model, 2.3, true);
  const guns: [number, number, number][] = [[-1.55, 1.95, -1.2], [-1.55, 1.95, 1.4], [1.55, 1.95, -1.2], [1.55, 1.95, 1.4]];
  mountGuns(base, cannon, guns, 0.75);
  const pts: [number, number, number][] = [];
  for (const z of [-5.5, -2.5, 0.5, 3.5, 6]) for (const x of [-1.3, 1.3]) pts.push([x * (Math.abs(z) > 5 ? 0.5 : 1), 0.15, z]);
  return {
    kind: "sloop",
    label: "pirate ship",
    radius: 1.8,
    halfHeight: 0.8,
    box: [1.7, 0.8, 6.8],
    density: 22,
    buoyancyPoints: pts,
    buoyancyK: 9000,
    pointDamping: 1500,
    dragLin: 260,
    dragQuad: 120,
    angDrag: 9000,
    thrust: 9000,
    reverse: 2600,
    turnTorque: 9000,
    boostMul: 1.3,
    lateralDrag: 6000,
    uprightK: 9000,
    seat: [0, 1.7, 2.2],
    passengerSeats: [[-0.8, 1.35, 1], [0.8, 1.35, 1], [-0.8, 1.35, -2], [0.8, 1.35, -2]],
    guns,
    deck: { hx: 1.25, zs: [[-7, -2.5, 2.2], [-2.5, 0.5, 2.0], [0.5, 3.5, 1.7], [3.5, 4.5, 2.0], [4.5, 7.2, 2.8]] },
    build: () => base.clone(true),
  };
}

/** Buoyancy points on a grid over the hull (narrower toward bow and stern). */
function hullPoints(hx: number, hz: number, y: number, rows: number): [number, number, number][] {
  const pts: [number, number, number][] = [];
  for (let i = 0; i < rows; i++) {
    const z = -hz + (2 * hz * i) / (rows - 1);
    const taper = Math.abs(z) > hz * 0.8 ? 0.5 : 1;
    for (const x of [-hx, hx]) pts.push([x * taper, y, z]);
  }
  return pts;
}

/** Ghe bầu: the strait's trading junk (tier 3), on the kit's square-sailed hull. Handy and quick to turn; a swivel gun
 * either side of the bow. */
export function junkSpec(model: THREE.Object3D, cannon: THREE.Object3D | null = null): BoatSpec {
  const base = prep(model, 2.4, true);
  const guns: [number, number, number][] = [[-1.25, 1.55, -2.6], [1.25, 1.55, -2.6]];
  mountGuns(base, cannon, guns, 0.55);
  return {
    kind: "junk",
    label: "ghe bầu",
    radius: 1.6,
    halfHeight: 0.6,
    box: [1.5, 0.6, 4.6],
    density: 26,
    buoyancyPoints: hullPoints(1.1, 4.1, 0.35, 4),
    buoyancyK: 7000,
    pointDamping: 1000,
    dragLin: 170,
    dragQuad: 75,
    angDrag: 4500,
    thrust: 6200,
    reverse: 1900,
    turnTorque: 6500,
    boostMul: 1.3,
    lateralDrag: 4000,
    uprightK: 6000,
    seat: [0, 0.85, 3.5],
    passengerSeats: [[-0.6, 0.85, 1.6], [0.6, 0.85, 1.6], [0, 0.85, -1.4]],
    guns,
    deck: { hx: 1.0, zs: [[-2.8, 3.9, 0.85]] },
    build: () => base.clone(true),
  };
}

/** Thuyền chiến: the war junk (tier 4). Big, slow to answer the helm, three guns a side; a crew of four rides along. */
export function warJunkSpec(model: THREE.Object3D): BoatSpec {
  const base = prep(model, 1.3, -Math.PI / 2);
  // the model's own gun deck: three ports a side, muzzles just out of the hull
  const guns: [number, number, number][] = [];
  for (const x of [-3.2, 3.2]) for (const z of [0.25, 2.5, 4.75]) guns.push([x, 2.25, z]);
  return {
    kind: "war_junk",
    label: "thuyền chiến",
    radius: 3,
    halfHeight: 1.7,
    box: [2.9, 1.7, 8.5],
    density: 10,
    buoyancyPoints: hullPoints(2.3, 8, 1.55, 5),
    buoyancyK: 18000,
    pointDamping: 3000,
    dragLin: 520,
    dragQuad: 250,
    angDrag: 27000,
    thrust: 16500,
    reverse: 5000,
    turnTorque: 22000,
    boostMul: 1.3,
    lateralDrag: 12000,
    uprightK: 27000,
    seat: [0, 4.7, 7.6],
    passengerSeats: [[-1.4, 3.45, 3], [1.4, 3.45, 3], [-1.4, 4.05, -1.5], [1.4, 4.05, -1.5]],
    guns,
    deck: { hx: 2.4, zs: [[-7.5, -0.5, 4.05], [-0.5, 0.5, 3.6], [0.5, 6.5, 3.4], [6.5, 9.8, 4.6]] },
    build: () => base.clone(true),
  };
}

/** A mast and a triangular sail rigged onto a rowboat. */
export function rigSail(): THREE.Object3D {
  const g = new THREE.Group();
  g.name = "rig";
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 3.4, 8), new THREE.MeshStandardMaterial({ color: 0x5a4028 }));
  mast.position.set(0, 1.9, -0.6);
  const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.8, 6), mast.material);
  boom.rotation.x = Math.PI / 2;
  boom.position.set(0, 0.75, 0.25);
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.lineTo(0, 3);
  s.lineTo(1.7, 0);
  s.lineTo(0, 0);
  const sail = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshStandardMaterial({ color: 0xe8dcc0, roughness: 0.9, side: THREE.DoubleSide }));
  sail.rotation.y = -Math.PI / 2;
  sail.position.set(0, 0.8, -0.55);
  g.add(mast, boom, sail);
  g.traverse((o) => ((o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).castShadow = true) : 0));
  return g;
}
