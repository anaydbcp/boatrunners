// Village music: a quiet, generative tune in the pentatonic "gong" mode, played on synthesized stand-ins for the
// guzheng (plucked zither, with the little pitch bend of a pressed string), the dizi (breathy bamboo flute with
// vibrato) and the erhu (bowed fiddle sliding between notes), over a soft bass pluck and the odd woodblock.
// Castles get a slower, statelier version with a gong at the start of each phrase. All WebAudio, no samples.
// GameAudio owns it: setMusic(level, mood) every frame, and it schedules notes a little ahead of the clock.

export type MusicMood = "village" | "castle";

/** D gong-mode pentatonic: semitones above D of each degree. */
const SCALE = [0, 2, 4, 7, 9];
const D3 = 146.83;

/** Frequency of scale degree `deg` (0 = D3; 5 = D4 …). */
function freq(deg: number) {
  const oct = Math.floor(deg / 5);
  const i = ((deg % 5) + 5) % 5;
  return D3 * Math.pow(2, oct + SCALE[i] / 12);
}

type Lead = "pluck" | "flute" | "erhu";

export class Music {
  private bus: GainNode;
  private wet: GainNode;
  private level = 0;
  private mood: MusicMood = "village";
  private playing = false;
  private nextT = 0;
  private step = 0; // eighth notes since the tune started
  private phrase: { lead: Lead; notes: { at: number; deg: number; len: number }[]; rest: number } | null = null;
  private phraseStart = 0;
  private prevDeg = 7;
  private lastLead: Lead = "flute";

  constructor(
    private ctx: AudioContext,
    out: AudioNode,
  ) {
    this.bus = ctx.createGain();
    this.bus.gain.value = 0;
    // a little room: a generated, softly decaying impulse
    const verb = ctx.createConvolver();
    const len = Math.floor(ctx.sampleRate * 2.2);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    verb.buffer = ir;
    this.wet = ctx.createGain();
    this.wet.gain.value = 0.32;
    this.bus.connect(out);
    this.bus.connect(verb).connect(this.wet).connect(out);
  }

  /** 0 = silent (at sea), 1 = in the middle of a village. */
  set(level: number, mood: MusicMood) {
    this.level = Math.max(0, Math.min(1, level));
    if (mood !== this.mood && this.level < 0.05) this.mood = mood;
    else if (mood !== this.mood && !this.phrase) this.mood = mood;
  }

  update() {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    this.bus.gain.setTargetAtTime(0.17 * this.level, t, 1.2); // slow fades in and out
    if (this.level < 0.02) {
      // gone quiet: stop writing notes once the fade has run its course, and start a fresh tune next time
      if (this.playing && this.bus.gain.value < 0.004) {
        this.playing = false;
        this.phrase = null;
      }
      if (!this.playing) return;
    }
    if (!this.playing) {
      this.playing = true;
      this.nextT = t + 0.1;
      this.step = 0;
    }
    const eighth = 60 / (this.mood === "castle" ? 58 : 74) / 2;
    while (this.nextT < t + 0.3) {
      this.tick(this.nextT, eighth);
      this.nextT += eighth * (this.step % 2 ? 0.94 : 1.06); // a little swing, so it breathes
      this.step++;
    }
  }

  /** One eighth note of the tune. */
  private tick(at: number, eighth: number) {
    const bar = 8;
    if (!this.phrase || this.step - this.phraseStart >= this.phrase.notes.reduce((m, n) => Math.max(m, n.at + n.len), 0) + this.phrase.rest) {
      this.phrase = this.compose();
      this.phraseStart = this.step;
      if (this.mood === "castle") this.gong(at);
      if (this.phrase.lead !== "pluck" && Math.random() < 0.7) this.gliss(at);
    }
    const s = this.step - this.phraseStart;
    // bass pluck on the downbeat of every other bar, root or fifth
    if (s % (bar * 2) === 0) this.bass(at, s % (bar * 4) === 0 ? 0 : 3);
    // a sparse guzheng accompaniment: low open strings on some offbeats
    if (s % bar === 5 && Math.random() < 0.6) this.pluck(freq(5 + [0, 3, 2][Math.floor(Math.random() * 3)]), at, 0.12);
    if (this.mood === "village" ? s % 4 === 2 && Math.random() < 0.18 : s % bar === 4 && Math.random() < 0.3) this.woodblock(at);
    for (const n of this.phrase.notes) {
      if (n.at !== s) continue;
      const f = freq(n.deg), dur = n.len * eighth;
      if (this.phrase.lead === "pluck") {
        this.pluck(f, at, 0.3);
        if (n.len >= 3 && Math.random() < 0.5) this.pluck(f * 2, at + eighth, 0.08); // harmonic echo
      } else if (this.phrase.lead === "flute") this.flute(f * 2, at, dur, freq(this.prevDeg) * 2);
      else this.erhu(f, at, dur, freq(this.prevDeg));
      this.prevDeg = n.deg;
    }
  }

  /** A phrase of 2–4 bars: a wandering line over the scale that comes to rest on D or A. */
  private compose() {
    const leads: Lead[] = this.mood === "castle" ? ["erhu", "pluck", "flute"] : ["pluck", "flute", "pluck", "erhu"];
    let lead = leads[Math.floor(Math.random() * leads.length)];
    if (lead === this.lastLead && Math.random() < 0.6) lead = leads[(leads.indexOf(lead) + 1) % leads.length];
    this.lastLead = lead;
    const bars = 2 + Math.floor(Math.random() * 3);
    const total = bars * 8;
    const notes: { at: number; deg: number; len: number }[] = [];
    let deg = 5 + Math.floor(Math.random() * 5);
    let at = Math.random() < 0.5 ? 0 : 1;
    const lens = lead === "pluck" ? [1, 1, 2, 2, 3] : [2, 2, 3, 4, 1];
    while (at < total - 4) {
      const len = lens[Math.floor(Math.random() * lens.length)];
      notes.push({ at, deg, len });
      at += len;
      if (Math.random() < 0.12) at += 1; // a breath
      // step-wise mostly, the odd leap, kept within about an octave and a half
      const r = Math.random();
      deg += r < 0.35 ? 1 : r < 0.7 ? -1 : r < 0.82 ? 2 : r < 0.94 ? -2 : 3;
      deg = Math.max(2, Math.min(11, deg));
    }
    // cadence: settle on D (or A) and hold
    notes.push({ at, deg: Math.random() < 0.7 ? (deg > 7 ? 10 : 5) : 8, len: 4 });
    return { lead, notes, rest: 4 + Math.floor(Math.random() * 3) * 4 };
  }

  // ------------------------------------------------------------------ instruments
  private env(at: number, attack: number, peak: number, decay: number, hold = 0) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + attack);
    if (hold > 0) g.gain.setValueAtTime(peak, at + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + hold + decay);
    g.connect(this.bus);
    return { g, end: at + attack + hold + decay + 0.05 };
  }

  /** Guzheng: bright plucked string, a quick bend down into the note, a darkening tail. */
  private pluck(f: number, at: number, vel: number) {
    const ctx = this.ctx;
    const { g, end } = this.env(at, 0.004, vel, 1.6);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.Q.value = 2;
    lp.frequency.setValueAtTime(Math.min(9000, f * 14), at);
    lp.frequency.exponentialRampToValueAtTime(Math.max(300, f * 2), at + 0.6);
    lp.connect(g);
    for (const [type, mul, gain] of [["triangle", 1, 1], ["sawtooth", 1, 0.35], ["sine", 2, 0.25]] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(f * mul * 1.012, at);
      o.frequency.exponentialRampToValueAtTime(f * mul, at + 0.06);
      const og = ctx.createGain();
      og.gain.value = gain;
      o.connect(og).connect(lp);
      o.start(at);
      o.stop(end);
    }
  }

  /** A fast run up the strings (the zither's signature sweep). */
  private gliss(at: number) {
    const from = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < 7; i++) this.pluck(freq(from + i), at + i * 0.045, 0.07 + i * 0.008);
  }

  /** Dizi: breathy flute with delayed vibrato, sliding up from the last note. */
  private flute(f: number, at: number, dur: number, from: number) {
    const ctx = this.ctx;
    const { g, end } = this.env(at, 0.07, 0.16, 0.18, Math.max(0.05, dur - 0.2));
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(Math.abs(from - f) < f * 0.3 ? from : f * 0.94, at);
    o.frequency.exponentialRampToValueAtTime(f, at + 0.07);
    const vib = ctx.createOscillator();
    vib.frequency.value = 5.3;
    const vd = ctx.createGain();
    vd.gain.setValueAtTime(0, at);
    vd.gain.linearRampToValueAtTime(f * 0.008, at + Math.min(0.5, dur * 0.6));
    vib.connect(vd).connect(o.frequency);
    const h = ctx.createOscillator();
    h.type = "triangle";
    h.frequency.value = f * 2;
    const hg = ctx.createGain();
    hg.gain.value = 0.08;
    o.connect(g);
    h.connect(hg).connect(g);
    // breath: a whisper of band-passed noise around the note
    const n = ctx.createBufferSource();
    n.buffer = this.noise();
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = f * 1.5;
    bp.Q.value = 3;
    const ng = ctx.createGain();
    ng.gain.value = 0.25;
    n.connect(bp).connect(ng).connect(g);
    for (const s of [o, vib, h, n]) {
      s.start(at);
      s.stop(end);
    }
  }

  /** Erhu: bowed, nasal, sliding (portamento) from the previous note, wide vibrato. */
  private erhu(f: number, at: number, dur: number, from: number) {
    const ctx = this.ctx;
    const { g, end } = this.env(at, 0.12, 0.09, 0.22, Math.max(0.05, dur - 0.25));
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(from, at);
    o.frequency.exponentialRampToValueAtTime(f, at + 0.13);
    const vib = ctx.createOscillator();
    vib.frequency.value = 6.1;
    const vd = ctx.createGain();
    vd.gain.setValueAtTime(0, at);
    vd.gain.linearRampToValueAtTime(f * 0.012, at + Math.min(0.4, dur * 0.5));
    vib.connect(vd).connect(o.frequency);
    const body = ctx.createBiquadFilter();
    body.type = "bandpass";
    body.frequency.value = 1100;
    body.Q.value = 0.9;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 2600;
    o.connect(body).connect(lp).connect(g);
    o.start(at);
    vib.start(at);
    o.stop(end);
    vib.stop(end);
  }

  private bass(at: number, deg: number) {
    const ctx = this.ctx;
    const { g, end } = this.env(at, 0.01, 0.18, 2.2);
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.value = freq(deg) / 2;
    o.connect(g);
    o.start(at);
    o.stop(end);
  }

  private woodblock(at: number) {
    const ctx = this.ctx;
    const { g, end } = this.env(at, 0.002, 0.07, 0.07);
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(1250, at);
    o.frequency.exponentialRampToValueAtTime(900, at + 0.06);
    o.connect(g);
    o.start(at);
    o.stop(end);
  }

  /** A soft temple gong: inharmonic partials with a long shimmer. */
  private gong(at: number) {
    const ctx = this.ctx;
    for (const [f, v] of [[96, 0.11], [151, 0.06], [223, 0.04], [347, 0.02]] as const) {
      const { g, end } = this.env(at, 0.02, v, 4.5);
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.setValueAtTime(f * 1.01, at);
      o.frequency.exponentialRampToValueAtTime(f, at + 1.5);
      o.connect(g);
      o.start(at);
      o.stop(end);
    }
  }

  private noiseBuf: AudioBuffer | null = null;
  private noise() {
    if (!this.noiseBuf) {
      const n = this.ctx.sampleRate * 2;
      this.noiseBuf = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    }
    return this.noiseBuf;
  }
}
