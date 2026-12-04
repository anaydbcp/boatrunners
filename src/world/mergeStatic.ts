// Collapse a static model (a palace, a fort, a boat hull, a notice board) into one mesh per material, so a whole
// building costs a handful of draw calls instead of dozens. Instanced, skinned and multi-material meshes are kept
// as they are, as is anything under an object flagged `userData.dynamic`.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export function mergeStatic(root: THREE.Object3D): THREE.Object3D {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const byMat = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; cast: boolean; receive: boolean }>();
  const merged: THREE.Mesh[] = [];
  const walk = (o: THREE.Object3D) => {
    if (o.userData.dynamic) return;
    const m = o as THREE.Mesh;
    if (m.isMesh && !(m as THREE.InstancedMesh).isInstancedMesh && !(m as THREE.SkinnedMesh).isSkinnedMesh && !Array.isArray(m.material) && m.visible) {
      const mat = m.material as THREE.Material;
      let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
      // a common attribute set: position, normal, uv (+ colour where the material uses it)
      const keep = new Set(["position", "normal", "uv", ...((mat as THREE.MeshStandardMaterial).vertexColors ? ["color"] : [])]);
      for (const k of Object.keys(g.attributes)) if (!keep.has(k)) g.deleteAttribute(k);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      if (keep.has("color") && !g.attributes.color) g.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
      g.morphAttributes = {};
      g.clearGroups();
      let e = byMat.get(mat);
      if (!e) byMat.set(mat, (e = { geos: [], cast: false, receive: false }));
      e.geos.push(g);
      e.cast ||= m.castShadow;
      e.receive ||= m.receiveShadow;
      merged.push(m);
    }
    for (const c of [...o.children]) walk(c);
  };
  walk(root);
  if (merged.length < 3) return root; // not worth it
  for (const m of merged) m.removeFromParent();
  for (const [mat, e] of byMat) {
    const geo = e.geos.length === 1 ? e.geos[0] : mergeGeometries(e.geos, false);
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = e.cast;
    mesh.receiveShadow = e.receive;
    mesh.name = "merged";
    root.add(mesh);
  }
  return root;
}
