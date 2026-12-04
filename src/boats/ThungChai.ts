import * as THREE from "three";
import type { BoatSpec } from "./Boat";

/** Woven bamboo texture: an over-under basket weave. */
function weave(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#b08850";
  g.fillRect(0, 0, 128, 128);
  for (let j = 0; j < 8; j++)
    for (let i = 0; i < 8; i++) {
      const over = (i + j) % 2 === 0;
      g.fillStyle = over ? "#c9a266" : "#8f6a38";
      g.fillRect(i * 16 + 1, j * 16 + 1, 14, 14);
      g.fillStyle = "rgba(60,40,15,.35)";
      if (over) g.fillRect(i * 16 + 1, j * 16 + 7, 14, 2);
      else g.fillRect(i * 16 + 7, j * 16 + 1, 2, 14);
    }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(10, 2);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** The round woven basket boat of the central coast: tarred black outside, bamboo inside, a bamboo rim. */
export function makeThungChai(): THREE.Object3D {
  const g = new THREE.Group();
  const prof: THREE.Vector2[] = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    const r = 0.98 * Math.sin(t * Math.PI * 0.5) ** 0.7;
    prof.push(new THREE.Vector2(Math.max(0.01, r), 0.04 + 0.52 * (1 - Math.cos(t * Math.PI * 0.5))));
  }
  const inside = new THREE.Mesh(new THREE.LatheGeometry(prof, 36), new THREE.MeshStandardMaterial({ map: weave(), roughness: 0.95, side: THREE.BackSide }));
  const tar = new THREE.Mesh(new THREE.LatheGeometry(prof.map((p) => new THREE.Vector2(p.x + 0.015, p.y - 0.01)), 36), new THREE.MeshStandardMaterial({ color: 0x1e1a16, roughness: 0.6 }));
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.99, 0.045, 8, 40), new THREE.MeshStandardMaterial({ color: 0x9b7a3e, roughness: 0.8 }));
  rim.rotation.x = Math.PI / 2;
  rim.position.y = prof[prof.length - 1].y;
  // a crossbar to sit on, and a single short paddle resting across it
  const bar = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.05, 0.12), new THREE.MeshStandardMaterial({ color: 0x8a6a36 }));
  bar.position.y = 0.42;
  const paddle = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.5, 6), new THREE.MeshStandardMaterial({ color: 0x6b4c2a }));
  shaft.rotation.z = Math.PI / 2;
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.02, 0.16), shaft.material);
  blade.position.x = 0.75;
  paddle.add(shaft, blade);
  paddle.position.set(0, 0.47, 0.35);
  paddle.rotation.y = 0.4;
  g.add(tar, inside, rim, bar, paddle);
  return g;
}

/** Thúng chai: cheap, slow and twirly (no keel), one person. */
export function thungChaiSpec(): BoatSpec {
  const pts: [number, number, number][] = [[0, 0.05, 0]];
  for (let i = 0; i < 8; i++) pts.push([Math.cos((i / 8) * Math.PI * 2) * 0.72, 0.08, Math.sin((i / 8) * Math.PI * 2) * 0.72]);
  return {
    kind: "thung_chai",
    label: "basket boat",
    radius: 0.98,
    halfHeight: 0.28,
    density: 45,
    buoyancyPoints: pts,
    buoyancyK: 900,
    pointDamping: 120,
    dragLin: 45,
    dragQuad: 26,
    angDrag: 110,
    thrust: 390,
    reverse: 220,
    turnTorque: 380,
    boostMul: 1.3,
    lateralDrag: 0,
    seat: [0, 0.06, 0.05],
    passengerSeats: [],
    waterMask: { y: 0.5, rx: 0.78, rz: 0.78, pow: 2 }, // the basket at its waterline
    build: makeThungChai,
  };
}
