import * as THREE from "three";
import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { createRenderer, type RenderContext } from "../engine/renderer";
import { Input } from "../engine/input";
import { Physics, RAPIER as R } from "../engine/physics";
import { Assets, type CharacterAsset } from "../assets/Assets";
import { Terrain } from "../world/Terrain";
import { Dressing, type DressingInfo } from "../world/Dressing";
import { NAMED_AREAS } from "../world/island";
import { Water } from "../world/Water";
import { Sky } from "../world/Sky";
import { waveHeight, waveTime } from "../world/waves";
import { PlayerController, BREATH_MAX } from "../player/PlayerController";
import { ThirdPersonCamera } from "../player/ThirdPersonCamera";
import { CharacterView } from "../player/CharacterView";
import { Boat } from "../boats/Boat";
import { rowboatSpec } from "../boats/Rowboat";
import type { BoatSpec } from "../boats/Boat";
import type { Net, WelcomeMsg } from "../net/NetClient";
import { RemotePlayers } from "../net/RemotePlayers";
import { Hud } from "../ui/Hud";
import { PauseMenu } from "../ui/PauseMenu";
import { DAY_LENGTH_MS, type BoatState, type ServerMsg, type WorldSummary } from "../../shared/protocol";

export interface PlaySession {
  net: Net;
  welcome: WelcomeMsg;
  summary: WorldSummary | null;
  onLeave: () => void;
}

/**
 * Owns the 3D world. Starts in "preview" (menu backdrop orbiting Lý Sơn) and switches to
 * "play" when a world session is entered.
 */
export class Game {
  ctx!: RenderContext;
  input!: Input;
  physics = new Physics();
  assets = new Assets();
  world!: Terrain;
  water!: Water;
  sky!: Sky;
  dressing!: Dressing;
  lySon!: DressingInfo;
  private boatSpec!: BoatSpec;
  private charM: CharacterAsset | null = null;
  private charF: CharacterAsset | null = null;
  private labels!: CSS2DRenderer;
  private clock = new THREE.Clock();
  private mode: "preview" | "play" = "preview";
  private previewAngle = 0;

  // play state
  private session: PlaySession | null = null;
  private player: PlayerController | null = null;
  private view: CharacterView | null = null;
  private cam: ThirdPersonCamera | null = null;
  private boats = new Map<string, Boat>();
  private myBoat: Boat | null = null;
  private pendingBoard: string | null = null;
  private remotes: RemotePlayers | null = null;
  private hud: Hud | null = null;
  private pause: PauseMenu | null = null;
  private sendTimer = 0;
  private lastSent = "";
  private heartbeat = 0;
  private placeTimer = 0;
  private lastPlace = "";
  private summary: WorldSummary | null = null;
  private myId = "";
  private fpsAcc = 0;
  private fpsN = 0;
  private fps = 0;
  /** ?tod=0.4 in the URL pins the time of day (testing / screenshots). */
  todOverride: number | null = (() => {
    const v = new URLSearchParams(location.search).get("tod");
    return v === null ? null : Number(v);
  })();

  constructor(private container: HTMLElement) {}

  /** Each player id deterministically gets the male or female villager. */
  charFor = (id: string): CharacterAsset | null => {
    let h = 0;
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
    return (h & 1 ? this.charF : this.charM) ?? this.charM ?? this.charF;
  };

  async init(onProgress: (msg: string) => void) {
    onProgress("Waking the physics engine…");
    await this.physics.init();
    this.ctx = createRenderer(this.container);
    this.ctx.camera.near = 0.25;
    this.ctx.camera.updateProjectionMatrix();
    this.input = new Input(this.ctx.canvas);
    this.labels = new CSS2DRenderer();
    this.labels.setSize(window.innerWidth, window.innerHeight);
    this.labels.domElement.className = "labels";
    this.container.appendChild(this.labels.domElement);
    window.addEventListener("resize", () => this.labels.setSize(window.innerWidth, window.innerHeight));

    onProgress("Loading Quaternius assets…");
    await this.assets.init();
    this.water = new Water({ shallow: "#5fd3c6", deep: "#1f6f93" }, false);
    this.ctx.scene.add(this.water.group);
    this.sky = new Sky(this.ctx.scene, this.ctx.renderer);
    onProgress("Shaping Lý Sơn…");
    this.world = new Terrain(this.ctx.scene, this.physics, this.water);
    onProgress("Building An Vĩnh…");
    this.dressing = new Dressing(this.ctx.scene, this.world, this.assets, this.physics);
    this.lySon = await this.dressing.build();
    console.info("[island] spawn", this.lySon.spawn.toArray(), "boat slots", this.lySon.boatSlots.map((v) => v.toArray()));
    this.world.prime(this.lySon.spawn);
    onProgress("Waking the villagers…");
    [this.charM, this.charF] = await Promise.all([this.assets.character("villager_m"), this.assets.character("villager_f")]);
    const rowboat = await this.assets.instance("boats/rowboat");
    this.boatSpec = rowboatSpec(rowboat);
    this.clock.start();
    this.ctx.renderer.setAnimationLoop(() => this.frame());
  }

  // ------------------------------------------------------------------ session

  enterPlay(s: PlaySession) {
    this.session = s;
    this.mode = "play";
    const w = s.welcome;
    this.myId = w.you.id;
    this.summary = s.summary;
    this.hud = new Hud(document.getElementById("ui")!);
    this.hud.onChat = (text) => s.net.send({ t: "chat", text });
    this.hud.onChatClosed = () => this.input.lock();
    this.hud.setOnline(this.summary, this.myId);
    this.pause = new PauseMenu(document.getElementById("ui")!, {
      worldName: w.world.name,
      summary: this.summary,
      myId: this.myId,
      offline: s.net.offline,
      onResume: () => this.resume(),
      onLeave: () => {
        this.leave();
        s.onLeave();
      },
      onRespawn: () => {
        this.respawn("Back at An Vĩnh harbour.");
        this.resume();
      },
    });

    this.player = new PlayerController(this.physics, this.world);
    this.player.onDrown = () => this.respawn("You ran out of breath… washed up at An Vĩnh harbour.");
    this.view = new CharacterView(this.charFor(this.myId));
    this.ctx.scene.add(this.view.root);
    this.cam = new ThirdPersonCamera(this.ctx.camera, this.world);
    this.remotes = new RemotePlayers(this.ctx.scene, this.charFor, this.boats);

    this.applyWelcome(w);
    s.net.onMessage = (m) => this.onNet(m);
    s.net.onStatus = (st, reason) => {
      if (st === "reconnecting") this.hud?.setNetStatus("Reconnecting…");
      else if (st === "connected") this.hud?.setNetStatus("");
      else {
        this.hud?.setNetStatus(`Disconnected${reason ? `: ${reason}` : ""}`);
      }
    };
    this.hud.showLocation("Lý Sơn", "Quảng Ngãi · đảo tiền tiêu");
    this.lastPlace = "Lý Sơn";
    this.input.lock();
  }

  private applyWelcome(w: WelcomeMsg) {
    // boats
    for (const b of w.boats) this.upsertBoat(b);
    // remotes
    this.remotes!.clear();
    const now = this.session!.net.now();
    for (const o of w.online) this.remotes!.upsert(o, now);
    // my position
    if (!this.player!.pos.lengthSq() || this.player!.mode !== "boat") {
      if (w.save) {
        const [x, y, z] = w.save.p;
        this.player!.teleport(x, Math.max(y, this.world.heightAt(x, z)) + 0.1, z);
        this.player!.yaw = w.save.r;
      } else {
        const s = this.lySon.spawn;
        this.player!.teleport(s.x, s.y + 0.1, s.z);
        this.player!.yaw = this.lySon.spawnYaw;
      }
      this.cam!.yaw = this.player!.yaw;
    }
  }

  private upsertBoat(b: BoatState) {
    let boat = this.boats.get(b.id);
    const now = this.session?.net.now() ?? Date.now();
    if (!boat) {
      boat = new Boat(b, this.boatSpec, this.physics, this.world);
      this.boats.set(b.id, boat);
      this.ctx.scene.add(boat.group);
    }
    if (b.driver === this.myId) {
      if (this.pendingBoard === b.id) {
        this.pendingBoard = null;
        this.enterBoat(boat);
      }
    } else if (b.driver) {
      if (this.myBoat === boat) this.exitBoatLocal();
      boat.setMode("remote");
    } else if (this.myBoat !== boat) {
      boat.setMode("idle");
    }
    boat.applyNetwork(b, now);
  }

  private onNet(m: ServerMsg) {
    const now = this.session!.net.now();
    switch (m.t) {
      case "welcome":
        this.applyWelcome(m);
        break;
      case "join":
        this.remotes!.upsert(m.player, now);
        this.hud?.chat("", `${m.player.name} came ashore.`, true);
        break;
      case "leave":
        this.remotes!.remove(m.id);
        break;
      case "state":
        this.remotes!.state(m.id, m.p, m.r, m.a, m.boatId, now);
        break;
      case "boat":
        this.upsertBoat(m.boat);
        break;
      case "members":
        this.summary = m.world;
        this.hud?.setOnline(m.world, this.myId);
        this.pause?.setSummary(m.world);
        break;
      case "chat":
        this.hud?.chat(m.name, m.text);
        break;
      case "kicked":
        this.hud?.setNetStatus(m.reason === "revoked" ? "You were removed from this world." : `Disconnected: ${m.reason}`);
        break;
      case "error":
        if (this.pendingBoard) this.pendingBoard = null;
        this.hud?.toast(m.message);
        break;
    }
  }

  private enterBoat(boat: Boat) {
    const p = this.player!;
    this.myBoat = boat;
    boat.setMode("local");
    p.mode = "boat";
    p.setCollisionEnabled(false);
    this.cam!.distance = Math.max(this.cam!.distance, 8);
    this.hud?.toast("Row with W/S, steer with A/D, Shift to pull hard. E to step out.");
  }

  /** Leave the boat: find dry footing (land or dock) next to it, else drop into the water. */
  private exitBoat() {
    const boat = this.myBoat;
    if (!boat) return;
    const st = boat.netState();
    this.session!.net.send({ t: "unboard", id: boat.id, p: st.p, q: st.q });
    const c = boat.group.position;
    const t = waveTime(this.session!.net.now());
    let best: THREE.Vector3 | null = null;
    for (let r = 1.9; r <= 4.5 && !best; r += 0.8)
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
        const ray = new R.Ray({ x, y: c.y + 4, z }, { x: 0, y: -1, z: 0 });
        const hit = this.physics.world.castRay(ray, 8, true, undefined, undefined, undefined, boat.body);
        const gy = hit ? c.y + 4 - hit.timeOfImpact : this.world.heightAt(x, z);
        if (gy > waveHeight(x, z, t) + 0.1 && gy < c.y + 2.5) {
          best = new THREE.Vector3(x, gy + 0.05, z);
          break;
        }
      }
    this.exitBoatLocal();
    const p = this.player!;
    if (best) p.teleport(best.x, best.y, best.z);
    else p.teleport(c.x + 1.8, c.y - 0.6, c.z);
  }

  private exitBoatLocal() {
    const boat = this.myBoat;
    if (!boat) return;
    boat.setMode("idle");
    this.myBoat = null;
    const p = this.player!;
    p.mode = "walk";
    p.setCollisionEnabled(true);
    this.cam!.distance = Math.min(this.cam!.distance, 6);
  }

  private respawn(msg: string) {
    if (this.myBoat) this.exitBoat();
    const s = this.lySon.spawn;
    this.player!.teleport(s.x, s.y + 0.1, s.z);
    this.player!.breath = BREATH_MAX;
    this.hud?.toast(msg);
  }

  private resume() {
    this.pause?.hide();
    this.input.suspended = false;
    this.input.lock();
  }

  leave() {
    this.session?.net.close();
    this.session = null;
    this.mode = "preview";
    this.hud?.dispose();
    this.pause?.dispose();
    this.hud = null;
    this.pause = null;
    this.view?.dispose();
    this.remotes?.clear();
    for (const b of this.boats.values()) b.dispose();
    this.boats.clear();
    this.myBoat = null;
    if (this.player) this.physics.world.removeRigidBody(this.player.body);
    this.player = null;
    this.input.unlock();
  }

  // ------------------------------------------------------------------ frame

  private frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    const input = this.input;
    input.pollGamepad();
    const now = this.session?.net.now() ?? Date.now();
    const t = waveTime(now);
    this.fpsAcc += dt;
    this.fpsN++;
    if (this.fpsAcc > 0.5) {
      this.fps = Math.round(this.fpsN / this.fpsAcc);
      this.fpsAcc = 0;
      this.fpsN = 0;
    }

    let tod: number;
    const focus = new THREE.Vector3();
    if (this.mode === "play" && this.player && this.session) {
      tod = this.todOverride ?? (((now - this.session.welcome.world.createdAt) / DAY_LENGTH_MS + 0.3) % 1 + 1) % 1;
      this.handleUiKeys();
      const p = this.player;
      const camYaw = this.cam!.yaw;
      const alpha = this.physics.step(dt, (fdt) => {
        p.step(fdt, input, camYaw, t);
        for (const b of this.boats.values()) b.step(fdt, t, b === this.myBoat ? input : null);
      });
      p.interpolate(alpha);
      for (const b of this.boats.values()) b.update(alpha, now);

      if (this.myBoat) {
        this.myBoat.seatWorld(p.pos);
        p.renderPos.copy(p.pos);
        p.yaw = this.myBoat.yaw;
        p.anim = Math.abs(this.myBoat.throttle) + Math.abs(this.myBoat.turn) > 0.1 ? "paddle" : "sit";
        p.body.setNextKinematicTranslation({ x: p.pos.x, y: p.pos.y + 0.85, z: p.pos.z });
      }
      this.view!.root.position.copy(p.renderPos);
      this.view!.root.rotation.y = p.yaw;
      // swim clips expect the character origin at the water surface
      if (p.mode === "swim" && !p.diving) this.view!.root.position.y = waveHeight(p.renderPos.x, p.renderPos.z, t) - 0.05;
      this.view!.setAnim(p.anim);
      this.view!.update(dt);
      this.cam!.update(dt, input, p.renderPos, this.myBoat ? 1.2 : 1.55);
      focus.copy(p.renderPos);

      // interaction prompt
      if (input.pressed("KeyE") || input.padPressed.x) this.interact();
      this.updatePrompt();
      this.hud!.setBreath(p.breath / BREATH_MAX);
      this.hud!.setHeading(THREE.MathUtils.radToDeg(-this.cam!.yaw));
      if (p.pos.y < -70) this.respawn("Lost at sea… washed up at An Vĩnh harbour.");
      this.remotes!.update(dt, now);
      this.netSend(dt);
      this.updatePlace(dt, p.pos);
      this.hud!.setDebug(this.debugText(p.pos));
    } else {
      tod = 0.36 + ((Date.now() / 1000) % 600) / 6000;
      this.physics.step(dt, () => {});
      this.previewAngle += dt * 0.04;
      const sp = this.lySon.spawn;
      const c = this.ctx.camera;
      c.position.set(Math.sin(this.previewAngle) * 330, 70, 40 + Math.cos(this.previewAngle) * 330);
      c.lookAt(0, 6, 10);
      focus.set(sp.x, 0, sp.z);
    }

    const camPos = this.ctx.camera.position;
    this.world.update(camPos, focus);
    this.dressing.update(focus);
    this.sky.update(tod, focus, camPos, this.ctx.renderer);
    this.water.update(camPos, t, this.sky.night);
    this.ctx.renderer.render(this.ctx.scene, this.ctx.camera);
    this.labels.render(this.ctx.scene, this.ctx.camera);
    input.endFrame();
  }

  private handleUiKeys() {
    const input = this.input;
    const hud = this.hud!;
    if (hud.chatOpen) {
      input.suspended = true;
      return;
    }
    if (this.pause!.visible) {
      input.suspended = true;
      if (input.pressedRaw("Escape")) this.resume();
      return;
    }
    input.suspended = false;
    if (input.pressed("KeyT") || input.pressed("Enter")) {
      this.wasLocked = false;
      input.unlock();
      hud.openChat();
      return;
    }
    if (input.pressed("F3")) hud.debugOn = !hud.debugOn;
    // Browsers swallow Esc to release pointer lock; treat losing the lock as "open menu".
    if (input.pressedRaw("Escape") || (!input.locked && document.hasFocus() && this.wasLocked)) {
      this.wasLocked = false;
      input.unlock();
      this.pause!.show();
      return;
    }
    if (input.locked) this.wasLocked = true;
  }
  private wasLocked = false;

  private nearestFreeBoat(): Boat | null {
    const p = this.player!.pos;
    let best: Boat | null = null, bd = 3.4;
    for (const b of this.boats.values()) {
      if (b.driver && b.driver !== this.myId) continue;
      const d = Math.hypot(b.group.position.x - p.x, b.group.position.z - p.z);
      if (d < bd && Math.abs(b.group.position.y - p.y) < 2.5) {
        bd = d;
        best = b;
      }
    }
    return best;
  }

  private interact() {
    if (this.myBoat) {
      this.exitBoat();
      return;
    }
    const b = this.nearestFreeBoat();
    if (b) {
      this.pendingBoard = b.id;
      this.session!.net.send({ t: "board", id: b.id });
    }
  }

  private updatePrompt() {
    if (this.myBoat) {
      this.hud!.setPrompt(null);
      return;
    }
    const b = this.nearestFreeBoat();
    if (b) {
      const whose = b.owner === this.myId ? "your" : "a";
      this.hud!.setPrompt(`E — board ${whose} rowboat`);
    } else this.hud!.setPrompt(null);
  }

  private netSend(dt: number) {
    const s = this.session!;
    const p = this.player!;
    this.sendTimer -= dt;
    this.heartbeat -= dt;
    if (this.sendTimer > 0) return;
    this.sendTimer = 0.1;
    const f = (n: number) => Math.round(n * 100) / 100;
    const boatId = this.myBoat?.id ?? null;
    const msg = { t: "state" as const, p: [f(p.pos.x), f(p.pos.y), f(p.pos.z)] as [number, number, number], r: f(p.yaw), a: p.anim, boatId };
    const key = JSON.stringify(msg);
    if (key !== this.lastSent || this.heartbeat <= 0) {
      s.net.send(msg);
      this.lastSent = key;
      this.heartbeat = 2;
    }
    if (this.myBoat) {
      const st = this.myBoat.netState();
      s.net.send({ t: "boat", id: this.myBoat.id, p: st.p, q: st.q });
    }
  }

  private updatePlace(dt: number, pos: THREE.Vector3) {
    this.placeTimer -= dt;
    if (this.placeTimer > 0) return;
    this.placeTimer = 1;
    let best: (typeof NAMED_AREAS)[number] | null = null;
    for (const a of NAMED_AREAS) if (Math.hypot(a.x - pos.x, a.z - pos.z) < a.r && (!best || a.r < best.r)) best = a;
    const key = best?.name ?? "";
    if (best && key !== this.lastPlace) this.hud!.showLocation(best.name, best.sub);
    this.lastPlace = key;
  }

  private debugText(p: THREE.Vector3) {
    const info = this.ctx.renderer.info.render;
    return `x ${p.x.toFixed(1)}  y ${p.y.toFixed(1)}  z ${p.z.toFixed(1)}\n${this.fps} fps · ${info.calls} draws · ${(info.triangles / 1e6).toFixed(2)}M tris · ${this.player?.mode}`;
  }
}
