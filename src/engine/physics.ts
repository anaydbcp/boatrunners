import RAPIER from "@dimforge/rapier3d-compat";

export type R = typeof RAPIER;
export { RAPIER };

export class Physics {
  world!: RAPIER.World;
  static readonly DT = 1 / 60;
  private acc = 0;

  async init() {
    await RAPIER.init();
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = Physics.DT;
  }

  /** Runs fixed steps; calls pre(dt) before each step. Returns interpolation alpha. */
  step(frameDt: number, pre: (dt: number) => void): number {
    this.acc += Math.min(frameDt, 0.1);
    let n = 0;
    while (this.acc >= Physics.DT && n < 6) {
      pre(Physics.DT);
      this.world.step();
      this.acc -= Physics.DT;
      n++;
    }
    if (n === 6) this.acc = 0;
    return this.acc / Physics.DT;
  }
}
