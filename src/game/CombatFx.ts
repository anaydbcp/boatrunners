// Small combat feedback shared by everything you can hit: damage numbers that pop up off the target and drift away.
import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import "../ui/combat.css";

/** A damage number over `pos` (world), rising and fading (`kind`: a killing blow is bigger and gold). */
export function damageNumber(scene: THREE.Scene, pos: THREE.Vector3, n: number, kind: "hit" | "kill" | "hurt" = "hit") {
  const wrap = document.createElement("div");
  const el = document.createElement("div");
  el.className = `dmg-num ${kind}`;
  el.textContent = String(Math.max(1, Math.round(n)));
  // a little sideways jitter so a flurry of blows doesn't stack into one number
  el.style.setProperty("--dx", `${Math.round((Math.random() - 0.5) * 36)}px`);
  wrap.appendChild(el);
  const o = new CSS2DObject(wrap);
  o.position.set(pos.x, pos.y + 1.9, pos.z);
  scene.add(o);
  window.setTimeout(() => o.removeFromParent(), 900);
}
