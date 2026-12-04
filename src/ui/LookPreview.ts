import * as THREE from "three";
import type { CharacterAsset } from "../assets/Assets";
import type { LookStyle } from "../../shared/protocol";
import { CharacterView } from "../player/CharacterView";

/** Small turntable render of a character for the main menu's appearance picker (its own little renderer). */
export class LookPreview {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 3 / 4, 0.1, 20);
  private view: CharacterView | null = null;
  private clock = new THREE.Clock();
  private raf = 0;
  private yaw = 0.5;

  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(150, 200, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.canvas = this.renderer.domElement;
    this.canvas.className = "look-preview";
    this.scene.add(new THREE.HemisphereLight(0xfff4e0, 0x6a7a5a, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2, 3, 3);
    const rim = new THREE.DirectionalLight(0xbfe4ff, 1.6);
    rim.position.set(-3, 2, -3);
    this.scene.add(key, rim);
    this.camera.position.set(0, 1.0, 3.7);
    this.camera.lookAt(0, 0.9, 0);
  }

  setCharacter(asset: CharacterAsset | null, style?: LookStyle) {
    this.view?.dispose();
    this.view = new CharacterView(asset, style);
    this.scene.add(this.view.root);
    this.view.setAnim("idle");
  }

  start() {
    if (this.raf) return;
    this.clock.getDelta();
    const tick = () => {
      this.raf = requestAnimationFrame(tick);
      const dt = Math.min(this.clock.getDelta(), 0.1);
      this.yaw += dt * 0.5;
      if (this.view) {
        this.view.root.rotation.y = this.yaw;
        this.view.update(dt);
      }
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
}
