// The two shipyards: An Vĩnh (on the beach west of the dock) and Quảng Ngãi (by the town jetty on the Trà Khúc).
// Berths are checked for at least 4 m of water (a war junk draws about 1.6 m).
import type { Yard } from "../ui/ShipwrightPanel";

export const YARDS: Yard[] = [
  {
    name: "An Vĩnh shipyard",
    wright: "Ông Ba the shipwright",
    x: -37,
    z: 62,
    berths: [
      { x: -25, z: 124, yaw: Math.PI },
      { x: 0, z: 128, yaw: Math.PI },
      { x: -50, z: 128, yaw: Math.PI },
    ],
  },
  {
    name: "Quảng Ngãi shipyard",
    wright: "Chú Lộc the shipwright",
    x: -1592,
    z: -270,
    berths: [
      { x: -1578, z: -224, yaw: -Math.PI / 2 },
      { x: -1548, z: -224, yaw: -Math.PI / 2 },
      { x: -1608, z: -224, yaw: -Math.PI / 2 },
    ],
  },
];
