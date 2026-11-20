/* An audit of an exported rooftop drawing, re-derived from the saved file alone.
 *
 * It does not call the generator: it reads modules, strings, cables, trays and inverters back out
 * of the DXF and checks them against each other and against the schedule CSV and the BOM line
 * written beside them. If the generator has a bug, the audit should not share it. The reference
 * project's own audit had bugs of its own on the first run (matching by rounded coordinates gave a
 * false failure), so matching here is by distance, never by rounded value.
 *
 *  - every module is on exactly one string, and no string skips a module across a gap;
 *  - every string has one + and one - cable, on its inverter's layer, red for + and black for -,
 *    starting at the right end module and ending at that inverter's connectors;
 *  - no cable runs more than 0.5 m along another inverter's tray;
 *  - each cable's length matches the schedule; - minus + is the run back along the string;
 *  - the schedule's totals are the sums of its rows, and the BOM line quotes the drawing's totals;
 *  - file integrity passes.
 * Failures name the entity handle. No React.
 */
import { parseDxfDoc, DxfDoc, lwPoints, polyVertices } from "./dxfDoc.js";
import { checkIntegrity } from "./dxfIntegrity.js";
import { insertCorners } from "./pvcaseRoof.js";
import { pointInPolygon } from "./roofGeom.js";
import { APP, layersFor, readTag } from "./rooftopExport.js";

const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const L3 = (p) => p.reduce((s, q, i) => (i ? s + Math.hypot(q.x - p[i - 1].x, q.y - p[i - 1].y, q.z - p[i - 1].z) : 0), 0);

function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.length) { rows.push([]); continue; }
    const out = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch;
    }
    out.push(cur); rows.push(out);
  }
  return rows;
}

export function auditRooftop(input, { prefix = "PVH - ", scheduleText = null, moduleLayers = ["PVcaseRM Modules"] } = {}) {
  const doc = typeof input === "string" || input instanceof Uint8Array ? parseDxfDoc(input) : input;
  const LY = layersFor(prefix);
  const fail = [], info = [];
  const F = (msg, h = null) => fail.push(h ? `${msg} [${h}]` : msg);
  const ents = doc.entities();
  // modules: PVcase INSERTs and our filled outlines
  const mods = [];
  for (const r of ents) {
    const l = doc.get(r, 8);
    if (moduleLayers.includes(l) && r.t[0][1] === "INSERT") {
      const c = insertCorners(doc, r);
      if (c) mods.push({ h: DxfDoc.handleOf(r), c: { x: c.reduce((s, p) => s + p.x, 0) / c.length, y: c.reduce((s, p) => s + p.y, 0) / c.length } });
    } else if (l === LY.modules && r.t[0][1] === "LWPOLYLINE") {
      const w = lwPoints(doc, r).wcs;
      mods.push({ h: DxfDoc.handleOf(r), c: { x: w.reduce((s, p) => s + p.x, 0) / w.length, y: w.reduce((s, p) => s + p.y, 0) / w.length } });
    }
  }
  const nearMod = (p, tol = 0.02) => mods.filter((m) => d2(m.c, p) < tol);
  // inverters and their connector points
  const invs = new Map();
  for (const r of ents) if (doc.get(r, 8) === LY.inv && r.t[0][1] === "LWPOLYLINE") {
    const t = readTag(doc, r);
    if (t.inverter) invs.set(t.inverter, { h: DxfDoc.handleOf(r), x: Number(t.connectorX), y: Number(t.connectorY), z: Number(t.connectorZ) });
  }
  // strings
  const strings = [];
  const onString = new Map();
  for (const r of ents) {
    const l = doc.get(r, 8) || "";
    if (!l.startsWith(`${prefix}Strings `) || r.t[0][1] !== "LWPOLYLINE") continue;
    const inv = l.slice(`${prefix}Strings `.length);
    const t = readTag(doc, r);
    const P = lwPoints(doc, r).wcs;
    const h = DxfDoc.handleOf(r);
    const hit = [];
    for (const p of P) {
      const n = nearMod(p);
      if (n.length !== 1) F(`string ${t.string || h}: a vertex is not on exactly one module centre`, h);
      else hit.push(n[0].h);
    }
    if (new Set(hit).size !== hit.length) F(`string ${t.string || h}: visits a module twice`, h);
    for (let i = 0; i + 1 < P.length; i++) {
      const s = d2(P[i], P[i + 1]);
      if (s < 1.0) F(`string ${t.string || h}: two vertices closer than a module pitch`, h);
      else if (s > 2.4) {
        const a = P[i], b = P[i + 1];
        const skipped = mods.some((m) => {
          if (d2(m.c, a) < 0.1 || d2(m.c, b) < 0.1) return false;
          const ab = { x: b.x - a.x, y: b.y - a.y }, L2 = ab.x * ab.x + ab.y * ab.y;
          const tt = Math.max(0, Math.min(1, ((m.c.x - a.x) * ab.x + (m.c.y - a.y) * ab.y) / L2));
          return Math.hypot(m.c.x - a.x - tt * ab.x, m.c.y - a.y - tt * ab.y) < 0.3;
        });
        if (skipped) F(`string ${t.string || h}: skips a module`, h);
      }
    }
    for (const m of hit) onString.set(m, (onString.get(m) || 0) + 1);
    strings.push({ h, label: t.string, inv, P, n: P.length });
  }
  const unstrung = mods.filter((m) => !onString.has(m.h));
  if (unstrung.length) F(`${unstrung.length} of ${mods.length} modules are on no string`);
  const twice = [...onString.values()].filter((v) => v > 1).length;
  if (twice) F(`${twice} modules are on more than one string`);
  // trays per inverter
  const trays = [];
  for (const r of ents) if (doc.get(r, 8) === LY.dcTray && r.t[0][1] === "POLYLINE") {
    const t = readTag(doc, r);
    trays.push({ inv: t.inverter, poly: polyVertices(doc, r).verts.map((v) => ({ x: v.x, y: v.y })) });
  }
  // cables
  const lens = new Map();
  let nCab = 0;
  for (const r of ents) {
    const l = doc.get(r, 8) || "";
    if (!l.startsWith(`${prefix}DC Cable `)) continue;
    nCab++;
    const inv = l.slice(`${prefix}DC Cable `.length);
    const h = DxfDoc.handleOf(r);
    if (r.t[0][1] !== "POLYLINE" || !(doc.getNum(r, 70, 0) & 8)) { F(`unexpected ${r.t[0][1]} on ${l}`, h); continue; }
    const p = polyVertices(doc, r).verts;
    if (p.some((q) => ![q.x, q.y, q.z].every(Number.isFinite))) { F(`cable ${h}: a non-finite coordinate`, h); continue; }
    const ends = [];
    for (const s of strings) { ends.push({ s, pole: "+", at: s.P[0] }, { s, pole: "-", at: s.P[s.P.length - 1] }); }
    const best = ends.reduce((m, e) => { const d = d2(e.at, p[0]); return !m || d < m.d ? { ...e, d } : m; }, null);
    if (!best || best.d > 0.01) { F(`cable ${h} on ${l} does not start on a string end`, h); continue; }
    const tag = readTag(doc, r);
    if (best.s.inv !== inv) F(`cable ${h} on ${inv}'s layer belongs to a string of ${best.s.inv}`, h);
    const colour = doc.getNum(r, 62, null);
    if ((colour === 1) !== (best.pole === "+")) F(`cable ${h}: colour does not match polarity ${best.pole}`, h);
    if (tag.pole && tag.pole !== best.pole) F(`cable ${h}: tagged ${tag.pole} but starts at the ${best.pole} end`, h);
    const key = best.s.h;
    if (!lens.has(key)) lens.set(key, {});
    if (lens.get(key)[best.pole] != null) F(`string ${best.s.label}: two ${best.pole} cables`, h);
    lens.get(key)[best.pole] = L3(p);
    const c = invs.get(inv);
    const last = p[p.length - 1];
    if (!c || Math.hypot(last.x - c.x, last.y - c.y) > 0.05 || Math.abs(last.z - c.z) > 0.05) F(`cable ${h}: does not end at ${inv}'s connectors`, h);
    // along another inverter's tray
    let along = 0;
    for (let i = 0; i + 1 < p.length; i++) {
      const a = p[i], b = p[i + 1], L = d2(a, b), n = Math.max(1, Math.ceil(L / 0.1));
      for (let k = 0; k < n; k++) {
        const m = { x: a.x + ((k + 0.5) / n) * (b.x - a.x), y: a.y + ((k + 0.5) / n) * (b.y - a.y) };
        const own = trays.some((t) => t.inv === inv && pointInPolygon(m, t.poly));
        if (!own && trays.some((t) => t.inv !== inv && pointInPolygon(m, t.poly))) along += L / n;
      }
    }
    if (along > 0.5) F(`cable ${h} (${inv}) runs ${along.toFixed(1)} m along another inverter's tray`, h);
  }
  for (const s of strings) {
    const l = lens.get(s.h) || {};
    if (l["+"] == null || l["-"] == null) F(`string ${s.label}: does not have both a + and a - cable`, s.h);
    else {
      const span = d2(s.P[0], s.P[s.P.length - 1]);
      if (!(span - 1.5 < l["-"] - l["+"] && l["-"] - l["+"] < span + 1.5)) F(`string ${s.label}: - minus + (${(l["-"] - l["+"]).toFixed(1)} m) is not the run back along the string (${span.toFixed(1)} m)`, s.h);
    }
  }
  // schedule
  let P = 0, M = 0;
  for (const v of lens.values()) { P += v["+"] || 0; M += v["-"] || 0; }
  if (scheduleText) {
    const rows = parseCsv(scheduleText);
    const data = rows.filter((r) => r.length > 9 && strings.some((s) => s.label === r[0]));
    if (data.length !== strings.length) F(`${data.length} strings in the schedule, ${strings.length} on the drawing`);
    for (const r of data) {
      const s = strings.find((x) => x.label === r[0]);
      const l = lens.get(s.h) || {};
      if (Math.abs(Number(r[4]) - (l["+"] ?? NaN)) > 0.06 || Math.abs(Number(r[5]) - (l["-"] ?? NaN)) > 0.06) F(`schedule row ${r[0]}: + ${r[4]} / - ${r[5]} m against ${l["+"]?.toFixed(2)} / ${l["-"]?.toFixed(2)} m on the drawing`);
      if (Number(r[3]) !== s.n) F(`schedule row ${r[0]}: ${r[3]} modules, the drawing has ${s.n}`);
    }
    const site = rows.find((r) => r[0] === "SITE TOTAL");
    if (!site) F("schedule has no SITE TOTAL row");
    else {
      const sp = data.reduce((t, r) => t + Number(r[4]), 0), sm = data.reduce((t, r) => t + Number(r[5]), 0);
      if (Math.abs(sp - Number(site[4])) > 0.5 || Math.abs(sm - Number(site[5])) > 0.5) F("schedule SITE TOTAL is not the sum of its rows");
      if (Math.abs(Number(site[4]) - P) > 1 || Math.abs(Number(site[5]) - M) > 1) F(`schedule totals + ${site[4]} / - ${site[5]} m against + ${P.toFixed(1)} / - ${M.toFixed(1)} m on the drawing`);
    }
  }
  const bomLine = ents.filter((r) => doc.get(r, 8) === LY.bom && r.t[0][1] === "TEXT").map((r) => doc.get(r, 1)).find((t) => /drawn per string/i.test(t || ""));
  if (!bomLine) F("no BOM line on the drawing");
  else if (!bomLine.includes(`+ ${Math.round(P)} m`) || !bomLine.includes(`- ${Math.round(M)} m`)) F(`BOM line "${bomLine}" does not quote the drawing's + ${Math.round(P)} m / - ${Math.round(M)} m`);
  const integ = checkIntegrity(doc);
  if (!integ.ok) F(`file integrity: ${integ.errors.length} errors, first: ${integ.errors[0].msg}`);
  info.push(`${strings.length} strings, ${mods.length} modules, ${nCab} cable polylines, + ${P.toFixed(1)} m / - ${M.toFixed(1)} m`);
  return { pass: fail.length === 0, failures: fail, info, totals: { plus: P, minus: M, strings: strings.length, modules: mods.length, cables: nCab } };
}
