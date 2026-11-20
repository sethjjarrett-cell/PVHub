/* =====================================================================
   ROOFTOP CAD

   A multi-roof, PVcase-aware design workspace: bring in a PVcase
   RoofMount DXF (or draw the roofs), check heights and slopes, make
   modules flush, merge coplanar roofs, fill, place inverters, rooms,
   trays and walkways, string, route every DC and AC cable along its real
   path, and take away a BOM, a schedule and a DXF that opens cleanly in
   AutoCAD and goes back into PVcase.

   This file is the interface only. Everything it shows is worked out by
   the pure modules (rooftopDesign, rooftopRoutes, rooftopStrings,
   pvcaseRoof, roofModel, rooftopBom, rooftopExport, rooftopAudit) and
   re-derived on every change: a cable is never edited, only re-derived.
   ===================================================================== */
import React, { useMemo, useRef, useState, useEffect, Suspense, lazy } from "react";
import { C, Num, Sel, Section, Page, Rows, useNarrow } from "./ui.jsx";
import { parseDxfDoc, DxfDoc, lwPoints } from "./dxfDoc.js";
import { checkIntegrity, integritySummary } from "./dxfIntegrity.js";
import { diffDocs } from "./dxfDoc.js";
import { makeFrame, chooseOrigin, planeAngles, planeFrom, fitRoofPlane, section as sectionAlong, doorHeadZ } from "./roofModel.js";
import { zAt, pointInPolygon, signedArea } from "./roofGeom.js";
import { readPvcase, flushCheck, flushFix, mergeRoofs, L as PVL } from "./pvcaseRoof.js";
import { fillRoof, ZONE_KINDS } from "./rooftopFill.js";
import { INVERTER_PRESETS, TRAY_RULES, ribbon, inverterGeometry } from "./rooftopRoutes.js";
import { workDesign } from "./rooftopDesign.js";
import { rooftopBom, rooftopBomCsv, scheduleCsv, scheduleRows, SCHEDULE_HEAD, bomHeadline } from "./rooftopBom.js";
import { exportRooftop } from "./rooftopExport.js";
import { auditRooftop } from "./rooftopAudit.js";
import { demoDesign } from "./rooftopDemo.js";

const Rooftop3D = lazy(() => import("./Rooftop3D.jsx"));

export const ROOFTOP_DEFAULT = {
  frame: { origin: { E: 0, N: 0 }, rotDeg: 0 }, viewDeg: 0,
  roofs: [], parapets: [], zones: [], rooms: [], levels: [], modules: [],
  module: { model: "", pmax: null, voc: null, vmp: null, isc: null, imp: null, bVoc: null, bVmp: null, gPmax: null, aIsc: null, length: 2.278, width: 1.134, source: "not entered" },
  temps: { lo: null, hi: null, source: "" },
  specKey: "SG150CX", spec: INVERTER_PRESETS.SG150CX,
  inverters: [], dbs: [], trays: [], walkways: [],
  stringing: { N: 18, mode: "zigzag" },
  ac: { material: "Al", area: 185, tempC: 70, cosPhi: 1, voltage: 400, maxPct: 3, peMaterial: "Cu" },
  dcArea: 6, sparesPct: 5, prefix: "PVH - ",
  source: null, steps: [],
  layers: { roofs: true, zones: true, modules: true, strings: true, cables: true, trays: true, rooms: true, inverters: true, labels: true },
};

const TOOLS = [
  ["select", "Select", "Click to select, drag a grip to edit. Delete removes a drawn item."],
  ["inspect", "Height", "Click any point for the roof height, the face it is on, and its pitch."],
  ["measure", "Measure", "Two clicks: plan and 3D distance."],
  ["section", "Section", "Two clicks: the elevation of roof, modules, trays and parapets along the line."],
  ["roof", "Roof", "Click the corners; click the first again (or press Enter) to close."],
  ["zone", "Zone", "Allowed area, restriction, flashing or plant: click the corners, close on the first."],
  ["parapet", "Parapet", "Click along its centreline; Enter to finish."],
  ["room", "Room", "Inverter or DB room: click the corners, close on the first."],
  ["door", "Door", "Two clicks on a room wall: the door opening."],
  ["tray", "Tray", "Click along the centreline for the chosen inverter; Enter to finish."],
  ["walkway", "Walkway", "Click along its centreline; Enter to finish."],
  ["inverter", "Inverter", "Click on a room wall: the unit goes on it, facing into the room."],
  ["db", "Board", "Click where the tie-in board is."],
];
const CLOSED = new Set(["roof", "zone", "room"]);
const OPEN = new Set(["parapet", "tray", "walkway"]);
const INV_COLOURS = ["#3fb457", "#3d95ea", "#e0a63a", "#c56bd6", "#4fc3c9", "#d4564f", "#a3b84a", "#e87aa0"];
const uid = (p) => `${p}${Math.random().toString(36).slice(2, 7)}`;
const mm = (m) => `${Math.round(m * 1000)} mm`;
const f2 = (v, d = 2) => (v == null || !Number.isFinite(v) ? "—" : Number(v).toFixed(d));

/* The design the pure modules see: the stored state less what is only for the interface. */
const designOf = (st) => ({ ...st, spec: st.spec, modules: st.modules });

function download(name, text, type = "text/plain") {
  const blob = text instanceof Uint8Array ? new Blob([text], { type }) : new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------------------------------------------------------------
   The canvas
   --------------------------------------------------------------- */

function useView(st) {
  const [view, setView] = useState({ cx: 20, cy: 6, s: 14 });
  const fitted = useRef(false);
  const fit = (W, H) => {
    const pts = [...st.roofs.flatMap((r) => r.outline), ...st.rooms.flatMap((r) => r.outline)];
    if (!pts.length) { setView({ cx: 10, cy: 10, s: 20 }); return; }
    const t = (st.viewDeg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    const rx = pts.map((p) => p.x * c - p.y * s), ry = pts.map((p) => p.x * s + p.y * c);
    const w = Math.max(...rx) - Math.min(...rx) || 10, h = Math.max(...ry) - Math.min(...ry) || 10;
    const sc = Math.min(W / (w * 1.15), H / (h * 1.15));
    const mx = (Math.max(...rx) + Math.min(...rx)) / 2, my = (Math.max(...ry) + Math.min(...ry)) / 2;
    setView({ cx: mx * c + my * s, cy: -mx * s + my * c, s: sc });
  };
  return { view, setView, fit, fitted };
}

function CadCanvas({ st, work, tool, draft, setDraft, sel, setSel, onFinish, onGrip, onPoint, hover, setHover, ortho, snapOn, height, highlight, viewApi, invForTray }) {
  const ref = useRef(null);
  const [size, setSize] = useState({ W: 800, H: height });
  const { view, setView, fit, fitted } = viewApi;
  const ptrs = useRef(new Map());
  const pinch = useRef(null);
  const drag = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = () => setSize({ W: el.clientWidth || 800, H: height });
    on();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(on) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [height]);
  useEffect(() => { if (!fitted.current && (st.roofs.length || st.rooms.length) && size.W > 100) { fit(size.W, size.H); fitted.current = true; } }, [st.roofs.length, st.rooms.length, size.W]);
  const t = (st.viewDeg * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
  const toS = (p) => {
    const dx = p.x - view.cx, dy = p.y - view.cy;
    const rx = dx * cs - dy * sn, ry = dx * sn + dy * cs;
    return { x: size.W / 2 + rx * view.s, y: size.H / 2 - ry * view.s };
  };
  const toW = (sx, sy) => {
    const rx = (sx - size.W / 2) / view.s, ry = -(sy - size.H / 2) / view.s;
    return { x: view.cx + rx * cs + ry * sn, y: view.cy - rx * sn + ry * cs };
  };
  const frame = makeFrame(st.frame);
  // snap candidates
  const snapPts = useMemo(() => {
    const out = [];
    const poly = (ps, closed) => { ps.forEach((p) => out.push({ ...p, k: "end" })); for (let i = 0; i + (closed ? 0 : 1) < ps.length; i++) { const a = ps[i], b = ps[(i + 1) % ps.length]; out.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, k: "mid" }); } };
    for (const r of st.roofs) poly(r.outline, true);
    for (const r of st.rooms) poly(r.outline, true);
    for (const z of st.zones) poly(z.poly, true);
    for (const t2 of st.trays) poly(t2.line, false);
    for (const w of st.walkways) poly(w.line, false);
    for (const p of st.parapets) poly(p.line, false);
    return out;
  }, [st.roofs, st.rooms, st.zones, st.trays, st.walkways, st.parapets]);
  const snap = (w, last) => {
    let p = { ...w, k: null };
    if (snapOn) {
      const tol = 10 / view.s;
      let best = null;
      for (const q of snapPts) { const d = Math.hypot(q.x - w.x, q.y - w.y); if (d < tol && (!best || d < best.d)) best = { d, q }; }
      if (best) p = { x: best.q.x, y: best.q.y, k: best.q.k };
    }
    if (ortho && last && !p.k) {
      const a = frame.toUV(last), b = frame.toUV(p);
      const q = Math.abs(b.u - a.u) > Math.abs(b.v - a.v) ? { u: b.u, v: a.v } : { u: a.u, v: b.v };
      p = { ...frame.fromUV(q), k: "ortho" };
    }
    if (!p.k && snapOn) p = { x: Math.round(p.x * 20) / 20, y: Math.round(p.y * 20) / 20, k: "grid" };
    return p;
  };
  const local = (ev) => { const r = ref.current.getBoundingClientRect(); return { sx: ev.clientX - r.left, sy: ev.clientY - r.top }; };
  const down = (ev) => {
    try { ref.current.setPointerCapture?.(ev.pointerId); } catch { /* a synthetic or already-ended pointer */ }
    const { sx, sy } = local(ev);
    ptrs.current.set(ev.pointerId, { sx, sy });
    if (ptrs.current.size === 2) {
      const [a, b] = [...ptrs.current.values()];
      pinch.current = { d: Math.hypot(a.sx - b.sx, a.sy - b.sy), s: view.s, mid: toW((a.sx + b.sx) / 2, (a.sy + b.sy) / 2) };
      drag.current = null;
      return;
    }
    const target = ev.target?.dataset?.grip;
    if (target && tool === "select") { drag.current = { grip: JSON.parse(target), moved: false }; return; }
    drag.current = { pan: { sx, sy, cx: view.cx, cy: view.cy }, moved: false, start: { sx, sy } };
  };
  const move = (ev) => {
    const { sx, sy } = local(ev);
    if (ptrs.current.has(ev.pointerId)) ptrs.current.set(ev.pointerId, { sx, sy });
    if (ptrs.current.size === 2 && pinch.current) {
      const [a, b] = [...ptrs.current.values()];
      const d = Math.hypot(a.sx - b.sx, a.sy - b.sy);
      // read the gesture now: the state update runs later, after the fingers may have lifted
      const s = Math.max(0.5, Math.min(400, pinch.current.s * (d / Math.max(1, pinch.current.d))));
      const { x: cx, y: cy } = pinch.current.mid;
      setView((v) => ({ ...v, s, cx, cy }));
      return;
    }
    const w = toW(sx, sy);
    const last = draft.length ? draft[draft.length - 1] : null;
    setHover(snap(w, last));
    const D = drag.current;
    if (!D) return;
    if (D.grip) { D.moved = true; onGrip(D.grip, snap(w, null)); return; }
    if (D.pan && (Math.abs(sx - D.start.sx) > 4 || Math.abs(sy - D.start.sy) > 4 || D.moved)) {
      D.moved = true;
      const w0 = { x: (D.pan.sx - size.W / 2) / view.s, y: -(D.pan.sy - size.H / 2) / view.s };
      const w1 = { x: (sx - size.W / 2) / view.s, y: -(sy - size.H / 2) / view.s };
      const dx = w1.x - w0.x, dy = w1.y - w0.y;
      setView((v) => ({ ...v, cx: D.pan.cx - (dx * cs + dy * sn), cy: D.pan.cy - (-dx * sn + dy * cs) }));
    }
  };
  const up = (ev) => {
    const wasPinch = ptrs.current.size >= 2;
    ptrs.current.delete(ev.pointerId);
    if (ptrs.current.size < 2) pinch.current = null;
    const D = drag.current; drag.current = null;
    if (wasPinch || !D) return;
    if (D.grip || D.moved) return;
    // a click (a tap's few pixels of wobble included)
    const { sx, sy } = local(ev);
    const w = toW(sx, sy);
    const last = draft.length ? draft[draft.length - 1] : null;
    const p = snap(w, last);
    if (tool === "select") { setSel(pickAt(w)); return; }
    onPoint(p, { first: draft[0], toS });
  };
  const wheel = (ev) => {
    ev.preventDefault();
    const { sx, sy } = local(ev);
    const w = toW(sx, sy);
    const k = Math.exp(-ev.deltaY * 0.0015);
    setView((v) => {
      const s = Math.max(0.5, Math.min(400, v.s * k));
      // keep the point under the cursor where it is
      const rx = (sx - size.W / 2) / s, ry = -(sy - size.H / 2) / s;
      return { s, cx: w.x - (rx * cs + ry * sn), cy: w.y - (-rx * sn + ry * cs) };
    });
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  const pickAt = (w) => {
    const tol = 8 / view.s;
    for (const inv of st.inverters) { const g = inverterGeometry(inv, st.spec, st.rooms.find((r) => r.id === inv.roomId)); if (pointInPolygon(w, g.rect)) return { kind: "inverter", id: inv.id }; }
    for (const d of st.dbs) if (Math.hypot(d.at.x - w.x, d.at.y - w.y) < Math.max(0.4, tol)) return { kind: "db", id: d.id };
    const nearLine = (line) => line.some((p, i) => i && distSeg(w, line[i - 1], p) < Math.max(tol, 0.15));
    for (const t2 of st.trays) if (nearLine(t2.line)) return { kind: "tray", id: t2.id };
    for (const x of st.walkways) if (nearLine(x.line)) return { kind: "walkway", id: x.id };
    for (const x of st.parapets) if (nearLine(x.line)) return { kind: "parapet", id: x.id };
    for (const r of st.rooms) if (pointInPolygon(w, r.outline)) return { kind: "room", id: r.id };
    for (const z of st.zones) if (pointInPolygon(w, z.poly)) return { kind: "zone", id: z.id };
    for (const m of st.modules) if (pointInPolygon(w, m.corners)) {
      const s = work.strings.find((x) => x.cols.flat().some((q) => q.id === m.id));
      if (s) return { kind: "string", id: s.id, module: m.id };
      return { kind: "module", id: m.id };
    }
    let best = null;
    for (const r of st.roofs) if (pointInPolygon(w, r.outline) && r.plane) { const z = zAt(r.plane, w.x, w.y); if (!best || z > best.z) best = { z, id: r.id }; }
    return best ? { kind: "roof", id: best.id } : null;
  };
  const path = (pts, close) => pts.map((p, i) => { const q = toS(p); return `${i ? "L" : "M"}${q.x.toFixed(1)},${q.y.toFixed(1)}`; }).join("") + (close ? "Z" : "");
  const strungBy = new Map();
  for (const s of work.strings) for (const m of s.cols.flat()) strungBy.set(m.id, s.inverter);
  const invCol = (id) => INV_COLOURS[Math.max(0, st.inverters.findIndex((i) => i.id === id)) % INV_COLOURS.length];
  const zs = st.roofs.filter((r) => r.plane).flatMap((r) => r.outline.map((p) => zAt(r.plane, p.x, p.y)));
  const zMin = zs.length ? Math.min(...zs) : 0, zMax = zs.length ? Math.max(...zs) : 1;
  const roofFill = (r) => {
    if (!r.plane) return "#2a2f37";
    const c = r.outline.reduce((s, p) => ({ x: s.x + p.x / r.outline.length, y: s.y + p.y / r.outline.length }), { x: 0, y: 0 });
    const f = zMax - zMin > 1e-6 ? (zAt(r.plane, c.x, c.y) - zMin) / (zMax - zMin) : 0.5;
    const l = Math.round(26 + 22 * f);
    return `hsl(215 12% ${l}%)`;
  };
  const isSel = (kind, id) => sel && sel.kind === kind && sel.id === id;
  const grips = [];
  const gripsFor = (kind, id, pts) => pts.forEach((p, i) => grips.push({ kind, id, i, p }));
  if (sel && tool === "select") {
    if (sel.kind === "roof") { const r = st.roofs.find((x) => x.id === sel.id); if (r && !r.pvcase) gripsFor("roof", r.id, r.outline); }
    if (sel.kind === "zone") { const z = st.zones.find((x) => x.id === sel.id); if (z) gripsFor("zone", z.id, z.poly); }
    if (sel.kind === "room") { const z = st.rooms.find((x) => x.id === sel.id); if (z) gripsFor("room", z.id, z.outline); }
    if (sel.kind === "tray") { const z = st.trays.find((x) => x.id === sel.id); if (z) gripsFor("tray", z.id, z.line); }
    if (sel.kind === "walkway") { const z = st.walkways.find((x) => x.id === sel.id); if (z) gripsFor("walkway", z.id, z.line); }
    if (sel.kind === "parapet") { const z = st.parapets.find((x) => x.id === sel.id); if (z) gripsFor("parapet", z.id, z.line); }
    if (sel.kind === "inverter") { const z = st.inverters.find((x) => x.id === sel.id); if (z) grips.push({ kind: "inverter", id: z.id, i: 0, p: z.at }); }
    if (sel.kind === "db") { const z = st.dbs.find((x) => x.id === sel.id); if (z) grips.push({ kind: "db", id: z.id, i: 0, p: z.at }); }
  }
  const north = (() => { const a = toS({ x: view.cx, y: view.cy }), b = toS({ x: view.cx, y: view.cy + 1 }); return Math.atan2(b.x - a.x, a.y - b.y) * 180 / Math.PI; })();
  const Lyr = st.layers;
  const hl = highlight ? toS(highlight) : null;
  return (
    <svg ref={ref} width="100%" height={size.H} viewBox={`0 0 ${size.W} ${size.H}`} style={{ display: "block", background: C.paper, borderRadius: 6, touchAction: "none", cursor: tool === "select" ? "default" : "crosshair", userSelect: "none" }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onDoubleClick={() => onFinish()} role="img" aria-label="Rooftop plan">
      {Lyr.roofs && st.roofs.map((r) => (
        <path key={r.id} d={path(r.outline, true)} fill={roofFill(r)} stroke={isSel("roof", r.id) ? C.accent : r.pvcase ? "#7fa7d8" : "#9aa3ad"} strokeWidth={isSel("roof", r.id) ? 2 : 1} />
      ))}
      {Lyr.zones && st.zones.map((z) => (
        <path key={z.id} d={path(z.poly, true)} fill={z.kind === "allowed" ? "rgba(63,180,87,0.10)" : z.kind === "flashing" ? "rgba(224,166,58,0.18)" : "rgba(212,86,79,0.22)"}
          stroke={z.kind === "allowed" ? "#3fb457" : z.kind === "flashing" ? "#e0a63a" : "#d4564f"} strokeDasharray="4 3" strokeWidth={isSel("zone", z.id) ? 2 : 1} />
      ))}
      {Lyr.roofs && work.surface.parapets.map((p) => <path key={p.id} d={path(p.poly, true)} fill="#8b95a3" opacity={isSel("parapet", p.id) ? 1 : 0.7} />)}
      {Lyr.rooms && st.rooms.map((r) => (
        <g key={r.id}>
          <path d={path(r.outline, true)} fill="rgba(139,149,163,0.10)" stroke={isSel("room", r.id) ? C.accent : "#8b95a3"} strokeWidth={1.5} />
          {(r.doors || []).map((d, i) => <path key={i} d={path([d.a, d.b], false)} stroke="#e0a63a" strokeWidth={4} />)}
        </g>
      ))}
      {Lyr.modules && st.modules.map((m) => (
        <path key={m.id} d={path(m.corners, true)} fill={strungBy.has(m.id) ? invCol(strungBy.get(m.id)) : "#2f4f7a"} fillOpacity={strungBy.has(m.id) ? 0.55 : 0.8} stroke="#0d1117" strokeWidth={0.5} />
      ))}
      {Lyr.strings && work.cables.map((c) => {
        const ms = c.order.map((id) => st.modules.find((m) => m.id === id)).filter(Boolean);
        return <path key={c.string} d={path(ms.map((m) => m.centre), false)} fill="none" stroke={isSel("string", c.string) ? "#fff" : "#d8dade"} strokeWidth={isSel("string", c.string) ? 1.8 : 0.8} opacity={0.9} />;
      })}
      {Lyr.trays && st.trays.map((t2) => (
        <path key={t2.id} d={path(ribbon(t2.line, t2.width), true)} fill={t2.kind === "AC" ? "rgba(212,86,79,0.35)" : `${invCol(t2.inverter)}55`} stroke={isSel("tray", t2.id) ? "#fff" : t2.kind === "AC" ? "#d4564f" : invCol(t2.inverter)} strokeWidth={isSel("tray", t2.id) ? 2 : 1} />
      ))}
      {st.walkways.map((w) => <path key={w.id} d={path(ribbon(w.line, w.width), true)} fill="rgba(200,200,200,0.12)" stroke={isSel("walkway", w.id) ? "#fff" : "#9aa3ad"} strokeDasharray="2 2" />)}
      {Lyr.cables && work.cables.map((c) => (
        <g key={c.string} opacity={sel && sel.kind === "string" && sel.id !== c.string ? 0.15 : 0.9}>
          <path d={path(c.plus, false)} fill="none" stroke="#ff4d4d" strokeWidth={0.8} />
          <path d={path(c.minus, false)} fill="none" stroke="#e6e6e6" strokeWidth={0.6} strokeDasharray="3 2" />
        </g>
      ))}
      {Lyr.cables && work.ac.map((a) => <path key={a.inverter} d={path(a.points, false)} fill="none" stroke="#ff9f43" strokeWidth={1.4} />)}
      {Lyr.inverters && work.envelopes.map((e, i) => <path key={i} d={path(e.poly, true)} fill="none" stroke="#8b95a3" strokeDasharray="5 3" />)}
      {Lyr.inverters && st.inverters.map((inv) => {
        const g = inverterGeometry(inv, st.spec, st.rooms.find((r) => r.id === inv.roomId));
        const c = toS(g.centre);
        return (
          <g key={inv.id}>
            <path d={path(g.rect, true)} fill={invCol(inv.id)} stroke={isSel("inverter", inv.id) ? "#fff" : "#0d1117"} strokeWidth={isSel("inverter", inv.id) ? 2 : 1} />
            {Lyr.labels && <text x={c.x} y={c.y - 10} fill={C.text} fontSize={11} textAnchor="middle">{inv.label}</text>}
          </g>
        );
      })}
      {st.dbs.map((d) => { const q = toS(d.at); return <g key={d.id}><rect x={q.x - 6} y={q.y - 4} width={12} height={8} fill="#3d95ea" stroke={isSel("db", d.id) ? "#fff" : "none"} /><text x={q.x} y={q.y - 8} fill={C.text} fontSize={10} textAnchor="middle">{d.label}</text></g>; })}
      {Lyr.labels && Lyr.strings && view.s > 8 && work.cables.map((c) => {
        const ms = c.order.map((id) => st.modules.find((m) => m.id === id)).filter(Boolean);
        if (!ms.length) return null;
        const q = toS({ x: ms.reduce((s, m) => s + m.centre.x, 0) / ms.length, y: ms.reduce((s, m) => s + m.centre.y, 0) / ms.length });
        return <text key={c.string} x={q.x} y={q.y + 3} fill="#fff" fontSize={10} textAnchor="middle" style={{ paintOrder: "stroke", stroke: "#0d1117", strokeWidth: 3 }}>{c.string}</text>;
      })}
      {/* draft */}
      {draft.length > 0 && <path d={path(hover ? [...draft, hover] : draft, false)} fill="none" stroke={C.accent} strokeWidth={1.5} strokeDasharray="5 3" />}
      {draft.map((p, i) => { const q = toS(p); return <circle key={i} cx={q.x} cy={q.y} r={3} fill={C.accent} />; })}
      {grips.map((g) => { const q = toS(g.p); return <rect key={`${g.kind}${g.id}${g.i}`} data-grip={JSON.stringify({ kind: g.kind, id: g.id, i: g.i })} x={q.x - 5} y={q.y - 5} width={10} height={10} fill="#e8820c" stroke="#fff" style={{ cursor: "move" }} />; })}
      {hover && tool !== "select" && (() => { const q = toS(hover); return <g pointerEvents="none"><circle cx={q.x} cy={q.y} r={hover.k === "end" ? 6 : 4} fill="none" stroke={hover.k === "end" ? "#3fb457" : hover.k === "mid" ? "#3d95ea" : "#e8820c"} strokeWidth={1.5} />{hover.k && hover.k !== "grid" && <text x={q.x + 8} y={q.y - 8} fill={C.muted} fontSize={10}>{hover.k}</text>}</g>; })()}
      {hl && <circle cx={hl.x} cy={hl.y} r={14} fill="none" stroke="#ff4d4d" strokeWidth={2} />}
      {/* north arrow and scale */}
      <g transform={`translate(${size.W - 30},34) rotate(${north})`} pointerEvents="none">
        <path d="M0,-16 L6,6 L0,2 L-6,6 Z" fill={C.text} /><text y={-20} fill={C.text} fontSize={11} textAnchor="middle" transform={`rotate(${-north})`}>N</text>
      </g>
      {(() => { const m = [1, 2, 5, 10, 20, 50].find((x) => x * view.s > 70) || 50; return <g pointerEvents="none"><line x1={14} y1={size.H - 16} x2={14 + m * view.s} y2={size.H - 16} stroke={C.text} strokeWidth={2} /><text x={14} y={size.H - 22} fill={C.muted} fontSize={10}>{m} m</text></g>; })()}
    </svg>
  );
}

function distSeg(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  const t = L2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/* The section drawn as an elevation along its line. */
function SectionChart({ sec }) {
  if (!sec) return null;
  const W = 760, H = 180, pad = 30;
  const zs = [...sec.profile.map((p) => p.z), ...sec.hits.flatMap((h) => [h.z0, h.z1])].filter(Number.isFinite);
  const z0 = Math.min(...zs, 0), z1 = Math.max(...zs, 1);
  const X = (s) => pad + (s / Math.max(1e-6, sec.length)) * (W - 2 * pad), Y = (z) => H - pad - ((z - z0) / Math.max(1e-6, z1 - z0)) * (H - 2 * pad);
  return (
    <div style={{ overflowX: "auto", marginTop: 8 }}>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: W, background: C.paper, borderRadius: 6 }}>
        <path d={sec.profile.map((p, i) => `${i ? "L" : "M"}${X(p.s)},${Y(p.z)}`).join("")} fill="none" stroke="#9aa3ad" strokeWidth={2} />
        {sec.hits.map((h, i) => (
          <g key={i}>
            <line x1={X(h.s0)} y1={Y(h.z0)} x2={X(h.s1)} y2={Y(h.z1)} stroke={h.kind === "module" ? (Math.abs(h.gap ?? 0) > 0.005 ? "#ff4d4d" : "#3d95ea") : "#e8820c"} strokeWidth={3} />
            {h.kind === "module" && Math.abs(h.gap ?? 0) > 0.005 && <text x={X((h.s0 + h.s1) / 2)} y={Y(Math.max(h.z0, h.z1)) - 6} fill="#ff4d4d" fontSize={10} textAnchor="middle">{mm(h.gap)} off</text>}
          </g>
        ))}
        <text x={pad} y={14} fill={C.muted} fontSize={10}>{z1.toFixed(2)} m</text>
        <text x={pad} y={H - 8} fill={C.muted} fontSize={10}>{z0.toFixed(2)} m · {sec.length.toFixed(1)} m along</text>
      </svg>
    </div>
  );
}

/* ---------------------------------------------------------------
   The tab
   --------------------------------------------------------------- */

export function RooftopCadTab({ st: st0, set: set0, mod: pvMod }) {
  const st = useMemo(() => ({ ...ROOFTOP_DEFAULT, ...(st0 || {}), layers: { ...ROOFTOP_DEFAULT.layers, ...(st0?.layers || {}) } }), [st0]);
  const narrow = useNarrow(900);
  const undo = useRef([]), redo = useRef([]);
  const set = (next, { record = true } = {}) => {
    const n = typeof next === "function" ? next(st) : next;
    if (record) { undo.current.push(st); if (undo.current.length > 60) undo.current.shift(); redo.current = []; }
    set0(n);
  };
  const upd = (patch, opts) => set({ ...st, ...patch }, opts);
  const [tool, setTool] = useState("select");
  const [draft, setDraft] = useState([]);
  const [hover, setHover] = useState(null);
  const [sel, setSel] = useState(null);
  const [ortho, setOrtho] = useState(true);
  const [snapOn, setSnapOn] = useState(true);
  const [typed, setTyped] = useState("");
  const [zoneKind, setZoneKind] = useState("restriction");
  const [trayInv, setTrayInv] = useState("");
  const [trayKind, setTrayKind] = useState("DC");
  const [readout, setReadout] = useState(null);
  const [sec, setSec] = useState(null);
  const [show3d, setShow3d] = useState(false);
  const [highlight, setHighlight] = useState(null);
  const [srcDoc, setSrcDoc] = useState(null);      // the working copy of an imported DXF, as text
  const [srcName, setSrcName] = useState("");
  const [msg, setMsg] = useState(null);
  const [mergePick, setMergePick] = useState([]);
  const [audit, setAudit] = useState(null);
  const [lastExport, setLastExport] = useState(null);
  const [layerMap, setLayerMap] = useState({ layer: "", kind: "allowed" });
  const viewApi = useView(st);
  const design = useMemo(() => designOf(st), [st]);
  const work = useMemo(() => workDesign(design), [design]);
  const bom = useMemo(() => rooftopBom(design, work, { sparesPct: st.sparesPct }), [work]);
  const frame = makeFrame(st.frame);

  const finishDraft = () => {
    if (!draft.length) return;
    if (CLOSED.has(tool) && draft.length >= 3) addShape(tool, draft);
    else if (OPEN.has(tool) && draft.length >= 2) addShape(tool, draft);
    setDraft([]);
  };
  const addShape = (kind, pts) => {
    const P = pts.map((p) => ({ x: p.x, y: p.y }));
    if (kind === "roof") {
      const ccw = signedArea(P) > 0 ? P : [...P].reverse();
      const id = uid("R");
      const base = ccw.map((p) => ({ ...p, z: st.newRoofZ ?? 6 }));
      upd({ roofs: [...st.roofs, { id, label: `Roof ${st.roofs.length + 1}`, outline: ccw, plane: { a: 0, b: 0, c: st.newRoofZ ?? 6 }, heights: base.map((p) => p.z), drive: "heights", pvcase: null }] });
      setSel({ kind: "roof", id });
    } else if (kind === "zone") upd({ zones: [...st.zones, { id: uid("Z"), label: `${ZONE_KINDS[zoneKind].label} ${st.zones.length + 1}`, kind: zoneKind, poly: P, buffer: 0 }] });
    else if (kind === "room") { const id = uid("RM"); upd({ rooms: [...st.rooms, { id, label: `Room ${st.rooms.length + 1}`, outline: signedArea(P) > 0 ? P : [...P].reverse(), floorZ: null, status: "assumed", doors: [] }] }); setSel({ kind: "room", id }); setMsg("Set this room's floor level: a room is never assumed to be at roof level."); }
    else if (kind === "parapet") upd({ parapets: [...st.parapets, { id: uid("P"), label: `Parapet ${st.parapets.length + 1}`, line: P, thickness: 0.2, heightAboveRoof: 0.5, status: "assumed" }] });
    else if (kind === "tray") {
      const inv = trayInv || st.inverters[0]?.id || "";
      upd({ trays: [...st.trays, { id: uid("T"), label: `${st.inverters.find((i) => i.id === inv)?.label || "?"} ${trayKind} tray`, inverter: inv, kind: trayKind, width: trayKind === "DC" ? TRAY_RULES.dcTrayWidth : 0.3, line: P, tier: trayKind === "AC" ? 1 : 0 }] });
    } else if (kind === "walkway") upd({ walkways: [...st.walkways, { id: uid("W"), label: `Walkway ${st.walkways.length + 1}`, line: P, width: TRAY_RULES.walkwayWidth }] });
  };
  const onPoint = (p, { first, toS }) => {
    if (tool === "inspect") {
      const h = work.surface.heightAt(p.x, p.y);
      const r = h?.kind === "roof" ? st.roofs.find((x) => x.id === h.id) : null;
      const a = r?.plane ? planeAngles(r.plane) : null;
      setReadout({ p, h, roof: r, a }); return;
    }
    if (tool === "measure" || tool === "section" || tool === "door") {
      const d2 = [...draft, p];
      if (d2.length < 2) { setDraft(d2); return; }
      const [a, b] = d2;
      setDraft([]);
      if (tool === "measure") {
        const za = work.surface.heightAt(a.x, a.y)?.z ?? 0, zb = work.surface.heightAt(b.x, b.y)?.z ?? 0;
        setReadout({ measure: { plan: Math.hypot(b.x - a.x, b.y - a.y), d3: Math.hypot(b.x - a.x, b.y - a.y, zb - za), dz: zb - za } });
      } else if (tool === "section") {
        const items = [
          ...st.modules.map((m) => ({ id: m.id, kind: "module", poly: m.corners })),
          ...work.surface.parapets.map((q) => ({ id: q.id, kind: "parapet", poly: q.poly.map((v) => ({ ...v, z: work.surface.heightAt(v.x, v.y)?.z ?? 0 })) })),
        ];
        setSec(sectionAlong(a, b, work.surface, items));
      } else {
        const room = st.rooms.find((r) => r.outline.some((q, i) => distSeg(a, q, r.outline[(i + 1) % r.outline.length]) < 0.3));
        if (!room) { setMsg("A door goes on a room wall: click two points on one."); return; }
        upd({ rooms: st.rooms.map((r) => (r.id === room.id ? { ...r, doors: [...(r.doors || []), { a, b }] } : r)) });
      }
      return;
    }
    if (tool === "inverter") {
      let best = null;
      for (const r of st.rooms) for (let i = 0; i < r.outline.length; i++) {
        const a = r.outline[i], b = r.outline[(i + 1) % r.outline.length], d = distSeg(p, a, b);
        if (!best || d < best.d) best = { d, r, a, b };
      }
      if (!best || best.d > 1.0) { setMsg("Place an inverter on a room wall: draw the room first. Inverter rooms are often at ground level inside the building."); return; }
      const dx = best.b.x - best.a.x, dy = best.b.y - best.a.y, L = Math.hypot(dx, dy);
      const t = Math.max(0, Math.min(1, ((p.x - best.a.x) * dx + (p.y - best.a.y) * dy) / (L * L)));
      const at = { x: best.a.x + t * dx, y: best.a.y + t * dy };
      // inward normal of an anticlockwise room is to the left of the wall
      const inward = { x: -dy / L, y: dx / L };
      const faceDeg = ((Math.atan2(inward.x, inward.y) * 180) / Math.PI + 360) % 360;
      const id = uid("I"), n = st.inverters.length + 1;
      upd({ inverters: [...st.inverters, { id, label: `INV${n}`, at, faceDeg, roomId: best.r.id, db: st.dbs[0]?.id || "" }] });
      setTrayInv(id); setSel({ kind: "inverter", id });
      return;
    }
    if (tool === "db") {
      const room = st.rooms.find((r) => pointInPolygon(p, r.outline));
      const id = uid("D");
      upd({ dbs: [...st.dbs, { id, label: `DB ${st.dbs.length + 1}`, at: { x: p.x, y: p.y }, roomId: room?.id || "", entryZ: (room?.floorZ ?? 0) + 0.3 }] });
      return;
    }
    if (CLOSED.has(tool) && first && draft.length >= 3) {
      const a = toS(first), b = toS(p);
      if (Math.hypot(a.x - b.x, a.y - b.y) < 10) { addShape(tool, draft); setDraft([]); return; }
    }
    if (CLOSED.has(tool) || OPEN.has(tool)) setDraft([...draft, p]);
  };
  const onGrip = (g, p) => {
    const mv = (arr) => arr.map((q, i) => (i === g.i ? { ...q, x: p.x, y: p.y } : q));
    const rec = { record: false };
    if (g.kind === "roof") upd({ roofs: st.roofs.map((r) => (r.id === g.id ? reRoof({ ...r, outline: mv(r.outline) }) : r)) }, rec);
    if (g.kind === "zone") upd({ zones: st.zones.map((r) => (r.id === g.id ? { ...r, poly: mv(r.poly) } : r)) }, rec);
    if (g.kind === "room") upd({ rooms: st.rooms.map((r) => (r.id === g.id ? { ...r, outline: mv(r.outline) } : r)) }, rec);
    if (g.kind === "tray") upd({ trays: st.trays.map((r) => (r.id === g.id ? { ...r, line: mv(r.line) } : r)) }, rec);
    if (g.kind === "walkway") upd({ walkways: st.walkways.map((r) => (r.id === g.id ? { ...r, line: mv(r.line) } : r)) }, rec);
    if (g.kind === "parapet") upd({ parapets: st.parapets.map((r) => (r.id === g.id ? { ...r, line: mv(r.line) } : r)) }, rec);
    if (g.kind === "inverter") upd({ inverters: st.inverters.map((r) => (r.id === g.id ? { ...r, at: { x: p.x, y: p.y } } : r)) }, rec);
    if (g.kind === "db") upd({ dbs: st.dbs.map((r) => (r.id === g.id ? { ...r, at: { x: p.x, y: p.y } } : r)) }, rec);
  };
  // a drawn roof's plane follows whichever of heights or pitch was driven last
  const reRoof = (r) => {
    if (r.pvcase) return r;
    if (r.drive === "pitch") {
      const anchor = r.outline[r.anchor ?? 0];
      const plane = planeFrom({ pitch: r.pitch ?? 0, azimuth: r.azimuth ?? 180, through: { ...anchor, z: r.anchorZ ?? 6 } });
      return { ...r, plane, heights: r.outline.map((p) => zAt(plane, p.x, p.y)) };
    }
    const hs = r.outline.map((p, i) => ({ ...p, z: r.heights?.[i] ?? zAt(r.plane, p.x, p.y) }));
    const f = fitRoofPlane(hs, 1e9);
    return { ...r, plane: f.plane || r.plane, heights: hs.map((p) => p.z), residual: f.residual };
  };
  const del = () => {
    if (!sel) return;
    const k = sel.kind, id = sel.id;
    const drop = (arr) => arr.filter((x) => x.id !== id);
    if (k === "roof") { const r = st.roofs.find((x) => x.id === id); if (r?.pvcase) { setMsg("A PVcase roof is removed in PVcase, or merged here; it is not deleted from the drawing by this tool."); return; } upd({ roofs: drop(st.roofs), modules: st.modules.filter((m) => m.roofId !== id) }); }
    if (k === "zone") upd({ zones: drop(st.zones) });
    if (k === "room") upd({ rooms: drop(st.rooms) });
    if (k === "tray") upd({ trays: drop(st.trays) });
    if (k === "walkway") upd({ walkways: drop(st.walkways) });
    if (k === "parapet") upd({ parapets: drop(st.parapets) });
    if (k === "inverter") upd({ inverters: drop(st.inverters), trays: st.trays.filter((t) => t.inverter !== id) });
    if (k === "db") upd({ dbs: drop(st.dbs) });
    setSel(null);
  };
  useEffect(() => {
    const on = (e) => {
      if (/INPUT|SELECT|TEXTAREA/.test(e.target?.tagName || "") && e.target?.dataset?.cmd !== "1") return;
      if (e.key === "Escape") { setDraft([]); setTool("select"); }
      else if (e.key === "Enter" && e.target?.dataset?.cmd !== "1") finishDraft();
      else if (e.key === "Backspace" && draft.length && e.target?.dataset?.cmd !== "1") setDraft(draft.slice(0, -1));
      else if ((e.key === "Delete") && tool === "select") del();
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); const p = undo.current.pop(); if (p) { redo.current.push(st); set0(p); } }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); const n = redo.current.pop(); if (n) { undo.current.push(st); set0(n); } }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });
  /* Typed input: "x, y" in metres (local), "@dx, dy" in mm from the last point along the building
   * axes, or a bare length in mm along the direction to the cursor. */
  const applyTyped = () => {
    const s = typed.trim();
    if (!s) { finishDraft(); return; }
    const last = draft[draft.length - 1];
    let p = null;
    const nums = s.replace(/^@/, "").split(/[ ,;]+/).map(Number);
    if (s.startsWith("@") && nums.length === 2 && last && nums.every(Number.isFinite)) {
      const uv = frame.toUV(last);
      p = frame.fromUV({ u: uv.u + nums[0] / 1000, v: uv.v + nums[1] / 1000 });
    } else if (nums.length === 2 && nums.every(Number.isFinite)) p = { x: nums[0], y: nums[1] };
    else if (nums.length === 1 && Number.isFinite(nums[0]) && last && hover) {
      const d = Math.hypot(hover.x - last.x, hover.y - last.y) || 1;
      p = { x: last.x + ((hover.x - last.x) / d) * nums[0] / 1000, y: last.y + ((hover.y - last.y) / d) * nums[0] / 1000 };
    }
    if (!p) { setMsg(`Not understood: "${s}". Type x, y in metres, @dx, dy in mm, or a length in mm.`); return; }
    setTyped("");
    onPoint(p, { first: draft[0], toS: (q) => q });
  };

  /* ---- import */
  const importDxf = async (file) => {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const doc = parseDxfDoc(buf);
      const outlinePts = doc.entities({ type: "LWPOLYLINE", layer: PVL.roof }).flatMap((r) => lwPoints(doc, r).wcs);
      const all = outlinePts.length ? outlinePts : doc.entities({ type: "LWPOLYLINE" }).flatMap((r) => lwPoints(doc, r).wcs);
      const origin = chooseOrigin(all);
      // building rotation: the longest roof edge, folded into -45..45 degrees off the grid
      let rot = 0, longest = 0;
      for (const r of doc.entities({ type: "LWPOLYLINE", layer: PVL.roof })) {
        const w = lwPoints(doc, r).wcs;
        for (let i = 0; i < w.length; i++) { const a = w[i], b = w[(i + 1) % w.length], Ln = Math.hypot(b.x - a.x, b.y - a.y); if (Ln > longest) { longest = Ln; let d = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI; d = ((d % 90) + 90) % 90; if (d > 45) d -= 90; rot = Math.round(d * 100) / 100; } }
      }
      const fr = makeFrame({ origin, rotDeg: rot });
      const model = readPvcase(doc, fr);
      const text = doc.toAscii();
      setSrcDoc(text); setSrcName(file.name.replace(/\.dxf$/i, ""));
      const integ = checkIntegrity(doc);
      set({
        ...st, frame: { origin, rotDeg: rot },
        roofs: model.roofs.map((r, i) => ({ id: r.id || uid("R"), label: `Roof ${i + 1}`, outline: r.outline.map((p) => ({ x: p.x, y: p.y })), plane: r.plane, offsets: r.offsets.map((o) => ({ edge: o.edge, dist: o.dist })), residual: r.residual, planar: r.planar, planeSource: r.planeSource, pvcase: { id: r.id, handle: r.handle, settings: r.settings, heights: r.heights.map((h) => ({ edge: h.edge, z: h.z })), slope: r.slope.map((s) => ({ first: s.first, second: s.second, slopeDeg: s.slopeDeg })), group: r.group?.name || null } })),
        modules: model.modules.filter((m) => m.corners).map((m) => ({ id: m.handle, roofId: m.areaId, corners: m.corners, centre: { x: m.corners.reduce((s, p) => s + p.x, 0) / 4, y: m.corners.reduce((s, p) => s + p.y, 0) / 4, z: m.corners.reduce((s, p) => s + p.z, 0) / 4 }, source: "pvcase", handle: m.handle })),
        steps: [{ n: 0, label: `Imported ${file.name}`, integrity: integritySummary(integ) }],
      });
      viewApi.fitted.current = false;
      setMsg(`Read ${model.roofs.length} PVcase roof${model.roofs.length === 1 ? "" : "s"} and ${model.modules.length} module${model.modules.length === 1 ? "" : "s"}. Local origin ${origin.E}, ${origin.N} taken off; building ${rot}° off grid north. ${model.warnings.join(" ")} ${integritySummary(integ)}`);
    } catch (e) { setMsg(`That file could not be read as a DXF: ${e.message}`); }
  };
  const layersInSource = useMemo(() => {
    if (!srcDoc) return [];
    try { const d = parseDxfDoc(srcDoc); const m = new Map(); for (const r of d.entities({ type: "LWPOLYLINE" })) { const l = d.get(r, 8); if (!l.startsWith("PVcaseRM") && !l.startsWith(st.prefix)) m.set(l, (m.get(l) || 0) + 1); } return [...m.entries()]; } catch { return []; }
  }, [srcDoc]);
  const takeZones = () => {
    const d = parseDxfDoc(srcDoc);
    const polys = d.entities({ type: "LWPOLYLINE", layer: layerMap.layer }).map((r) => lwPoints(d, r)).filter((p) => p.closed && p.wcs.length >= 3);
    upd({ zones: [...st.zones, ...polys.map((p, i) => ({ id: uid("Z"), label: `${layerMap.layer} ${i + 1}`, kind: layerMap.kind, poly: p.wcs.map((q) => frame.toLocal(q)).map((q) => ({ x: q.x, y: q.y })), buffer: 0, fromLayer: layerMap.layer }))] });
    setMsg(`${polys.length} closed outline${polys.length === 1 ? "" : "s"} on ${layerMap.layer} taken as ${ZONE_KINDS[layerMap.kind].label.toLowerCase()}.`);
  };
  /* An operation on the PVcase drawing itself: on a working copy, numbered, with the integrity
   * check and the attribute diff shown. The file the user chose is never touched. */
  const opOnSource = (label, fn) => {
    const doc = parseDxfDoc(srcDoc), before = parseDxfDoc(srcDoc);
    const model = readPvcase(doc, frame);
    const res = fn(doc, model);
    if (res && res.ok === false) { setMsg(`${label} refused: ${res.reason}`); return; }
    const integ = checkIntegrity(doc), diff = diffDocs(before, doc);
    const text = doc.toAscii();
    setSrcDoc(text);
    const m2 = readPvcase(doc, frame);
    const n = (st.steps[st.steps.length - 1]?.n ?? 0) + 1;
    set({
      ...st,
      roofs: [...m2.roofs.map((r, i) => ({ id: r.id, label: st.roofs.find((x) => x.id === r.id)?.label || `Roof ${i + 1}`, outline: r.outline.map((p) => ({ x: p.x, y: p.y })), plane: r.plane, offsets: r.offsets.map((o) => ({ edge: o.edge, dist: o.dist })), residual: r.residual, planar: r.planar, planeSource: r.planeSource, pvcase: { id: r.id, handle: r.handle, settings: r.settings, heights: r.heights.map((h) => ({ edge: h.edge, z: h.z })), slope: r.slope.map((s) => ({ first: s.first, second: s.second })), group: r.group?.name || null } })), ...st.roofs.filter((r) => !r.pvcase)],
      modules: [...m2.modules.filter((m) => m.corners).map((m) => ({ id: m.handle, roofId: m.areaId, corners: m.corners, centre: { x: m.corners.reduce((s, p) => s + p.x, 0) / 4, y: m.corners.reduce((s, p) => s + p.y, 0) / 4, z: m.corners.reduce((s, p) => s + p.z, 0) / 4 }, source: "pvcase", handle: m.handle })), ...st.modules.filter((m) => m.source !== "pvcase")],
      steps: [...st.steps, { n, label, integrity: integritySummary(integ), diff: { added: diff.added.length, removed: diff.removed.length, changed: diff.changed.length }, log: res?.log || null }],
    });
    setMsg(`${label}: working copy ${srcName}_step${n}.dxf. ${integritySummary(integ)} Diff: ${diff.changed.length} changed, ${diff.added.length} added, ${diff.removed.length} removed.`);
  };
  const flushChecks = useMemo(() => {
    if (!srcDoc) return null;
    try { const d = parseDxfDoc(srcDoc); return flushCheck(readPvcase(d, frame)); } catch { return null; }
  }, [srcDoc, st.frame]);

  /* ---- fill and module data */
  const fillAll = (roofId = null) => {
    const keep = st.modules.filter((m) => m.source === "pvcase" || (roofId && m.roofId !== roofId));
    const out = [...keep];
    const notes = [];
    for (const r of st.roofs) {
      if (roofId && r.id !== roofId) continue;
      if (r.pvcase && st.modules.some((m) => m.source === "pvcase" && m.roofId === r.id)) { notes.push(`${r.label} keeps its PVcase modules`); continue; }
      const f = fillRoof({ roof: r, zones: st.zones, module: { length: st.module.length, width: st.module.width }, buildingAzimuth: (360 - st.frame.rotDeg) % 360 });
      out.push(...f.modules);
      notes.push(`${r.label}: ${f.count} (${f.orientation}${f.results[0]?.range ? `, phase sweep ${f.results[0].range.min} to ${f.results[0].range.max}` : ""})`);
    }
    upd({ modules: out });
    setMsg(`Filled. ${notes.join("; ")}.`);
  };
  const useModuleTab = () => {
    if (!pvMod) return;
    upd({ module: { ...st.module, model: pvMod.model || pvMod.name || "Module tab datasheet", pmax: pvMod.pmax ?? pvMod.power, voc: pvMod.voc, vmp: pvMod.vmp, isc: pvMod.isc, imp: pvMod.imp, bVoc: pvMod.bVoc, bVmp: pvMod.bVmp, gPmax: pvMod.gPmax, aIsc: pvMod.aIsc, vSysMax: pvMod.vSysMax, length: pvMod.length, width: pvMod.width, source: "Module tab" } });
  };

  /* ---- export */
  const runExport = () => {
    const ex = exportRooftop({ design, work, bom, sourceText: srcDoc, prefix: st.prefix, viewDeg: st.viewDeg, title: `${srcName || "Rooftop"} PV layout` });
    const sch = scheduleCsv(work, design, { sparesPct: st.sparesPct });
    const a = auditRooftop(ex.text, { prefix: st.prefix, scheduleText: sch });
    setLastExport({ ...ex, schedule: sch });
    setAudit(a);
    return { ex, a, sch };
  };

  const selected = (() => {
    if (!sel) return null;
    const pools = { roof: st.roofs, zone: st.zones, room: st.rooms, tray: st.trays, walkway: st.walkways, parapet: st.parapets, inverter: st.inverters, db: st.dbs };
    return pools[sel.kind]?.find((x) => x.id === sel.id) || null;
  })();
  const patchSel = (patch) => {
    const k = sel.kind, key = { roof: "roofs", zone: "zones", room: "rooms", tray: "trays", walkway: "walkways", parapet: "parapets", inverter: "inverters", db: "dbs" }[k];
    upd({ [key]: st[key].map((x) => (x.id === sel.id ? (k === "roof" ? reRoof({ ...x, ...patch }) : { ...x, ...patch }) : x)) });
  };
  const errs = work.findings.filter((f) => f.severity === "error"), warns = work.findings.filter((f) => f.severity === "warning"), assumed = work.findings.filter((f) => f.severity === "assumption");
  const goTo = (f) => {
    if (f.at) { setHighlight(f.at); viewApi.setView((v) => ({ ...v, cx: f.at.x, cy: f.at.y })); }
    const id = f.ids?.[0];
    if (!id) return;
    for (const [kind, arr] of [["inverter", st.inverters], ["tray", st.trays], ["room", st.rooms], ["walkway", st.walkways], ["zone", st.zones], ["parapet", st.parapets]]) {
      const x = arr.find((y) => y.id === id);
      if (x) { setSel({ kind, id }); const c = x.at || (x.line || x.outline || x.poly)?.[0]; if (c && !f.at) { setHighlight(c); viewApi.setView((v) => ({ ...v, cx: c.x, cy: c.y })); } return; }
    }
    const s = work.strings.find((x) => x.id === id);
    if (s) { setSel({ kind: "string", id }); const c = s.cols[0][0].centre; setHighlight(c); viewApi.setView((v) => ({ ...v, cx: c.x, cy: c.y })); }
  };

  /* ------------------------------------------------------------- render */
  const toolbar = (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
      {TOOLS.map(([k, l, tip]) => (
        <button key={k} className={`btn${tool === k ? " primary" : ""}`} title={tip} onClick={() => { setTool(k); setDraft([]); setReadout(null); }}
          style={{ padding: "4px 9px", fontSize: 11.5 }}>{l}</button>
      ))}
      <span style={{ flex: 1 }} />
      <button className="btn" style={{ padding: "4px 9px", fontSize: 11.5 }} title="Undo (Ctrl+Z)" disabled={!undo.current.length} onClick={() => { const p = undo.current.pop(); if (p) { redo.current.push(st); set0(p); } }}>Undo</button>
      <button className="btn" style={{ padding: "4px 9px", fontSize: 11.5 }} title="Redo (Ctrl+Y)" disabled={!redo.current.length} onClick={() => { const n = redo.current.pop(); if (n) { undo.current.push(st); set0(n); } }}>Redo</button>
    </div>
  );
  const toolHelp = TOOLS.find(([k]) => k === tool)?.[2];
  const canvas = (
    <div style={{ minWidth: 0 }}>
      {toolbar}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", font: "11px system-ui", color: C.muted, marginBottom: 6 }}>
        <label><input type="checkbox" checked={ortho} onChange={(e) => setOrtho(e.target.checked)} /> Ortho (building axes)</label>
        <label><input type="checkbox" checked={snapOn} onChange={(e) => setSnapOn(e.target.checked)} /> Snap</label>
        <Sel label="View" value={String(st.viewDeg)} onChange={(v) => upd({ viewDeg: Number(v) }, { record: false })}
          options={[{ value: "0", label: "North up" }, { value: "90", label: "East up" }, { value: "180", label: "South up" }, { value: "270", label: "West up" }, { value: String(-st.frame.rotDeg), label: "Building square" }]} />
        <button className="btn" style={{ padding: "3px 8px", fontSize: 11 }} onClick={() => { const el = document.querySelector('[aria-label="Rooftop plan"]'); viewApi.fit(el?.clientWidth || 800, narrow ? 380 : 560); }}>Fit</button>
        {tool === "zone" && <Sel label="Zone kind" value={zoneKind} onChange={setZoneKind} options={Object.entries(ZONE_KINDS).map(([k, v]) => ({ value: k, label: v.label }))} />}
        {tool === "tray" && <>
          <Sel label="For" value={trayInv || st.inverters[0]?.id || ""} onChange={setTrayInv} options={st.inverters.length ? st.inverters.map((i) => ({ value: i.id, label: i.label })) : [{ value: "", label: "place an inverter first" }]} />
          <Sel label="Kind" value={trayKind} onChange={setTrayKind} options={[{ value: "DC", label: "DC" }, { value: "AC", label: "AC" }]} />
        </>}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 10px", font: "11px system-ui", color: C.muted, marginBottom: 6 }}>
        <span>Layers:</span>
        {Object.keys(ROOFTOP_DEFAULT.layers).map((k) => (
          <label key={k}><input type="checkbox" checked={st.layers[k] !== false} onChange={(e) => upd({ layers: { ...st.layers, [k]: e.target.checked } }, { record: false })} /> {k}</label>
        ))}
      </div>
      <CadCanvas st={st} work={work} tool={tool} draft={draft} setDraft={setDraft} sel={sel} setSel={setSel} onFinish={finishDraft}
        onGrip={onGrip} onPoint={onPoint} hover={hover} setHover={setHover} ortho={ortho} snapOn={snapOn} height={narrow ? 380 : 560}
        highlight={highlight} viewApi={viewApi} />
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
        <input data-cmd="1" className="fld-in" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyTyped(); } }}
          placeholder="x, y (m) · @dx, dy (mm) · length (mm) · Enter to finish" style={{ flex: 1, minWidth: 220, font: "12px var(--mono)", background: C.panel2, color: C.text, border: `1px solid ${C.line}`, borderRadius: 4, padding: "6px 8px" }} />
        <span style={{ font: "11px var(--mono)", color: C.muted }}>{hover ? (() => { const uv = frame.toUV(hover); const h = work.surface.heightAt(hover.x, hover.y); return `x ${hover.x.toFixed(3)} y ${hover.y.toFixed(3)} · u ${uv.u.toFixed(3)} v ${uv.v.toFixed(3)}${h ? ` · z ${h.z.toFixed(3)}` : ""}`; })() : ""}</span>
      </div>
      <div style={{ font: "11px/1.5 system-ui", color: C.muted, marginTop: 4 }}>{toolHelp} Esc cancels, Backspace removes the last point. Pinch or wheel to zoom; drag empty space to pan.</div>
      {readout && (
        <div className="readout" style={{ marginTop: 6 }}>
          {readout.measure ? <>Plan <b style={{ font: "12px var(--mono)" }}>{readout.measure.plan.toFixed(3)} m</b> · 3D over the roof heights at the two ends <b style={{ font: "12px var(--mono)" }}>{readout.measure.d3.toFixed(3)} m</b> · Δz {readout.measure.dz.toFixed(3)} m</>
            : readout.h ? <>Height <b style={{ font: "12px var(--mono)" }}>{readout.h.z.toFixed(3)} m</b> on {readout.h.kind} {readout.roof?.label || readout.h.id}{readout.a ? <> · pitch {readout.a.pitch.toFixed(2)}°{readout.a.azimuth != null ? `, facing ${readout.a.azimuth.toFixed(1)}° (compass)` : ""}</> : null}{readout.h.status && readout.h.status !== "surveyed" && readout.h.kind !== "roof" ? <> · <b style={{ color: C.warn }}>{readout.h.status}</b></> : null}</>
              : <>Nothing underfoot at {readout.p.x.toFixed(2)}, {readout.p.y.toFixed(2)}.</>}
        </div>
      )}
      <SectionChart sec={sec} />
      {sec && <div style={{ font: "11px system-ui", color: C.muted }}>{sec.hits.filter((h) => h.kind === "module" && Math.abs(h.gap ?? 0) > 0.005).length} module(s) on this line are off their roof by more than 5 mm.</div>}
      <div style={{ marginTop: 10 }}>
        <button className="btn" onClick={() => setShow3d(!show3d)}>{show3d ? "Hide 3D view" : "Show 3D view"}</button>
        {show3d && <Suspense fallback={<div className="readout">Loading the 3D view…</div>}><Rooftop3D design={design} work={work} height={narrow ? 360 : 520} /></Suspense>}
      </div>
    </div>
  );

  const checksPanel = (
    <div className="readout" style={{ marginBottom: 10, borderLeft: `3px solid ${errs.length ? "#d4564f" : "#3fb457"}` }}>
      <b>Checks:</b> {errs.length} failing, {warns.length} warning{warns.length === 1 ? "" : "s"}, {assumed.length} assumption{assumed.length === 1 ? "" : "s"} flagged.
      <div style={{ maxHeight: 220, overflowY: "auto", marginTop: 6 }}>
        {[...errs, ...warns, ...assumed, ...work.findings.filter((f) => f.severity === "info")].map((f, i) => (
          <div key={i} onClick={() => goTo(f)} style={{ cursor: "pointer", padding: "3px 0", font: "11.5px/1.45 system-ui", color: f.severity === "error" ? "#ff8a80" : f.severity === "warning" ? C.warn : f.severity === "assumption" ? "#9fb4d8" : C.muted }}>
            {f.severity === "error" ? "✕" : f.severity === "warning" ? "!" : f.severity === "assumption" ? "?" : "·"} {f.msg}
          </div>
        ))}
        {!work.findings.length && <div style={{ font: "11.5px system-ui", color: C.muted }}>Nothing to report yet: draw or import a roof.</div>}
      </div>
    </div>
  );

  const props = selected && (
    <Section code="RC0" title={`Selected: ${sel.kind} ${selected.label || selected.id}`}>
      {"label" in selected && <label className="fld" style={{ width: "100%" }}><span className="fld-l">Label</span><span className="fld-box"><input value={selected.label || ""} onChange={(e) => patchSel({ label: e.target.value })} /></span></label>}
      {sel.kind === "roof" && (() => {
        const r = selected, a = r.plane ? planeAngles(r.plane) : null;
        if (r.pvcase) return (
          <div className="readout" style={{ width: "100%" }}>
            PVcase roof, plane from its {r.planeSource || "?"}{r.residual != null ? ` (worst residual ${mm(r.residual)})` : ""}: pitch {f2(a?.pitch)}°, facing {a?.azimuth == null ? "flat" : `${f2(a.azimuth, 1)}° compass`}; PVcase stores Azimuth {r.pvcase.settings?.Azimuth ?? "—"} (south-referenced, east negative).
            Edge heights: {r.pvcase.heights.map((h) => `${h.edge}: ${f2(h.z)}`).join(", ")} m. Heights of a PVcase roof are edited in PVcase; here it can be checked, made flush and merged.
          </div>
        );
        return (<>
          <Sel label="Driven by" value={r.drive || "heights"} onChange={(v) => patchSel({ drive: v, pitch: a?.pitch ?? 0, azimuth: a?.azimuth ?? 180, anchorZ: r.plane ? zAt(r.plane, r.outline[r.anchor ?? 0].x, r.outline[r.anchor ?? 0].y) : 6 })}
            options={[{ value: "heights", label: "Corner heights (pitch follows)" }, { value: "pitch", label: "Pitch and azimuth (heights follow)" }]} />
          {(r.drive || "heights") === "pitch" ? (<>
            <Num label="Pitch" unit="°" value={r.pitch ?? 0} step={0.5} onChange={(v) => patchSel({ pitch: v })} />
            <Num label="Facing (compass)" unit="°" value={r.azimuth ?? 180} step={1} onChange={(v) => patchSel({ azimuth: v })} />
            <Num label="Height at corner 1" unit="m" value={r.anchorZ ?? 6} step={0.05} onChange={(v) => patchSel({ anchorZ: v, anchor: 0 })} />
          </>) : r.outline.map((p, i) => (
            <Num key={i} label={`Corner ${i + 1} height`} unit="m" value={Number((r.heights?.[i] ?? zAt(r.plane, p.x, p.y)).toFixed(3))} step={0.05}
              onChange={(v) => patchSel({ heights: r.outline.map((q, k) => (k === i ? v : r.heights?.[k] ?? zAt(r.plane, q.x, q.y))) })} />
          ))}
          <div className="readout" style={{ width: "100%" }}>
            Pitch {f2(a?.pitch)}°, facing {a?.azimuth == null ? "flat" : `${f2(a.azimuth, 1)}° compass`}{r.residual != null && r.residual > 0.01 ? <> · <b style={{ color: C.warn }}>the corners lie up to {mm(r.residual)} off one plane: two faces drawn as one?</b></> : null}.
            Pitch and corner heights are one piece of information; whichever was set last is driving.
          </div>
        </>);
      })()}
      {sel.kind === "zone" && <>
        <Sel label="Kind" value={selected.kind} onChange={(v) => patchSel({ kind: v })} options={Object.entries(ZONE_KINDS).map(([k, v]) => ({ value: k, label: v.label }))} />
        <Num label="Buffer (from whoever sets it)" unit="m" value={selected.buffer ?? 0} step={0.05} onChange={(v) => patchSel({ buffer: v })} />
      </>}
      {sel.kind === "parapet" && <>
        <Num label="Height above the higher roof" unit="m" value={selected.heightAboveRoof} step={0.05} onChange={(v) => patchSel({ heightAboveRoof: v })} />
        <Num label="Thickness" unit="m" value={selected.thickness} step={0.05} onChange={(v) => patchSel({ thickness: v })} />
        <Sel label="Status" value={selected.status} onChange={(v) => patchSel({ status: v })} options={[{ value: "assumed", label: "Assumed (flagged)" }, { value: "surveyed", label: "Surveyed" }]} />
      </>}
      {sel.kind === "room" && <>
        <NumNull label="Floor level" unit="m" value={selected.floorZ} onChange={(v) => patchSel({ floorZ: v })} />
        <Sel label="Status" value={selected.status} onChange={(v) => patchSel({ status: v })} options={[{ value: "assumed", label: "Assumed (flagged)" }, { value: "surveyed", label: "Surveyed" }]} />
        <div className="readout" style={{ width: "100%" }}>Door head {selected.floorZ == null ? "—" : `${doorHeadZ(selected.floorZ).toFixed(2)} m`} (floor + 2.1 m door + 150 mm). Trays come in over it and run at that level inside. {selected.doors?.length || 0} door{selected.doors?.length === 1 ? "" : "s"}.{" "}
          {selected.doors?.length ? <button className="btn" style={{ padding: "2px 6px", fontSize: 11 }} onClick={() => patchSel({ doors: [] })}>Clear doors</button> : null}</div>
      </>}
      {sel.kind === "tray" && <>
        <Sel label="Inverter" value={selected.inverter} onChange={(v) => patchSel({ inverter: v })} options={st.inverters.map((i) => ({ value: i.id, label: i.label }))} />
        <Sel label="Kind" value={selected.kind} onChange={(v) => patchSel({ kind: v })} options={[{ value: "DC", label: "DC" }, { value: "AC", label: "AC" }]} />
        <Num label="Width" unit="m" value={selected.width} step={0.05} onChange={(v) => patchSel({ width: v })} />
        <Num label="Tier" unit="" value={selected.tier ?? 0} step={1} onChange={(v) => patchSel({ tier: v })} />
      </>}
      {sel.kind === "walkway" && <Num label="Width" unit="m" value={selected.width} step={0.05} onChange={(v) => patchSel({ width: v })} />}
      {sel.kind === "inverter" && <>
        <Num label="Facing (compass)" unit="°" value={selected.faceDeg} step={90} onChange={(v) => patchSel({ faceDeg: ((v % 360) + 360) % 360 })} />
        <NumNull label="Underside height" unit="m" value={selected.zBottom ?? null} onChange={(v) => patchSel({ zBottom: v })} placeholder="floor + bottom clearance" />
        <Sel label="Feeds board" value={selected.db || ""} onChange={(v) => patchSel({ db: v })} options={[{ value: "", label: "not set" }, ...st.dbs.map((d) => ({ value: d.id, label: d.label }))]} />
      </>}
      {sel.kind === "db" && <Num label="Bottom entry height" unit="m" value={selected.entryZ ?? 0.3} step={0.05} onChange={(v) => patchSel({ entryZ: v })} />}
      {sel.kind !== "roof" || !selected.pvcase ? <button className="btn" onClick={del}>Delete</button> : null}
    </Section>
  );

  const mppRows = Object.entries(work.mppt).flatMap(([invId, ch]) => ch.rows.map((r) => ({ inv: st.inverters.find((i) => i.id === invId)?.label || invId, ...r })));
  const sch = scheduleRows(work, design);

  const panel = (
    <div style={{ minWidth: 0 }}>
      {msg && <div className="readout" style={{ marginBottom: 8 }}>{msg} <button className="btn" style={{ padding: "1px 6px", fontSize: 11 }} onClick={() => setMsg(null)}>×</button></div>}
      {checksPanel}
      {props}
      <Section code="RC1" title="Drawing in">
        <label className="btn" style={{ cursor: "pointer" }}>Import a PVcase RoofMount DXF
          <input type="file" accept=".dxf" style={{ display: "none" }} onChange={(e) => e.target.files[0] && importDxf(e.target.files[0])} /></label>
        <button className="btn" onClick={() => { set({ ...ROOFTOP_DEFAULT, ...demoDesign(), layers: st.layers }); setSrcDoc(null); setSrcName("worked-example"); viewApi.fitted.current = false; setMsg("The worked example: two roofs a parapet apart, an LV room at ground level, two inverters, and every cable routed. Synthetic; no real site."); }}>Load the worked example</button>
        <button className="btn" onClick={() => { set({ ...ROOFTOP_DEFAULT, layers: st.layers }); setSrcDoc(null); setSrcName(""); }}>Start empty</button>
        <div className="readout" style={{ width: "100%" }}>
          <b>PVcase has no public API, so this tool cannot call PVcase.</b> It reads and writes the data PVcase keeps in the drawing: roof outlines, a height per edge, the slope arrow, edge offsets, the roof model and its group, and the module inserts. A file can go PVcase → here → AutoCAD → PVcase intact.
          <br />DWG cannot be written in a browser. Work in DXF (AutoCAD 2018); open it in AutoCAD and SAVEAS DWG. Binary and ASCII DXF are both read.
          {srcDoc ? <><br />Working copy of <b>{srcName}.dxf</b>, local origin {st.frame.origin.E}, {st.frame.origin.N}. The file you chose is never changed: every operation writes a numbered copy.</> : null}
        </div>
        <Num label="Building rotation off grid north" unit="°" value={st.frame.rotDeg} step={0.1} onChange={(v) => upd({ frame: { ...st.frame, rotDeg: v } })} />
        {srcDoc && layersInSource.length > 0 && (<>
          <Sel label="Take closed outlines on layer" value={layerMap.layer} onChange={(v) => setLayerMap({ ...layerMap, layer: v })} options={[{ value: "", label: "choose a layer…" }, ...layersInSource.map(([l, n]) => ({ value: l, label: `${l} (${n})` }))]} />
          <Sel label="as" value={layerMap.kind} onChange={(v) => setLayerMap({ ...layerMap, kind: v })} options={Object.entries(ZONE_KINDS).map(([k, v]) => ({ value: k, label: v.label }))} />
          <button className="btn" disabled={!layerMap.layer} onClick={takeZones}>Take them</button>
        </>)}
        {st.steps.length > 0 && (
          <div style={{ width: "100%", font: "11px/1.5 system-ui", color: C.muted }}>
            {st.steps.map((s) => <div key={s.n}>Step {s.n}: {s.label}. {s.integrity}{s.diff ? ` Diff: ${s.diff.changed} changed, ${s.diff.added} added, ${s.diff.removed} removed.` : ""}{s.log ? <details><summary>log</summary>{s.log.map((l, i) => <div key={i}>{l}</div>)}</details> : null}</div>)}
            {srcDoc && <button className="btn" style={{ marginTop: 4 }} onClick={() => download(`${srcName}_step${st.steps[st.steps.length - 1].n}.dxf`, srcDoc, "application/dxf")}>Download working copy (step {st.steps[st.steps.length - 1].n})</button>}
          </div>
        )}
      </Section>

      <Section code="RC2" title="Roofs: heights, flush and merge">
        <Num label="Height for a new drawn roof" unit="m" value={st.newRoofZ ?? 6} step={0.1} onChange={(v) => upd({ newRoofZ: v })} />
        <Rows cols={[
          { key: "label", label: "Roof", render: (r) => r.label },
          { key: "src", label: "Source", render: (r) => (r.pvcase ? `PVcase (${r.planeSource || "?"})` : "drawn") },
          { key: "pitch", label: "Pitch °", render: (r) => f2(r.plane ? planeAngles(r.plane).pitch : null) },
          { key: "az", label: "Facing °", render: (r) => { const a = r.plane ? planeAngles(r.plane).azimuth : null; return a == null ? "flat" : f2(a, 1); } },
          { key: "res", label: "Plane fit", render: (r) => (r.residual == null ? "—" : r.residual > 0.01 ? <span style={{ color: C.warn }}>{mm(r.residual)}: not one plane</span> : `${mm(r.residual)}`) },
          { key: "mods", label: "Modules", render: (r) => st.modules.filter((m) => m.roofId === r.id).length },
          { key: "sel", label: "Merge", render: (r) => r.pvcase ? <input type="checkbox" checked={mergePick.includes(r.id)} onChange={(e) => setMergePick(e.target.checked ? [...mergePick, r.id].slice(-2) : mergePick.filter((x) => x !== r.id))} /> : "—" },
        ]} rows={st.roofs} keyOf={(r) => r.id} min={480} empty="No roofs yet." />
        {srcDoc && flushChecks && (() => {
          const k = flushChecks.reduce((a, c) => ((a[c.status] = (a[c.status] || 0) + 1), a), {});
          return (<div className="readout" style={{ width: "100%" }}>
            <b>Flush check</b> (every module corner within 5 mm of its roof, tilt on the roof normal): {k.flush || 0} flush, {k.move || 0} off by a vertical move, {k.retilt || 0} at the wrong tilt, {k["no roof"] || 0} over no roof.
            {(k.move || k.retilt) ? <> Worst {mm(Math.max(...flushChecks.filter((c) => c.worst != null).map((c) => c.worst)))}. Usual cause: rows copied in plan without following the slope.{" "}
              <button className="btn" onClick={() => opOnSource("Modules made flush", (doc, model) => { const r = flushFix(doc, frame, model); return { ok: true, log: [`${r.log.moved} moved vertically, ${r.log.retilted} re-tilted; worst plan shift ${mm(r.log.worstPlanShift)}, worst residual ${mm(r.log.worstResidual)}.`] }; })}>Make them flush</button></> : null}
          </div>);
        })()}
        {srcDoc && <button className="btn" disabled={mergePick.length !== 2} onClick={() => opOnSource("Roofs merged", (doc, model) => mergeRoofs(doc, frame, model, mergePick[0], mergePick[1]))}>
          Merge the two ticked roofs (one PV area)</button>}
        <div className="readout" style={{ width: "100%" }}>PVcase strings only within one PV area; modules on two roofs cannot share a string, which is the usual reason "it won't let me string it". Merging is refused unless one plane runs through both roofs within 10 mm.</div>
      </Section>

      <Section code="RC3" title="Modules">
        <button className="btn" onClick={useModuleTab}>Use the Module tab's datasheet</button>
        <label className="fld" style={{ width: "100%" }}><span className="fld-l">Model</span><span className="fld-box"><input value={st.module.model || ""} onChange={(e) => upd({ module: { ...st.module, model: e.target.value, source: "entered" } })} /></span></label>
        {[["pmax", "Pmax", "W"], ["voc", "Voc", "V"], ["vmp", "Vmp", "V"], ["isc", "Isc", "A"], ["imp", "Imp", "A"], ["bVoc", "β Voc", "%/°C"], ["bVmp", "β Vmp", "%/°C"], ["length", "Length", "m"], ["width", "Width", "m"]].map(([k, l, u]) => (
          <NumNull key={k} label={l} unit={u} value={st.module[k]} onChange={(v) => upd({ module: { ...st.module, [k]: v, source: st.module.source === "Module tab" ? "Module tab, edited" : "entered" } })} />
        ))}
        <div className="readout" style={{ width: "100%" }}>Datasheet source: <b>{st.module.source}</b>. PVcase's own module XDATA is often its placeholder module and is never used for string voltages.</div>
        <button className="btn" onClick={() => fillAll(null)}>Fill drawn roofs</button>
        {sel?.kind === "roof" && <button className="btn" onClick={() => fillAll(sel.id)}>Fill the selected roof</button>}
        <div className="readout" style={{ width: "100%" }}>Fill is the Roof designer's: both orientations, the grid phase swept, inside allowed areas where there are any, clear of restriction, flashing and plant zones (each with its own buffer) and PVcase edge offsets. A roof whose PVcase modules came in keeps them.</div>
      </Section>

      <Section code="RC4" title="Inverters, rooms, trays">
        <Sel label="Inverter" value={st.specKey} onChange={(v) => upd({ specKey: v, spec: v === "custom" ? { ...st.spec, model: "Custom", source: "entered" } : INVERTER_PRESETS[v] })}
          options={[...Object.keys(INVERTER_PRESETS).map((k) => ({ value: k, label: INVERTER_PRESETS[k].model })), { value: "custom", label: "Enter by hand" }]} />
        {[["w", "Width", "m"], ["h", "Height", "m"], ["d", "Depth", "m"], ["acKva", "AC rating", "kVA"], ["nMppt", "MPPTs", ""], ["maxStringsPerMppt", "Strings per MPPT", ""], ["mpptImax", "MPPT current", "A"], ["mpptIscMax", "MPPT Isc", "A"], ["connectorImax", "Per connector", "A"], ["vMpptMax", "MPPT max (trips)", "V"], ["vAbsMax", "Absolute max", "V"], ["fpLo", "Full power from", "V"], ["fpHi", "Full power to", "V"], ["mpptDiffMax", "MPPT difference under", "V"], ["pDcMax", "Recommended DC max", "kWp"]].map(([k, l, u]) => (
          <NumNull key={k} label={l} unit={u} value={st.spec[k]} onChange={(v) => upd({ specKey: "custom", spec: { ...st.spec, [k]: v, source: "entered" } })} />
        ))}
        {[["between", "Between units"], ["ends", "To ends"], ["top", "Above"], ["bottom", "Below"], ["front", "In front"]].map(([k, l]) => (
          <NumNull key={k} label={`Clearance ${l.toLowerCase()}`} unit="m" value={st.spec.clearance?.[k]} onChange={(v) => upd({ specKey: "custom", spec: { ...st.spec, clearance: { ...st.spec.clearance, [k]: v }, source: "entered" } })} />
        ))}
        <div className="readout" style={{ width: "100%" }}>Source: {st.spec.source}. Clearances come from the datasheet, not from the drawing: the units on the reference drawing were 230 to 310 mm apart before this was checked. Agreed tray rules: module edge to tray {mm(TRAY_RULES.moduleToTray)}, DC tray {mm(TRAY_RULES.dcTrayWidth)}, tray to walkway {mm(TRAY_RULES.trayToWalkway)}, walkway {mm(TRAY_RULES.walkwayWidth)}, walkway to module {mm(TRAY_RULES.walkwayToModuleMin)} to {mm(TRAY_RULES.walkwayToModuleMax)}. One tray per inverter, no crossings; into a room over the door head, never through a roof.</div>
      </Section>

      <Section code="RC5" title="Strings and MPPTs">
        <Num label="Modules per string" unit="" value={st.stringing.N} step={1} onChange={(v) => upd({ stringing: { ...st.stringing, N: Math.max(1, Math.round(v)) } })} />
        <Sel label="Stringing" value={st.stringing.mode} onChange={(v) => upd({ stringing: { ...st.stringing, mode: v } })} options={[{ value: "zigzag", label: "Zig-zag across two rows" }, { value: "row", label: "Single row" }]} />
        <NumNull label="Coldest ambient" unit="°C" value={st.temps.lo} onChange={(v) => upd({ temps: { ...st.temps, lo: v } })} />
        <NumNull label="Hottest ambient" unit="°C" value={st.temps.hi} onChange={(v) => upd({ temps: { ...st.temps, hi: v } })} />
        <div className="readout" style={{ width: "100%" }}>
          {work.counts.strings} strings over {work.counts.inverters} inverter{work.counts.inverters === 1 ? "" : "s"}; {work.counts.strung} of {work.counts.modules} modules strung{work.leftover.length ? `, ${work.leftover.length} left over` : ""}.
          Each string goes to the inverter whose tray its axis meets first. Cold Voc and hot Vmp are the String Sizing tab's own (roof mount, +35 K): extremes never averaged.
        </div>
        <Rows cols={[
          { key: "inv", label: "Inverter", render: (r) => r.inv }, { key: "mppt", label: "MPPT", render: (r) => r.mppt },
          { key: "strings", label: "Strings", render: (r) => r.strings }, { key: "N", label: "Mods/str", render: (r) => r.N ?? "mixed" },
          { key: "imp", label: "Imp A", render: (r) => f2(r.imp, 1) }, { key: "isc", label: "Isc A", render: (r) => f2(r.isc, 1) },
          { key: "vmp", label: "Vmp STC V", render: (r) => f2(r.vmpStc, 0) }, { key: "vocc", label: "Voc cold V", render: (r) => f2(r.vocCold, 0) }, { key: "vmph", label: "Vmp hot V", render: (r) => f2(r.vmpHot, 0) },
        ]} rows={mppRows} keyOf={(r) => `${r.inv}-${r.mppt}`} min={560} empty="No strings yet: place modules, an inverter and its DC tray." />
      </Section>

      <Section code="RC6" title="Cables">
        <Num label="DC cable" unit="mm²" value={st.dcArea} step={1} onChange={(v) => upd({ dcArea: v })} />
        <Sel label="AC conductor" value={st.ac.material} onChange={(v) => upd({ ac: { ...st.ac, material: v } })} options={[{ value: "Al", label: "Aluminium" }, { value: "Cu", label: "Copper" }]} />
        <Num label="AC size per phase" unit="mm²" value={st.ac.area} step={1} onChange={(v) => upd({ ac: { ...st.ac, area: v } })} />
        <Num label="AC volt drop limit" unit="%" value={st.ac.maxPct} step={0.5} onChange={(v) => upd({ ac: { ...st.ac, maxPct: v } })} />
        <Num label="Cable spares" unit="%" value={st.sparesPct} step={1} onChange={(v) => upd({ sparesPct: v })} />
        <Rows cols={SCHEDULE_HEAD.map((h, i) => ({ key: String(i), label: h, render: (r) => r[i] }))} rows={sch} keyOf={(r) => r[0]} empty="No cables yet." />
        <div className="readout" style={{ width: "100%" }}>
          Each pole leaves its end module along the string axis to the <b>first</b> point that line meets its own inverter's tray, then the tray centreline in 3D, then the drop: down the wall in the gap beside the unit, under it at floor + 0.3 m, up into the connectors. The - also returns along the string. Joining at the "shortest" point instead sent cables straight across a roof and over a parapet on the reference project.
          {work.longestAc ? <><br />AC: longest run {work.longestAc.length.toFixed(1)} m ({work.longestAc.via}){work.longestAc.vd?.ok ? `, volt drop ${work.longestAc.vd.pct.toFixed(2)}% at ${work.longestAc.current.toFixed(0)} A with ${st.ac.area} mm² ${st.ac.material} per phase` : ""}. PE: {work.pe?.rule}{work.pe?.size ? `, so ${work.pe.size} mm²` : ""}.</> : null}
        </div>
      </Section>

      <Section code="RC7" title="Bill of materials (quantities, no prices)">
        <Rows cols={[{ key: "g", label: "Group", render: (l) => l.group }, { key: "i", label: "Item", render: (l) => l.item }, { key: "q", label: "Qty", render: (l) => `${l.qty} ${l.unit}` }, { key: "h", label: "How", render: (l) => l.how }]} rows={bom.lines} keyOf={(l) => l.item} min={520} empty="Nothing to count yet." />
        <div className="readout" style={{ width: "100%" }}>{bomHeadline(bom)} The same figures go on the drawing and in the title block. Not included: {bom.exclusions.join(" ")}</div>
      </Section>

      <Section code="RC8" title="Export">
        <Sel label="Layer prefix" value={st.prefix} onChange={(v) => upd({ prefix: v })} options={[{ value: "PVH - ", label: "PVH - " }, { value: "SOV - ", label: "SOV - " }, { value: "PV - ", label: "PV - " }]} />
        <button className="btn primary" onClick={() => { const { ex } = runExport(); if (ex.integrity.ok) download(`${srcName || "rooftop"}_pvhub.dxf`, ex.text, "application/dxf"); }}>Download DXF</button>
        <button className="btn" onClick={() => download(`${srcName || "rooftop"}_schedule.csv`, scheduleCsv(work, design, { sparesPct: st.sparesPct }), "text/csv")}>Cable schedule (CSV)</button>
        <button className="btn" onClick={() => download(`${srcName || "rooftop"}_bom.csv`, rooftopBomCsv(bom, { project: srcName }), "text/csv")}>BOM (CSV)</button>
        <button className="btn" onClick={runExport}>Run the audit</button>
        {lastExport && (
          <div className="readout" style={{ width: "100%" }}>
            {integritySummary(lastExport.integrity)} {lastExport.integrity.ok ? "" : <b style={{ color: "#ff8a80" }}>The DXF was not downloaded: AutoCAD would refuse it. </b>}
            {lastExport.notes.join(" ")} {lastExport.skipped.length ? `Left in place: ${lastExport.skipped.join("; ")}.` : ""}
            {lastExport.diff ? ` Against the working copy: ${lastExport.diff.added.length} added, ${lastExport.diff.removed.length} removed, ${lastExport.diff.changed.length} changed, all on ${st.prefix}* layers or roofs this tool drew.` : ""}
          </div>
        )}
        {audit && (
          <div className="readout" style={{ width: "100%", borderLeft: `3px solid ${audit.pass ? "#3fb457" : "#d4564f"}` }}>
            <b>Audit, re-derived from the saved drawing alone: {audit.pass ? "PASS" : `${audit.failures.length} failure${audit.failures.length === 1 ? "" : "s"}`}.</b> {audit.info.join(" ")}
            {audit.failures.slice(0, 20).map((f, i) => <div key={i} style={{ color: "#ff8a80" }}>✕ {f}</div>)}
          </div>
        )}
        <div className="readout" style={{ width: "100%" }}>Everything goes on {st.prefix}* layers; PVcase and architect layers are touched only by flush and merge, which you ask for. Strings and filled modules are polylines in their roof plane, so they stay editable; paths over several levels are 3D polylines. Labels read upright in the view chosen above. The DXF is only offered when the integrity check passes.</div>
      </Section>
    </div>
  );

  return (
    <Page wide>
      <div className="tbl" style={{ marginBottom: 10 }}>ROOFTOP CAD — PVCASE ROOFMOUNT IN, AUTOCAD AND PVCASE OUT</div>
      {narrow ? (<>{canvas}<div style={{ marginTop: 12 }}>{panel}</div></>) : (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.55fr) minmax(360px, 1fr)", gap: 16, alignItems: "start" }}>
          <div style={{ position: "sticky", top: 0 }}>{canvas}</div>
          {panel}
        </div>
      )}
    </Page>
  );
}

/* A number that may be blank: blank means "not entered", never zero. */
function NumNull({ label, unit, value, onChange, placeholder = "not entered" }) {
  const [draft, setDraft] = useState(value == null ? "" : String(value));
  useEffect(() => { if ((value == null && draft !== "") || (value != null && Number(draft) !== value)) setDraft(value == null ? "" : String(value)); }, [value]);
  return (
    <label className="fld">
      <span className="fld-l">{label}</span>
      <span className="fld-box">
        <input type="number" value={draft} placeholder={placeholder} onChange={(e) => { const s = e.target.value; setDraft(s); if (s === "") onChange(null); else if (Number.isFinite(Number(s))) onChange(Number(s)); }} />
        {unit ? <span className="fld-u">{unit}</span> : null}
      </span>
    </label>
  );
}
