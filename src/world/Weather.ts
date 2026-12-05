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
  // mostly fair: it rains about one slot in six (84% clear, 11% squalls, 5% storms), and a rainy slot is never
  // followed straight by another (see weatherAt), so a wet spell is one 6-minute shower, not half an hour of it
  return h < 0.84 ? [0, 0] : h < 0.95 ? [0.65, 0.1] : [1, 1];
}

/** A slot's weather, except that rain right after rain clears instead (no back-to-back wet slots). */
function wet(seed: number, i: number): [number, number] {
  const cur = slot(seed, i);
  return cur[0] > 0 && slot(seed, i - 1)[0] > 0 && slot(seed, i - 2)[0] === 0 ? [0, 0] : cur;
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
  const prev = wet(seed, i - 1), cur = wet(seed, i);
  const k = THREE.MathUtils.smoothstep(f, 0, RAMP);
  const rain = prev[0] + (cur[0] - prev[0]) * k, storm = prev[1] + (cur[1] - prev[1]) * k;
  return { rain, storm, kind: cur[1] > 0.5 ? "storm" : cur[0] > 0.5 ? "squall" : "clear" };
}


const N = 3200, BOX = 50, H = 26;
const SPLASHES = 320, SPLASH_R = 18, SPLASH_LIFE = 0.42;

/**
 * Rain: three layers around the camera.
 * - Streaks: thin lines that fall at slightly different speeds and lengths, bright at the head and fading to
 *   nothing up the tail, slanting with the wind and thinning out toward the edge of their box (so it has no edge).
 *   A vertex shader wraps them round the camera: no per-frame CPU work.
 * - A curtain: a tall open cylinder further out with fine streaks scrolling down it, so the rain has depth and
 *   greys out the distance instead of stopping 25 m away.
 * - Splashes: little rings that pop on the ground and the sea round your feet.
 * All of it tints with the light (dim at night, a flash of white with lightning) and stops under a roof.
 */
export class Rain {
  readonly mesh: THREE.LineSegments;
  private curtain: THREE.Mesh;
  private splash: THREE.Points;
  private uniforms = {
    uTime: { value: 0 },
    uCam: { value: new THREE.Vector3() },
    uOpacity: { value: 0 },
    uWind: { value: new THREE.Vector2(2, 1) },
    uColor: { value: new THREE.Color(0.78, 0.84, 0.9) },
    uPx: { value: 500 },
  };
  private sPos: Float32Array;
  private sCycle: Int32Array;
  private sPhase: Float32Array;

  constructor(
    scene: THREE.Scene,
    /** surface height (ground or sea) where a splash should land; null: none there (under a roof, say) */
    private surface: (x: number, z: number) => number | null = () => null,
  ) {
    const pos = new Float32Array(N * 2 * 3), end = new Float32Array(N * 2), rnd = new Float32Array(N * 2 * 2);
    for (let i = 0; i < N; i++) {
      const x = Math.random() * BOX, y = Math.random() * H, z = Math.random() * BOX;
      pos.set([x, y, z, x, y, z], i * 6);
      end[i * 2 + 1] = 1;
      const a = Math.random(), b = Math.random();
      rnd.set([a, b, a, b], i * 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aEnd", new THREE.BufferAttribute(end, 1));
    g.setAttribute("aRnd", new THREE.BufferAttribute(rnd, 2));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        uniform float uTime; uniform vec3 uCam; uniform vec2 uWind; attribute float aEnd; attribute vec2 aRnd;
        varying float vEnd; varying float vFade;
        void main() {
          vec3 p = position;
          float speed = 16.0 + 9.0 * aRnd.x;
          p.y = mod(p.y - uTime * speed, ${H.toFixed(1)});
          p.x = mod(p.x - uCam.x + uWind.x * uTime, ${BOX.toFixed(1)}) - ${(BOX / 2).toFixed(1)};
          p.z = mod(p.z - uCam.z + uWind.y * uTime, ${BOX.toFixed(1)}) - ${(BOX / 2).toFixed(1)};
          float r = length(p.xz);
          vec3 w = vec3(p.x + uCam.x, p.y + uCam.y - ${(H / 2).toFixed(1)}, p.z + uCam.z);
          float len = 0.55 + 0.9 * aRnd.y;
          // the tail trails up and upwind of the head
          w += aEnd * len * vec3(uWind.x * 0.06, 1.0, uWind.y * 0.06);
          vEnd = aEnd;
          // thin out toward the box's edge, and right at the lens (a streak through your eye is just a smear)
          vFade = (1.0 - smoothstep(${(BOX * 0.3).toFixed(1)}, ${(BOX * 0.5).toFixed(1)}, r)) * smoothstep(0.4, 2.0, length(w - uCam));
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uOpacity; uniform vec3 uColor; varying float vEnd; varying float vFade;
        void main() { gl_FragColor = vec4(uColor, uOpacity * vFade * mix(1.0, 0.15, vEnd)); }`,
    });
    this.mesh = new THREE.LineSegments(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    scene.add(this.mesh);

    // the curtain further out
    const cg = new THREE.CylinderGeometry(34, 34, 70, 48, 1, true);
    const cmat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      vertexShader: /* glsl */ `
        varying vec2 vUv; varying float vY;
        void main() { vUv = uv; vY = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform float uOpacity; uniform vec3 uColor; uniform vec2 uWind;
        varying vec2 vUv; varying float vY;
        float h1(float n) { return fract(sin(n * 91.345) * 47453.5453); }
        void main() {
          float a = 0.0;
          for (int k = 0; k < 3; k++) {
            float fk = float(k);
            float cols = 520.0 + fk * 260.0;
            float u = vUv.x * cols + vUv.y * (uWind.x * 0.6) * (1.0 + fk);
            float c = floor(u), fx = fract(u);
            float off = h1(c + fk * 17.0), sp = 1.4 + h1(c * 1.7 + fk) * 0.9;
            float y = fract(vUv.y * (3.0 + fk) + uTime * sp + off);
            float streak = smoothstep(0.0, 0.03, y) * (1.0 - smoothstep(0.03, 0.22, y));
            float thin = 1.0 - smoothstep(0.0, 0.18, abs(fx - 0.5));
            a += streak * thin * step(0.45, h1(c * 3.1 + fk * 5.0)) * (0.55 - fk * 0.12);
          }
          float band = smoothstep(-35.0, -20.0, vY) * (1.0 - smoothstep(10.0, 35.0, vY));
          gl_FragColor = vec4(uColor, a * band * uOpacity * 0.6);
        }`,
    });
    this.curtain = new THREE.Mesh(cg, cmat);
    this.curtain.frustumCulled = false;
    this.curtain.renderOrder = 4;
    this.curtain.visible = false;
    scene.add(this.curtain);

    // splashes
    this.sPos = new Float32Array(SPLASHES * 3).fill(-1e4);
    this.sCycle = new Int32Array(SPLASHES).fill(-1);
    this.sPhase = new Float32Array(SPLASHES);
    const sRnd = new Float32Array(SPLASHES);
    for (let i = 0; i < SPLASHES; i++) {
      this.sPhase[i] = Math.random();
      sRnd[i] = Math.random();
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(this.sPos, 3));
    sg.setAttribute("aPhase", new THREE.BufferAttribute(this.sPhase, 1));
    sg.setAttribute("aRnd", new THREE.BufferAttribute(sRnd, 1));
    const smat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        uniform float uTime; uniform float uPx; attribute float aPhase; attribute float aRnd; varying float vAge;
        void main() {
          vAge = fract(uTime / ${SPLASH_LIFE.toFixed(2)} + aPhase);
          vec4 mv = modelViewMatrix * vec4(position + vec3(0.0, 0.03, 0.0), 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = (0.22 + 0.22 * aRnd) * uPx / max(0.5, -mv.z);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uOpacity; uniform vec3 uColor; varying float vAge;
        void main() {
          // a flat ring seen from above-ish: squash the sprite into an ellipse that grows and fades
          vec2 p = gl_PointCoord - 0.5; p.y *= 2.6;
          float d = length(p) * 2.0, r = 0.15 + vAge * 0.8;
          float ring = smoothstep(r - 0.16, r, d) * (1.0 - smoothstep(r, r + 0.1, d));
          // and a droplet kicked up at the start
          float drop = (1.0 - smoothstep(0.0, 0.25, vAge)) * (1.0 - smoothstep(0.05, 0.16, length(gl_PointCoord - vec2(0.5, 0.5 - vAge * 1.2))));
          float a = (ring * (1.0 - vAge) + drop) * uOpacity * 0.85;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uColor * 1.08, a);
        }`,
    });
    this.splash = new THREE.Points(sg, smat);
    this.splash.frustumCulled = false;
    this.splash.renderOrder = 5;
    this.splash.visible = false;
    scene.add(this.splash);
  }

  /**
   * `light`: how lit the scene is (1 day, ~0.25 at night, up with a lightning flash). `underRoof`: hide it all
   * (you're indoors).
   */
  update(t: number, cam: THREE.Vector3, w: WeatherState, underRoof: boolean, light = 1) {
    const o = w.rain * 0.8 * (underRoof ? 0 : 1);
    const on = o > 0.01;
    this.mesh.visible = this.curtain.visible = this.splash.visible = on;
    if (!on) return;
    const u = this.uniforms;
    u.uTime.value = t;
    u.uCam.value.copy(cam);
    u.uOpacity.value = o;
    u.uWind.value.set(2 + 7 * w.storm, 1 + 3 * w.storm);
    const l = THREE.MathUtils.clamp(light, 0.15, 1.6);
    u.uColor.value.setRGB(0.78, 0.84, 0.9).lerp(new THREE.Color(0.62, 0.67, 0.74), w.storm).multiplyScalar(l);
    u.uPx.value = (window.innerHeight * Math.min(window.devicePixelRatio, 2)) / 2;
    this.curtain.position.set(cam.x, cam.y, cam.z);
    // splashes: each lives SPLASH_LIFE s, then pops up somewhere else near you
    const pos = this.sPos;
    let moved = false;
    const n = Math.round(SPLASHES * Math.min(1, w.rain * 1.1));
    for (let i = 0; i < SPLASHES; i++) {
      const c = Math.floor(t / SPLASH_LIFE + this.sPhase[i]);
      if (c === this.sCycle[i]) continue;
      this.sCycle[i] = c;
      moved = true;
      if (i >= n) {
        pos[i * 3 + 1] = -1e4;
        continue;
      }
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * SPLASH_R;
      const x = cam.x + Math.cos(a) * r, z = cam.z + Math.sin(a) * r;
      const y = this.surface(x, z);
      pos[i * 3] = x;
      pos[i * 3 + 1] = y ?? -1e4;
      pos[i * 3 + 2] = z;
    }
    if (moved) this.splash.geometry.attributes.position.needsUpdate = true;
  }

  dispose() {
    for (const o of [this.mesh, this.curtain, this.splash]) {
      o.removeFromParent();
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  }
}
