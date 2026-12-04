import * as THREE from "three";

/** Shared clock for foliage sway; set it once per frame with `setWindTime`. */
const uWindTime = { value: 0 };

export function setWindTime(seconds: number) {
  uWindTime.value = seconds;
}

/**
 * Make a foliage material sway in the wind. Displacement grows with the vertex's height in the model, so trunks and
 * the base of grass stay planted while canopies and tips move. Phase comes from the instance's world position so
 * neighbouring plants move together like a gust rolling through, not in lockstep.
 * Only instanced meshes sway: merged static batches have world-space vertices, where "height" means altitude.
 */
export function addWind(mat: THREE.Material, amp: number, speed = 1.4) {
  if (mat.userData.wind) return;
  mat.userData.wind = true;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    sh.uniforms.uWindTime = uWindTime;
    // aTint (instanced only): rgb = target colour, a = how much to recolour (keeps the texture's light/dark detail).
    // Every InstancedMesh using a foliage material must carry aTint (Nature.ts adds it; zeros = untinted).
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vTint;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
float tLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
diffuseColor.rgb = mix(diffuseColor.rgb, vTint.rgb * tLum * 2.4, vTint.a);`,
      );
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nuniform float uWindTime;\nvarying vec4 vTint;\n#ifdef USE_INSTANCING\nattribute vec4 aTint;\n#endif").replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
vTint = vec4(0.0);
#ifdef USE_INSTANCING
vTint = aTint;
{
  vec3 wBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  float wT = uWindTime * ${speed.toFixed(3)};
  float gust = 0.6 + 0.4 * sin(wT * 0.37 + wBase.x * 0.021 + wBase.z * 0.017);
  float ph = wT + wBase.x * 0.31 + wBase.z * 0.23;
  float k = max(position.y, 0.0) * ${amp.toFixed(4)} * gust;
  transformed.x += (sin(ph) + 0.35 * sin(ph * 2.7 + position.z)) * k;
  transformed.z += (cos(ph * 0.83) + 0.35 * sin(ph * 3.1 + position.x)) * k * 0.6;
}
#endif`,
    );
  };
  mat.customProgramCacheKey = () => `wind${amp}`;
  mat.needsUpdate = true;
}
