import type { Quat, Vec3 } from "../../shared/protocol";

interface Snap {
  t: number;
  p: Vec3;
  q: Quat;
  r?: number;
}

/** Time-ordered snapshots; sample() interpolates positions (lerp) and rotations (nlerp). */
export class SnapshotBuffer {
  private s: Snap[] = [];

  push(t: number, p: Vec3, q: Quat = [0, 0, 0, 1], r?: number) {
    this.s.push({ t, p, q, r });
    if (this.s.length > 40) this.s.shift();
  }
  clear() {
    this.s.length = 0;
  }
  get last() {
    return this.s[this.s.length - 1];
  }

  sample(t: number): Snap | null {
    const s = this.s;
    if (!s.length) return null;
    if (t <= s[0].t) return s[0];
    for (let i = s.length - 1; i >= 0; i--) {
      if (s[i].t <= t) {
        const a = s[i], b = s[i + 1];
        if (!b) return a;
        const k = (t - a.t) / Math.max(1, b.t - a.t);
        const p: Vec3 = [a.p[0] + (b.p[0] - a.p[0]) * k, a.p[1] + (b.p[1] - a.p[1]) * k, a.p[2] + (b.p[2] - a.p[2]) * k];
        let bq = b.q;
        const dot = a.q[0] * bq[0] + a.q[1] * bq[1] + a.q[2] * bq[2] + a.q[3] * bq[3];
        if (dot < 0) bq = [-bq[0], -bq[1], -bq[2], -bq[3]];
        const q = a.q.map((v, n) => v + (bq[n] - v) * k) as Quat;
        const l = Math.hypot(...q) || 1;
        let r = a.r;
        if (a.r !== undefined && b.r !== undefined) {
          let d = b.r - a.r;
          d = Math.atan2(Math.sin(d), Math.cos(d));
          r = a.r + d * k;
        }
        return { t, p, q: [q[0] / l, q[1] / l, q[2] / l, q[3] / l], r };
      }
    }
    return s[0];
  }
}
