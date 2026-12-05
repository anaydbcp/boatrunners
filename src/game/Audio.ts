// Procedural soundscape (WebAudio, no sample files): ambient layers driven by where you are and the time of day,
// plus small synthesized effects. Everything runs through one master gain tied to Settings → Volume.

import { Music, type MusicMood } from "./Music";

type Env = {
  /** 0..1 how close the sea is (1 on the water / at the waterline) */
  sea: number;
  /** 0..1 exposure to wind (high ground, open water) */
  wind: number;
  /** 0..1 trees around */
  forest: number;
  /** 0..1 night */
  night: number;
};

export type Surface = "grass" | "sand" | "stone" | "wood";

/** How loud the ambient bed (surf, wind, leaves, rain, birds, crickets) is, relative to its original mix. */
const AMBIENT = 0.6;

function noiseBuffer(ctx: AudioContext, seconds: number, color: "white" | "pink" | "brown") {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (color === "white") d[i] = w * 0.5;
    else if (color === "pink") {
      b0 = 0.997 * b0 + w * 0.029591;
      b1 = 0.985 * b1 + w * 0.032534;
      b2 = 0.95 * b2 + w * 0.048056;
      d[i] = (b0 + b1 + b2 + w * 0.05) * 0.9;
    } else {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.2;
    }
  }
  return buf;
}

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private layers: Record<string, GainNode> = {};
  private white!: AudioBuffer;
  private volume = 0.8;
  private nextBird = 0;
  private nextCricket = 0;
  private swellPhase = Math.random() * 10;

  /** Browsers only allow audio after a user gesture: call from a click/keypress (e.g. pointer lock). */
  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    try {
      this.ctx = new AudioContext();
    } catch {
      return; // no audio available
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(ctx.destination);
    this.white = noiseBuffer(ctx, 2, "white");
    const pink = noiseBuffer(ctx, 4, "pink");
    const brown = noiseBuffer(ctx, 4, "brown");
    const loop = (buf: AudioBuffer, filter: BiquadFilterType, freq: number, q = 0.7) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.loopStart = Math.random() * 1;
      const f = ctx.createBiquadFilter();
      f.type = filter;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(this.master);
      src.start(0, Math.random() * 2);
      return { g, f };
    };
    // surf: deep rumble + a brighter wash, both swelling in slow sets
    this.layers.surf = loop(brown, "lowpass", 420).g;
    const wash = loop(pink, "bandpass", 1100, 0.6);
    this.layers.wash = wash.g;
    this.layers.wind = loop(pink, "bandpass", 520, 1.4).g;
    this.layers.leaves = loop(this.white, "highpass", 3200, 0.5).g;
    this.layers.rain = loop(pink, "highpass", 1400, 0.4).g;
    this.layers.rainLow = loop(brown, "lowpass", 900).g;
    this.music = new Music(ctx, this.master);
  }

  /** Weather: rain hiss (muffled under a roof) and gale. */
  private rain = 0;
  private storm = 0;
  setWeather(rain: number, storm: number) {
    this.rain = rain;
    this.storm = storm;
  }

  /** A thunderclap `delay` seconds after the flash (distance). */
  thunder(delay: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    const near = delay < 0.6; // a close strike: a sharp crack ahead of the boom, and a longer roll after it
    window.setTimeout(() => {
      if (near) this.burst("bandpass", 1600, 0.4, 0.003, 0.35, 0.55);
      this.burst("lowpass", 160, 0.5, 0.05, near ? 3.6 : 2.6, near ? 1 : 0.7, 0.6);
      this.burst("lowpass", 420, 0.6, 0.01, 0.9, near ? 0.45 : 0.25);
    }, delay * 1000);
  }

  /** Village / castle music (see Music.ts): 0 at sea, up to 1 in the middle of a settlement. */
  private music: Music | null = null;
  setMusic(level: number, mood: MusicMood = "village") {
    this.music?.set(level, mood);
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  /** Per frame: crossfade the ambient layers toward what the environment calls for. */
  update(dt: number, env: Env) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    const t = ctx.currentTime;
    this.swellPhase += dt;
    const swell = 0.55 + 0.45 * Math.sin(this.swellPhase * 0.55) * Math.sin(this.swellPhase * 0.17 + 1.3);
    // (the ambient bed sits well under effects and music: AMBIENT scales every layer of it)
    const set = (k: string, v: number) => this.layers[k]?.gain.setTargetAtTime(v * AMBIENT, t, 0.25);
    set("surf", 0.55 * env.sea * (0.6 + 0.4 * swell));
    set("wash", 0.22 * env.sea * swell * swell);
    const gust = 0.6 + 0.4 * Math.sin(this.swellPhase * 0.31) * Math.sin(this.swellPhase * 0.09 + 2);
    set("wind", 0.12 + 0.3 * env.wind * gust);
    set("leaves", 0.05 * env.forest * gust * (1 + 2 * this.storm) * (1 - 0.5 * env.night));
    set("rain", 0.16 * this.rain);
    set("rainLow", 0.12 * this.rain + 0.1 * this.storm);
    if (this.storm > 0) set("wind", (0.12 + 0.3 * env.wind * gust) * (1 + 1.6 * this.storm));
    // birds by day in the trees and fields, crickets at night on land
    if (t > this.nextBird) {
      this.nextBird = t + 1.5 + Math.random() * 5;
      if (env.night < 0.4 && env.sea < 0.8 && Math.random() < 0.4 + 0.5 * env.forest) this.bird((0.06 + 0.06 * env.forest) * AMBIENT);
    }
    this.music?.update();
    if (t > this.nextCricket) {
      this.nextCricket = t + 0.35 + Math.random() * 0.9;
      if (env.night > 0.5 && env.sea < 0.85) this.cricket(0.025 * env.night * AMBIENT);
    }
  }

  private env(attack: number, hold: number, release: number, peak: number) {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.setValueAtTime(peak, t + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + release);
    g.connect(this.master);
    return { g, t, end: t + attack + hold + release + 0.05 };
  }

  private burst(filter: BiquadFilterType, freq: number, q: number, attack: number, release: number, peak: number, rate = 1) {
    if (!this.ctx || this.ctx.state !== "running") return;
    const ctx = this.ctx;
    const { g, t, end } = this.env(attack, 0, release, peak);
    const src = ctx.createBufferSource();
    src.buffer = this.white;
    src.playbackRate.value = rate;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.frequency.value = freq;
    f.Q.value = q;
    src.connect(f).connect(g);
    src.start(t, Math.random());
    src.stop(end);
  }

  private tone(freq: number, to: number, attack: number, release: number, peak: number, type: OscillatorType = "sine", delay = 0) {
    if (!this.ctx || this.ctx.state !== "running") return;
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    const { g, t, end } = this.env(attack, 0, release, peak);
    o.frequency.setValueAtTime(freq, t + delay);
    o.frequency.exponentialRampToValueAtTime(to, t + delay + attack + release);
    o.connect(g);
    o.start(t + delay);
    o.stop(end + delay);
  }

  private bird(vol: number) {
    const base = 2600 + Math.random() * 2200;
    const n = 2 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) this.tone(base * (0.9 + Math.random() * 0.3), base * (1.15 + Math.random() * 0.4), 0.01, 0.07, vol, "sine", i * (0.09 + Math.random() * 0.05));
  }

  private cricket(vol: number) {
    for (let i = 0; i < 3; i++) this.tone(4300, 4200, 0.004, 0.025, vol, "triangle", i * 0.055);
  }

  // ------------------------------------------------------------------ effects
  footstep(surface: Surface, loud = 1) {
    if (surface === "wood") this.burst("bandpass", 420, 2.5, 0.003, 0.09, 0.22 * loud, 0.7);
    else if (surface === "stone") this.burst("bandpass", 1800, 1.8, 0.002, 0.05, 0.16 * loud);
    else if (surface === "sand") this.burst("highpass", 2500, 0.6, 0.01, 0.12, 0.07 * loud);
    else this.burst("lowpass", 1400, 0.8, 0.008, 0.1, 0.1 * loud);
  }
  oar() {
    this.burst("bandpass", 700, 0.9, 0.04, 0.45, 0.22, 0.8);
    this.burst("highpass", 2200, 0.5, 0.02, 0.25, 0.06);
  }
  splash(big = false) {
    this.burst("bandpass", big ? 600 : 1200, 0.7, 0.005, big ? 0.5 : 0.25, big ? 0.3 : 0.15);
  }
  chop() {
    this.tone(170, 70, 0.003, 0.16, 0.35, "sine");
    this.burst("bandpass", 1500, 2, 0.001, 0.05, 0.2);
  }
  rustle() {
    this.burst("highpass", 2600, 0.5, 0.04, 0.3, 0.1);
  }
  coin() {
    this.tone(1320, 1320, 0.003, 0.18, 0.12, "triangle");
    this.tone(1760, 1760, 0.003, 0.3, 0.1, "triangle", 0.07);
  }
  craft() {
    this.tone(660, 660, 0.003, 0.12, 0.1, "triangle");
    this.tone(990, 990, 0.003, 0.2, 0.1, "triangle", 0.09);
  }
  bite() {
    this.tone(880, 1320, 0.01, 0.12, 0.12, "square");
  }
  /** A cannon going off (`far` 0 = right here, 1 = distant: duller and quieter). */
  boom(far = 0) {
    const k = 1 - Math.min(1, Math.max(0, far)) * 0.8;
    this.tone(95, 38, 0.004, 0.7, 0.55 * k, "sine");
    this.burst("lowpass", 900 - far * 600, 0.7, 0.003, 0.9, 0.45 * k);
    if (far < 0.5) this.burst("bandpass", 2400, 1, 0.001, 0.12, 0.18 * k);
  }
  /** Timber splintering: a cannonball or a rock through the hull. */
  crunch() {
    this.burst("bandpass", 380, 1.4, 0.002, 0.35, 0.4, 0.8);
    this.tone(140, 60, 0.002, 0.25, 0.3, "triangle");
    this.burst("highpass", 1800, 0.6, 0.004, 0.2, 0.12);
  }
  ping() {
    this.tone(1180, 1180, 0.003, 0.14, 0.07, "sine");
  }
  /** A race mark rounded: a bright rising arpeggio, a step higher for each mark (0 = the start gun). */
  chime(step = 0) {
    const base = 660 * Math.pow(2, (Math.min(step, 12) * 2) / 12);
    [1, 1.26, 1.5, 2].forEach((m, i) => this.tone(base * m, base * m, 0.004, 0.32 + i * 0.06, 0.09, "triangle", i * 0.065));
    this.tone(base * 4, base * 4.02, 0.002, 0.5, 0.03, "sine", 0.2);
  }

  // ------------------------------------------------------------------ combat
  /** A pirate war horn: two long, low, brassy blasts (`far` 0 = right here, 1 = distant). */
  horn(far = 0) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    const k = 1 - Math.min(1, Math.max(0, far)) * 0.6;
    const blast = (at: number, len: number, f0: number) => {
      const t = ctx.currentTime + at;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.2 * k, t + 0.2);
      g.gain.setValueAtTime(0.2 * k, t + len - 0.35);
      g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.Q.value = 3;
      lp.frequency.setValueAtTime(260, t);
      lp.frequency.linearRampToValueAtTime(250 + 800 * k, t + 0.3);
      lp.frequency.linearRampToValueAtTime(180 + 500 * k, t + len);
      lp.connect(g).connect(this.master);
      for (const det of [1, 1.006, 0.5]) {
        const o = ctx.createOscillator();
        o.type = "sawtooth";
        o.frequency.setValueAtTime(f0 * det * 0.93, t);
        o.frequency.exponentialRampToValueAtTime(f0 * det, t + 0.22);
        o.connect(lp);
        o.start(t);
        o.stop(t + len + 0.05);
      }
    };
    blast(0, 1.5, 110);
    blast(1.75, 2.4, 98);
  }
  /** A blade biting: a meaty thud with a crack and a short ring (`kill`: heavier, with a low boom). */
  hit(kill = false) {
    this.tone(kill ? 120 : 165, 48, 0.002, kill ? 0.3 : 0.15, 0.5, "sine");
    this.burst("lowpass", 1100, 0.8, 0.001, 0.1, 0.4);
    this.burst("bandpass", 3200, 2.2, 0.001, 0.04, 0.2);
    if (kill) {
      this.tone(70, 32, 0.003, 0.55, 0.45, "sine");
      this.burst("lowpass", 380, 0.7, 0.004, 0.45, 0.3);
    }
  }
  /** Your weapon connecting: a sword's bright steel "shing", a spear's hard wooden-shafted "thock". */
  blade(kind: "sword" | "spear", counter = false) {
    if (kind === "sword") {
      this.tone(2350, 2250, 0.002, 0.28, 0.06, "triangle");
      this.tone(3520, 3400, 0.002, 0.2, 0.035, "sine");
      this.burst("highpass", 5200, 0.7, 0.002, 0.12, 0.12);
    } else {
      this.tone(420, 180, 0.002, 0.09, 0.3, "triangle");
      this.burst("bandpass", 1300, 3, 0.001, 0.05, 0.25);
    }
    if (counter) {
      this.tone(1760, 1760, 0.003, 0.25, 0.08, "triangle", 0.03);
      this.tone(2640, 2640, 0.003, 0.35, 0.06, "triangle", 0.09);
    }
  }
  /** You slid clear of a blow: a fast air-rush and a bright little ping. */
  dodge() {
    this.burst("bandpass", 900, 0.9, 0.01, 0.22, 0.28, 1.4);
    this.tone(1560, 2340, 0.004, 0.16, 0.07, "sine", 0.04);
  }
  /** Going under: a gulp of water and a few bubbles rising. */
  gurgle() {
    this.burst("lowpass", 500, 0.9, 0.01, 0.25, 0.3, 0.6);
    for (let i = 0; i < 4; i++) this.tone(300 + Math.random() * 300, 700 + Math.random() * 500, 0.005, 0.06, 0.06, "sine", 0.08 + i * (0.07 + Math.random() * 0.06));
  }
  /** Back on land, gasping for air. */
  gasp() {
    this.burst("bandpass", 1400, 0.7, 0.06, 0.35, 0.16, 0.9);
    this.burst("bandpass", 1000, 0.6, 0.05, 0.4, 0.12, 0.8);
  }
  /** The arena crowd: a swelling roar, with claps and whoops when `big` (a knockdown, a win). */
  crowd(vol = 1, big = false) {
    if (vol <= 0.02) return;
    this.burst("bandpass", 620, 0.5, big ? 0.15 : 0.3, big ? 2.2 : 1.3, (big ? 0.3 : 0.16) * vol, 0.8);
    this.burst("bandpass", 1350, 0.7, big ? 0.2 : 0.35, big ? 1.9 : 1.1, (big ? 0.17 : 0.09) * vol, 0.9);
    const claps = big ? 14 : 6;
    for (let i = 0; i < claps; i++)
      window.setTimeout(() => this.burst("highpass", 1800 + Math.random() * 1500, 1.2, 0.001, 0.05, 0.07 * vol), 120 + Math.random() * (big ? 1700 : 900));
    if (big) for (let i = 0; i < 3; i++) this.tone(700 + Math.random() * 300, 1100 + Math.random() * 400, 0.05, 0.35, 0.025 * vol, "triangle", 0.2 + i * 0.3 + Math.random() * 0.2);
  }
  /** The arena's great bronze bell: a deep strike that hums away. */
  gong(vol = 1) {
    for (const [f, a, r] of [[98, 0.3, 3.2], [196.5, 0.14, 2.4], [293, 0.08, 1.8], [412, 0.05, 1.2], [587, 0.03, 0.8]] as const) this.tone(f, f * 0.995, 0.004, r, a * vol, "sine");
    this.burst("lowpass", 900, 0.8, 0.001, 0.12, 0.25 * vol);
  }
  /** A blow turned aside: a bright clang of blade on blade. */
  clang() {
    this.tone(1850, 1800, 0.001, 0.35, 0.09, "triangle");
    this.tone(2730, 2700, 0.001, 0.25, 0.05, "sine");
    this.burst("bandpass", 4200, 3, 0.001, 0.06, 0.2);
  }
  /** You took a hit: a dull body blow. */
  ouch() {
    this.tone(110, 55, 0.003, 0.2, 0.45, "sine");
    this.burst("lowpass", 700, 0.7, 0.002, 0.14, 0.35);
  }
  /** A boss's roar before a charge: a growling low swell. */
  roar(vol = 1) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.32 * vol, t + 0.18);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 520;
    lp.Q.value = 4;
    lp.connect(g).connect(this.master);
    for (const f of [72, 75.5, 108]) {
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.7, t + 0.9);
      o.connect(lp);
      o.start(t);
      o.stop(t + 0.95);
    }
    this.burst("bandpass", 380, 1.2, 0.08, 0.6, 0.18 * vol, 0.5);
  }
  /** Something huge hitting the ground (a leap's landing, a sword slammed down): a boom and a rumble. */
  slam(vol = 1, wet = false) {
    this.tone(85, 30, 0.003, 0.7, 0.6 * vol, "sine");
    this.burst("lowpass", wet ? 700 : 500, 0.7, 0.003, 0.8, 0.5 * vol);
    if (wet) this.burst("bandpass", 1400, 0.6, 0.02, 0.9, 0.22 * vol);
    else this.burst("bandpass", 2200, 1, 0.001, 0.12, 0.2 * vol);
  }
  /** A ghost sinking into mist (or rising out of it, `rise`): a breathy swell. */
  vanish(vol = 1, rise = false) {
    this.tone(rise ? 300 : 900, rise ? 900 : 260, 0.08, 0.45, 0.07 * vol, "sine");
    this.burst("bandpass", rise ? 2400 : 1200, 0.8, 0.12, 0.45, 0.2 * vol, 0.6);
  }
  /** A blade cutting the air (`vol` by distance). */
  swoosh(vol = 1) {
    this.burst("bandpass", 1500, 1.4, 0.05, 0.14, 0.16 * vol, 0.7);
    this.burst("highpass", 3000, 0.6, 0.03, 0.1, 0.05 * vol);
  }
  /** A pirate raising his sword: a short metallic ring, so you hear the blow coming. */
  windup(vol = 1) {
    this.tone(2600, 3100, 0.004, 0.22, 0.045 * vol, "triangle");
    this.tone(3900, 3800, 0.004, 0.16, 0.03 * vol, "sine", 0.02);
  }
  /** Knocked out: a low, falling toll. */
  knockedOut() {
    this.tone(220, 70, 0.01, 1.6, 0.25, "triangle");
    this.tone(330, 110, 0.01, 1.2, 0.12, "sine", 0.05);
    this.burst("lowpass", 300, 0.7, 0.01, 0.8, 0.3);
  }
}
