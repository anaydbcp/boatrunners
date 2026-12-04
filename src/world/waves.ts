// Ocean surface height field. The SAME formula is used by the water shader (GLSL generated
// from WAVES below) and by CPU-side buoyancy / swimming, so boats ride the waves you see.

export interface Wave {
  dir: [number, number]; // normalised xz direction
  amp: number; // metres
  len: number; // wavelength metres
  phase: number;
}

const raw: Wave[] = [
  { dir: [0.8, 0.6], amp: 0.22, len: 23, phase: 0.0 },
  { dir: [-0.3, 0.95], amp: 0.13, len: 13, phase: 1.7 },
  { dir: [0.95, -0.3], amp: 0.08, len: 7.5, phase: 4.1 },
  { dir: [-0.7, -0.7], amp: 0.05, len: 4.3, phase: 2.6 },
];

export const WAVES: Wave[] = raw.map((w) => {
  const l = Math.hypot(w.dir[0], w.dir[1]);
  return { ...w, dir: [w.dir[0] / l, w.dir[1] / l] };
});

const K = WAVES.map((w) => (2 * Math.PI) / w.len);
const OMEGA = K.map((k) => Math.sqrt(9.81 * k));

/** Waves fade out near the camera-independent far field to avoid aliasing on the far plane. */
export const WAVE_FADE_START = 180;
export const WAVE_FADE_END = 240;

/** Seconds used for wave animation; wraps hourly to keep float precision in shaders. */
export function waveTime(nowMs: number): number {
  return (nowMs % 3_600_000) / 1000;
}

/** Sea state multiplier (storms raise it); applies to the CPU waves and, via uWaveScale, the water shader. */
export const sea = { scale: 1 };

export function waveHeight(x: number, z: number, t: number, scale = sea.scale): number {
  let h = 0;
  for (let i = 0; i < WAVES.length; i++) {
    const w = WAVES[i];
    h += w.amp * Math.sin(K[i] * (w.dir[0] * x + w.dir[1] * z) - OMEGA[i] * t + w.phase);
  }
  return h * scale;
}

/** Surface normal (unnormalised gradient form) at x,z. */
export function waveNormal(x: number, z: number, t: number, scale = sea.scale): [number, number, number] {
  let dx = 0,
    dz = 0;
  for (let i = 0; i < WAVES.length; i++) {
    const w = WAVES[i];
    const c = w.amp * K[i] * Math.cos(K[i] * (w.dir[0] * x + w.dir[1] * z) - OMEGA[i] * t + w.phase);
    dx += c * w.dir[0];
    dz += c * w.dir[1];
  }
  const nx = -dx * scale,
    nz = -dz * scale,
    ny = 1;
  const l = Math.hypot(nx, ny, nz);
  return [nx / l, ny / l, nz / l];
}

/** GLSL implementation of waveHeight / waveGrad (uniform: uTime, uWaveScale). */
export function wavesGLSL(): string {
  const f = (n: number) => n.toFixed(6);
  const terms = WAVES.map((w, i) => {
    const arg = `${f(K[i])} * dot(vec2(${f(w.dir[0])}, ${f(w.dir[1])}), p) - ${f(OMEGA[i])} * t + ${f(w.phase)}`;
    return { arg, amp: w.amp, k: K[i], dir: w.dir };
  });
  return `
float waveHeight(vec2 p, float t) {
  float h = 0.0;
  ${terms.map((tm) => `h += ${f(tm.amp)} * sin(${tm.arg});`).join("\n  ")}
  return h;
}
vec2 waveGrad(vec2 p, float t) {
  vec2 g = vec2(0.0);
  ${terms
    .map((tm) => `g += ${f(tm.amp * tm.k)} * cos(${tm.arg}) * vec2(${f(tm.dir[0])}, ${f(tm.dir[1])});`)
    .join("\n  ")}
  return g;
}
`;
}
