import * as THREE from "three";
import { Sky as SkyMesh } from "three/examples/jsm/objects/Sky.js";

const DAY = new THREE.Color("#a9d6ea");
const DUSK = new THREE.Color("#e9a27a");
const NIGHT = new THREE.Color("#16264a"); // moonlit blue, not black
const NIGHT_SKY = new THREE.Color("#5f7fc4");
const NIGHT_GROUND = new THREE.Color("#243044");

/** Day/night sky, sun + moon lights, stars, fog. Sun rises in the EAST (+x), arcs south (+z). */
const STORM = new THREE.Color("#7b8590");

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
    // the physical sky goes pitch black at night; blend it toward a moonlit blue gradient instead
    for (const m of [this.sky.material, this.envSky.material]) {
      m.uniforms.uNight = { value: 0 };
      m.fragmentShader = m.fragmentShader
        .replace("void main() {", "uniform float uNight;\nvoid main() {")
        .replace(
          "gl_FragColor = vec4( texColor, 1.0 );",
          `vec3 nightCol = mix(vec3(0.09, 0.15, 0.30), vec3(0.03, 0.05, 0.13), clamp(direction.y * 1.6, 0.0, 1.0));
			gl_FragColor = vec4( mix(texColor, nightCol, uNight * 0.9), 1.0 );`,
        );
      m.needsUpdate = true;
    }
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
    s.far = 240;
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

    // aerial perspective: distant hills and islets fade into the sky haze (depth, like the MegaKit previews)
    this.fog = new THREE.Fog(DAY.clone(), 160, 1700);
    scene.fog = this.fog;
    scene.background = DAY.clone();
  }

  /** tod in [0,1): 0 midnight, 0.25 sunrise, 0.5 noon, 0.75 sunset. */
  /** 0..1 overcast/rain (greys the sky, thickens the haze, dims the sun) */
  gloom = 0;
  /** lightning flash brightness, decays by itself */
  flash = 0;
  private stormDome: THREE.Mesh | null = null;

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
    this.sun.position.copy(focus).addScaledVector(lightDir, 110);
    this.sun.target.position.copy(focus);
    const dayI = THREE.MathUtils.smoothstep(elev, -0.05, 0.25);
    // strong warm key light and modest fill: saturated, contrasty "stylized nature" look rather than flat pastel
    // Night is a bright blue moonlit scene you can still play in (strong moon key, cool sky fill), not darkness.
    this.sun.intensity = 0.15 + 1.75 * dayI + 0.85 * this.night;
    this.sky.material.uniforms.uNight.value = this.night;
    this.envSky.material.uniforms.uNight.value = this.night;
    this.sun.color.setRGB(1, 0.84 + 0.11 * (1 - dusk), 0.7 + 0.16 * (1 - dusk));
    if (this.night > 0.5) this.sun.color.set(0xa9c1ff);
    this.hemi.intensity = 0.2 + 0.3 * dayI + 0.75 * this.night;
    this.hemi.color.set(0xcfe8ff).lerp(NIGHT_SKY, this.night);
    this.hemi.groundColor.set(0x7a6a4a).lerp(NIGHT_GROUND, this.night);

    const fogCol = DAY.clone().lerp(DUSK, dusk * 0.7).lerp(NIGHT, this.night);
    // weather: a grey overcast that closes in the horizon, plus lightning
    const g = this.gloom;
    fogCol.lerp(STORM.clone().multiplyScalar(1 - 0.7 * this.night), g * 0.8);
    this.fog.color.copy(fogCol);
    this.fog.near = 160 * (1 - 0.65 * g);
    this.fog.far = 1700 * (1 - 0.7 * g);
    (this.scene.background as THREE.Color).copy(fogCol);
    this.sun.intensity *= 1 - 0.6 * g;
    this.hemi.intensity += this.flash * 2.5;
    this.flash = Math.max(0, this.flash * 0.86 - 0.01);
    if (!this.stormDome) {
      this.stormDome = new THREE.Mesh(
        new THREE.SphereGeometry(3000, 24, 12),
        new THREE.MeshBasicMaterial({ color: STORM, side: THREE.BackSide, transparent: true, depthWrite: false, fog: false }),
      );
      this.stormDome.renderOrder = -1;
      this.scene.add(this.stormDome);
    }
    this.stormDome.position.copy(camPos);
    const dm = this.stormDome.material as THREE.MeshBasicMaterial;
    dm.opacity = g * 0.88;
    dm.color.copy(fogCol).lerp(new THREE.Color(0xffffff), this.flash * 0.6);
    this.stormDome.visible = g > 0.01;
    renderer.toneMappingExposure = (0.72 + 0.28 * dayI + 0.4 * this.night) * (1 - 0.12 * g) + this.flash * 0.5;

    // Re-bake environment reflections every ~1/200 of a day.
    if (Math.abs(tod - this.lastEnvTod) > 0.005) {
      this.lastEnvTod = tod;
      this.envSky.material.uniforms.sunPosition.value.copy(this.sunDir);
      this.envRT?.dispose();
      this.envRT = this.pmrem.fromScene(this.envScene, 0, 0.1, 2000);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 0.12 + 0.1 * dayI;
    }
  }
}
