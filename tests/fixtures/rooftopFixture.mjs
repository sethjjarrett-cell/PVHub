/* A synthetic PVcase RoofMount drawing, built from the empty AC1032 template through dxfDoc and
 * pvcaseRoof, so it carries the structures the brief documents without a line of any client's
 * drawing in it. Building frame (u along, v across), rotated 2 degrees off grid north and placed
 * at made-up UTM-sized coordinates, because the 6-digit offset and the rotation are both things
 * an importer has to get right.
 *
 *   roof A  u 0..30,  v 0..12      3 deg falling east (+u), z = 8 at u = 0
 *   roof B  u 0..20,  v -8..-gap   the same plane; its north edge 0.07 mm short of A's south edge
 *   roof C  u 30..40, v 0..12      flat at 5.0 m: a 1.43 m step down from A's east edge
 *   offsets A east 1.0, A south (along the joint) 1.0, B west 0.5, B north (the joint) 0.5
 *   modules A: 2 rows of 4 flush, a third row of 4 sitting 0.2 m high, one module laid flat;
 *           B: 3 flush, tagged to B's area
 *   an allowed-area polyline on A with an associative hatch
 */
import { parseDxfDoc, DxfDoc, E } from "../../src/dxfDoc.js";
import { DXF_TEMPLATE_2018 } from "../../src/dxfTemplate.js";
import { makeFrame } from "../../src/roofModel.js";
import { writeRoof, writeModule, L } from "../../src/pvcaseRoof.js";

export function rng(seed = 7) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

export const FIX = {
  origin: { E: 512300, N: 6234500 }, rotDeg: 2, pitch: 3, z0: 8, gap: 0.00007, flatZ: 5.0,
};

export function buildFixture(opts = {}) {
  const P = { ...FIX, ...opts };
  const rand = rng(opts.seed ?? 7);
  const doc = parseDxfDoc(DXF_TEMPLATE_2018);
  const frame = makeFrame({ origin: P.origin, rotDeg: P.rotDeg });
  const uv = (u, v) => frame.fromUV({ u, v });
  const t = (P.rotDeg * Math.PI) / 180, m = Math.tan((P.pitch * Math.PI) / 180);
  // z = z0 - m*u, u = x cos t + y sin t
  const plane = { a: -m * Math.cos(t), b: -m * Math.sin(t), c: P.z0 };
  const flat = { a: 0, b: 0, c: P.flatZ };
  const A = [uv(0, 12), uv(0, 0), uv(30, 0), uv(30, 12)];            // edges: 0 west, 1 south (joint), 2 east, 3 north
  const B = [uv(0, -8), uv(20, -8), uv(20, -P.gap), uv(0, -P.gap)];   // edges: 0 south, 1 east, 2 north (joint), 3 west
  const C = [uv(30, 0), uv(40, 0), uv(40, 12), uv(30, 12)];
  const ra = writeRoof(doc, frame, { outline: A, plane, offsets: [{ edge: 2, dist: 1.0 }, { edge: 1, dist: 1.0 }], slopeSides: [0, 2] }, { rand });
  const rb = writeRoof(doc, frame, { outline: B, plane, offsets: [{ edge: 3, dist: 0.5 }, { edge: 2, dist: 0.5 }], slopeSides: [3, 1] }, { rand });
  const rc = writeRoof(doc, frame, { outline: C, plane: flat }, { rand });
  const mods = { A: [], B: [] };
  const alongDeg = (90 - P.rotDeg + 360) % 360;
  for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) {
    const at = uv(3 + col * 2.3, 3 + row * 1.2 + 1.134);
    mods.A.push(writeModule(doc, frame, { roofId: ra.id, generationId: ra.generationId, at, alongDeg, plane, rand, lift: row === 2 ? 0.2 : 0 }));
  }
  // one module laid flat (wrong tilt) at its own height at corner 0
  const atFlat = uv(14, 6 + 1.134);
  mods.A.push(writeModule(doc, frame, { roofId: ra.id, generationId: ra.generationId, at: atFlat, alongDeg, plane, rand, normalOverride: { x: 0, y: 0, z: 1 } }));
  for (let col = 0; col < 3; col++) mods.B.push(writeModule(doc, frame, { roofId: rb.id, generationId: rb.generationId, at: uv(3 + col * 2.3, -6 + 1.134), alongDeg, plane, rand }));
  // allowed area with an associative hatch
  doc.ensureLayer("SOV - PV Allowed Area", { color: 3 });
  const area = [uv(2, 2), uv(12, 2), uv(12, 10), uv(2, 10)].map((p) => frame.toSite(p));
  const poly = doc.addEntity(E.lwpolyline(area, { closed: true, layer: "SOV - PV Allowed Area" }));
  const hatch = doc.addEntity(E.hatch(area, { source: [DxfDoc.handleOf(poly)], layer: "SOV - PV Allowed Area", color: 3 }));
  doc.addReactor(poly, DxfDoc.handleOf(hatch));
  return { doc, frame, plane, flat, roofs: { A: ra, B: rb, C: rc }, modules: mods, area: { poly, hatch }, outlines: { A, B, C } };
}
