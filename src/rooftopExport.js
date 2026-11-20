/* The rooftop design written into a DXF: the imported PVcase drawing (a working copy of it, never
 * the file itself) or, with no import, the empty AutoCAD 2018 template.
 *
 * Everything this tool draws goes on its own layers under a prefix (default "PVH - "); PVcase and
 * architect layers are touched only by an operation the user asked for (flush, merge), and those
 * happen on the document before it gets here. Re-exporting clears this tool's own layers first,
 * skipping (and reporting) anything something else still points at. A roof drawn here rather
 * than imported is written as a PVcase roof, so it can go into PVcase.
 *
 * Planar things on a sloping roof (a string polyline, a filled module) are LWPOLYLINEs in the
 * roof plane's OCS, so they stay editable and hatchable; a path over several planes or levels is a
 * 3D POLYLINE. Labels read upright in the view the user works in. The integrity check runs on the
 * result before it is offered for download. No React.
 */
import { parseDxfDoc, DxfDoc, E, ocsAxes, wcsToOcs } from "./dxfDoc.js";
import { DXF_TEMPLATE_2018 } from "./dxfTemplate.js";
import { checkIntegrity } from "./dxfIntegrity.js";
import { diffDocs } from "./dxfDoc.js";
import { planeNormal } from "./roofModel.js";
import { writeRoof, roofGuidFor, removePvcaseRoof } from "./pvcaseRoof.js";
import { ribbon, inverterGeometry } from "./rooftopRoutes.js";
import { drape } from "./roofModel.js";
import { uprightAngle } from "./rooftopStrings.js";
import { bomHeadline } from "./rooftopBom.js";
import { asciify } from "./bom.js";

export const APP = "PVHUB";
export const layersFor = (P) => ({
  modules: `${P}Modules`, strings: (inv) => `${P}Strings ${inv}`, labels: `${P}String Labels`, dc: (inv) => `${P}DC Cable ${inv}`,
  dcTray: `${P}DC Tray`, dcCl: `${P}DC Tray Centreline`, acTray: `${P}AC Tray`, acCl: `${P}AC Tray Centreline`, ac: `${P}AC Cable`,
  inv: `${P}INV`, clr: `${P}INV Clearance`, rooms: `${P}Rooms`, parapets: `${P}Parapets (assumed)`, walk: `${P}Walkway`,
  db: `${P}DB`, bom: `${P}BOM`, title: `${P}Title`, zones: `${P}Zones`,
});

const tagX = (doc, rec, kv) => doc.xset(rec, APP, Object.entries(kv).map(([k, v]) => [1000, `${k}=${v}`]));
export function readTag(doc, rec) {
  const t = doc.xget(rec, APP);
  if (!t) return {};
  const o = {};
  for (const [, v] of t) { const i = v.indexOf("="); if (i > 0) o[v.slice(0, i)] = v.slice(i + 1); }
  return o;
}

/* A planar polygon or polyline on a plane, as LWPOLYLINE tags in that plane's OCS. */
function onPlane(pts3, normal, opts) {
  const o = ocsAxes(normal);
  const q = pts3.map((p) => wcsToOcs(o, p));
  const el = q.reduce((s, p) => s + p.z, 0) / q.length;
  return E.lwpolyline(q.map((p) => ({ x: p.x, y: p.y })), { ...opts, elevation: el, extrusion: normal });
}

export function exportRooftop({ design, work, bom, sourceText = null, prefix = "PVH - ", viewDeg = 0, title = "Rooftop PV layout", rand = Math.random }) {
  const doc = parseDxfDoc(sourceText || DXF_TEMPLATE_2018);
  const before = sourceText ? parseDxfDoc(sourceText) : null;
  const frame = work.frame;
  const S = (p) => ({ ...frame.toSite(p), z: p.z ?? 0 });
  const LY = layersFor(prefix);
  const notes = [], skipped = [];
  // 0. clear our own layers from any earlier export
  let cleared = 0;
  for (const r of doc.entities()) {
    const l = doc.get(r, 8) || "";
    if (!l.startsWith(prefix)) continue;
    try { doc.remove(r); cleared++; } catch (e) { skipped.push(`${r.t[0][1]} ${DxfDoc.handleOf(r)} on ${l}: ${e.message.replace(/^dxfDoc: /, "")}`); }
  }
  if (cleared) notes.push(`${cleared} entities from an earlier export on ${prefix}* layers replaced.`);
  const colours = { [LY.modules]: 5, [LY.labels]: 7, [LY.dcTray]: 30, [LY.dcCl]: 30, [LY.acTray]: 1, [LY.acCl]: 1, [LY.ac]: 1, [LY.inv]: 4, [LY.clr]: 8, [LY.rooms]: 8, [LY.parapets]: 8, [LY.walk]: 9, [LY.db]: 4, [LY.bom]: 7, [LY.title]: 7, [LY.zones]: 6 };
  for (const [l, c] of Object.entries(colours)) doc.ensureLayer(l, { color: c });
  doc.ensureAppId(APP);
  const invLabel = (id) => design.inverters.find((i) => i.id === id)?.label || id;
  const invColour = [3, 5, 2, 6, 4, 1, 30, 140];
  (design.inverters || []).forEach((inv, k) => { doc.ensureLayer(LY.strings(inv.label || inv.id), { color: invColour[k % invColour.length] }); doc.ensureLayer(LY.dc(inv.label || inv.id), { color: invColour[k % invColour.length] }); });
  const roofById = new Map((design.roofs || []).map((r) => [r.id, r]));
  // 1. roofs drawn here, as PVcase roofs
  for (const r of design.roofs || []) {
    if (r.pvcase) continue;
    const id = roofGuidFor(`pvhub-roof:${r.id}`);
    const had = removePvcaseRoof(doc, id);
    writeRoof(doc, frame, { id, outline: r.outline, plane: r.plane, offsets: r.offsets || [] }, { rand });
    notes.push(`${r.label || r.id} written as a PVcase roof (outline, edge heights, slope, mesh, group)${had.removed ? ", replacing the copy an earlier export wrote" : ""}.`);
    skipped.push(...had.skipped);
  }
  // 2. modules from a fill
  let filled = 0;
  for (const m of design.modules || []) {
    if (m.source !== "fill") continue;
    const roof = roofById.get(m.roofId);
    const rec = doc.addEntity(onPlane(m.corners.map(S), planeNormal(roof.plane), { closed: true, layer: LY.modules }));
    tagX(doc, rec, { module: m.id, roof: m.roofId });
    filled++;
  }
  // 3. strings, labels and DC cables
  const modById = new Map((design.modules || []).map((m) => [m.id, m]));
  for (const c of work.cables) {
    const s = work.strings.find((x) => x.id === c.string);
    const lbl = invLabel(c.inverter);
    const ms = c.order.map((id) => modById.get(id));
    const roof = roofById.get(ms[0].roofId);
    const pts = ms.map((m) => S(m.centre));
    const pl = doc.addEntity(onPlane(pts, planeNormal(roof.plane), { closed: false, layer: LY.strings(lbl) }));
    tagX(doc, pl, { string: s.label, inverter: lbl, mppt: s.mppt, modules: ms.length });
    const a = ms[0].centre, b = ms[ms.length - 1].centre;
    const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    const cx = ms.reduce((t, m) => t + m.centre.x, 0) / ms.length, cy = ms.reduce((t, m) => t + m.centre.y, 0) / ms.length;
    const z = (work.surface.heightAt(cx, cy)?.z ?? 0) + 0.06;
    const tx = doc.addEntity(E.text(S({ x: cx, y: cy, z }), 0.3, s.label, { layer: LY.labels, rotation: uprightAngle(ang, viewDeg), align: { h: 1, v: 2 } }));
    tagX(doc, tx, { string: s.label });
    for (const [pole, path, col] of [["+", c.plus, 1], ["-", c.minus, 7]]) {
      const rec = doc.addEntity(E.polyline3d(path.map(S), { layer: LY.dc(lbl), color: col }));
      tagX(doc, rec, { string: s.label, pole, inverter: lbl, length: path.length ? c.lengths[pole === "+" ? "plus" : "minus"].toFixed(3) : "0" });
    }
  }
  // 4. trays
  for (const t of design.trays || []) {
    const t3 = work.trays3d.find((x) => x.id === t.id)?.points || [];
    const out = drape(ribbon(t.line, t.width), work.surface, { closed: true, lift: (t.lift ?? 0) + (t.tier ? 0.25 * t.tier : 0) }).points;
    const isAc = t.kind === "AC";
    const o = doc.addEntity(E.polyline3d(out.map(S), { closed: true, layer: isAc ? LY.acTray : LY.dcTray }));
    const cl = doc.addEntity(E.polyline3d(t3.map(S), { layer: isAc ? LY.acCl : LY.dcCl }));
    for (const r of [o, cl]) tagX(doc, r, { tray: t.label || t.id, inverter: t.inverter ? invLabel(t.inverter) : "", kind: t.kind, width: t.width });
  }
  // 5. AC cables
  for (const a of work.ac) {
    const r = doc.addEntity(E.polyline3d(a.points.map(S), { layer: LY.ac }));
    tagX(doc, r, { inverter: invLabel(a.inverter), db: a.db, length: a.length.toFixed(3), via: a.via });
  }
  // 6. inverters, clearances, boards, rooms
  for (const inv of design.inverters || []) {
    const room = (design.rooms || []).find((r) => r.id === inv.roomId);
    const g = inverterGeometry(inv, design.spec, room);
    const box = doc.addEntity(E.lwpolyline(g.rect.map((p) => S(p)), { closed: true, layer: LY.inv, elevation: g.zBottom }));
    tagX(doc, box, { inverter: inv.label || inv.id, model: design.spec.model, connectorX: S(g.centre).x.toFixed(4), connectorY: S(g.centre).y.toFixed(4), connectorZ: g.zBottom.toFixed(4) });
    doc.addEntity(E.line(S({ ...g.rect[0], z: g.zBottom }), S({ ...g.rect[2], z: g.zBottom }), { layer: LY.inv }));
    const ang = (Math.atan2(g.right.y, g.right.x) * 180) / Math.PI;
    doc.addEntity(E.text(S({ ...g.centre, z: g.zBottom }), 0.12, asciify(`${inv.label || inv.id} ${design.spec.model || ""}`), { layer: LY.inv, rotation: uprightAngle(ang, viewDeg), align: { h: 1, v: 2 } }));
  }
  for (const env of work.envelopes) {
    doc.addEntity(E.lwpolyline(env.poly.map(S), { closed: true, layer: LY.clr }));
    const c = env.poly.reduce((s, p) => ({ x: s.x + p.x / 4, y: s.y + p.y / 4 }), { x: 0, y: 0 });
    const cl = design.spec.clearance;
    doc.addEntity(E.text(S({ ...c, z: 0 }), 0.1, asciify(`CLEARANCES (${design.spec.source || "datasheet"}): ${cl.between * 1000} BETWEEN, ${cl.ends * 1000} ENDS, ${cl.top * 1000} ABOVE, ${cl.bottom * 1000} BELOW, ${cl.front * 1000} IN FRONT`), { layer: LY.clr, align: { h: 1, v: 2 } }));
  }
  for (const d of design.dbs || []) {
    const r = 0.3;
    doc.addEntity(E.lwpolyline([{ x: d.at.x - r, y: d.at.y - 0.1 }, { x: d.at.x + r, y: d.at.y - 0.1 }, { x: d.at.x + r, y: d.at.y + 0.1 }, { x: d.at.x - r, y: d.at.y + 0.1 }].map(S), { closed: true, layer: LY.db, elevation: d.entryZ ?? 0.3 }));
    doc.addEntity(E.text(S({ x: d.at.x, y: d.at.y + 0.3, z: d.entryZ ?? 0.3 }), 0.15, asciify(d.label || d.id), { layer: LY.db, align: { h: 1, v: 2 } }));
  }
  for (const r of design.rooms || []) {
    doc.addEntity(E.lwpolyline(r.outline.map(S), { closed: true, layer: LY.rooms, elevation: r.floorZ ?? 0 }));
    for (const dr of r.doors || []) doc.addEntity(E.line(S({ ...dr.a, z: (r.floorZ ?? 0) + 2.1 }), S({ ...dr.b, z: (r.floorZ ?? 0) + 2.1 }), { layer: LY.rooms, color: 2 }));
    const c = r.outline.reduce((s, p) => ({ x: s.x + p.x / r.outline.length, y: s.y + p.y / r.outline.length }), { x: 0, y: 0 });
    const st = r.status === "surveyed" ? "" : " ASSUMED - CONFIRM";
    doc.addEntity(E.text(S({ ...c, z: r.floorZ ?? 0 }), 0.2, asciify(`${r.label || r.id}: FLOOR ${(r.floorZ ?? 0).toFixed(2)} m${st}`), { layer: LY.rooms, align: { h: 1, v: 2 } }));
  }
  // 7. parapets, walkways, zones
  for (const p of work.surface.parapets) {
    const top = p.poly.map((q) => ({ ...q, z: work.surface.heightAt(q.x, q.y)?.z ?? 0 }));
    if (top.length === 4) doc.addEntity(E.face3d(top.map(S), { layer: LY.parapets }));
    else doc.addEntity(E.polyline3d(top.map(S), { closed: true, layer: LY.parapets }));
    if (p.status !== "surveyed") {
      const c = p.poly.reduce((s, q) => ({ x: s.x + q.x / p.poly.length, y: s.y + q.y / p.poly.length }), { x: 0, y: 0 });
      doc.addEntity(E.text(S({ ...c, z: (work.surface.heightAt(c.x, c.y)?.z ?? 0) + 0.05 }), 0.25, `PARAPET ASSUMED ${(p.heightAboveRoof ?? 0.5).toFixed(1)} m - CONFIRM`, { layer: LY.parapets, align: { h: 1, v: 1 } }));
    }
  }
  for (const w of design.walkways || []) {
    const out = drape(ribbon(w.line, w.width), work.surface, { closed: true }).points;
    doc.addEntity(E.polyline3d(out.map(S), { closed: true, layer: LY.walk }));
  }
  for (const z of design.zones || []) doc.addEntity(E.lwpolyline(z.poly.map(S), { closed: true, layer: LY.zones }));
  // 8. BOM and title block: the same figures as the BOM file
  const xs = [], ys = [];
  for (const r of design.roofs || []) for (const p of r.outline) { xs.push(p.x); ys.push(p.y); }
  for (const r of design.rooms || []) for (const p of r.outline) { xs.push(p.x); ys.push(p.y); }
  const X = (xs.length ? Math.max(...xs) : 0) + 5, Y = ys.length ? Math.max(...ys) : 0;
  const lines = [bomHeadline(bom), ...bom.lines.map((l) => `${l.item}: ${l.qty} ${l.unit}`)];
  lines.forEach((t, i) => doc.addEntity(E.text(S({ x: X, y: Y - i * 0.6, z: 0 }), 0.35, asciify(t), { layer: LY.bom })));
  const tl = [title, `Coordinates: ${frame.origin.E || frame.origin.N ? `drawing units as imported (local origin ${frame.origin.E}, ${frame.origin.N} added back)` : "local metres"}`,
    `Assumptions flagged: ${work.findings.filter((f) => f.severity === "assumption").length}. Checks failing: ${work.findings.filter((f) => f.severity === "error").length}.`, bomHeadline(bom)];
  tl.forEach((t, i) => doc.addEntity(E.text(S({ x: X, y: Y - (lines.length + 2 + i) * 0.6, z: 0 }), 0.35, asciify(t), { layer: LY.title })));
  const integrity = checkIntegrity(doc);
  return { doc, text: doc.toAscii(), integrity, diff: before ? diffDocs(before, doc) : null, notes, skipped, counts: { filled, strings: work.cables.length } };
}
