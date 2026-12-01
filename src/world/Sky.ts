import * as THREE from "three";
import { Sky as SkyMesh } from "three/examples/jsm/objects/Sky.js";

const DAY = new THREE.Color("#a9d6ea");
const DUSK = new THREE.Color("#e9a27a");
const NIGHT = new THREE.Color("#0a1424");

/** Day/night sky, sun + moon lights, stars, fog. Sun rises in the EAST (+x), arcs south (+z). */
export class Sky {
  readonly sky = new SkyMesh();
  readonly sun = new THREE.DirectionalLight(0xffffff, 2.6);
  readonly hemi = new THREE.HemisphereLight(0xcfe8ff, 0x7a6a4a, 1.0);
  readonly stars: THREE.Points;
  readonly sunDir = new THREE.Vector3();
  night = 0;
  timeOfDay = 0.3;
  private fog: THREE.Fog;
  private pmrem: THREE.PMREMGenerator;
  private envScene = new THREE.Scene();
  private envSky = new SkyMesh();
  private envRT: THREE.WebGLRenderTarget | null = null;
  private lastEnvTod = -1;

  constructor(
    private scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
  ) {
    this.sky.scale.setScalar(5000);
    const u = this.sky.material.uniforms;
    u.turbidity.value = 6;
    u.rayleigh.value = 1.6;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.85;
    scene.add(this.sky);

    this.envSky.scale.setScalar(1000);
    Object.assign(this.envSky.material.uniforms.turbidity, { value: 6 });
    this.envScene.add(this.envSky);
    this.pmrem = new THREE.PMREMGenerator(renderer);

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const s = this.sun.shadow.camera;
    s.left = -45;
    s.right = 45;
    s.top = 45;
    s.bottom = -45;
    s.near = 1;
    s.far = 400;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    scene.add(this.sun, this.sun.target, this.hemi);

    // stars
    const n = 1500;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3().randomDirection();
      if (v.y < -0.1) v.y = -v.y;
      v.multiplyScalar(4500);
      pos.set([v.x, v.y, v.z], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.stars = new THREE.Points(
      sg,
      new THREE.PointsMaterial({ color: 0xffffff, size: 2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }),
    );
    scene.add(this.stars);

    this.fog = new THREE.Fog(DAY.clone(), 600, 3000);
    scene.fog = this.fog;
    scene.background = DAY.clone();
  }

  /** tod in [0,1): 0 midnight, 0.25 sunrise, 0.5 noon, 0.75 sunset. */
  update(tod: number, focus: THREE.Vector3, camPos: THREE.Vector3, renderer: THREE.WebGLRenderer) {
    this.timeOfDay = tod;
    const a = (tod - 0.25) * Math.PI * 2;
    this.sunDir.set(Math.cos(a), Math.sin(a) * 0.97, Math.sin(a) * 0.26).normalize();
    const elev = this.sunDir.y;
    this.night = THREE.MathUtils.smoothstep(-elev, -0.02, 0.18);
    const dusk = 1 - THREE.MathUtils.smoothstep(Math.abs(elev), 0.0, 0.3);

    this.sky.position.copy(camPos);
    this.sky.material.uniforms.sunPosition.value.copy(this.sunDir);
    this.stars.position.copy(camPos);
    (this.stars.material as THREE.PointsMaterial).opacity = this.night;
    this.stars.rotation.x = tod * Math.PI * 2;

    // Light: sun by day, cool moon by night (moon opposite the sun).
    const lightDir = elev > -0.05 ? this.sunDir : this.sunDir.clone().negate();
    this.sun.position.copy(focus).addScaledVector(lightDir, 150);
    this.sun.target.position.copy(focus);
    const dayI = THREE.MathUtils.smoothstep(elev, -0.05, 0.25);
    this.sun.intensity = 0.15 + 1.25 * dayI;
    this.sun.color.setRGB(1, 0.85 + 0.15 * (1 - dusk), 0.7 + 0.3 * (1 - dusk));
    if (this.night > 0.5) this.sun.color.set(0x9db4ff);
    this.hemi.intensity = 0.2 + 0.5 * dayI;

    const fogCol = DAY.clone().lerp(DUSK, dusk * 0.7).lerp(NIGHT, this.night);
    this.fog.color.copy(fogCol);
    (this.scene.background as THREE.Color).copy(fogCol);
    renderer.toneMappingExposure = 0.7 + 0.25 * dayI;

    // Re-bake environment reflections every ~1/200 of a day.
    if (Math.abs(tod - this.lastEnvTod) > 0.005) {
      this.lastEnvTod = tod;
      this.envSky.material.uniforms.sunPosition.value.copy(this.sunDir);
      this.envRT?.dispose();
      this.envRT = this.pmrem.fromScene(this.envScene, 0, 0.1, 2000);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 0.2 + 0.45 * dayI;
    }
  }
}
