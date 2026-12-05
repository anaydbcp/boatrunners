// Keyboard / mouse (pointer lock) / gamepad input with per-frame "pressed" edges.

export class Input {
  private down = new Set<string>();
  private pressedNow = new Set<string>();
  mouseDX = 0;
  mouseDY = 0;
  wheel = 0;
  locked = false;
  /** When true (chat/menu open) gameplay input is suppressed. */
  suspended = false;
  /**
   * The pointer lock was lost. `byUser` is true when the player pressed Esc (the browser eats that keypress), false
   * when the game released it or the tab / window lost focus — those shouldn't open the pause menu.
   */
  onLockLost: (byUser: boolean) => void = () => {};
  /**
   * True while the game wants the mouse (no menu open). Browsers only hand pointer lock to a click or a keypress
   * (never Esc), so the next movement key or click takes the mouse back by itself.
   */
  canAutoLock: () => boolean = () => false;
  private canvas: HTMLElement;
  private lastBlur = -1e9;
  private releasing = false;

  // gamepad snapshot
  pad = { lx: 0, ly: 0, rx: 0, ry: 0, a: false, b: false, x: false, y: false, lb: false, rb: false, lt: 0, rt: 0 };
  private padPrev = { a: false, b: false, x: false, y: false };
  padPressed = { a: false, b: false, x: false, y: false };

  constructor(canvas: HTMLElement) {
    this.canvas = canvas;
    window.addEventListener("keydown", (e) => {
      if (isTyping(e.target)) return;
      if (!this.locked && RELOCK_KEYS.test(e.code) && this.canAutoLock()) this.lock();
      if (!this.down.has(e.code)) this.pressedNow.add(e.code);
      this.down.add(e.code);
      if (["Space", "Tab", "ArrowUp", "ArrowDown"].includes(e.code)) e.preventDefault();
    });
    window.addEventListener("keyup", (e) => this.down.delete(e.code));
    const blurred = () => {
      this.down.clear();
      this.lastBlur = performance.now();
    };
    window.addEventListener("blur", blurred);
    document.addEventListener("visibilitychange", () => document.hidden && blurred());
    document.addEventListener("pointerlockchange", () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === this.canvas;
      if (!was || this.locked) return;
      const ours = this.releasing;
      this.releasing = false;
      if (ours) return this.onLockLost(false);
      // blur can land just after the lock change when alt-tabbing: decide a moment later
      const at = performance.now();
      window.setTimeout(() => {
        const focusLoss = document.hidden || !document.hasFocus() || this.lastBlur > at - 400;
        this.onLockLost(!focusLoss && !this.locked);
      }, 160);
    });
    window.addEventListener("mousemove", (e) => {
      if (!this.locked) return;
      // some browsers / OSes report a bogus jump of hundreds of pixels now and then under pointer lock: a sudden
      // whip of the view that makes looking around feel jerky. No real flick moves that far in one event.
      if (Math.abs(e.movementX) > 350 || Math.abs(e.movementY) > 350) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    canvas.addEventListener(
      "wheel",
      (e) => {
        this.wheel += Math.sign(e.deltaY);
        e.preventDefault();
      },
      { passive: false },
    );
    canvas.addEventListener("mousedown", (e) => {
      if (!this.locked && !this.suspended && this.canAutoLock()) this.lock();
      else if (this.locked) {
        const code = `Mouse${e.button}`;
        if (!this.down.has(code)) this.pressedNow.add(code);
        this.down.add(code);
      }
    });
    window.addEventListener("mouseup", (e) => this.down.delete(`Mouse${e.button}`));
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  lock() {
    // raw mouse movement (no OS pointer acceleration), like a desktop game's "raw input": the view turns exactly as
    // far as the mouse moves, every time. Browsers without it fall back to a plain lock.
    const req = this.canvas.requestPointerLock as unknown as ((o?: { unadjustedMovement?: boolean }) => Promise<void> | undefined) | undefined;
    if (!req) return;
    let p: Promise<void> | undefined;
    try {
      p = req.call(this.canvas, { unadjustedMovement: true });
    } catch {
      p = undefined;
    }
    p?.catch?.(() => (req.call(this.canvas) as Promise<void> | undefined)?.catch?.(() => {}));
  }
  unlock() {
    if (document.pointerLockElement) {
      this.releasing = true;
      document.exitPointerLock();
    }
  }

  isDown(code: string) {
    return !this.suspended && this.down.has(code);
  }
  pressed(code: string) {
    return !this.suspended && this.pressedNow.has(code);
  }
  /** Raw edge regardless of suspension (for Esc / Enter handling in UI). */
  pressedRaw(code: string) {
    return this.pressedNow.has(code);
  }

  pollGamepad() {
    const gp = navigator.getGamepads?.().find((g) => g && g.connected);
    const dz = (v: number) => (Math.abs(v) < 0.15 ? 0 : v);
    if (!gp) {
      this.pad.lx = this.pad.ly = this.pad.rx = this.pad.ry = 0;
      this.padPressed = { a: false, b: false, x: false, y: false };
      return;
    }
    this.pad.lx = dz(gp.axes[0] ?? 0);
    this.pad.ly = dz(gp.axes[1] ?? 0);
    this.pad.rx = dz(gp.axes[2] ?? 0);
    this.pad.ry = dz(gp.axes[3] ?? 0);
    const b = (i: number) => !!gp.buttons[i]?.pressed;
    this.pad.a = b(0);
    this.pad.b = b(1);
    this.pad.x = b(2);
    this.pad.y = b(3);
    this.pad.lb = b(4);
    this.pad.rb = b(5);
    this.pad.lt = gp.buttons[6]?.value ?? 0;
    this.pad.rt = gp.buttons[7]?.value ?? 0;
    for (const k of ["a", "b", "x", "y"] as const) {
      this.padPressed[k] = this.pad[k] && !this.padPrev[k];
      this.padPrev[k] = this.pad[k];
    }
    if (this.suspended) {
      this.padPressed = { a: false, b: false, x: false, y: false };
    }
  }

  /** Movement axis in [-1,1]: x = strafe right, y = forward. */
  moveAxis(): { x: number; y: number } {
    let x = 0,
      y = 0;
    if (this.isDown("KeyW") || this.isDown("ArrowUp")) y += 1;
    if (this.isDown("KeyS") || this.isDown("ArrowDown")) y -= 1;
    if (this.isDown("KeyD") || this.isDown("ArrowRight")) x += 1;
    if (this.isDown("KeyA") || this.isDown("ArrowLeft")) x -= 1;
    if (!this.suspended) {
      x += this.pad.lx;
      y -= this.pad.ly;
    }
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    return { x, y };
  }

  endFrame() {
    this.pressedNow.clear();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.wheel = 0;
  }
}

/** keys that mean "I'm playing again" (and that browsers accept as a gesture for pointer lock) */
const RELOCK_KEYS = /^(Key[WASD]|Arrow(Up|Down|Left|Right)|Space|Shift(Left|Right)|Digit[1-6])$/;

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}
