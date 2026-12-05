// Weather: a deterministic forecast from the shared world clock (everyone in a world sees the same squall at the
// same moment, with no network traffic), plus its effects: rain streaks around the camera, a grey storm sky,
// bigger seas, and lightning.
import * as THREE from "three";

export interface WeatherState {
  /** 0..1 rain */
  rain: number;
  /** 0..1 storm (wind, waves, lightning) */
  storm: number;
  kind: "clear" | "squall" | "storm";
}

const SLOT = 6 * 60 * 1000; // weather changes at most every 6 minutes
const RAMP = 80_000; // ...blending over 80 s

function hash(a: number, b: number) {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return s - Math.floor(s);
}
function slot(seed: number, i: number): [number, number] {
  const h = hash(seed, i);
  // about a third of the time it rains: 68% clear, 23% squalls, 9% storms
  return h < 0.68 ? [0, 0] : h < 0.91 ? [0.75, 0.1] : [1, 1];
}

export function seedFor(id: string) {
  let h = 7;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 100003;
  return h;
}

/**
 * The weather where you are: Lý Sơn's waters and the mainland each have their own forecast (a squall over the
 * island isn't raining on Quảng Ngãi), blended across the strait between them.
 */
export function weatherHere(ms: number, seed: number, x: number, z: number): WeatherState {
  const k = THREE.MathUtils.smoothstep(Math.hypot(x, z), 650, 1000);
  if (k <= 0) return weatherAt(ms, seed);
  const main = weatherAt(ms, seed + 7919);
  if (k >= 1) return main;
  const isle = weatherAt(ms, seed);
  return { rain: isle.rain + (main.rain - isle.rain) * k, storm: isle.storm + (main.storm - isle.storm) * k, kind: k > 0.5 ? main.kind : isle.kind };
}

export function weatherAt(ms: number, seed: number): WeatherState {
  const i = Math.floor(ms / SLOT), f = ms - i * SLOT;
  const prev = slot(seed, i - 1), cur = slot(seed, i);
  const k = THREE.MathUtils.smoothstep(f, 0, RAMP);
  const rain = prev[0] + (cur[0] - prev[0]) * k, storm = prev[1] + (cur[1] - prev[1]) * k;
  return { rain, storm, kind: cur[1] > 0.5 ? "storm" : cur[0] > 0.5 ? "squall" : "clear" };
}

const N = 2600, BOX = 50, H = 26;

/** Rain streaks that follow the camera (vertex shader wraps them, so no per-frame CPU work). */
export class Rain {
  readonly mesh: THREE.LineSegments;
  private uniforms = { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uOpacity: { value: 0 }, uWind: { value: new THREE.Vector2(2, 1) } };
  constructor(scene: THREE.Scene) {
    const seed = new Float32Array(N * 2 * 3), end = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const x = Math.random() * BOX, y = Math.random() * H, z = Math.random() * BOX;
      seed.set([x, y, z, x, y, z], i * 6);
      end[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(seed, 3));
    g.setAttribute("aEnd", new THREE.BufferAttribute(end, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        uniform float uTime; uniform vec3 uCam; uniform vec2 uWind; attribute float aEnd;
        void main() {
          vec3 p = position;
          p.y = mod(p.y - uTime * 19.0, ${H.toFixed(1)});
          p.x = mod(p.x - uCam.x + uWind.x * uTime, ${BOX.toFixed(1)}) - ${(BOX / 2).toFixed(1)};
          p.z = mod(p.z - uCam.z + uWind.y * uTime, ${BOX.toFixed(1)}) - ${(BOX / 2).toFixed(1)};
          vec3 w = vec3(p.x + uCam.x, p.y + uCam.y - ${(H / 2).toFixed(1)}, p.z + uCam.z);
          w += aEnd * vec3(uWind.x * 0.07, 1.1, uWind.y * 0.07);
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        void main() { gl_FragColor = vec4(0.78, 0.84, 0.9, uOpacity); }`,
    });
    this.mesh = new THREE.LineSegments(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  update(t: number, cam: THREE.Vector3, w: WeatherState, underRoof: boolean) {
    const o = w.rain * 0.6 * (underRoof ? 0 : 1);
    this.mesh.visible = o > 0.01;
    if (!this.mesh.visible) return;
    this.uniforms.uTime.value = t;
    this.uniforms.uCam.value.copy(cam);
    this.uniforms.uOpacity.value = o;
    this.uniforms.uWind.value.set(2 + 7 * w.storm, 1 + 3 * w.storm);
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
  }
}
