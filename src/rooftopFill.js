/* Module fill on a roof plane with zones: roofGeom.bestFill, given what a PVcase roof and a
 * structural drawing say about where modules may go.
 *
 *   allowed      the structural engineer's allowed areas. When a roof has any, modules go only
 *                inside them; when it has none, the whole roof less its edge offsets is open
 *   restriction  plant, hatches, access routes: kept out, with the zone's own buffer
 *   flashing     a strip round a penetration or along a joint: kept out the same way
 *   plant        as restriction, named separately because trays must also keep off it
 *
 * The fill is bestFill unchanged (both orientations, the grid phase swept), so a count here is
 * the count roofGeom gives on the same plane: that is the brief's acceptance test. Rows run along
 * the roof's own fall line; on a flat roof they run along the building, not along grid north.
 * No React.
 */
import { bestFill, autoFill, zAt, pointInPolygon, distanceToBoundary, offsetPolygon } from "./roofGeom.js";
import { planeAngles } from "./roofModel.js";
import { offsetStrip } from "./pvcaseRoof.js";

export const ZONE_KINDS = {
  allowed: { label: "Allowed area (structural)", keepsModulesOut: false, keepsTraysOut: false },
  restriction: { label: "Restriction zone", keepsModulesOut: true, keepsTraysOut: true },
  flashing: { label: "Flashing / joint strip", keepsModulesOut: true, keepsTraysOut: false },
  plant: { label: "Plant", keepsModulesOut: true, keepsTraysOut: true },
};

const inside = (poly, outer) => poly.every((p) => pointInPolygon(p, outer));

/*
 * fillRoof({ roof, zones, module, buildingAzimuth, gap, steps })
 *   roof     { id, outline, plane, offsets: [{edge, dist}] }
 *   zones    [{ id, kind, poly, buffer }]   any zone not over this roof is ignored
 *   module   { length, width }
 *   buildingAzimuth  compass direction rows run across on a flat roof (the building's v axis)
 * Returns { modules: [{ id, roofId, corners (3D), centre, row, col, area }], count, orientation,
 *           per-area results, warnings }.
 */
export function fillRoof({ roof, zones = [], module = { length: 2.278, width: 1.134 }, buildingAzimuth = 180, gap = 0.02, steps = 6, setback = 0 }) {
  const warnings = [];
  if (!roof.plane) return { modules: [], count: 0, warnings: ["the roof's plane is unknown, so modules cannot be placed on it"] };
  const ang = planeAngles(roof.plane);
  const flat = ang.azimuth == null || ang.pitch < 0.5;
  const azimuth = flat ? buildingAzimuth : ang.azimuth;
  const pitch = flat ? 0 : ang.pitch;
  const over = (z) => z.poly?.length >= 3 && z.poly.some((p) => pointInPolygon(p, roof.outline));
  const allowed = zones.filter((z) => z.kind === "allowed" && over(z));
  const keep = zones.filter((z) => ZONE_KINDS[z.kind]?.keepsModulesOut && over(z)).map((z) => ({ poly: z.poly, buffer: z.buffer ?? 0, id: z.id }));
  for (const o of roof.offsets || []) if (o.dist > 0) keep.push({ poly: offsetStrip(roof.outline, o.edge, o.dist), buffer: 0, id: `offset ${o.edge}` });
  const areas = allowed.length ? allowed.map((z) => ({ id: z.id, outline: z.poly })) : [{ id: null, outline: roof.outline }];
  if (allowed.length) {
    for (const z of allowed) if (!inside(z.poly, roof.outline)) warnings.push(`Allowed area ${z.id} runs off the roof; modules are kept to the roof as well`);
  }
  const modules = [];
  const results = [];
  let orientation = null;
  for (const a of areas) {
    const params = { outline: a.outline, obstructions: keep, pitch, azimuth, moduleW: module.width, moduleL: module.length,
      gapU: gap, gapV: gap, setback, ridgeSetback: setback, eaveSetback: setback, obstructionBuffer: 0, mounting: "flush" };
    const best = bestFill(params, steps);
    const r = best.best.result;
    orientation = orientation || best.best.orientation;
    let n = 0;
    for (const m of r.modules) {
      if (!inside(m.quad, roof.outline)) continue;
      const corners = m.quad.map((p) => ({ x: p.x, y: p.y, z: zAt(roof.plane, p.x, p.y) }));
      modules.push({ id: `${roof.id}:${a.id ?? "roof"}:${m.row}:${m.col}`, roofId: roof.id, areaId: a.id, corners,
        centre: { x: m.centre.x, y: m.centre.y, z: zAt(roof.plane, m.centre.x, m.centre.y) }, row: m.row, col: m.col, source: "fill" });
      n++;
    }
    results.push({ areaId: a.id, count: n, orientation: best.best.orientation, range: best.range, tried: best.tried, offsets: alignmentReport(r.modules, a.outline) });
  }
  return { modules, count: modules.length, orientation, results, flat, azimuth, pitch, warnings };
}

/* How far the filled block sits from each side of its area, in mm: the "align rows to the
 * structural allowed areas" report. The smallest distance from any module corner to each edge. */
export function alignmentReport(mods, outline) {
  const out = [];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    let best = Infinity;
    for (const m of mods) for (const p of m.quad) best = Math.min(best, distanceToBoundary(p, [a, b]));
    out.push({ edge: i, mm: Number.isFinite(best) ? Math.round(best * 1000) : null });
  }
  return out;
}

/* The same fill through autoFill at one phase: what bestFill's chosen phase gives, for checking. */
export const fillAt = (params) => autoFill(params);
export { offsetPolygon };
