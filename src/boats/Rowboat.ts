import type * as THREE from "three";
import type { BoatSpec } from "./Boat";

/** Quaternius rowboat (~3.6 m). Tracks straight thanks to its keel; turns by rowing one side. */
export function rowboatSpec(model: THREE.Object3D): BoatSpec {
  const pts: [number, number, number][] = [];
  for (const z of [-1.4, -0.5, 0.5, 1.4]) for (const x of [-0.45, 0.45]) pts.push([x * (Math.abs(z) > 1 ? 0.6 : 1), 0.06, z]);
  return {
    kind: "rowboat",
    label: "rowboat",
    radius: 0.65,
    halfHeight: 0.3,
    box: [0.62, 0.3, 1.75],
    density: 55,
    buoyancyPoints: pts,
    buoyancyK: 1250,
    pointDamping: 150,
    dragLin: 35,
    dragQuad: 18,
    angDrag: 260,
    thrust: 520,
    reverse: 260,
    turnTorque: 300,
    boostMul: 1.5,
    lateralDrag: 420,
    seat: [0, 0.02, 0.3],
    passengerSeats: [[0, 0.06, 1.12]], // stern bench, facing forward
    waterMask: { y: 0.58, rx: 0.8, rz: 1.47, pow: 2.2 }, // the hull at its waterline
    build: () => model.clone(true),
  };
}
