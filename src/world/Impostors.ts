// Billboard impostors for distant trees. Every tree model is rendered once (side view) into one shared texture
// atlas; far-away trees are then drawn as camera-facing quads (2 triangles instead of thousands), one draw call
// per map cell for all tree kinds, keeping their tint, fog and day/night brightness.
import * as THREE from "three";

export interface AtlasTile {
  /** uv rect in the atlas: u0, v0, du, dv */
  tile: THREE.Vector4;
  /** quad width, height and base offset in model units (scaled per instance) */
  size: THREE.Vector3;
}

/** Shared brightness for all impostors (set from the sky each frame: ~1 by day, darker at night). */
export const impostorLight = { value: 1 };

const vert = /* glsl */ `
attribute vec4 aTint;
attribute vec4 aTile;
attribute vec3 aSize;
uniform vec4 uExclude; // focus x, z, radius, cell: skip instances whose cell is drawn as full meshes
varying vec2 vUv;
varying vec4 vTint;
#include <fog_pars_vertex>
void main() {
  vUv = aTile.xy + (uv * 0.96 + 0.02) * aTile.zw;
  vTint = aTint;
  vec3 base = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  if (uExclude.z > 0.0) {
    vec2 cc = (floor(base.xz / uExclude.w) + 0.5) * uExclude.w;
    if (distance(cc, uExclude.xy) < uExclude.z) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  }
  float s = length(instanceMatrix[0].xyz);
  vec3 toCam = cameraPosition - base;
  toCam.y = 0.0;
  toCam = normalize(toCam + vec3(1e-4, 0.0, 0.0));
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
  vec3 p = base + right * position.x * aSize.x * s + vec3(0.0, 1.0, 0.0) * (position.y * aSize.y + aSize.z) * s;
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const frag = /* glsl */ `
uniform sampler2D map;
uniform float uLight;
varying vec2 vUv;
varying vec4 vTint;
#include <fog_pars_fragment>
void main() {
  vec4 c = texture2D(map, vUv);
  if (c.a < 0.45) discard;
  float lum = dot(c.rgb, vec3(0.299, 0.587, 0.114));
  vec3 col = mix(c.rgb, vTint.rgb * lum * 2.4, vTint.a) * uLight;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export class ImpostorAtlas {
  private tiles = new Map<string, AtlasTile>();
  /** see uExclude in the vertex shader (z = 0: off) */
  readonly exclude = new THREE.Vector4(0, 0, 0, 1);
  private material: THREE.ShaderMaterial | null = null;
  private static TW = 192;
  private static TH = 256;
  private static COLS = 6;

  /** Render each model from the side into its own tile of one atlas texture. */
  bake(renderer: THREE.WebGLRenderer, models: Map<string, THREE.Object3D>) {
    const { TW, TH, COLS } = ImpostorAtlas;
    const n = models.size;
    if (!n) return;
    const rows = Math.ceil(n / COLS);
    const rt = new THREE.WebGLRenderTarget(TW * COLS, TH * rows);
    rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xdfefff, 0x6a5a3a, 1.7));
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.2);
    sun.position.set(1, 2, 3);
    scene.add(sun);
    const prevTarget = renderer.getRenderTarget();
    const prevClear = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    let i = 0;
    for (const [path, model] of models) {
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const w = Math.max(size.x, size.z) * 1.05, h = size.y * 1.03;
      const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
      const cam = new THREE.OrthographicCamera(-w / 2, w / 2, h, 0, 0.1, 400);
      cam.position.set(cx, box.min.y, cz + 200);
      cam.lookAt(cx, box.min.y, cz);
      const col = i % COLS, row = Math.floor(i / COLS);
      rt.viewport.set(col * TW, row * TH, TW, TH);
      rt.scissor.set(col * TW, row * TH, TW, TH);
      rt.scissorTest = true;
      renderer.setRenderTarget(rt); // re-apply viewport/scissor
      const clone = model.clone(true);
      scene.add(clone);
      renderer.render(scene, cam);
      scene.remove(clone);
      this.tiles.set(path, { tile: new THREE.Vector4(col / COLS, row / rows, 1 / COLS, 1 / rows), size: new THREE.Vector3(w, h, box.min.y) });
      i++;
    }
    rt.scissorTest = false;
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
    this.material = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), map: { value: rt.texture }, uLight: impostorLight, uExclude: { value: this.exclude } },
      fog: true,
      side: THREE.DoubleSide,
    });
  }

  has(path: string) {
    return this.tiles.has(path);
  }

  /** One instanced mesh of quads for many trees of mixed kinds. */
  mesh(items: { path: string; m: THREE.Matrix4; tint: number[] }[]): THREE.InstancedMesh | null {
    if (!this.material) return null;
    const list = items.filter((it) => this.tiles.has(it.path));
    if (!list.length) return null;
    const quad = new THREE.PlaneGeometry(1, 1);
    quad.translate(0, 0.5, 0); // base at the bottom edge
    const tile = new Float32Array(list.length * 4), size = new Float32Array(list.length * 3), tint = new Float32Array(list.length * 4);
    list.forEach((it, i) => {
      const t = this.tiles.get(it.path)!;
      t.tile.toArray(tile, i * 4);
      t.size.toArray(size, i * 3);
      tint.set(it.tint, i * 4);
    });
    quad.setAttribute("aTile", new THREE.InstancedBufferAttribute(tile, 4));
    quad.setAttribute("aSize", new THREE.InstancedBufferAttribute(size, 3));
    quad.setAttribute("aTint", new THREE.InstancedBufferAttribute(tint, 4));
    const im = new THREE.InstancedMesh(quad, this.material, list.length);
    list.forEach((it, i) => im.setMatrixAt(i, it.m));
    im.frustumCulled = false; // vertices are placed in the shader
    im.visible = false;
    return im;
  }
}
