/* PVcase RoofMount data in a DXF: read it, write it, and the two operations people need done to
 * it that PVcase does badly or not at all, making modules flush and merging coplanar roofs.
 *
 * PVcase has no public API. What it does have is a drawing format, verified on PVcase 1.57 and
 * set out in ROOFTOP_CAD_BRIEF.md section 4: a roof is an outline, one height label per edge, a
 * slope arrow, an offset strip per restricted edge, a polyface roof model and an AutoCAD GROUP
 * tying the outline and its model together; a module is an INSERT carrying the roof it belongs
 * to. Everything carries XDATA under one app ID per field, "PVcaseRM <Field>". Reading and
 * writing exactly that is what lets a file go PVcase -> PVhub -> AutoCAD -> PVcase intact.
 *
 * Every edit is made in place on a dxfDoc. Nothing is deleted while anything still points at it,
 * and the integrity checker runs on the result. No React.
 */
import { DxfDoc, E, addBlock, lwPoints, setLwPoints, polyVertices, setVertexLocation, ocsAxes, ocsToWcs, wcsToOcs, extrusionOf, setExtrusion, fmtNum } from "./dxfDoc.js";
import { fitRoofPlane, planeNormal, planeAngles, pvcaseToCompass, compassToPvcase, topFacesOfMesh, snapOnto, unionTouching, earClip, PLANE_TOL } from "./roofModel.js";
import { zAt, signedArea, pointInPolygon, centroid } from "./roofGeom.js";
import { checkIntegrity } from "./dxfIntegrity.js";

export const L = {
  roof: "PVcaseRM Roof",
  model: "PVcaseRM Roof Model",
  height: "PVcaseRM Roof Height",
  slope: "PVcaseRM Roof Slope",
  offset: "PVcaseRM Offset",
  parapet: "PVcaseRM Parapet",
  modules: "PVcaseRM Modules",
  past: "PVcaseRM Past Modules",
  align: "PVcaseRM Alignment Line",
  genNumbers: "PVcaseRM Generation Area Numbers",
  chimney: "PVcaseRM Chimney",
  block: "PVcaseRM Block",
};
export const app = (field) => `PVcaseRM ${field}`;

/* ------------------------------------------------------------------ XDATA values */

const hexToUtf8 = (hex) => new TextDecoder().decode(new Uint8Array(hex.match(/../g)?.map((h) => parseInt(h, 16)) || []));

/* A field's value: the 1000 strings joined, or the 1004 chunks decoded, or a number. */
export function pv(doc, rec, field) {
  const tags = doc.xget(rec, app(field));
  if (!tags || !tags.length) return null;
  const s = tags.filter(([c]) => c === 1000).map(([, v]) => v);
  if (s.length) return s.join("");
  const b = tags.filter(([c]) => c === 1004).map(([, v]) => v.trim());
  if (b.length) return hexToUtf8(b.join(""));
  const n = tags.find(([c]) => c >= 1040 && c <= 1071);
  return n ? n[1] : null;
}
export const pvNum = (doc, rec, field) => { const v = pv(doc, rec, field); const n = v == null ? NaN : Number(v); return Number.isFinite(n) ? n : null; };
/* Write a field the way PVcase does: one 1000 string, or 1004 chunks for anything long. */
export function pvSet(doc, rec, field, value) {
  const s = typeof value === "number" ? fmtNum(value).replace(/\.0$/, "") : String(value);
  if (s.length <= 250) { doc.xset(rec, app(field), [[1000, s]]); return; }
  const bytes = new TextEncoder().encode(s), tags = [];
  for (let i = 0; i < bytes.length; i += 127) tags.push([1004, Array.from(bytes.subarray(i, i + 127), (b) => b.toString(16).padStart(2, "0").toUpperCase()).join("")]);
  doc.xset(rec, app(field), tags);
}
const refersTo = (doc, rec, id) => doc.xdata(rec).some((x) => x.app.startsWith("PVcaseRM") && x.tags.some(([, v]) => v === id));

/* ------------------------------------------------------------------ reading */

function cloneTagsForCopy(rec) {
  // a copy has no handle, owner, reactors or extension dictionary of its own yet
  const out = [];
  let depth = 0, ownerDropped = false;
  for (let i = 0; i < rec.t.length; i++) {
    const [c, v] = rec.t[i];
    if (i > 0 && i < 4 && (c === 5 || c === 105)) continue;
    if (c === 102) { depth += v.startsWith("{") ? 1 : v === "}" ? -1 : 0; continue; }
    if (depth) continue;
    if (c === 330 && !ownerDropped) { ownerDropped = true; continue; }
    out.push([c, v]);
  }
  return { t: out, kids: rec.kids ? rec.kids.map((k) => cloneTagsForCopy(k)) : null };
}

/* Corners of a module INSERT in WCS: the block's first closed outline transformed by the insert,
 * or, if the block has none, the Length x Width the INSERT carries, as PVcase draws it: (0,0) to
 * (L, -W). */
export function insertCorners(doc, rec) {
  const name = doc.get(rec, 2);
  const blockPts = blockOutline(doc, name) || (() => {
    const Lm = pvNum(doc, rec, "Length"), Wm = pvNum(doc, rec, "Width");
    return Lm && Wm ? [{ x: 0, y: 0 }, { x: Lm, y: 0 }, { x: Lm, y: -Wm }, { x: 0, y: -Wm }] : null;
  })();
  if (!blockPts) return null;
  return blockPts.map((p) => insertToWcs(doc, rec, p));
}
export function insertToWcs(doc, rec, p) {
  const sx = doc.getNum(rec, 41, 1), sy = doc.getNum(rec, 42, 1);
  const r = ((doc.getNum(rec, 50, 0) || 0) * Math.PI) / 180;
  const ix = doc.getNum(rec, 10, 0), iy = doc.getNum(rec, 20, 0), iz = doc.getNum(rec, 30, 0);
  const x = p.x * sx, y = p.y * sy;
  const q = { x: ix + x * Math.cos(r) - y * Math.sin(r), y: iy + x * Math.sin(r) + y * Math.cos(r), z: iz + (p.z || 0) };
  return ocsToWcs(ocsAxes(extrusionOf(doc, rec)), q);
}
const blockCache = new WeakMap();
function blockOutline(doc, name) {
  let m = blockCache.get(doc);
  if (!m) { m = new Map(); blockCache.set(doc, m); }
  if (m.has(name)) return m.get(name);
  const sec = doc.section("BLOCKS");
  let out = null;
  if (sec) {
    const bi = sec.recs.findIndex((r) => r.t[0][1] === "BLOCK" && doc.get(r, 2) === name);
    if (bi >= 0) {
      const bx = doc.getNum(sec.recs[bi], 10, 0), by = doc.getNum(sec.recs[bi], 20, 0);
      for (let i = bi + 1; i < sec.recs.length && sec.recs[i].t[0][1] !== "ENDBLK"; i++) {
        const r = sec.recs[i];
        if (r.t[0][1] === "LWPOLYLINE") { const lp = lwPoints(doc, r); if (lp.wcs.length >= 3) { out = lp.wcs.map((p) => ({ x: p.x - bx, y: p.y - by })); break; } }
      }
    }
  }
  m.set(name, out);
  return out;
}

/*
 * readPvcase(doc, frame) -> { roofs, modules, warnings }
 * frame (roofModel.makeFrame) converts drawing coordinates to the local building frame.
 *
 * A roof's plane is taken from its mesh's top faces where there is a mesh, else from the edge
 * height labels (a planar roof is exact at its edge midpoints), and the source is recorded.
 */
export function readPvcase(doc, frame) {
  const loc = (p) => frame.toLocal(p);
  const warnings = [];
  const ents = doc.entities();
  const byLayer = (layer, type) => ents.filter((r) => doc.get(r, 8) === layer && (!type || r.t[0][1] === type));
  const groups = doc.groups();
  const roofs = [];
  for (const r of byLayer(L.roof, "LWPOLYLINE")) {
    const id = pv(doc, r, "PvRoofID") || pv(doc, r, "ID");
    if (!id) { warnings.push(`Roof outline ${DxfDoc.handleOf(r)} carries no PvRoofID: read as geometry only`); }
    const lp = lwPoints(doc, r);
    const outline = lp.wcs.map((p) => loc(p));
    const heights = byLayer(L.height, "MTEXT").filter((m) => id && pv(doc, m, "PvRoofID") === id).map((m) => {
      const edge = pvNum(doc, m, "EdgeIndex"), z = pvNum(doc, m, "Height") ?? doc.getNum(m, 30, null);
      return { edge, z, handle: DxfDoc.handleOf(m), rec: m };
    });
    const slope = byLayer(L.slope).filter((m) => id && pv(doc, m, "PvRoofID") === id).map((m) => ({
      handle: DxfDoc.handleOf(m), rec: m, type: m.t[0][1],
      slopeDeg: pvNum(doc, m, "SlopeX"), first: pvNum(doc, m, "FirstSideIndex"), second: pvNum(doc, m, "SecondSideIndex"),
    }));
    const offsets = byLayer(L.offset).filter((m) => id && pv(doc, m, "PvRoofID") === id).map((m) => ({
      handle: DxfDoc.handleOf(m), rec: m, edge: pvNum(doc, m, "EdgeIndex"), dist: pvNum(doc, m, "Offset"),
      restriction: pv(doc, m, "RoofEdgeRestriction"),
    }));
    const meshes = byLayer(L.model, "POLYLINE").filter((m) => id && pv(doc, m, "PvRoofID") === id);
    const grp = groups.find((g) => g.members.includes(DxfDoc.handleOf(r)));
    // plane
    let planeFit = null, source = null;
    const top = [];
    for (const m of meshes) {
      const pvv = polyVertices(doc, m);
      if (!pvv.polyface) continue;
      for (const f of topFacesOfMesh(pvv.verts, pvv.faces)) for (const p of f.poly) top.push(loc(p));
    }
    if (top.length >= 3) { planeFit = fitRoofPlane(top); source = "mesh"; }
    if ((!planeFit || !planeFit.ok) && heights.length >= 3) {
      const mids = heights.filter((h) => Number.isFinite(h.edge) && Number.isFinite(h.z) && outline[h.edge]).map((h) => {
        const a = outline[h.edge], b = outline[(h.edge + 1) % outline.length];
        return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: h.z };
      });
      const f2 = fitRoofPlane(mids);
      if (f2.plane && (!planeFit || f2.residual < planeFit.residual)) { planeFit = f2; source = "edge heights"; }
    }
    if (!planeFit?.plane) warnings.push(`Roof ${id || DxfDoc.handleOf(r)}: no mesh and fewer than three edge heights, so its plane is unknown`);
    else if (!planeFit.ok) warnings.push(`Roof ${id || DxfDoc.handleOf(r)}: ${planeFit.reason}`);
    const settings = {};
    for (const f of ["Azimuth", "Pitch", "RowSpacing", "ColumnSpacing", "Orientation", "LayoutType", "CurrentGenerationId"]) {
      const v = pv(doc, r, f);
      if (v != null) settings[f] = v;
    }
    const ang = planeFit?.plane ? planeAngles(planeFit.plane) : null;
    roofs.push({
      id, handle: DxfDoc.handleOf(r), rec: r, outline, heights, slope, offsets,
      meshes: meshes.map((m) => DxfDoc.handleOf(m)), group: grp ? { name: grp.name, handle: grp.handle } : null,
      plane: planeFit?.plane || null, planeSource: source, residual: planeFit?.residual ?? null, planar: !!planeFit?.ok,
      pitch: ang?.pitch ?? null, azimuth: ang?.azimuth ?? null,
      settings, pvcaseAzimuthAsCompass: settings.Azimuth != null ? pvcaseToCompass(settings.Azimuth) : null,
      generationId: settings.CurrentGenerationId || null,
    });
  }
  const modules = byLayer(L.modules, "INSERT").map((m) => {
    const c = insertCorners(doc, m);
    const n = extrusionOf(doc, m), nl = Math.hypot(n.x, n.y, n.z) || 1;
    const num = (f) => pvNum(doc, m, f);
    return {
      handle: DxfDoc.handleOf(m), rec: m, block: doc.get(m, 2),
      id: pv(doc, m, "ID"), areaId: pv(doc, m, "PvAreaID"), generationId: pv(doc, m, "GenerationId"),
      corners: c ? c.map(loc) : null, normal: { x: n.x / nl, y: n.y / nl, z: n.z / nl },
      length: num("Length"), width: num("Width"), orientation: pv(doc, m, "Orientation"),
      // PVcase's electrical values are frequently its placeholder module, not the datasheet
      electrical: { power: num("Power"), vmpp: num("Vmpp"), voc: num("Voc"), impp: num("Impp"), tkVoc: num("VocTempCoefficient"), placeholder: true },
    };
  });
  if (modules.length && modules.every((m) => m.electrical.power != null)) {
    warnings.push("Module electrical values come from PVcase's own XDATA, which is often its placeholder module rather than the datasheet: string voltages are not checked against them.");
  }
  return { roofs, modules, warnings };
}

/* Which roof a module sits on: the roof whose outline holds its centre (highest if several). */
export function roofOfModule(roofs, m) {
  if (!m.corners) return null;
  const c = { x: m.corners.reduce((s, p) => s + p.x, 0) / m.corners.length, y: m.corners.reduce((s, p) => s + p.y, 0) / m.corners.length };
  let best = null;
  for (const r of roofs) {
    if (!r.plane || !pointInPolygon(c, r.outline)) continue;
    const z = zAt(r.plane, c.x, c.y);
    if (!best || z > best.z) best = { roof: r, z };
  }
  return best?.roof || null;
}

/* ------------------------------------------------------------------ writing */

/* A GUID. Pass `rand` (returning [0,1)) for reproducible fixtures. */
export function guid(rand = Math.random) {
  const h = () => Math.floor(rand() * 16).toString(16);
  const s = (n) => Array.from({ length: n }, h).join("");
  return `${s(8)}-${s(4)}-4${s(3)}-${"89ab"[Math.floor(rand() * 4)]}${s(3)}-${s(12)}`;
}
const fmtH = (z) => (z >= 0 ? "+" : "") + z.toFixed(2);

/* A stable PvRoofID for a roof drawn in PVhub, so a re-export finds and replaces it. */
export function roofGuidFor(key) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const hex = [];
  for (let k = 0; k < 4; k++) {
    for (const ch of `${key}#${k}`) { h1 = Math.imul(h1 ^ ch.charCodeAt(0), 16777619) >>> 0; h2 = Math.imul(h2 + ch.charCodeAt(0), 2246822507) >>> 0; }
    hex.push(((h1 ^ h2) >>> 0).toString(16).padStart(8, "0"));
  }
  const s = hex.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-8${s.slice(17, 20)}-${s.slice(20, 32)}`;
}

/* Remove a PVcase roof and everything that names it (not its modules), in the safe order: the
 * group first, then its members and the rest. Returns what was left because something else
 * still uses it. */
export function removePvcaseRoof(doc, id) {
  const skipped = [];
  for (const g of doc.groups()) {
    const members = g.members.map((h) => doc.byHandle(h)).filter(Boolean);
    if (members.some((m) => pv(doc, m, "PvRoofID") === id)) doc.removeGroup(g.name);
  }
  const gone = doc.entities().filter((r) => doc.get(r, 8) !== L.modules && refersTo(doc, r, id));
  for (const r of gone) { try { doc.remove(r); } catch (e) { skipped.push(`${r.t[0][1]} ${DxfDoc.handleOf(r)}`); } }
  return { removed: gone.length - skipped.length, skipped };
}

/* The closed polyface PVcase draws for a roof: walls as quads from `baseZ` up to the plane, top
 * and bottom as ear-clipped triangles with every edge index negative, so the triangulation does
 * not plot as stray diagonals across the roof. */
export function roofMeshGeometry(ring, plane, baseZ = 0) {
  const n = ring.length;
  const verts = [...ring.map((p) => ({ x: p.x, y: p.y, z: baseZ })), ...ring.map((p) => ({ x: p.x, y: p.y, z: zAt(plane, p.x, p.y) }))];
  const faces = [];
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; faces.push([i + 1, j + 1, n + j + 1, n + i + 1]); }
  for (const [a, b, c] of earClip(ring)) {
    faces.push([-(a + 1), -(c + 1), -(b + 1)]);
    faces.push([-(n + a + 1), -(n + b + 1), -(n + c + 1)]);
  }
  return { verts, faces };
}

/* Offset strip along edge `edge` of an outline, `d` metres inward. */
export function offsetStrip(outline, edge, d) {
  const n = outline.length, ccw = signedArea(outline) > 0;
  const a = outline[edge], b = outline[(edge + 1) % n];
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  // inward normal: left of the edge for an anticlockwise outline
  const nx = (ccw ? -dy : dy) / len, ny = (ccw ? dx : -dx) / len;
  return [a, b, { x: b.x + nx * d, y: b.y + ny * d }, { x: a.x + nx * d, y: a.y + ny * d }];
}

/*
 * Write a PVcase roof: outline, a height label per edge, slope arrow, offsets, mesh and group.
 *   roof { id?, generationId?, outline (local), plane, offsets: [{edge, dist}], slopeSides: [first, second]?,
 *          settings: {...}, baseZ }
 * Returns the handles written. Coordinates go out through frame.toSite.
 */
export function writeRoof(doc, frame, roof, { rand = Math.random, now = "2026-01-01T00:00:00Z" } = {}) {
  const site = (p) => frame.toSite(p);
  const id = roof.id || guid(rand), gen = roof.generationId || guid(rand);
  const { pitch, azimuth } = planeAngles(roof.plane);
  const outlineSite = roof.outline.map(site);
  const out = doc.addEntity(E.lwpolyline(outlineSite, { closed: true, layer: L.roof }));
  pvSet(doc, out, "PvRoofID", id); pvSet(doc, out, "ID", id);
  pvSet(doc, out, "Generations", JSON.stringify([{ Id: gen, Name: "Generation 1" }]));
  pvSet(doc, out, "CurrentGenerationId", gen);
  const settings = { Azimuth: azimuth == null ? 0 : Number(compassToPvcase(azimuth).toFixed(2)), Pitch: Number(pitch.toFixed(2)), LayoutType: "FlushMount", Orientation: "Portrait", RowSpacing: 0.02, ColumnSpacing: 0.02, ...(roof.settings || {}) };
  for (const [k, v] of Object.entries(settings)) pvSet(doc, out, k, v);
  const n = roof.outline.length;
  const heights = [];
  for (let i = 0; i < n; i++) {
    const a = roof.outline[i], b = roof.outline[(i + 1) % n];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const z = zAt(roof.plane, mid.x, mid.y);
    const m = doc.addEntity(E.mtext({ ...site(mid), z }, 0.3, fmtH(z), { layer: L.height }));
    pvSet(doc, m, "PvRoofID", id); pvSet(doc, m, "EdgeIndex", i); pvSet(doc, m, "Height", z); pvSet(doc, m, "AssignTime", now);
    heights.push(DxfDoc.handleOf(m));
  }
  // slope arrow between the two sides it runs between: given, or the pair of edges most nearly
  // perpendicular to the fall line
  const slope = [];
  if (pitch > 0.05) {
    const sides = roof.slopeSides || slopeSidesFor(roof.outline, roof.plane);
    const c = centroid(roof.outline);
    const dn = { x: Math.sin((azimuth * Math.PI) / 180), y: Math.cos((azimuth * Math.PI) / 180) };
    const a = { x: c.x - dn.x, y: c.y - dn.y }, b = { x: c.x + dn.x, y: c.y + dn.y };
    const pl = doc.addEntity(E.polyline3d([a, b].map((p) => ({ ...site(p), z: zAt(roof.plane, p.x, p.y) })), { layer: L.slope }));
    const tx = doc.addEntity(E.mtext({ ...site(c), z: zAt(roof.plane, c.x, c.y) }, 0.3, `↙ +${Math.round(pitch)}`, { layer: L.slope }));
    for (const e of [pl, tx]) { pvSet(doc, e, "PvRoofID", id); pvSet(doc, e, "SlopeX", Number(pitch.toFixed(4))); pvSet(doc, e, "FirstSideIndex", sides[0]); pvSet(doc, e, "SecondSideIndex", sides[1]); }
    slope.push(DxfDoc.handleOf(pl), DxfDoc.handleOf(tx));
  }
  const offsets = [];
  for (const o of roof.offsets || []) {
    const strip = offsetStrip(roof.outline, o.edge, o.dist);
    const e = doc.addEntity(E.polyline3d(strip.map((p) => ({ ...site(p), z: 0 })), { closed: true, layer: L.offset }));
    pvSet(doc, e, "PvRoofID", id); pvSet(doc, e, "EdgeIndex", o.edge); pvSet(doc, e, "Offset", o.dist); pvSet(doc, e, "RoofEdgeRestriction", o.restriction || "Offset");
    offsets.push(DxfDoc.handleOf(e));
  }
  const g = roofMeshGeometry(roof.outline, roof.plane, roof.baseZ ?? 0);
  const mesh = doc.addEntity(E.polyface(g.verts.map((p) => ({ ...site(p), z: p.z })), g.faces, { layer: L.model }));
  const groupName = `Roof Model ${guid(rand)}`;
  pvSet(doc, mesh, "PvRoofID", id); pvSet(doc, mesh, "GroupId", groupName);
  const grp = doc.addGroup(groupName, [out, mesh]);
  return { id, generationId: gen, outline: DxfDoc.handleOf(out), heights, slope, offsets, mesh: DxfDoc.handleOf(mesh), group: groupName, groupHandle: DxfDoc.handleOf(grp) };
}

/* The two outline edges a slope arrow runs between: the pair most nearly along the contour
 * (perpendicular to the fall), one on the high side and one on the low. */
export function slopeSidesFor(outline, plane) {
  const n = outline.length;
  const gl = Math.hypot(plane.a, plane.b) || 1;
  const gx = plane.a / gl, gy = plane.b / gl;
  const along = [];
  for (let i = 0; i < n; i++) {
    const a = outline[i], b = outline[(i + 1) % n];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    const par = Math.abs((dx * gx + dy * gy) / len); // 0 = along the contour
    along.push({ i, par, z: zAt(plane, (a.x + b.x) / 2, (a.y + b.y) / 2), len });
  }
  const contour = along.filter((e) => e.par < 0.2).sort((p, q) => q.len - p.len);
  if (contour.length < 2) return [0, Math.floor(n / 2)];
  const hi = contour.reduce((m, e) => (e.z > m.z ? e : m)), lo = contour.reduce((m, e) => (e.z < m.z ? e : m));
  return [hi.i, lo.i];
}

const MODULE_BLOCK = (angle) => `FM P S@0 ${angle}`;
/* A module INSERT lying on a plane, its block corner 0 at `at` (local plan point), its long side
 * along compass direction `alongDeg` in plan. */
export function writeModule(doc, frame, { roofId, generationId, at, alongDeg = 90, plane, length = 2.278, width = 1.134, power = 0, rand = Math.random, lift = 0, normalOverride = null }) {
  const blk = MODULE_BLOCK(0);
  if (!doc.blockRecord(blk)) addBlock(doc, blk, [E.lwpolyline([{ x: 0, y: 0 }, { x: length, y: 0 }, { x: length, y: -width }, { x: 0, y: -width }], { closed: true, layer: "0" })]);
  doc.ensureLayer(L.modules, { color: 5 });
  const n = normalOverride || planeNormal(plane);
  const o = ocsAxes(n);
  const s = frame.toSite(at);
  const z0 = zAt(plane, at.x, at.y) + lift;
  const p0 = { x: s.x, y: s.y, z: z0 };
  // direction of the module's long edge in plan, projected onto the plane
  const ux = Math.sin((alongDeg * Math.PI) / 180), uy = Math.cos((alongDeg * Math.PI) / 180);
  const p1plan = { x: at.x + ux, y: at.y + uy };
  const p1 = { ...frame.toSite(p1plan), z: zAt(plane, p1plan.x, p1plan.y) + lift };
  const a = wcsToOcs(o, p0), b = wcsToOcs(o, p1);
  const rot = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  const rec = doc.addEntity(E.insert(blk, a, { rotation: rot, extrusion: n, layer: L.modules }));
  const ang = planeAngles(plane);
  pvSet(doc, rec, "ID", guid(rand)); pvSet(doc, rec, "PvAreaID", roofId); pvSet(doc, rec, "GenerationId", generationId);
  pvSet(doc, rec, "TemplateID", "00000000-0000-0000-0000-000000000000");
  pvSet(doc, rec, "Length", length); pvSet(doc, rec, "Width", width); pvSet(doc, rec, "Orientation", "Landscape"); pvSet(doc, rec, "Rotation", Number(rot.toFixed(6)));
  pvSet(doc, rec, "SlopeX", Number(ang.pitch.toFixed(4))); pvSet(doc, rec, "SlopeY", 0);
  pvSet(doc, rec, "Power", power);
  return rec;
}

/* ------------------------------------------------------------------ flush */

/*
 * Every module corner against its roof plane (5 mm) and its tilt against the roof normal.
 * The usual cause on the reference project was rows copied in plan without following the slope,
 * so a row sits n x row pitch x tan(slope) off: a vertical move. A module tilted wrongly needs
 * its extrusion set to the roof normal as well.
 */
export const FLUSH_TOL = 0.005, TILT_COS = 0.99995;
export function flushCheck(model, { tol = FLUSH_TOL } = {}) {
  const out = [];
  for (const m of model.modules) {
    const roof = roofOfModule(model.roofs, m);
    if (!roof || !roof.plane || !m.corners) { out.push({ handle: m.handle, status: "no roof", roofId: null }); continue; }
    const dz = m.corners.map((p) => p.z - zAt(roof.plane, p.x, p.y));
    const worst = Math.max(...dz.map(Math.abs));
    const nr = planeNormal(roof.plane);
    const dot = m.normal.x * nr.x + m.normal.y * nr.y + m.normal.z * nr.z;
    const tiltOk = Math.abs(dot) > TILT_COS;
    const status = worst <= tol ? "flush" : tiltOk ? "move" : "retilt";
    out.push({ handle: m.handle, roofId: roof.id, status, worst, meanDz: dz.reduce((s, x) => s + x, 0) / dz.length,
      tiltErrDeg: (Math.acos(Math.min(1, Math.abs(dot))) * 180) / Math.PI, areaMismatch: m.areaId && roof.id && m.areaId !== roof.id });
  }
  return out;
}

/* Fix what flushCheck found, in place. A vertical move keeps everything else. A re-tilt sets the
 * extrusion to the roof normal and recomputes insert and rotation so the module's plan centre and
 * direction do not move; a rigid module re-tilted cannot keep all four plan corners, and the
 * worst plan shift is reported for each. */
export function flushFix(doc, frame, model, { tol = FLUSH_TOL } = {}) {
  const checks = flushCheck(model, { tol });
  const log = { moved: 0, retilted: 0, worstPlanShift: 0, worstResidual: 0, skipped: [] };
  for (const c of checks) {
    if (c.status !== "move" && c.status !== "retilt") continue;
    const m = model.modules.find((x) => x.handle === c.handle);
    const roof = model.roofs.find((r) => r.id === c.roofId);
    const rec = m.rec;
    const before = m.corners;
    if (c.status === "move") {
      const o = ocsAxes(extrusionOf(doc, rec));
      const ins = { x: doc.getNum(rec, 10, 0), y: doc.getNum(rec, 20, 0), z: doc.getNum(rec, 30, 0) };
      const w = ocsToWcs(o, ins);
      const q = wcsToOcs(o, { x: w.x, y: w.y, z: w.z - c.meanDz });
      doc.set(rec, 10, q.x); doc.set(rec, 20, q.y); doc.set(rec, 30, q.z);
      log.moved++;
    } else {
      const n = planeNormal(roof.plane), o = ocsAxes(n);
      const cen = { x: before.reduce((s, p) => s + p.x, 0) / before.length, y: before.reduce((s, p) => s + p.y, 0) / before.length };
      const dir = { x: before[1].x - before[0].x, y: before[1].y - before[0].y };
      const dl = Math.hypot(dir.x, dir.y) || 1;
      const toW = (p) => frame.toSite({ x: p.x, y: p.y, z: zAt(roof.plane, p.x, p.y) });
      const C = wcsToOcs(o, toW(cen)), D = wcsToOcs(o, toW({ x: cen.x + dir.x / dl, y: cen.y + dir.y / dl }));
      const rot = Math.atan2(D.y - C.y, D.x - C.x);
      // block centre in block coordinates
      const bc = blockCentre(doc, rec);
      const sx = doc.getNum(rec, 41, 1), sy = doc.getNum(rec, 42, 1);
      const bx = bc.x * sx, by = bc.y * sy;
      const ins = { x: C.x - (bx * Math.cos(rot) - by * Math.sin(rot)), y: C.y - (bx * Math.sin(rot) + by * Math.cos(rot)), z: C.z };
      setExtrusion(doc, rec, n);
      doc.set(rec, 10, ins.x); doc.set(rec, 20, ins.y); doc.set(rec, 30, ins.z);
      doc.set(rec, 50, (rot * 180) / Math.PI, { after: 30 });
      log.retilted++;
    }
    const after = insertCorners(doc, rec).map((p) => frame.toLocal(p));
    for (let i = 0; i < after.length; i++) {
      log.worstPlanShift = Math.max(log.worstPlanShift, Math.hypot(after[i].x - before[i].x, after[i].y - before[i].y));
      log.worstResidual = Math.max(log.worstResidual, Math.abs(after[i].z - zAt(roof.plane, after[i].x, after[i].y)));
    }
  }
  return { checks, log };
}
function blockCentre(doc, rec) {
  const pts = blockOutline(doc, doc.get(rec, 2)) || [{ x: 0, y: 0 }];
  return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
}

/* ------------------------------------------------------------------ merge */

function collinearOverlap(a, b, p, q, tol = 1e-4) {
  // does segment p-q lie on the line a-b, and how much of it overlaps a-b?
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy, Ln = Math.sqrt(L2);
  const off = (r) => Math.abs((r.x - a.x) * dy - (r.y - a.y) * dx) / Ln;
  if (off(p) > tol || off(q) > tol) return null;
  const t = (r) => ((r.x - a.x) * dx + (r.y - a.y) * dy) / L2;
  const t0 = Math.max(0, Math.min(t(p), t(q))), t1 = Math.min(1, Math.max(t(p), t(q)));
  return t1 - t0 > 1e-6 ? { t0, t1, len: (t1 - t0) * Ln } : null;
}

/*
 * Merge roof B into roof A, so the two become one PV area that PVcase can string across.
 * The steps are the brief's, each kept in this order because the other orders broke the file:
 *  1 refuse unless coplanar (one plane within 10 mm through both)
 *  2 snap, join the outlines, keep A's vertex 0 and winding; map old edges to new
 *  3 one height label per new edge, reusing labels before copying
 *  4 slope arrow sides renumbered
 *  5 offsets renumbered; one on the joint is removed, or trimmed to the stretch still on the outline
 *  6 one new mesh, A's mesh XDATA copied, swapped into A's group
 *  7 B's group removed first, then its outline, meshes, labels, slope arrow and offsets
 *  8 B's modules re-tagged to A's area and current generation
 *  9 integrity checked; the caller shows it with the attribute diff
 * Returns { ok, log, reason, integrity }.
 */
export function mergeRoofs(doc, frame, model, idA, idB) {
  const A = model.roofs.find((r) => r.id === idA), B = model.roofs.find((r) => r.id === idB);
  const log = [];
  if (!A || !B) return { ok: false, reason: "both roofs must be PVcase roofs with an ID" };
  if (A === B) return { ok: false, reason: "a roof cannot be merged with itself" };
  // 1. coplanarity, on both roofs' own height evidence
  const pts = [];
  const evidence = (R) => {
    for (const h of R.meshes) {
      const pvv = polyVertices(doc, doc.byHandle(h));
      for (const f of topFacesOfMesh(pvv.verts, pvv.faces)) for (const p of f.poly) pts.push(frame.toLocal(p));
    }
    if (!R.meshes.length && R.plane) for (const p of R.outline) pts.push({ ...p, z: zAt(R.plane, p.x, p.y) });
  };
  evidence(A); evidence(B);
  const fit = fitRoofPlane(pts);
  if (!fit.plane) return { ok: false, reason: "not enough height information on the two roofs to test that they are coplanar" };
  if (!fit.ok) return { ok: false, reason: `not coplanar: one plane through both roofs leaves points ${(fit.residual * 1000).toFixed(0)} mm off it (limit ${(PLANE_TOL * 1000).toFixed(0)} mm)` };
  log.push(`One plane through both roofs, worst residual ${(fit.residual * 1000).toFixed(1)} mm from ${pts.length} points.`);
  const plane = fit.plane;
  // 2. outline
  const pa = A.outline.map((p) => ({ x: p.x, y: p.y }));
  const sn = snapOnto(B.outline, pa, 0.001);
  if (sn.snapped) log.push(`${sn.snapped} vertex${sn.snapped === 1 ? "" : "es"} of the second roof snapped onto the first (under 1 mm apart).`);
  const U = unionTouching(pa, sn.poly);
  if (!U.ok) return { ok: false, reason: U.reason };
  let ring = U.ring;
  if ((signedArea(ring) > 0) !== (signedArea(pa) > 0)) ring = ring.reverse();
  const k0 = ring.reduce((bi, p, i) => (Math.hypot(p.x - pa[0].x, p.y - pa[0].y) < Math.hypot(ring[bi].x - pa[0].x, ring[bi].y - pa[0].y) ? i : bi), 0);
  ring = [...ring.slice(k0), ...ring.slice(0, k0)];
  if (Math.hypot(ring[0].x - pa[0].x, ring[0].y - pa[0].y) > 1e-6) log.push("The first roof's vertex 0 lies on a straight edge of the joined outline, so it is no longer a corner; numbering starts at the corner nearest it.");
  const n = ring.length;
  const newEdges = ring.map((p, i) => [p, ring[(i + 1) % n]]);
  const mapEdge = (a, b) => {
    // the new edge an old edge now lies along (exact or extended), or null if it is gone
    let best = null;
    newEdges.forEach(([p, q], i) => { const ov = collinearOverlap(p, q, a, b); if (ov && (!best || ov.len > best.len)) best = { i, ...ov }; });
    return best;
  };
  const emapA = pa.map((a, i) => mapEdge(a, pa[(i + 1) % pa.length]));
  const emapB = B.outline.map((a, i) => mapEdge(sn.poly[i], sn.poly[(i + 1) % sn.poly.length]));
  log.push(`Joined outline: ${n} vertices; old edges of the first roof map to ${emapA.map((m, i) => `${i}->${m ? m.i : "gone"}`).join(", ")}.`);
  setLwPoints(doc, A.rec, ring.map((p) => { const s = frame.toSite(p); return { x: s.x, y: s.y }; }), { closed: true });
  // 3. height labels
  const labelsA = A.heights.slice(), byNew = new Map(), spare = [];
  for (const h of labelsA) {
    const m = Number.isFinite(h.edge) ? emapA[h.edge] : null;
    if (m && !byNew.has(m.i)) byNew.set(m.i, h.rec); else spare.push(h.rec);
  }
  const tmpl = labelsA[0]?.rec || B.heights[0]?.rec;
  let created = 0;
  for (let i = 0; i < n; i++) {
    let rec = byNew.get(i);
    if (!rec) {
      rec = spare.shift();
      if (!rec) { rec = doc.addEntity(cloneTagsForCopy(tmpl)); created++; pvSet(doc, rec, "PvRoofID", A.id); }
    }
    const [p, q] = newEdges[i];
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, z = zAt(plane, mid.x, mid.y);
    const s = frame.toSite(mid);
    doc.set(rec, 10, s.x); doc.set(rec, 20, s.y); doc.set(rec, 30, z);
    doc.set(rec, 1, fmtH(z));
    pvSet(doc, rec, "EdgeIndex", i); pvSet(doc, rec, "Height", z);
  }
  const leftoverA = spare;
  log.push(`Height labels: one per edge (${n}), ${created} copied, ${leftoverA.length} of the first roof's no longer needed.`);
  // 4. slope arrow
  for (const s of A.slope) {
    for (const f of ["FirstSideIndex", "SecondSideIndex"]) {
      const old = pvNum(doc, s.rec, f);
      const m = Number.isFinite(old) ? emapA[old] : null;
      if (m) pvSet(doc, s.rec, f, m.i);
      else {
        const sides = slopeSidesFor(ring, plane);
        pvSet(doc, s.rec, f, f === "FirstSideIndex" ? sides[0] : sides[1]);
        log.push(`Slope arrow: side ${old} no longer exists; chose edge ${f === "FirstSideIndex" ? sides[0] : sides[1]} along the contour instead.`);
      }
    }
  }
  // 5. offsets (both roofs' offsets survive where their edge does)
  const removeLater = [];
  const doOffsets = (R, emap, poly) => {
    for (const o of R.offsets) {
      const m = Number.isFinite(o.edge) ? emap[o.edge] : null;
      if (!m) { removeLater.push(o.rec); log.push(`Offset on edge ${o.edge} of ${R === A ? "the first" : "the second"} roof ran along the joint and is removed.`); continue; }
      const [p, q] = newEdges[m.i];
      const ov = collinearOverlap(p, q, poly[o.edge], poly[(o.edge + 1) % poly.length]);
      const P = (t) => ({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) });
      const a = P(ov.t0), b = P(ov.t1);
      const strip = offsetStrip(ring, m.i, o.dist ?? 0);
      // the strip along the stretch of the old edge still on the outline, at the same depth
      const nx = strip[3].x - strip[0].x, ny = strip[3].y - strip[0].y;
      const pts4 = [a, b, { x: b.x + nx, y: b.y + ny }, { x: a.x + nx, y: a.y + ny }];
      const pv4 = polyVertices(doc, o.rec);
      if (pv4.verts.length === 4) pv4.verts.forEach((v, i) => { const s = frame.toSite(pts4[i]); setVertexLocation(doc, v.rec, { x: s.x, y: s.y, z: v.z }); });
      pvSet(doc, o.rec, "EdgeIndex", m.i);
      if (R === B) pvSet(doc, o.rec, "PvRoofID", A.id);
      const oldLen = Math.hypot(poly[(o.edge + 1) % poly.length].x - poly[o.edge].x, poly[(o.edge + 1) % poly.length].y - poly[o.edge].y);
      if (ov.len < oldLen - 1e-4) log.push(`Offset on edge ${o.edge} of ${R === A ? "the first" : "the second"} roof trimmed to the ${ov.len.toFixed(2)} m still on the outline (edge ${m.i}).`);
    }
  };
  doOffsets(A, emapA, pa); doOffsets(B, emapB, sn.poly);
  // 6. mesh
  const oldMesh = A.meshes.map((h) => doc.byHandle(h)).filter(Boolean);
  const baseZ = (() => {
    const zs = [];
    for (const m of oldMesh) for (const v of polyVertices(doc, m).verts) if (Number.isFinite(v.z)) zs.push(v.z);
    return zs.length ? Math.min(...zs) : 0;
  })();
  const g = roofMeshGeometry(ring, plane, baseZ);
  const layerAttrs = oldMesh[0] ? { layer: doc.get(oldMesh[0], 8) || L.model, color: doc.get(oldMesh[0], 62) } : { layer: L.model };
  const mesh = doc.addEntity(E.polyface(g.verts.map((p) => ({ ...frame.toSite(p), z: p.z })), g.faces, { layer: layerAttrs.layer, color: layerAttrs.color }));
  if (oldMesh[0]) for (const x of doc.xdata(oldMesh[0])) doc.xset(mesh, x.app, x.tags);
  else { pvSet(doc, mesh, "PvRoofID", A.id); }
  const grpA = A.group ? doc.group(A.group.name) : null;
  if (grpA) {
    const keep = grpA.members.filter((h) => !A.meshes.includes(h));
    doc.setGroupMembers(grpA.rec, [...keep, DxfDoc.handleOf(mesh)]);
  }
  for (const m of oldMesh) doc.remove(m);
  log.push(`New roof mesh ${DxfDoc.handleOf(mesh)} (${g.faces.length} faces, triangle edges hidden) replaces ${oldMesh.length} old mesh${oldMesh.length === 1 ? "" : "es"} in the group.`);
  // 7. remove B: group first, then everything that names it, except modules
  if (B.group) doc.removeGroup(B.group.name);
  const skipped = [];
  const gone = doc.entities().filter((r) => r !== B.rec && doc.get(r, 8) !== L.modules && refersTo(doc, r, B.id) && !removeLater.includes(r) && !(B.offsets.some((o) => o.rec === r) && pv(doc, r, "PvRoofID") === A.id));
  for (const r of [...gone, ...removeLater, ...leftoverA, B.rec]) {
    try { doc.remove(r); } catch (e) { skipped.push(`${r.t[0][1]} ${DxfDoc.handleOf(r)}: ${e.message.replace(/^dxfDoc: /, "")}`); }
  }
  log.push(`Removed the second roof's group and ${gone.length + removeLater.length + leftoverA.length + 1 - skipped.length} of its entities${skipped.length ? `; ${skipped.length} left in place because something still uses them` : ""}.`);
  // 8. modules
  const genA = A.generationId || pv(doc, A.rec, "CurrentGenerationId");
  let retag = 0;
  for (const m of model.modules) {
    if (m.areaId !== B.id) continue;
    pvSet(doc, m.rec, "PvAreaID", A.id);
    if (genA) pvSet(doc, m.rec, "GenerationId", genA);
    retag++;
  }
  log.push(`${retag} module${retag === 1 ? "" : "s"} re-tagged to the first roof's area and current generation.`);
  const integrity = checkIntegrity(doc);
  return { ok: true, log, skipped, integrity, ring, plane };
}
