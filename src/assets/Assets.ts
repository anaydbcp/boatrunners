import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";

/**
 * Quaternius-only asset access. Models are addressed by kit path, e.g. "medieval/Wall_Plaster_Straight",
 * "nature/CommonTree_3", "props/Barrel", "boats/rowboat". Materials are de-duplicated by name across files
 * so every MegaKit piece shares one GPU copy of MI_Plaster, MI_WoodTrim, etc.
 */

export interface InstancePart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  matrix: THREE.Matrix4;
}
export interface PreparedModel {
  template: THREE.Object3D;
  parts: InstancePart[];
  bounds: THREE.Box3;
}
export interface CharacterDef {
  url: string;
  height?: number;
  clips: Record<string, string>;
}
export interface CharacterAsset {
  create(): { root: THREE.Object3D; mixer: THREE.AnimationMixer; actions: Record<string, THREE.AnimationAction> };
}

const BASE = `${import.meta.env.BASE_URL}assets/q/`;

export class Assets {
  private loader = new GLTFLoader();
  private gltfs = new Map<string, Promise<GLTF>>();
  private models = new Map<string, Promise<PreparedModel>>();
  private sharedMats = new Map<string, THREE.Material>();
  catalog: { models?: Record<string, { min: number[]; max: number[] }>; notes?: Record<string, string> } = {};
  characters: Record<string, CharacterDef> = {};

  async init() {
    try {
      this.catalog = await (await fetch(`${BASE}catalog.json`)).json();
    } catch {
      console.warn("[assets] no catalog.json");
    }
    try {
      this.characters = await (await fetch(`${BASE}character/characters.json`)).json();
    } catch {
      console.warn("[assets] no characters.json");
    }
  }

  private url(path: string) {
    return /\.(glb|gltf)$/.test(path) ? BASE + path : `${BASE}${path}${path.startsWith("boats/") || path.startsWith("character/") ? ".glb" : ".gltf"}`;
  }

  gltf(path: string): Promise<GLTF> {
    let p = this.gltfs.get(path);
    if (!p) {
      p = this.loader.loadAsync(this.url(path)).then((g) => {
        g.scene.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          // MegaKit pieces share materials by name (one texture set per kit); standalone .glb files use generic
          // names like "Atlas", so they only share within their own file
          const scope = path.endsWith(".glb") ? `${path}:` : "";
          const swap = (mat: THREE.Material) => {
            if (!mat.name) return mat;
            const key = scope + mat.name;
            const existing = this.sharedMats.get(key);
            if (existing) {
              if (existing !== mat) mat.dispose();
              return existing;
            }
            this.sharedMats.set(key, mat);
            return mat;
          };
          m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material);
        });
        return g;
      });
      this.gltfs.set(path, p);
    }
    return p;
  }

  model(path: string): Promise<PreparedModel> {
    let p = this.models.get(path);
    if (!p) {
      p = (async () => {
        let root: THREE.Object3D;
        try {
          root = (await this.gltf(path)).scene.clone(true);
        } catch (e) {
          console.warn(`[assets] missing ${path}`, e);
          root = new THREE.Group();
        }
        root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) {
            m.castShadow = true;
            m.receiveShadow = true;
          }
        });
        root.updateMatrixWorld(true);
        const parts: InstancePart[] = [];
        root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh && !(m as THREE.SkinnedMesh).isSkinnedMesh) parts.push({ geometry: m.geometry, material: m.material, matrix: m.matrixWorld.clone() });
        });
        return { template: root, parts, bounds: new THREE.Box3().setFromObject(root) };
      })();
      this.models.set(path, p);
    }
    return p;
  }

  async instance(path: string): Promise<THREE.Object3D> {
    return (await this.model(path)).template.clone(true);
  }

  async character(id: string): Promise<CharacterAsset | null> {
    const def = this.characters[id];
    if (!def) return null;
    try {
      const g = await this.gltf(def.url);
      const probe = new THREE.Box3().setFromObject(g.scene);
      const rawH = Math.max(0.01, probe.max.y - probe.min.y);
      const scale = def.height ? def.height / rawH : 1;
      const byName = new Map(g.animations.map((a) => [a.name, a]));
      return {
        create: () => {
          const inner = cloneSkinned(g.scene);
          inner.scale.setScalar(scale);
          inner.rotation.y = Math.PI; // glTF faces +z; the game's forward is -z
          inner.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
              m.castShadow = true;
              m.frustumCulled = false;
            }
          });
          const root = new THREE.Group();
          root.add(inner);
          const mixer = new THREE.AnimationMixer(inner);
          const actions: Record<string, THREE.AnimationAction> = {};
          for (const [k, clipName] of Object.entries(def.clips)) {
            const clip = byName.get(clipName);
            if (clip) actions[k] = mixer.clipAction(clip);
          }
          return { root, mixer, actions };
        },
      };
    } catch (e) {
      console.warn("[assets] character failed", id, e);
      return null;
    }
  }
}
