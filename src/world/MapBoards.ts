// The great map: a big wall map in every friendly village and town. It's the same map everywhere (your own record
// of the world, MapView's "great" layer): put your charted map on it at one village and every other one shows it.
import * as THREE from "three";
import { RAPIER as R, type Physics } from "../engine/physics";
import type { Assets } from "../assets/Assets";
import type { StationSpot } from "./Dressing";
import { PLACES } from "./island";
import { PALACES, VILLAGES } from "./mainland";
import { TOWN_SQUARE } from "./town";

/** Where a board stands (`id`: the settlement it belongs to; the island's are built straight away). */
interface BoardSpot {
  id: string;
  x: number;
  z: number;
  /** the way its face looks (0 = +z) */
  yaw: number;
}

/** Face (sin yaw, cos yaw) toward a point. */
const facing = (x: number, z: number, tx: number, tz: number) => Math.atan2(tx - x, tz - z);
const spot = (id: string, x: number, z: number, tx: number, tz: number): BoardSpot => ({ id, x, z, yaw: facing(x, z, tx, tz) });

export const MAP_BOARDS: BoardSpot[] = [
  // An Vĩnh's square: across from the cartography table, facing the middle
  spot("anvinh", PLACES.village.x - 5.4, PLACES.village.z + 5.2, PLACES.village.x, PLACES.village.z),
  spot("anhai", PLACES.anHai.x + 3, PLACES.anHai.z - 4, PLACES.anHai.x, PLACES.anHai.z + 2),
  // Quảng Ngãi: on the east side of the market square, by the map table
  spot("qn", TOWN_SQUARE.x + 16, TOWN_SQUARE.z + 8, TOWN_SQUARE.x, TOWN_SQUARE.z + 4),
  ...VILLAGES.filter((v) => v.kind === "fishing" || v.kind === "hamlet").map((v) => spot(v.id, v.x - 11, v.z + 1, v.x, v.z + 1)),
  ...VILLAGES.filter((v) => v.kind === "farming").map((v) => spot(v.id, v.x - 22, v.z + 3, v.x, v.z + 3)),
  // the palaces: in the courtyard beside the guild's board
  ...PALACES.map((p) => {
    const lx = 5, lz = 13.6, c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    return { id: p.id, x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c, yaw: p.yaw + Math.PI };
  }),
];

/** The board: two plaster-and-timber wall panels, lanterns either side and a bench, with the great map pinned on. */
const PIECES: [string, number, number, number, number][] = [
  ["medieval/Wall_Plaster_Straight", -1, 0, 0, 0],
  ["medieval/Wall_Plaster_Straight", 1, 0, 0, 0],
  ["props/Lantern_Wall", -1.55, 1.6, 0.1, 0],
  ["props/Lantern_Wall", 1.55, 1.6, 0.1, 0],
  ["props/Bench", 0, 0, 2.2, Math.PI],
];
/** the sheet: 13:18 like the map, nearly floor to eaves */
const SHEET_H = 2.75, SHEET_W = (SHEET_H * 13) / 18, SHEET_Y = 1.62, SHEET_Z = 0.11;

export class MapBoards {
  private built = new Set<string>();
  private sheet: THREE.MeshStandardMaterial;
  constructor(
    private scene: THREE.Scene,
    private assets: Assets,
    private physics: Physics,
    private heightAt: (x: number, z: number) => number,
    private stations: StationSpot[],
    texture: THREE.Texture,
  ) {
    this.sheet = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.95 });
  }

  /** Show this player's great map on every board (a new session brings a new one). */
  setTexture(t: THREE.Texture) {
    if (this.sheet.map === t) return;
    this.sheet.map = t;
    this.sheet.needsUpdate = true;
  }

  /** Put up the boards of one settlement (once). */
  build(id: string) {
    if (this.built.has(id)) return;
    this.built.add(id);
    for (const b of MAP_BOARDS) if (b.id === id) void this.place(b);
  }

  private async place(b: BoardSpot) {
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const local = (lx: number, lz: number) => ({ x: b.x + lx * c + lz * s, z: b.z - lx * s + lz * c });
    // stand it on the low side of the ground under it (no floating corner)
    const base = Math.min(...[[-2, 0], [2, 0], [0, 0], [-2, -0.3], [2, -0.3]].map(([lx, lz]) => local(lx, lz)).map((p) => this.heightAt(p.x, p.z)));
    const front = local(0, 1.3);
    this.stations.push({ kind: "bigmap", sid: `bigmap_${b.id}`, x: front.x, y: base, z: front.z });
    const g = new THREE.Group();
    g.name = `bigmap:${b.id}`;
    g.position.set(b.x, base, b.z);
    g.rotation.y = b.yaw;
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(SHEET_W, SHEET_H), this.sheet);
    sheet.position.set(0, SHEET_Y, SHEET_Z);
    sheet.receiveShadow = true;
    g.add(sheet);
    this.scene.add(g);
    const body = this.physics.world.createRigidBody(R.RigidBodyDesc.fixed());
    this.physics.world.createCollider(
      R.ColliderDesc.cuboid(2, 1.56, 0.2).setTranslation(b.x - 0.11 * s, base + 1.56, b.z - 0.11 * c).setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), b.yaw)),
      body,
    );
    for (const [path, lx, ly, lz, ry] of PIECES) {
      const o = await this.assets.instance(path).catch(() => null);
      if (!o) continue;
      o.position.set(lx, ly, lz);
      o.rotation.y = ry;
      g.add(o);
    }
  }
}
