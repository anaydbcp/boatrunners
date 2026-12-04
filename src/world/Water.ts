import * as THREE from "three";
import { wavesGLSL, WAVE_FADE_END, WAVE_FADE_START, sea } from "./waves";

export interface WaterColors {
  shallow: string;
  deep: string;
  foam?: string;
}

/**
 * Animated sea: a dense wave grid that follows the camera plus a flat far ring to the horizon.
 * Colour comes from water depth (terrain height textures supplied by ChunkManager).
 */
export class Water {
  readonly group = new THREE.Group();
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms = {
    uTime: { value: 0 },
    uWaveScale: { value: 1 },
    uCamXZ: { value: new THREE.Vector2() },
    uDepthTex: { value: null as THREE.Texture | null },
    uDepthWin: { value: new THREE.Vector4(0, 0, 1, 0) }, // originX, originZ, size, enabled
    uOceanTex: { value: null as THREE.Texture | null },
    uOceanWin: { value: new THREE.Vector4(0, 0, 1, 0) }, // originX, originZ, sizeX, sizeZ (enabled if sizeX>1)
    uShallow: { value: new THREE.Color() },
    uDeep: { value: new THREE.Color() },
    uFoam: { value: new THREE.Color("#f4fbff") },
    uNight: { value: 0 },
  };
  private near: THREE.Mesh;
  private far: THREE.Mesh;
  private static readonly GRID = 2;

  constructor(colors: WaterColors, flat: boolean) {
    this.uniforms.uShallow.value.set(colors.shallow);
    this.uniforms.uDeep.value.set(colors.deep);
    if (colors.foam) this.uniforms.uFoam.value.set(colors.foam);
    const placeholder = new THREE.DataTexture(new Float32Array([-30]), 1, 1, THREE.RedFormat, THREE.FloatType);
    placeholder.needsUpdate = true;
    this.uniforms.uDepthTex.value = placeholder;
    this.uniforms.uOceanTex.value = placeholder;

    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.18,
      metalness: 0.0,
      transparent: true,
      flatShading: flat,
      envMapIntensity: 0.9,
    });
    const u = this.uniforms;
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
uniform float uTime; uniform float uWaveScale; uniform vec2 uCamXZ;
varying vec3 vWaterWorld;
${wavesGLSL()}
float waveFade(vec2 p) { return 1.0 - smoothstep(${WAVE_FADE_START.toFixed(1)}, ${WAVE_FADE_END.toFixed(1)}, distance(p, uCamXZ)); }`,
        )
        .replace(
          "#include <beginnormal_vertex>",
          `vec4 wpN = modelMatrix * vec4(position, 1.0);
vec2 wg = waveGrad(wpN.xz, uTime) * uWaveScale * waveFade(wpN.xz);
vec3 objectNormal = normalize(vec3(-wg.x, 1.0, -wg.y));
#ifdef USE_TANGENT
vec3 objectTangent = vec3(1.0, 0.0, 0.0);
#endif`,
        )
        .replace(
          "#include <begin_vertex>",
          `vec3 transformed = vec3(position);
vec4 wp0 = modelMatrix * vec4(transformed, 1.0);
transformed.y += waveHeight(wp0.xz, uTime) * uWaveScale * waveFade(wp0.xz);
vWaterWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
varying vec3 vWaterWorld;
uniform sampler2D uDepthTex; uniform vec4 uDepthWin;
uniform sampler2D uOceanTex; uniform vec4 uOceanWin;
uniform vec3 uShallow; uniform vec3 uDeep; uniform vec3 uFoam; uniform float uTime; uniform float uNight;
float terrainAt(vec2 p) {
  vec2 uv = (p - uDepthWin.xy) / uDepthWin.z;
  if (uDepthWin.w > 0.5 && uv.x > 0.0 && uv.y > 0.0 && uv.x < 1.0 && uv.y < 1.0) return texture2D(uDepthTex, uv).r;
  vec2 ou = (p - uOceanWin.xy) / uOceanWin.zw;
  if (uOceanWin.z > 1.0 && ou.x > 0.0 && ou.y > 0.0 && ou.x < 1.0 && ou.y < 1.0) return texture2D(uOceanTex, ou).r;
  return -40.0;
}
float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`,
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
float depth = max(vWaterWorld.y - terrainAt(vWaterWorld.xz), 0.0);
vec3 wcol = mix(uShallow, uDeep, smoothstep(0.0, 16.0, depth));
float ripple = hash21(floor(vWaterWorld.xz * 1.5 + vec2(uTime * 0.3, -uTime * 0.2)));
float foam = (1.0 - smoothstep(0.05, 0.9 + ripple * 0.4, depth)) * 0.85;
foam += smoothstep(0.36, 0.48, vWaterWorld.y) * 0.12;
wcol = mix(wcol, uFoam, clamp(foam, 0.0, 1.0));
diffuseColor.rgb = wcol * mix(1.0, 0.55, uNight);
diffuseColor.a = mix(0.45, 0.94, smoothstep(0.0, 5.0, depth));`,
        );
    };

    const g = Water.GRID;
    const size = 520;
    const nearGeo = new THREE.PlaneGeometry(size, size, size / g, size / g);
    nearGeo.rotateX(-Math.PI / 2);
    this.near = new THREE.Mesh(nearGeo, this.material);
    this.near.frustumCulled = false;
    this.near.renderOrder = 2;
    this.near.receiveShadow = true;

    const farGeo = new THREE.RingGeometry(250, 40000, 160, 48);
    farGeo.rotateX(-Math.PI / 2);
    this.far = new THREE.Mesh(farGeo, this.material);
    this.far.position.y = -0.15;
    this.far.frustumCulled = false;
    this.far.renderOrder = 1;

    this.group.add(this.near, this.far);
  }

  setDepthWindow(tex: THREE.Texture, originX: number, originZ: number, size: number) {
    this.uniforms.uDepthTex.value = tex;
    this.uniforms.uDepthWin.value.set(originX, originZ, size, 1);
  }

  setOcean(tex: THREE.Texture, originX: number, originZ: number, sizeX: number, sizeZ: number) {
    this.uniforms.uOceanTex.value = tex;
    this.uniforms.uOceanWin.value.set(originX, originZ, sizeX, sizeZ);
  }

  update(camPos: THREE.Vector3, t: number, night: number) {
    const g = Water.GRID;
    const sx = Math.round(camPos.x / g) * g;
    const sz = Math.round(camPos.z / g) * g;
    this.near.position.set(sx, 0, sz);
    this.far.position.set(sx, -0.15, sz);
    this.uniforms.uCamXZ.value.set(camPos.x, camPos.z);
    this.uniforms.uTime.value = t;
    this.uniforms.uNight.value = night;
    this.uniforms.uWaveScale.value = sea.scale;
  }
}
