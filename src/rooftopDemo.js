/* The worked example the Rooftop CAD tab offers, and the fixture its tests run on: a whole
 * synthetic rooftop design in local coordinates, with no client drawing, name or coordinate in it.
 *
 *   R1  x 0..24,  y 0..12   3 deg falling east, z 8 at x = 0
 *   R2  x 24..48, y 0..12   flat at 5.0 m, a step down from R1 with an assumed parapet on x = 24
 *   yard x 48..50            trays cross it at door-head level
 *   LV room x 50..56, y 0..8, floor at ground (0 m), door on its west wall y 0.3..1.5
 *   INV1, INV2  SG150CX on the room's east wall facing west; DB in the same room
 *   modules  landscape rows east-west: 8 rows x 9 per roof, zig-zag strings of 18
 *   INV1 tray: lane x 22 on R1, south band y 0.5, over the parapet, across R2 and the yard, in at the door
 *   INV2 tray: lane x 46 on R2, band y 0.9, in at the door beside INV1's
 */
import { INVERTER_PRESETS } from "./rooftopRoutes.js";
import { zAt } from "./roofGeom.js";

const m3 = Math.tan((3 * Math.PI) / 180);
export const PLANE1 = { a: -m3, b: 0, c: 8 }, PLANE2 = { a: 0, b: 0, c: 5 };

export function gridModules(roofId, plane, { x0, y0, cols, rows, L = 2.278, W = 1.134, gap = 0.02 }) {
  const out = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = x0 + c * (L + gap), y = y0 + r * (W + gap);
    const q = [{ x, y }, { x: x + L, y }, { x: x + L, y: y + W }, { x, y: y + W }];
    const corners = q.map((p) => ({ ...p, z: zAt(plane, p.x, p.y) }));
    const cx = x + L / 2, cy = y + W / 2;
    out.push({ id: `${roofId}-r${r + 1}-c${c + 1}`, roofId, corners, centre: { x: cx, y: cy, z: zAt(plane, cx, cy) }, source: "fill" });
  }
  return out;
}

export function designFixture(over = {}) {
  return demoDesign(over);
}
export function demoDesign(over = {}) {
  const spec = { ...INVERTER_PRESETS.SG150CX };
  const room = { id: "LV1", label: "LV room 1", outline: [{ x: 50, y: 0 }, { x: 56, y: 0 }, { x: 56, y: 8 }, { x: 50, y: 8 }], floorZ: 0, status: "assumed",
    doors: [{ a: { x: 50, y: 0.3 }, b: { x: 50, y: 1.5 } }] };
  const inv1y = 0.6 + spec.w / 2, inv2y = inv1y + spec.w + spec.clearance.between;
  const d = {
    frame: { origin: { E: 0, N: 0 }, rotDeg: 0 },
    roofs: [
      { id: "R1", label: "Roof 1", outline: [{ x: 0, y: 0 }, { x: 24, y: 0 }, { x: 24, y: 12 }, { x: 0, y: 12 }], plane: PLANE1 },
      { id: "R2", label: "Roof 2", outline: [{ x: 24, y: 0 }, { x: 48, y: 0 }, { x: 48, y: 12 }, { x: 24, y: 12 }], plane: PLANE2 },
    ],
    parapets: [{ id: "P1", label: "R1/R2 joint", line: [{ x: 24, y: 0 }, { x: 24, y: 12 }], thickness: 0.2, heightAboveRoof: 0.5, status: "assumed" }],
    levels: [{ id: "yard", label: "Service yard", poly: [{ x: 48, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 8 }, { x: 48, y: 8 }], z: 2.25, status: "assumed" }],
    zones: [],
    rooms: [room],
    modules: [...gridModules("R1", PLANE1, { x0: 1.0, y0: 1.5, cols: 9, rows: 8 }), ...gridModules("R2", PLANE2, { x0: 25.0, y0: 1.5, cols: 9, rows: 8 })],
    module: { model: "Example 595 W module", pmax: 595, voc: 51.81, vmp: 43.02, isc: 14.65, imp: 13.91, bVoc: -0.25, bVmp: -0.29, length: 2.278, width: 1.134, source: "datasheet (synthetic test values)" },
    temps: { lo: 0, hi: 35, source: "test" },
    spec,
    inverters: [
      { id: "INV1", label: "INV1", at: { x: 56, y: inv1y }, faceDeg: 270, roomId: "LV1", db: "DB1" },
      { id: "INV2", label: "INV2", at: { x: 56, y: inv2y }, faceDeg: 270, roomId: "LV1", db: "DB1" },
    ],
    dbs: [{ id: "DB1", label: "DB 1", at: { x: 51, y: 7.5 }, roomId: "LV1", entryZ: 0.3 }],
    trays: [
      { id: "T1", label: "INV1 DC tray", inverter: "INV1", kind: "DC", width: 0.2, line: [{ x: 22, y: 11.5 }, { x: 22, y: 0.5 }, { x: 55.6, y: 0.5 }, { x: 55.6, y: inv1y + 0.7125 }] },
      { id: "T2", label: "INV2 DC tray", inverter: "INV2", kind: "DC", width: 0.2, line: [{ x: 46, y: 11.5 }, { x: 46, y: 0.9 }, { x: 55.3, y: 0.9 }, { x: 55.3, y: inv2y + 0.7125 }] },
    ],
    walkways: [],
    stringing: { N: 18, mode: "zigzag" },
    ac: { material: "Al", area: 185, tempC: 70, cosPhi: 1, voltage: 400, maxPct: 3, peMaterial: "Cu" },
    ...over,
  };
  return d;
}
