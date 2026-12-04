import { prefGet, prefSet } from "../net/identity";

export type Quality = "low" | "medium" | "high";
export type CameraView = "first" | "third";

export interface Settings {
  /** mouse / stick look speed multiplier */
  sensitivity: number;
  invertY: boolean;
  /** vertical field of view, degrees */
  fov: number;
  /** low: 1x pixels, no shadows, sparse grass · medium: ≤1.5x, shadows · high: ≤2x, crisp shadows, dense grass */
  quality: Quality;
  /** master volume 0..1 */
  volume: number;
  /** first-person (default, most immersive) or over-the-shoulder third-person; V toggles in game */
  camera: CameraView;
  /** lower the quality automatically if the game runs slowly (off once you pick a quality yourself) */
  autoQuality: boolean;
}

export const DEFAULT_SETTINGS: Settings = { sensitivity: 1, invertY: false, fov: 70, quality: "high", volume: 0.8, camera: "first", autoQuality: true };

const KEY = "settings_v1";
const clamp = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

function load(): Settings {
  let raw: Partial<Settings> = {};
  try {
    raw = JSON.parse(prefGet(KEY) ?? "{}") ?? {};
  } catch {
    /* defaults */
  }
  const d = DEFAULT_SETTINGS;
  return {
    sensitivity: clamp(raw.sensitivity, 0.2, 3, d.sensitivity),
    invertY: typeof raw.invertY === "boolean" ? raw.invertY : d.invertY,
    fov: clamp(raw.fov, 50, 90, d.fov),
    quality: raw.quality === "low" || raw.quality === "medium" || raw.quality === "high" ? raw.quality : d.quality,
    volume: clamp(raw.volume, 0, 1, d.volume),
    camera: raw.camera === "third" || raw.camera === "first" ? raw.camera : d.camera,
    autoQuality: typeof raw.autoQuality === "boolean" ? raw.autoQuality : d.autoQuality,
  };
}

/** Player preferences, persisted per browser. Subscribers are called immediately and on every change. */
class SettingsStore {
  private s = load();
  private subs = new Set<(s: Settings) => void>();
  get value(): Readonly<Settings> {
    return this.s;
  }
  set(patch: Partial<Settings>) {
    this.s = { ...this.s, ...patch };
    prefSet(KEY, JSON.stringify(this.s));
    for (const f of this.subs) f(this.s);
  }
  reset() {
    this.set({ ...DEFAULT_SETTINGS });
  }
  subscribe(f: (s: Settings) => void): () => void {
    this.subs.add(f);
    f(this.s);
    return () => this.subs.delete(f);
  }
}

export const settings = new SettingsStore();
