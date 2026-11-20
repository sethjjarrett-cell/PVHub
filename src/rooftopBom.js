/* The rooftop bill of materials and the per-string cable schedule: quantities measured off the
 * worked design, no prices. The same refusal as bom.js and the costing tool, for the same reason:
 * a plausible unit rate gets quoted and then cited.
 *
 * Every figure is a length or a count off the 3D model (cable and tray lengths include the drops
 * and the climbs over parapets), and the same numbers go on the drawing, in the BOM and in the
 * title block, from this one function, so the three cannot disagree. The spares allowance on
 * cable is an input and is stated on every line it touches. ASCII on the way out. No React.
 */
import { asciify } from "./bom.js";
import { length3d, length2d, trayGraph } from "./rooftopRoutes.js";

export const ROOFTOP_BOM_EXCLUSIONS = [
  "Mounting system and ballast or fixings: they follow the structural engineer's design, not the module count.",
  "Module-to-module jumpers that are the modules' own leads (jumper extensions across gaps are listed).",
  "Earthing and bonding of frames and trays, lightning protection, and surge protection devices.",
  "Distribution board works at the tie-in point, metering, and any upstream reinforcement.",
  "Builder's work beyond the penetrations listed: making good, scaffolding, crane hire.",
  "Prices of any kind.",
];

const r1 = (x) => Math.round(x * 10) / 10;
const up10 = (x) => Math.ceil(x / 10) * 10;

/* Horizontal bends: plan direction changes over 10 degrees. Vertical bends: two at every step. */
function bends(pts) {
  let h = 0, v = 0;
  const plan = pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 1e-6);
  for (let i = 1; i + 1 < plan.length; i++) {
    const a = plan[i - 1], b = plan[i], c = plan[i + 1];
    const d1 = Math.atan2(b.y - a.y, b.x - a.x), d2 = Math.atan2(c.y - b.y, c.x - b.x);
    let t = Math.abs(d2 - d1); if (t > Math.PI) t = 2 * Math.PI - t;
    if (t > (10 * Math.PI) / 180) h++;
  }
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-6 && Math.abs(a.z - b.z) > 0.05) v += 2;
  }
  return { h, v };
}

export function rooftopBom(design, work, { sparesPct = 5 } = {}) {
  const lines = [], missing = [], assumptions = [];
  const add = (group, item, qty, unit, how, spec = null) => lines.push({ group, item, qty, unit, how, spec });
  const mod = design.module || {};
  const nMod = (design.modules || []).length;
  if (nMod) add("Array", "PV modules", nMod, "off", "counted off the drawing", mod.model ? `${mod.model}${mod.pmax ? `, ${mod.pmax} Wp` : ""}` : null);
  else missing.push("modules: none placed");
  if (work.leftover.length) assumptions.push(`${work.leftover.length} modules are on no string as drawn; they are in the module count.`);
  const nInv = (design.inverters || []).length;
  if (nInv) add("Inverters", "Inverters", nInv, "off", "placed on the drawing", design.spec?.model || null);
  // DC cable
  const plus = work.cables.reduce((s, c) => s + c.lengths.plus, 0), minus = work.cables.reduce((s, c) => s + c.lengths.minus, 0);
  if (work.cables.length) {
    const f = 1 + sparesPct / 100;
    add("DC cable", "DC string cable, + (red)", up10(plus * f), "m", `${r1(plus)} m measured in 3D over ${work.cables.length} strings, + ${sparesPct}% spares, rounded up to 10 m`, `${design.dcArea ?? 6} mm² solar cable, red`);
    add("DC cable", "DC string cable, - (black)", up10(minus * f), "m", `${r1(minus)} m measured in 3D, + ${sparesPct}% spares, rounded up to 10 m`, `${design.dcArea ?? 6} mm² solar cable, black`);
    add("DC cable", "DC connector pairs at the array end", work.cables.length * 2, "pairs", "one + and one - per string, string cable to module lead");
    add("DC cable", "DC connector pairs at the inverter", work.cables.length * 2, "pairs", "one + and one - per string, into the inverter's DC inputs");
    const jumpers = work.strings.reduce((s, x) => s + (x.jumpers || 0), 0);
    if (jumpers) add("DC cable", "Jumper extensions across gaps in a row", jumpers, "off", "one per jump longer than 1.5 module pitches in a string");
  }
  // trays
  const trays = design.trays || [];
  const by = new Map();
  for (const t of trays) {
    const t3 = work.trays3d.find((x) => x.id === t.id)?.points || [];
    const k = `${t.kind} ${Math.round(t.width * 1000)}`;
    const L = length3d(t3);
    const b = bends(t3);
    const e = by.get(k) || { kind: t.kind, width: t.width, L: 0, plan: 0, h: 0, v: 0 };
    e.L += L; e.plan += length2d(t3); e.h += b.h; e.v += b.v;
    by.set(k, e);
  }
  for (const [, e] of by) {
    add("Containment", `${e.kind} cable tray ${Math.round(e.width * 1000)} mm`, r1(e.L), "m", `3D centreline length, ${r1(e.L - e.plan)} m of it vertical (steps, parapets, drops off roof edges)`);
    if (e.h) add("Containment", `${e.kind} tray horizontal bends, ${Math.round(e.width * 1000)} mm`, e.h, "off", "plan turns over 10 degrees");
    if (e.v) add("Containment", `${e.kind} tray vertical bends, ${Math.round(e.width * 1000)} mm`, e.v, "off", "two at every change of level");
  }
  // tees: nodes of degree 3+ in each inverter's network
  let tees = 0;
  for (const inv of design.inverters || []) {
    const g = trayGraph(trays.filter((t) => t.kind === "DC" && t.inverter === inv.id));
    const deg = new Array(g.nodes.length).fill(0);
    for (const e of g.edges) { deg[e.a]++; deg[e.b]++; }
    tees += deg.filter((d) => d >= 3).length;
  }
  if (tees) add("Containment", "Tray tees", tees, "off", "junctions where one inverter's trays join");
  // parapet crossings, penetrations
  let parapetX = 0;
  for (const t of trays) {
    const t3 = work.trays3d.find((x) => x.id === t.id)?.points || [];
    for (const p of design.parapets || []) {
      if (t3.some((q) => work.surface.heightAt(q.x, q.y)?.id === p.id)) parapetX++;
    }
  }
  if (parapetX) add("Containment", "Parapet crossings (tray over)", parapetX, "off", "one per tray per parapet it climbs");
  let pens = 0;
  for (const t of trays) for (const r of design.rooms || []) {
    const n = t.line.length;
    for (let i = 0; i + 1 < n; i++) {
      const a = t.line[i], b = t.line[i + 1];
      for (let k = 0; k < r.outline.length; k++) {
        const p = r.outline[k], q = r.outline[(k + 1) % r.outline.length];
        const d = (b.x - a.x) * (q.y - p.y) - (b.y - a.y) * (q.x - p.x);
        if (Math.abs(d) < 1e-12) continue;
        const s = ((p.x - a.x) * (q.y - p.y) - (p.y - a.y) * (q.x - p.x)) / d, u = ((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / d;
        if (s >= 0 && s <= 1 && u >= 0 && u <= 1) pens++;
      }
    }
  }
  if (pens) add("Builder's work", "Wall penetrations with fire stopping", pens, "off", "one where each tray enters a room over its door head");
  const walks = design.walkways || [];
  if (walks.length) {
    const L = walks.reduce((s, w) => s + length2d(w.line), 0);
    add("Access", "Walkway", r1(L), "m", `${walks.length} run${walks.length === 1 ? "" : "s"}, ${r1(walks.reduce((s, w) => s + length2d(w.line) * w.width, 0))} m² in all`);
  }
  // AC
  if (work.ac.length) {
    const L = work.ac.reduce((s, a) => s + a.length, 0);
    const cpp = design.spec?.ac?.conductorsPerPhase ?? 1;
    const f = 1 + sparesPct / 100;
    add("AC cable", `AC cable, single-core ${design.ac?.area ?? "?"} mm² ${design.ac?.material ?? ""}`, up10(L * 3 * cpp * f), "m", `${work.ac.length} run${work.ac.length === 1 ? "" : "s"}, ${r1(L)} m of route x 3 phases x ${cpp} per phase, + ${sparesPct}% spares`);
    if (work.pe?.size) add("AC cable", `Protective conductor ${work.pe.size} mm² ${design.ac?.peMaterial || "Cu"}`, up10(L * f), "m", work.pe.rule);
    const floor = work.ac.filter((a) => a.via === "floor trunking").reduce((s, a) => s + length2d(a.points.filter((p) => p.z < (a.points[0].z + 0.01) && p.z < 0.2)), 0);
    if (floor > 0) add("Containment", "Floor trunking (AC)", r1(floor), "m", "AC runs to a board in the same room");
  }
  if (!mod.pmax) missing.push("module power: no datasheet entered");
  return { lines, missing, assumptions, exclusions: ROOFTOP_BOM_EXCLUSIONS, totals: { plus, minus, modules: nMod, strings: work.cables.length, kwp: mod.pmax ? (nMod * mod.pmax) / 1000 : null }, sparesPct };
}

/* One line for the drawing and the title block: the same figures as the BOM. */
export function bomHeadline(b) {
  const t = b.totals;
  return `${t.modules} modules${t.kwp ? ` (${t.kwp.toFixed(1)} kWp)` : ""}, ${t.strings} strings. DC cable drawn per string: + ${Math.round(t.plus)} m, - ${Math.round(t.minus)} m (3D, before ${b.sparesPct}% spares).`;
}

const csv = (rows) => rows.map((r) => r.map((v) => { const s = asciify(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\r\n") + "\r\n";

export function rooftopBomCsv(b, meta = {}) {
  const rows = [["Rooftop bill of materials", meta.project || ""], ["Quantities only, no prices"], [], ["Group", "Item", "Quantity", "Unit", "Specification", "How it was derived"]];
  for (const l of b.lines) rows.push([l.group, l.item, l.qty, l.unit, l.spec || "", l.how]);
  if (b.assumptions.length) { rows.push([], ["Assumptions"]); for (const a of b.assumptions) rows.push([a]); }
  if (b.missing.length) { rows.push([], ["Missing"]); for (const m of b.missing) rows.push([m]); }
  rows.push([], ["Excluded by scope"]); for (const x of b.exclusions) rows.push([x]);
  rows.push([], [bomHeadline(b)]);
  return csv(rows);
}

/* The per-string schedule: + and - separately, the return along the modules, string end to
 * tray, tray plus drop; totals per inverter and for the site. Lengths are geometric (3D). */
export const SCHEDULE_HEAD = ["String", "Inverter", "MPPT", "Modules", "+ cable (m)", "- cable (m)", "Total both poles (m)", "- return along modules (m)", "String end to tray (m)", "Tray + drop (m)", "Volt drop (%)"];
export function scheduleRows(work, design) {
  const lab = (id) => design.inverters.find((i) => i.id === id)?.label || id;
  const rows = work.cables.map((c) => [c.string, lab(c.inverter), c.mppt, c.modules, r1(c.lengths.plus), r1(c.lengths.minus), r1(c.lengths.plus + c.lengths.minus), r1(c.lengths.returnAlong), r1(c.lengths.toTray), r1(c.lengths.trayAndDrop), c.vd == null ? "" : c.vd.toFixed(2)]);
  rows.sort((a, b) => String(a[1]).localeCompare(String(b[1])) || a[2] - b[2] || String(a[0]).localeCompare(String(b[0])));
  return rows;
}
export function scheduleCsv(work, design, { sparesPct = 5 } = {}) {
  const rows = scheduleRows(work, design);
  const out = [SCHEDULE_HEAD, ...rows, []];
  const invs = [...new Set(rows.map((r) => r[1]))];
  for (const k of invs) {
    const mine = rows.filter((r) => r[1] === k);
    out.push([`${k} TOTAL`, "", "", `${mine.length} strings`, r1(mine.reduce((s, r) => s + r[4], 0)), r1(mine.reduce((s, r) => s + r[5], 0)), r1(mine.reduce((s, r) => s + r[6], 0))]);
  }
  const P = rows.reduce((s, r) => s + r[4], 0), M = rows.reduce((s, r) => s + r[5], 0);
  out.push(["SITE TOTAL", "", "", `${rows.length} strings`, r1(P), r1(M), r1(P + M)]);
  out.push([`SITE TOTAL +${sparesPct}% (ordering)`, "", "", "", up10(P * (1 + sparesPct / 100)), up10(M * (1 + sparesPct / 100)), up10((P + M) * (1 + sparesPct / 100))]);
  out.push(["Geometric lengths from the 3D drawing. Spares as stated. Module-to-module jumpers are the modules' own leads and are not included."]);
  return csv(out);
}
