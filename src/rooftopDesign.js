/* One rooftop design, worked through: the surface, the strings, the inverters and MPPTs, every
 * cable, every check. The tab calls this; the exporter, the BOM and the audit read its result.
 * Nothing here is stored, it is derived from the design state on every call: a cable is never
 * edited, only re-derived, so it cannot drift from the strings and trays it follows.
 *
 * design {
 *   frame { origin {E,N}, rotDeg }, viewDeg,
 *   roofs [{ id, label, outline, plane, offsets, pvcase }], parapets [...], zones [...],
 *   rooms [{ id, label, outline, floorZ, doors: [{a, b}], status, ceilingZ }],
 *   modules [{ id, roofId, corners (3D), centre }]   from PVcase, or from a fill
 *   module { model, pmax, voc, vmp, isc, imp, bVoc, bVmp, length, width, source }
 *   temps { lo, hi, source }
 *   spec   (an INVERTER_PRESETS entry or one typed in)
 *   inverters [{ id, label, at, faceDeg, roomId, zBottom, db }], dbs [{ id, label, at, roomId, entryZ }]
 *   trays [{ id, label, inverter, kind: 'DC'|'AC', width, line, tier }], walkways [{ id, line, width }]
 *   stringing { N, mode }
 *   ac { material, area, tempC, cosPhi, voltage }
 * }
 * No React.
 */
import { makeFrame } from "./roofModel.js";
import { routeSurface, reachableInverters, checkTrays, checkInverters, stringCables, acRoute, acVoltDrop, dcVoltDrop, peSize, clearanceEnvelopes, trayCentre3d } from "./rooftopRoutes.js";
import { formAllStrings, orderStrings, assignInverters, allocateMppt, checkMppts, stringLabel } from "./rooftopStrings.js";

/* Give each string to the inverter whose tray its axis meets nearest, while that inverter has
 * MPPT inputs left; a string no tray lines up with is reported, never sent the long way round.
 * An explicit design.assign { stringId | roofId: inverterId } overrides. */
export function assignByReach(strings, design, spec) {
  const cap = spec.nMppt * spec.maxStringsPerMppt;
  const used = new Map();
  const out = [], unplaced = [];
  for (const s of strings) {
    const forced = design.assign?.[s.roofId];
    const opts = forced ? [{ inverter: forced }] : reachableInverters(s.cols, design);
    const pick = opts.find((o) => (used.get(o.inverter) || 0) < cap);
    if (!pick) { unplaced.push(s); continue; }
    used.set(pick.inverter, (used.get(pick.inverter) || 0) + 1);
    out.push({ ...s, inverter: pick.inverter });
  }
  if (unplaced.length && !out.length) {
    const fb = assignInverters(strings, design.inverters, spec);
    return fb.ok ? { ...fb, note: "no string lines up with any tray yet: strings shared out in numbering order" } : fb;
  }
  return { ok: true, strings: out, unplaced };
}

export function workDesign(design) {
  const frame = makeFrame(design.frame || {});
  const findings = [];
  const surface = routeSurface(design);
  const spec = design.spec;
  const modules = design.modules || [];
  const roomOf = (id) => (design.rooms || []).find((r) => r.id === id) || null;
  for (const r of design.rooms || []) if (r.floorZ == null) findings.push({ severity: "error", rule: "level", ids: [r.id], msg: `${r.label || r.id} has no floor level. Enter it: inverter and DB rooms are often at ground level inside the building, not at roof level, and the trays and drops depend on it` });
  for (const p of design.parapets || []) if (p.status !== "surveyed") findings.push({ severity: "assumption", rule: "parapet", ids: [p.id], msg: `Parapet ${p.label || p.id}: ${p.heightAboveRoof ?? 0.5} m above the higher roof is assumed until surveyed` });
  // strings
  const N = design.stringing?.N;
  const formed = formAllStrings(modules, frame, { N, mode: design.stringing?.mode || "zigzag", along: design.module?.length ?? 2.278, across: design.module?.width ?? 1.134 });
  for (const n of formed.notes) findings.push({ severity: "info", rule: "stringing", msg: n });
  const ordered = orderStrings(formed.strings, frame);
  let strings = [];
  const mppt = {};
  if (spec && (design.inverters || []).length && ordered.length) {
    const a = assignByReach(ordered, design, spec);
    if (!a.ok) findings.push({ severity: "error", rule: "capacity", msg: a.reason });
    else {
      if (a.note) findings.push({ severity: "warning", rule: "assignment", msg: a.note });
      for (const s of a.unplaced || []) findings.push({ severity: "error", rule: "assignment", msg: `A string of ${s.cols.flat().length} modules lines up with no inverter's tray that has an input free` });
      for (const inv of design.inverters) {
        const mine = a.strings.filter((s) => s.inverter === inv.id);
        const al = allocateMppt(mine, spec);
        if (!al.ok) { findings.push({ severity: "error", rule: "mppt", ids: [inv.id], msg: `${inv.label || inv.id}: ${al.reason}` }); continue; }
        const labelled = al.strings.map((s) => ({ ...s, label: stringLabel(inv.label || inv.id, s.mppt, s.index), id: stringLabel(inv.label || inv.id, s.mppt, s.index) }));
        strings.push(...labelled);
        const ch = checkMppts(labelled, design.module, spec, design.temps, { invLabel: inv.label || inv.id });
        mppt[inv.id] = ch;
        findings.push(...ch.findings.map((f) => ({ ...f, ids: [inv.id] })));
      }
    }
  }
  // DC cables
  const cables = [];
  for (const s of strings) {
    const inv = design.inverters.find((i) => i.id === s.inverter);
    const trays = (design.trays || []).filter((t) => t.kind === "DC" && t.inverter === inv.id);
    const c = stringCables({ cols: s.cols, inv, spec, room: roomOf(inv.roomId), trays, surface });
    if (!c.ok) { findings.push({ severity: "error", rule: "dc-route", ids: [s.id], msg: `${s.label}: ${c.reason}` }); continue; }
    s.order = c.order;
    const vd = dcVoltDrop({ current: design.module?.imp ?? 0, loopLength: c.lengths.plus + c.lengths.minus, area: design.dcArea ?? 6, voltage: s.cols.flat().length * (design.module?.vmp ?? 0) });
    cables.push({ string: s.id, inverter: inv.id, mppt: s.mppt, modules: s.cols.flat().length, jumpers: s.jumpers, ...c, vd: vd.ok ? vd.pct : null });
  }
  // AC
  const ac = [];
  for (const inv of design.inverters || []) {
    const db = (design.dbs || []).find((d) => d.id === inv.db);
    if (!db) { findings.push({ severity: "warning", rule: "ac-route", ids: [inv.id], msg: `${inv.label || inv.id} has no tie-in board set` }); continue; }
    const trays = (design.trays || []).filter((t) => t.kind === "AC" && (!t.inverter || t.inverter === inv.id || (t.inverters || []).includes(inv.id)));
    const r = acRoute({ inv, spec, room: roomOf(inv.roomId), db: { ...db, room: roomOf(db.roomId) }, trays, surface });
    if (!r.ok) { findings.push({ severity: "error", rule: "ac-route", ids: [inv.id], msg: r.reason }); continue; }
    const I = spec.acKva ? (spec.acKva * 1000) / (Math.sqrt(3) * (design.ac?.voltage ?? 400)) : null;
    const vd = I && design.ac?.area ? acVoltDrop({ current: I, length: r.length, area: design.ac.area, material: design.ac.material || "Al", tempC: design.ac.tempC ?? 70, cosPhi: design.ac.cosPhi ?? 1, voltage: design.ac.voltage ?? 400 }) : null;
    ac.push({ inverter: inv.id, db: db.id, ...r, current: I, vd });
  }
  const longestAc = ac.reduce((m, r) => (!m || r.length > m.length ? r : m), null);
  if (longestAc?.vd?.ok && longestAc.vd.pct > (design.ac?.maxPct ?? 3)) findings.push({ severity: "warning", rule: "ac-volt-drop", ids: [longestAc.inverter], msg: `AC volt drop on the longest run (${longestAc.length.toFixed(0)} m) is ${longestAc.vd.pct.toFixed(1)}%, above the ${design.ac?.maxPct ?? 3}% set` });
  const pe = design.ac?.area ? peSize(design.ac.area, design.ac.material || "Al", design.ac.peMaterial || "Cu") : null;
  // checks
  if (spec) findings.push(...checkInverters(design.inverters || [], spec, design.rooms || []));
  findings.push(...checkTrays({ ...design, modules }, surface));
  const strungIds = new Set(strings.flatMap((s) => s.cols.flat().map((m) => m.id)));
  return {
    frame, surface, strings, leftover: formed.leftover, cables, ac, mppt, findings,
    envelopes: spec ? clearanceEnvelopes(design.inverters || [], spec, design.rooms || []) : [],
    trays3d: (design.trays || []).map((t) => ({ id: t.id, points: trayCentre3d(t, surface) })),
    counts: { modules: modules.length, strung: strungIds.size, strings: strings.length, inverters: (design.inverters || []).length },
    pe, longestAc,
  };
}
