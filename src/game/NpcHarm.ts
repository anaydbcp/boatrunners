// Villagers can be hurt: a blow staggers them and sends them running, anyone nearby who sees it panics and flees
// too, and enough blows kill them (they fall, lie there a while, and someone new turns up at their house later).
// Client-side, like the villagers themselves (see Npcs).
import * as THREE from "three";
import type { AnimState } from "../../shared/protocol";
import type { CharacterView } from "../player/CharacterView";
import type { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { damageNumber } from "./CombatFx";

export const VILLAGER_HP = 60;
/** Seconds until a fallen villager's place is taken (they're back at their door). */
const RESPAWN = 120;
const FLEE_SPEED = 4.8;

export interface HarmState {
  hp: number;
  /** seconds since they fell (0 = alive) */
  dead: number;
  /** reeling from a blow, then running away from (fx, fz) for `panic` seconds */
  flinch: number;
  panic: number;
  fx: number;
  fz: number;
}

/** The parts of a villager this needs (structural, so Npcs keeps its own type). */
export interface Harmable {
  name: string;
  pos: THREE.Vector3;
  yaw: number;
  home: THREE.Vector3;
  target: THREE.Vector3 | null;
  via: THREE.Vector3[];
  wait: number;
  away: boolean;
  fixed?: boolean;
  view: CharacterView;
  label: CSS2DObject;
  harm?: HarmState;
}

/** Busy being hurt (can't stop for a chat). */
export function harmed(n: Harmable) {
  return !!n.harm && (n.harm.dead > 0 || n.harm.panic > 0);
}

/**
 * A blow from `from` toward `dir` (unit, horizontal): the nearest villager in front within `range` takes it.
 * Returns who was struck (and whether it killed them), or null for a miss.
 */
export function strikeVillagers(list: Harmable[], scene: THREE.Scene, from: THREE.Vector3, dir: THREE.Vector3, range: number, dmg: number): { name: string; killed: boolean; pos: THREE.Vector3 } | null {
  let best: Harmable | null = null, bd = Infinity;
  for (const n of list) {
    if (n.away || n.fixed || (n.harm && n.harm.dead) || !n.view.root.visible) continue;
    const dx = n.pos.x - from.x, dz = n.pos.z - from.z;
    const d = Math.hypot(dx, dz);
    if (d > range + 0.5 || Math.abs(n.pos.y - from.y) > 2.5) continue;
    if (d > 0.3 && (dx * dir.x + dz * dir.z) / d < 0.45) continue;
    if (d < bd) {
      bd = d;
      best = n;
    }
  }
  if (!best) return null;
  const h = (best.harm ??= { hp: VILLAGER_HP, dead: 0, flinch: 0, panic: 0, fx: 0, fz: 0 });
  h.hp -= dmg;
  const killed = h.hp <= 0;
  damageNumber(scene, best.pos, dmg, killed ? "kill" : "hit");
  flee(best, from, 12);
  if (killed) {
    h.dead = 0.001;
    h.panic = 0;
    best.view.setAnim("death" as AnimState);
  } else {
    h.flinch = 0.35;
    // knocked back a step
    best.pos.x += h.fx * 0.4;
    best.pos.z += h.fz * 0.4;
  }
  // everyone close enough to see it runs for it
  for (const n of list) {
    if (n === best || n.away || n.fixed || (n.harm && n.harm.dead)) continue;
    if (Math.hypot(n.pos.x - best.pos.x, n.pos.z - best.pos.z) > 16) continue;
    flee(n, from, 8 + Math.random() * 4);
  }
  return { name: best.name, killed, pos: best.pos };
}

function flee(n: Harmable, from: THREE.Vector3, secs: number) {
  const h = (n.harm ??= { hp: VILLAGER_HP, dead: 0, flinch: 0, panic: 0, fx: 0, fz: 0 });
  let fx = n.pos.x - from.x, fz = n.pos.z - from.z;
  const d = Math.hypot(fx, fz) || 1;
  fx /= d;
  fz /= d;
  h.fx = fx;
  h.fz = fz;
  h.panic = Math.max(h.panic, secs);
  n.target = null;
  n.via = [];
}

/**
 * Per frame for a villager who's been hurt or frightened. Returns true while this has taken over (fallen, reeling
 * or running), false once they're back to their day.
 */
export function updateHarm(n: Harmable, dt: number, far: boolean, heightAt: (x: number, z: number) => number, collide: (p: THREE.Vector3) => void): boolean {
  const h = n.harm;
  if (!h) return false;
  n.label.visible = false;
  if (h.dead) {
    h.dead += dt;
    if (h.dead > RESPAWN) {
      // someone new has moved in (back at the door, as if nothing happened)
      n.harm = undefined;
      n.pos.copy(n.home);
      n.target = null;
      n.via = [];
      n.wait = 2;
      n.view.setAnim("idle");
      return false;
    }
    n.view.root.visible = !far && h.dead < 9;
    if (h.dead < 2.3) n.view.update(dt); // the fall plays once, then they lie still
    // after a while they sink out of sight
    n.view.root.position.set(n.pos.x, n.pos.y - Math.max(0, h.dead - 7) * 0.6, n.pos.z);
    n.view.root.rotation.y = n.yaw;
    return true;
  }
  if (h.flinch <= 0 && h.panic <= 0) {
    if (h.hp < VILLAGER_HP) h.hp = Math.min(VILLAGER_HP, h.hp + dt * 2);
    else n.harm = undefined;
    return false;
  }
  if (far) {
    h.panic = 0;
    h.flinch = 0;
    return true;
  }
  let anim: AnimState = "run";
  if (h.flinch > 0) {
    h.flinch -= dt;
    anim = "hit" as AnimState;
  } else {
    h.panic -= dt;
    // run from the danger, veering along the shore rather than into the sea
    let nx = n.pos.x + h.fx * FLEE_SPEED * dt, nz = n.pos.z + h.fz * FLEE_SPEED * dt;
    if (heightAt(nx, nz) < 0.2) {
      const t = h.fx;
      h.fx = -h.fz;
      h.fz = t;
      nx = n.pos.x;
      nz = n.pos.z;
    }
    n.pos.x = nx;
    n.pos.z = nz;
    collide(n.pos);
    const want = Math.atan2(-h.fx, -h.fz);
    n.yaw += Math.atan2(Math.sin(want - n.yaw), Math.cos(want - n.yaw)) * Math.min(1, dt * 8);
    if (h.panic <= 0) {
      // calmed down: back to their day from wherever they ended up
      n.target = null;
      n.via = [];
      n.wait = 3;
    }
  }
  n.pos.y = heightAt(n.pos.x, n.pos.z);
  n.view.root.visible = true;
  n.view.root.position.copy(n.pos);
  n.view.root.rotation.y = n.yaw;
  n.view.setAnim(anim, anim === "run" ? FLEE_SPEED : undefined);
  n.view.update(dt);
  return true;
}
