#!/usr/bin/env node
// Builds the playable villager characters from Quaternius packs (all on the Quaternius "Universal" skeleton):
//   outfit (Modular Character Outfits - Fantasy, Peasant)  -> primary skeleton + clothing/hands
//   base body (Universal Base Characters, Superhero_*)      -> cropped to head + neck, plus eyes/eyebrows
//   hair (Universal Base Characters, rigged to Head bone)
//   clips (Universal Animation Library, UAL1_Standard = in-place) retargeted by bone name.
//
// Every extra mesh is re-bound to the outfit's skeleton by baking its vertices through
// (outfitBind * partInverseBind), so the GLB has ONE skin. The outfit pack's readme says only the
// head of the base body should be used under clothing, so the body mesh is cropped to the head/neck.
//
// Retarget: world-space rotation deltas from rest (mannequin rest -> clip pose) are applied to the
// character's own rest pose, so posture differences between rigs (feet, neck, clavicles) don't leak
// in; only rotations are kept, plus the pelvis translation (delta, scaled by hip height). No root motion.
//
// Output: public/assets/q/character/{villager_m,villager_f}.glb + characters.json
// CLI: node tools/assets/build-character.mjs   (npm run assets:character)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { mergeDocuments, compactPrimitive, prune, dedup, resample, textureCompress, unpartition } from "@gltf-transform/functions";
import sharp from "sharp";
import { Matrix4, Quaternion, Vector3 } from "three";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const Q = path.join(ROOT, "asset-library/quaternius");
const OUTFITS = path.join(Q, "modular-character-outfits-fantasy/Modular_Character_Outfits_-_Fantasy_Standard_.zip/Modular Character Outfits - Fantasy[Standard]/Exports/glTF (Godot-Unreal)/Outfits");
const BASE = path.join(Q, "universal-base-characters/Universal_Base_Characters_Standard_.zip/Universal Base Characters[Standard]");
const BODIES = path.join(BASE, "Base Characters/Godot - UE");
const HAIR = path.join(BASE, "Hairstyles/Rigged to Head Bone/glTF (Godot -Unreal)");
const UAL = path.join(Q, "universal-animation-library/Universal_Animation_Library_Standard_.zip/Universal Animation Library[Standard]/Unreal-Godot/UAL1_Standard.glb");
const OUT_DIR = path.join(ROOT, "public/assets/q/character");

const TEX_SIZE = 1024;

// Character recipes. The base body is cropped to triangles whose 3 vertices are mostly (> headWeight) skinned to
// Head/neck_01, so nothing pokes through the outfit's collar. Hair textures are grey (meant to be tinted): hairColor
// (sRGB) becomes the hair/eyebrow material's baseColorFactor.
const CHARACTERS = {
  villager_m: {
    outfit: path.join(OUTFITS, "Male_Peasant.gltf"),
    body: path.join(BODIES, "Superhero_Male_FullBody.gltf"),
    hair: [path.join(HAIR, "Hair_SimpleParted.gltf")],
    headWeight: 0.5,
    hairColor: [92, 62, 40],
  },
  villager_f: {
    outfit: path.join(OUTFITS, "Female_Peasant.gltf"),
    body: path.join(BODIES, "Superhero_Female_FullBody.gltf"),
    hair: [path.join(HAIR, "Hair_Buns.gltf")],
    headWeight: 0.5,
    hairColor: [112, 62, 38],
  },
  // extra player looks (picked in the main menu). Rangers wear a hood, so no scalp hair (it would poke through).
  fisher_m: {
    outfit: path.join(OUTFITS, "Male_Peasant.gltf"),
    body: path.join(BODIES, "Superhero_Male_FullBody.gltf"),
    hair: [path.join(HAIR, "Hair_Buzzed.gltf"), path.join(HAIR, "Hair_Beard.gltf")],
    headWeight: 0.5,
    hairColor: [38, 30, 26],
  },
  fisher_f: {
    outfit: path.join(OUTFITS, "Female_Peasant.gltf"),
    body: path.join(BODIES, "Superhero_Female_FullBody.gltf"),
    hair: [path.join(HAIR, "Hair_Long.gltf")],
    headWeight: 0.5,
    hairColor: [30, 24, 22],
  },
  ranger_m: {
    outfit: path.join(OUTFITS, "Male_Ranger.gltf"),
    body: path.join(BODIES, "Superhero_Male_FullBody.gltf"),
    hair: [path.join(HAIR, "Hair_Beard.gltf")],
    headWeight: 0.5,
    hairColor: [86, 58, 36],
  },
  ranger_f: {
    outfit: path.join(OUTFITS, "Female_Ranger.gltf"),
    body: path.join(BODIES, "Superhero_Female_FullBody.gltf"),
    hair: [],
    headWeight: 0.5,
    hairColor: [60, 40, 30],
  },
};

// Final clip name -> UAL1 source clip. `synth` clips are generated (see synthWave).
const CLIPS = [
  ["idle", "Idle_Loop"],
  ["walk", "Walk_Loop"],
  ["run", "Jog_Fwd_Loop"],
  ["sprint", "Sprint_Loop"],
  ["jump_start", "Jump_Start"],
  ["jump_loop", "Jump_Loop"],
  ["jump_land", "Jump_Land"],
  ["swim", "Swim_Fwd_Loop"],
  ["swim_idle", "Swim_Idle_Loop"],
  ["sit", "Sitting_Idle_Loop"],
  ["sit_enter", "Sitting_Enter"],
  ["sit_exit", "Sitting_Exit"],
  ["sit_talk", "Sitting_Talking_Loop"],
  ["row", "Driving_Loop"], // seated, both hands forward: closest library match to rowing
  ["pickup", "PickUp_Table"],
  ["interact", "Interact"],
  ["death", "Death01"],
  ["talk", "Idle_Talking_Loop"],
  ["crouch_idle", "Crouch_Idle_Loop"],
  ["crouch_walk", "Crouch_Fwd_Loop"],
  ["roll", "Roll"],
  ["hit", "Hit_Chest"],
  ["punch", "Punch_Jab"],
  ["chop", "Sword_Attack"], // overhead swing: chopping / mining
  ["hold_idle", "Idle_Torch_Loop"], // one arm held out front: fishing rod / lantern / carry
  ["repair", "Fixing_Kneeling"],
  ["push", "Push_Loop"],
  ["dance", "Dance_Loop"],
];
const LOOPING = (src) => /_Loop$/.test(src);

// Semantic map for characters.json -> clip names inside the GLB.
const ROLES = {
  idle: "idle", walk: "walk", run: "run", sprint: "sprint", jump: "jump_start", fall: "jump_loop", land: "jump_land",
  swim: "swim", swim_idle: "swim_idle", sit: "sit", sit_enter: "sit_enter", sit_exit: "sit_exit", sit_talk: "sit_talk", row: "row", wave: "wave",
  pickup: "pickup", interact: "interact", death: "death", talk: "talk", crouch: "crouch_idle", crouch_walk: "crouch_walk",
  roll: "roll", hit: "hit", punch: "punch", chop: "chop", mine: "chop", fish: "hold_idle", carry: "hold_idle",
  repair: "repair", push: "push", dance: "dance",
};

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

// Quaternius' .gltf files reference some textures as "X_png.png" that only exist as "X.png".
async function readLenient(file) {
  if (file.endsWith(".glb")) return io.read(file);
  const dir = path.dirname(file);
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  const resources = {};
  for (const r of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (!r.uri || r.uri.startsWith("data:")) continue;
    const hit = [r.uri, r.uri.replace(/_png\.png$/, ".png")].map((c) => path.join(dir, decodeURIComponent(c))).find((p) => fs.existsSync(p));
    if (!hit) throw new Error(`missing resource ${r.uri} for ${file}`);
    resources[r.uri] = new Uint8Array(fs.readFileSync(hit));
  }
  return io.readJSON({ json, resources });
}

const ibmOf = (skin) => {
  const arr = skin.getInverseBindMatrices().getArray();
  return skin.listJoints().map((j, i) => new Matrix4().fromArray(arr, i * 16));
};

// Crop a primitive to triangles whose vertices all satisfy keep(vertexIndex).
function cropPrimitive(prim, keep) {
  const idx = prim.getIndices();
  const src = idx.getArray();
  const out = [];
  for (let t = 0; t < src.length; t += 3) if (keep(src[t]) && keep(src[t + 1]) && keep(src[t + 2])) out.push(src[t], src[t + 1], src[t + 2]);
  const acc = idx.clone().setArray(new Uint32Array(out));
  prim.setIndices(acc);
  compactPrimitive(prim);
}

// Re-bind a skinned mesh node from its own skin onto `primary` (joints matched by name).
function rebindToSkin(node, primary) {
  const skin = node.getSkin();
  const partJoints = skin.listJoints().map((j) => j.getName());
  const primNames = primary.listJoints().map((j) => j.getName());
  const remap = partJoints.map((n) => {
    const k = primNames.indexOf(n);
    if (k < 0) throw new Error(`joint ${n} missing from primary skeleton`);
    return k;
  });
  const partIbm = ibmOf(skin), primBind = ibmOf(primary).map((m) => m.clone().invert());
  const perJoint = partIbm.map((ibm, i) => primBind[remap[i]].clone().multiply(ibm)); // part bind space -> primary bind space
  const identity = perJoint.every((m) => m.elements.every((v, k) => Math.abs(v - (k % 5 === 0 ? 1 : 0)) < 1e-5));
  for (const prim of node.getMesh().listPrimitives()) {
    const J = prim.getAttribute("JOINTS_0").clone(), W = prim.getAttribute("WEIGHTS_0");
    const P = prim.getAttribute("POSITION").clone(), N = prim.getAttribute("NORMAL")?.clone();
    const j = [0, 0, 0, 0], w = [0, 0, 0, 0], v = new Vector3(), m = new Matrix4(), tmp = new Matrix4(), nm = new Vector3();
    for (let i = 0; i < P.getCount(); i++) {
      J.getElement(i, j); W.getElement(i, w);
      if (!identity) {
        m.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
        const ws = w[0] + w[1] + w[2] + w[3] || 1;
        for (let k = 0; k < 4; k++) if (w[k] > 0) { tmp.copy(perJoint[j[k]]).multiplyScalar(w[k] / ws); for (let e = 0; e < 16; e++) m.elements[e] += tmp.elements[e]; }
        P.setElement(i, v.fromArray(P.getElement(i, [0, 0, 0])).applyMatrix4(m).toArray());
        if (N) N.setElement(i, nm.fromArray(N.getElement(i, [0, 0, 0])).transformDirection(m).toArray());
      }
      J.setElement(i, j.map((x, k) => (w[k] > 0 ? remap[x] : 0)));
    }
    prim.setAttribute("JOINTS_0", J).setAttribute("POSITION", P);
    if (N) prim.setAttribute("NORMAL", N);
  }
  node.setSkin(primary);
}

// ---------------------------------------------------------------- animation retarget
function skeletonInfo(doc) {
  const skin = doc.getRoot().listSkins()[0];
  const joints = skin.listJoints();
  const byName = new Map(joints.map((j) => [j.getName(), j]));
  const parentName = new Map();
  for (const j of joints) for (const c of j.listChildren()) parentName.set(c.getName(), j.getName());
  // world rest rotations, parents before children (skin joint order is hierarchical in these files, but sort anyway)
  const order = [];
  const visit = (j) => { order.push(j.getName()); for (const c of j.listChildren()) if (byName.has(c.getName())) visit(c); };
  for (const j of joints) if (!parentName.has(j.getName())) visit(j);
  const restLocal = new Map(), restWorld = new Map(), restT = new Map();
  for (const n of order) {
    const node = byName.get(n);
    const q = new Quaternion(...node.getRotation());
    restLocal.set(n, q);
    restT.set(n, new Vector3(...node.getTranslation()));
    const p = parentName.get(n);
    restWorld.set(n, p ? restWorld.get(p).clone().multiply(q) : q.clone());
  }
  return { byName, parentName, order, restLocal, restWorld, restT };
}

function sampleChannel(ch, t) {
  const s = ch.getSampler();
  const times = s.getInput().getArray(), vals = s.getOutput().getArray();
  const n = ch.getTargetPath() === "rotation" ? 4 : 3;
  const interp = s.getInterpolation();
  const stride = interp === "CUBICSPLINE" ? n * 3 : n, off = interp === "CUBICSPLINE" ? n : 0;
  const get = (k) => Array.from(vals.subarray(k * stride + off, k * stride + off + n));
  if (t <= times[0]) return get(0);
  if (t >= times[times.length - 1]) return get(times.length - 1);
  let k = 0;
  while (times[k + 1] < t) k++;
  const a = get(k), b = get(k + 1);
  if (interp === "STEP") return a;
  const f = (t - times[k]) / (times[k + 1] - times[k]);
  if (n === 4) return new Quaternion(...a).slerp(new Quaternion(...b), f).toArray();
  return a.map((x, i) => x + (b[i] - x) * f);
}

// Retarget a sampled pose sequence: localRot(name, frame) of the animation skeleton -> character local rotations.
function retargetFrames(src, dst, times, localAt, pelvisAt) {
  const hipScale = dst.restT.get("pelvis").z / src.restT.get("pelvis").z; // root is Z-up; pelvis.z = hip height
  const rot = new Map(dst.order.map((n) => [n, new Float32Array(times.length * 4)]));
  const pelvisT = new Float32Array(times.length * 3);
  const prev = new Map();
  times.forEach((t, f) => {
    const srcWorld = new Map(), dstWorld = new Map();
    for (const n of dst.order) {
      const p = src.parentName.get(n);
      const ql = src.byName.has(n) ? localAt(n, t) : src.restLocal.get(n) ?? new Quaternion();
      srcWorld.set(n, p ? srcWorld.get(p).clone().multiply(ql) : ql.clone());
      const delta = srcWorld.get(n).clone().multiply(src.restWorld.get(n).clone().invert());
      const wc = delta.multiply(dst.restWorld.get(n));
      dstWorld.set(n, wc);
      const dp = dst.parentName.get(n);
      const local = dp ? dstWorld.get(dp).clone().invert().multiply(wc) : wc.clone();
      const pr = prev.get(n);
      if (pr && pr.dot(local) < 0) local.set(-local.x, -local.y, -local.z, -local.w);
      local.normalize();
      prev.set(n, local);
      rot.get(n).set(local.toArray(), f * 4);
    }
    const sp = pelvisAt(t);
    const d = sp.sub(src.restT.get("pelvis")).multiplyScalar(hipScale);
    pelvisT.set(dst.restT.get("pelvis").clone().add(d).toArray(), f * 3);
  });
  return { rot, pelvisT };
}

function addClip(doc, name, source, loop, times, { rot, pelvisT }, dstNodes, buffer) {
  const anim = doc.createAnimation(name).setExtras({ source, loop });
  const input = doc.createAccessor(`${name}_t`).setType("SCALAR").setArray(new Float32Array(times)).setBuffer(buffer);
  const add = (node, pathName, arr, type) => {
    const out = doc.createAccessor().setType(type).setArray(arr).setBuffer(buffer);
    const s = doc.createAnimationSampler().setInput(input).setOutput(out).setInterpolation("LINEAR");
    anim.addSampler(s).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(pathName).setSampler(s));
  };
  for (const [n, arr] of rot) add(dstNodes.get(n), "rotation", arr, "VEC4");
  add(dstNodes.get("pelvis"), "translation", pelvisT, "VEC3");
  return anim;
}

// Library has no wave: synthesize one on the mannequin skeleton (then retargeted like any clip) on top of the idle:
// right upper arm out to the side, forearm up and swinging side to side, palm forward, fingers open.
const WAVE = { upper: [-0.9, 0.28, 0.32], swing: 0.42, hz: 1.5, twist: Math.PI / 2, ease: 0.3 };
function synthWave(src, idleLocalAt, idlePelvisAt, duration = 2.0, fps = 30) {
  const times = Array.from({ length: Math.round(duration * fps) + 1 }, (_, i) => i / fps);
  const restPos = (n) => {
    const m = new Matrix4();
    const chain = [];
    for (let k = n; k; k = src.parentName.get(k)) chain.unshift(k);
    for (const k of chain) m.multiply(new Matrix4().compose(src.restT.get(k), src.restLocal.get(k), new Vector3(1, 1, 1)));
    return new Vector3().setFromMatrixPosition(m);
  };
  const upperRest = restPos("lowerarm_r").sub(restPos("upperarm_r")).normalize();
  const lowerRest = restPos("hand_r").sub(restPos("lowerarm_r")).normalize();
  const aim = (from, to) => new Quaternion().setFromUnitVectors(from, to.clone().normalize());
  const isFinger = (n) => /^(index|middle|ring|pinky|thumb)_0[1-3]_r$/.test(n);
  const worldOf = (n, t, localAt) => { let q = new Quaternion(); const c = []; for (let k = n; k; k = src.parentName.get(k)) c.unshift(k); for (const k of c) q = q.multiply(localAt(k, t)); return q; };
  const localAt = (n, t) => {
    const k = Math.max(0, Math.min(1, t / WAVE.ease, (duration - t) / WAVE.ease));
    const idle = idleLocalAt(n, t);
    if (k <= 0) return idle;
    const smooth = k * k * (3 - 2 * k);
    let target;
    if (n === "upperarm_r" || n === "lowerarm_r") {
      let world;
      if (n === "upperarm_r") world = aim(upperRest, new Vector3(...WAVE.upper)).multiply(src.restWorld.get(n));
      else {
        const s = Math.sin(t * Math.PI * 2 * WAVE.hz) * WAVE.swing;
        const fore = new Vector3(-Math.sin(s), Math.cos(s), 0.15).normalize();
        world = new Quaternion().setFromAxisAngle(fore, WAVE.twist).multiply(aim(lowerRest, fore)).multiply(src.restWorld.get(n));
      }
      target = worldOf(src.parentName.get(n), t, localAt).invert().multiply(world);
    } else if (n === "hand_r" || isFinger(n)) target = src.restLocal.get(n).clone(); // straight wrist, open hand
    else return idle;
    return idle.clone().slerp(target, smooth);
  };
  return { times, localAt, pelvisAt: idlePelvisAt };
}

// ---------------------------------------------------------------- build
async function buildCharacter(id, recipe, ual, ualSkel) {
  const doc = await readLenient(recipe.outfit);
  const root = doc.getRoot();
  const primary = root.listSkins()[0];
  const scene = root.listScenes()[0];
  const armature = scene.listChildren().find((n) => n.getName() === "Armature");
  armature.setName(id);

  const parts = [{ file: recipe.body, isBody: true }, ...recipe.hair.map((file) => ({ file }))];
  for (const part of parts) {
    const pdoc = await readLenient(part.file);
    const pnodes = pdoc.getRoot().listNodes();
    const map = mergeDocuments(doc, pdoc);
    const keep = new Set();
    for (const pn of pnodes) {
      if (!pn.getMesh() || !pn.getSkin()) continue;
      const node = map.get(pn);
      if (part.isBody && node.getMesh().listPrimitives().some((p) => /Superhero/i.test(p.getMaterial()?.getName() ?? ""))) {
        const skin = node.getSkin();
        const names = skin.listJoints().map((j) => j.getName());
        const headish = new Set(["Head", "neck_01"].map((n) => names.indexOf(n)));
        for (const prim of node.getMesh().listPrimitives()) {
          const J = prim.getAttribute("JOINTS_0"), W = prim.getAttribute("WEIGHTS_0");
          const j = [0, 0, 0, 0], w = [0, 0, 0, 0];
          cropPrimitive(prim, (i) => {
            J.getElement(i, j); W.getElement(i, w);
            let hw = 0; for (let k = 0; k < 4; k++) if (headish.has(j[k])) hw += w[k];
            return hw > recipe.headWeight;
          });
        }
        node.setName("Head");
      }
      node.getMesh().setName(node.getName());
      rebindToSkin(node, primary);
      node.getParentNode()?.removeChild(node);
      armature.addChild(node);
      keep.add(node);
    }
    for (const pn of pnodes) { const n = map.get(pn); if (!keep.has(n)) n.dispose(); }
    for (const s of pdoc.getRoot().listSkins()) map.get(s).dispose();
    for (const s of pdoc.getRoot().listScenes()) map.get(s).dispose();
  }
  root.setDefaultScene(scene);
  const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const hairGrey = lin(143); // mean of the grey T_Hair_* textures
  for (const m of root.listMaterials()) if (/^MI_Hair/.test(m.getName())) m.setBaseColorFactor([...recipe.hairColor.map((c) => Math.min(1, lin(c) / hairGrey)), 1]);
  for (const s of root.listScenes()) if (s !== scene) s.dispose();

  // ---- animations
  await doc.transform(unpartition());
  const buffer = root.listBuffers()[0];
  const dstSkel = skeletonInfo(doc);
  const ualAnims = new Map(ual.getRoot().listAnimations().map((a) => [a.getName(), a]));
  const sampler = (anim) => {
    const ch = new Map(anim.listChannels().map((c) => [`${c.getTargetNode().getName()}.${c.getTargetPath()}`, c]));
    let times = new Set();
    for (const c of anim.listChannels()) for (const t of c.getSampler().getInput().getArray()) times.add(Math.round(t * 1e4) / 1e4);
    times = [...times].sort((a, b) => a - b);
    const t0 = times[0];
    const localAt = (n, t) => { const c = ch.get(`${n}.rotation`); return c ? new Quaternion(...sampleChannel(c, t + t0)) : ualSkel.restLocal.get(n).clone(); };
    const pelvisAt = (t) => { const c = ch.get("pelvis.translation"); return c ? new Vector3(...sampleChannel(c, t + t0)) : ualSkel.restT.get("pelvis").clone(); };
    return { times: times.map((t) => t - t0), localAt, pelvisAt };
  };
  const clipNames = {};
  for (const [name, src] of CLIPS) {
    const a = ualAnims.get(src);
    if (!a) throw new Error(`UAL clip ${src} missing`);
    const s = sampler(a);
    addClip(doc, name, src, LOOPING(src), s.times, retargetFrames(ualSkel, dstSkel, s.times, s.localAt, s.pelvisAt), dstSkel.byName, buffer);
    clipNames[name] = src;
  }
  {
    const idle = sampler(ualAnims.get("Idle_Loop"));
    const w = synthWave(ualSkel, idle.localAt, idle.pelvisAt);
    addClip(doc, "wave", "synth:wave(Idle_Loop)", false, w.times, retargetFrames(ualSkel, dstSkel, w.times, w.localAt, w.pelvisAt), dstSkel.byName, buffer);
    clipNames.wave = "synth:wave(Idle_Loop)";
  }

  // ---- optimize
  await doc.transform(
    resample({ tolerance: 2e-4 }),
    dedup(),
    prune({ keepLeaves: true }),
    textureCompress({ encoder: sharp, targetFormat: "webp", resize: [TEX_SIZE, TEX_SIZE], quality: 82 }),
  );
  const out = path.join(OUT_DIR, `${id}.glb`);
  await io.write(out, doc);

  // rest-pose height (bind pose, all meshes)
  let minY = Infinity, maxY = -Infinity;
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) { const b = p.getAttribute("POSITION"); minY = Math.min(minY, b.getMin([])[1]); maxY = Math.max(maxY, b.getMax([])[1]); }
  const loops = root.listAnimations().filter((a) => a.getExtras().loop).map((a) => a.getName());
  return { out, height: +(maxY - Math.max(0, minY)).toFixed(3), minY, clipNames, loops };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ual = await io.read(UAL);
  const ualSkel = skeletonInfo(ual);
  // `node build-character.mjs ranger_m ranger_f` rebuilds just those and keeps the others in characters.json
  const only = process.argv.slice(2);
  const manifestPath = path.join(OUT_DIR, "characters.json");
  const manifest = only.length && fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : {};
  for (const [id, recipe] of Object.entries(CHARACTERS)) {
    if (only.length && !only.includes(id)) continue;
    const r = await buildCharacter(id, recipe, ual, ualSkel);
    const kb = (fs.statSync(r.out).size / 1024).toFixed(0);
    console.log(`${id}: ${path.relative(ROOT, r.out)} ${kb} KB, height ${r.height} m (minY ${r.minY.toFixed(3)})`);
    const clips = {};
    for (const [role, clip] of Object.entries(ROLES)) if (r.clipNames[clip]) clips[role] = clip;
    manifest[id] = {
      url: `character/${id}.glb`,
      height: r.height,
      forward: "+Z",
      clips,
      loop: r.loops,
      sources: r.clipNames,
      notes: "Clips are in place (no root motion). swim/swim_idle expect the model origin at the water surface (body floats around y=0). row = UAL Driving_Loop (seated, hands forward), wave = synthesized from Idle_Loop.",
    };
  }
  fs.writeFileSync(path.join(OUT_DIR, "characters.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log("wrote", path.relative(ROOT, path.join(OUT_DIR, "characters.json")));
}

main().catch((e) => { console.error(e); process.exit(1); });
