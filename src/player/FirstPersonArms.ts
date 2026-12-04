// First-person arms cut from your own character: the outfit's sleeve and skin "Arms" meshes, posed with the hand
// closed into a grip and baked into a static mesh, so the arms in front of you are the same arms everyone else
// sees (same sleeves, same skin tone), not a stand-in.
import * as THREE from "three";
import type { LookStyle } from "../../shared/protocol";
import type { CharacterAsset } from "../assets/Assets";
import { CharacterView } from "./CharacterView";

export type Side = "r" | "l";
export type FingerCurl = { axis: "x" | "y" | "z"; sign: 1 | -1 };

/** how much each finger joint bends for a grip (radians): base, middle, tip */
const CURL = [1.25, 1.45, 0.9];
/** (thumb wraps less and around another axis) */
const THUMB = [0.35, 0.45, 0.35];

/**
 * The hand frame shared with third person: the held item sits 6 cm along the hand (+y) from the wrist, its length
 * along the hand's +z (see CharacterView.setHeld). The view model puts items at its origin, so the arm is baked
 * relative to that grip point.
 */
const GRIP = new THREE.Matrix4().multiplyMatrices(new THREE.Matrix4().makeTranslation(0, 0.06, 0), new THREE.Matrix4().makeRotationX(Math.PI / 2));

/**
 * Measured on the Quaternius "Universal" rig: rotating the finger joints about local +x flexes them toward the palm
 * (on both hands: the left hand's bone axes are already mirrored), and the same for the thumb lays it across the
 * curled fingers. The fist's centre — where a handle runs — sits 3 cm toward the palm and 3.5 cm forward of the
 * third-person grip point (x is mirrored on the left hand).
 */
export const armTuning = {
  curl: { axis: "x", sign: 1 } as FingerCurl,
  thumb: { axis: "x", sign: 1 } as FingerCurl,
  fist: new THREE.Vector3(-0.03, 0, -0.035),
};

/**
 * One side's forearm and hand as a small two-bone skinned mesh, so it bends at the wrist like the real thing
 * (keeping the model's own wrist weights, so there's no seam). Bind pose = grip space (the held item at the origin).
 * `hand` is bone 0: give it the item's transform. `fore` is bone 1: pivot it about `wrist`; `axis` points from the
 * wrist toward the elbow in grip space.
 */
export interface ArmParts {
  mesh: THREE.Group;
  hand: THREE.Bone;
  fore: THREE.Bone;
  wrist: THREE.Vector3;
  axis: THREE.Vector3;
}

/** Bake one side's forearm and hand from a fresh instance of the character (its own outfit and skin tone). */
export function bakeArm(asset: CharacterAsset | null, style: LookStyle | undefined, side: Side): ArmParts | null {
  if (!asset) return null;
  const view = new CharacterView(asset, style);
  const root = view.root;
  const arms: THREE.SkinnedMesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh && /Arms/i.test(m.name)) arms.push(m);
  });
  if (!arms.length) return null;
  // rest pose, then close the hand around a handle
  arms[0].skeleton.pose();
  const hand = root.getObjectByName(`hand_${side}`);
  if (!hand) return null;
  const axis = (a: FingerCurl["axis"]) => new THREE.Vector3(a === "x" ? 1 : 0, a === "y" ? 1 : 0, a === "z" ? 1 : 0);
  for (const f of ["index", "middle", "ring", "pinky"])
    CURL.forEach((ang, k) => {
      const b = root.getObjectByName(`${f}_0${k + 1}_${side}`);
      b?.rotateOnAxis(axis(armTuning.curl.axis), ang * armTuning.curl.sign);
    });
  THUMB.forEach((ang, k) => {
    const b = root.getObjectByName(`thumb_0${k + 1}_${side}`);
    b?.rotateOnAxis(axis(armTuning.thumb.axis), ang * armTuning.thumb.sign);
  });
  root.updateMatrixWorld(true);

  // world -> grip space (hand frame without the rig's scale, then the grip offset)
  const hp = new THREE.Vector3(), hq = new THREE.Quaternion(), hs = new THREE.Vector3();
  hand.matrixWorld.decompose(hp, hq, hs);
  const fist = armTuning.fist.clone().multiply(new THREE.Vector3(side === "l" ? -1 : 1, 1, 1));
  const toGrip = new THREE.Matrix4().compose(hp, hq, new THREE.Vector3(1, 1, 1)).multiply(GRIP).multiply(new THREE.Matrix4().makeTranslation(fist)).invert();
  const isHand = new RegExp(`^(hand|index|middle|ring|pinky|thumb)_.*${side}$`);
  const isFore = new RegExp(`^lowerarm_${side}$`);
  const wrist = hp.clone().applyMatrix4(toGrip);
  const elbow = root.getObjectByName(`lowerarm_${side}`)!.getWorldPosition(new THREE.Vector3()).applyMatrix4(toGrip);
  const axisDir = elbow.clone().sub(wrist).normalize();

  const out = new THREE.Group();
  const handBone = new THREE.Bone(), foreBone = new THREE.Bone();
  const skel = new THREE.Skeleton([handBone, foreBone], [new THREE.Matrix4(), new THREE.Matrix4()]);
  const skin = new THREE.Matrix4(), bm = new THREE.Matrix4(), tmp = new THREE.Matrix4();
  const v = new THREE.Vector3(), n = new THREE.Vector3();
  for (const mesh of arms) {
    const g = mesh.geometry;
    const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv, col = g.attributes.color;
    const si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
    const bones = mesh.skeleton.bones, inv = mesh.skeleton.boneInverses;
    const dominant = (i: number) => {
      let best = 0, w = -1;
      for (let c = 0; c < 4; c++) if (sw.getComponent(i, c) > w) ((w = sw.getComponent(i, c)), (best = si.getComponent(i, c)));
      return bones[best]?.name ?? "";
    };
    const index = g.index ? Array.from(g.index.array) : Array.from({ length: pos.count }, (_, i) => i);
    const P: number[] = [], N: number[] = [], U: number[] = [], C: number[] = [], SI: number[] = [], SW: number[] = [];
    const toLocal = new THREE.Matrix4().multiplyMatrices(toGrip, mesh.matrixWorld);
    const normalLocal = new THREE.Matrix3().getNormalMatrix(toLocal);
    for (let t = 0; t < index.length; t += 3) {
      const tri = [index[t], index[t + 1], index[t + 2]];
      const names = tri.map(dominant);
      if (!names.every((x) => isHand.test(x) || isFore.test(x))) continue; // upper arm / shoulder: not drawn
      for (const i of tri) {
        // weight to the hand bone = everything skinned to the hand and fingers, the rest goes to the forearm
        let wh = 0, wt = 0;
        for (let c = 0; c < 4; c++) {
          const w = sw.getComponent(i, c);
          wt += w;
          if (isHand.test(bones[si.getComponent(i, c)]?.name ?? "")) wh += w;
        }
        wh = wt > 0 ? wh / wt : 1;
        SI.push(0, 1, 0, 0);
        SW.push(wh, 1 - wh, 0, 0);
        // linear blend skinning, as the GPU would do it
        skin.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
        for (let c = 0; c < 4; c++) {
          const w = sw.getComponent(i, c);
          if (!w) continue;
          const b = si.getComponent(i, c);
          tmp.multiplyMatrices(bones[b].matrixWorld, inv[b]);
          for (let e = 0; e < 16; e++) skin.elements[e] += tmp.elements[e] * w;
        }
        bm.multiplyMatrices(mesh.bindMatrixInverse, skin).multiply(mesh.bindMatrix);
        v.fromBufferAttribute(pos, i).applyMatrix4(bm).applyMatrix4(toLocal);
        n.fromBufferAttribute(nor, i).transformDirection(bm).applyMatrix3(normalLocal).normalize();
        P.push(v.x, v.y, v.z);
        N.push(n.x, n.y, n.z);
        if (uv) U.push(uv.getX(i), uv.getY(i));
        if (col) for (let c = 0; c < col.itemSize; c++) C.push(col.getComponent(i, c));
      }
    }
    if (!P.length) continue;
    // the first-person pass has no environment map, so a "metal" cloth would render black there
    const mat = ((Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial).clone();
    mat.metalness = 0;
    mat.vertexColors = !!C.length;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(N, 3));
    if (U.length) geo.setAttribute("uv", new THREE.Float32BufferAttribute(U, 2));
    if (C.length) geo.setAttribute("color", new THREE.Float32BufferAttribute(C, col!.itemSize));
    geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(SI, 4));
    geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(SW, 4));
    const sm = new THREE.SkinnedMesh(geo, mat);
    sm.frustumCulled = false;
    sm.bind(skel, new THREE.Matrix4());
    out.add(sm);
  }
  view.dispose();
  if (!out.children.length) return null;
  return { mesh: out, hand: handBone, fore: foreBone, wrist, axis: axisDir };
}
