/* Strings on a roof: rows found from the modules, zig-zag stringing, inverters and MPPTs, and the
 * MPPT rules checked with the real module datasheet.
 *
 * Zig-zag: through the string's modules column by column, alternating between the two rows, so +
 * is at the tray end, - at the far end, and the - home run returns along the string. The loop
 * area (and with it the lightning-induced voltage) stays small, and the cable length estimate is
 * conservative. Where a row has a gap the jump needs a jumper extension, and those are counted.
 *
 * PVcase strings only within one PV area, so strings are formed per roof (per area) and never
 * across two. Numbering runs north to south, then west to east, in the building's own axes, and
 * labels carry no compass words.
 *
 * The voltage checks call stringSizing.sizeStrings, so the cold-Voc and hot-Vmp figures are the
 * String Sizing tab's own, with its conventions (extremes never averaged, N_max floors). No React.
 */
import { sizeStrings, RISE_TABLE } from "./stringSizing.js";

const avg = (ms, k) => ms.reduce((s, m) => s + m.centre[k], 0) / ms.length;

/*
 * Rows of modules on one roof, in building axes: across-row coordinate v clustered with a
 * tolerance of half the module's across-row size; each row ordered along u.
 *   modules [{ id, roofId, centre }], frame (makeFrame), size: module dimension across the row
 */
export function rowsOf(modules, frame, { across = 1.134, along = 2.278 } = {}) {
  const pts = modules.map((m) => ({ m, ...frame.toUV(m.centre) }));
  pts.sort((a, b) => b.v - a.v || a.u - b.u);
  const rows = [];
  for (const p of pts) {
    const r = rows.find((q) => Math.abs(q.v - p.v) < across / 2);
    if (r) { r.items.push(p); r.v = (r.v * (r.items.length - 1) + p.v) / r.items.length; } else rows.push({ v: p.v, items: [p] });
  }
  rows.sort((a, b) => b.v - a.v);
  for (const r of rows) r.items.sort((a, b) => a.u - b.u);
  return rows.map((r) => ({ v: r.v, modules: r.items.map((i) => ({ ...i.m, u: i.u, v: i.v })) }));
}

/*
 * Form strings of N modules on one roof.
 *   mode "zigzag": rows taken in pairs (1-2, 3-4, ...); modules paired across the two rows by
 *     position along the row; each string is N/2 consecutive pairs. N must be even.
 *   mode "row": a single row, N consecutive modules, the - returning along it.
 * Returns { strings: [{ cols, jumpers, roofId }], leftover: [module ids], notes }.
 */
export function formStrings(modules, frame, { N, mode = "zigzag", along = 2.278, across = 1.134, gap = 0.02 } = {}) {
  const notes = [];
  if (!(N > 0)) return { strings: [], leftover: modules.map((m) => m.id), notes: ["string length not set"] };
  if (mode === "zigzag" && N % 2) { notes.push(`A zig-zag string needs an even module count; ${N} is strung as single rows instead.`); mode = "row"; }
  const rows = rowsOf(modules, frame, { across, along });
  const pitch = along + gap;
  const strings = [], leftover = [];
  const jumps = (seq) => seq.reduce((n, s, i) => (i && Math.abs(s.u - seq[i - 1].u) > 1.5 * pitch ? n + 1 : n), 0);
  if (mode === "row") {
    for (const r of rows) {
      const ms = r.modules;
      let i = 0;
      for (; i + N <= ms.length; i += N) { const seq = ms.slice(i, i + N); strings.push({ cols: seq.map((m) => [m]), jumpers: jumps(seq), roofId: seq[0].roofId, mode }); }
      leftover.push(...ms.slice(i).map((m) => m.id));
    }
  } else {
    const per = N / 2;
    for (let k = 0; k < rows.length; k += 2) {
      const A = rows[k], B = rows[k + 1];
      if (!B) { leftover.push(...A.modules.map((m) => m.id)); notes.push(`Row ${k + 1} has no partner row; its ${A.modules.length} modules are not strung.`); continue; }
      // pair modules across the two rows by position along the row
      const pairs = [], usedB = new Set();
      for (const a of A.modules) {
        let best = null;
        for (const b of B.modules) { if (usedB.has(b.id)) continue; const d = Math.abs(b.u - a.u); if (d < pitch / 2 && (!best || d < best.d)) best = { b, d }; }
        if (best) { usedB.add(best.b.id); pairs.push([a, best.b]); } else leftover.push(a.id);
      }
      for (const b of B.modules) if (!usedB.has(b.id)) leftover.push(b.id);
      pairs.sort((p, q) => p[0].u - q[0].u);
      let i = 0;
      for (; i + per <= pairs.length; i += per) {
        const cols = pairs.slice(i, i + per);
        strings.push({ cols, jumpers: jumps(cols.map((c) => c[0])), roofId: cols[0][0].roofId, mode });
      }
      for (const p of pairs.slice(i)) leftover.push(...p.map((m) => m.id));
    }
  }
  if (leftover.length) notes.push(`${leftover.length} module${leftover.length === 1 ? "" : "s"} left over: bought, but not on a string as drawn.`);
  return { strings, leftover, notes };
}

/* Strings across several roofs, never crossing between them. */
export function formAllStrings(modules, frame, opts) {
  const byRoof = new Map();
  for (const m of modules) { if (!byRoof.has(m.roofId)) byRoof.set(m.roofId, []); byRoof.get(m.roofId).push(m); }
  const all = { strings: [], leftover: [], notes: [] };
  for (const [roofId, ms] of byRoof) {
    const r = formStrings(ms, frame, opts);
    all.strings.push(...r.strings); all.leftover.push(...r.leftover);
    all.notes.push(...r.notes.map((n) => `Roof ${roofId}: ${n}`));
  }
  return all;
}

/* Number strings north to south, then west to east, in building axes. */
export function orderStrings(strings, frame) {
  const key = (s) => { const ms = s.cols.flat(); return frame.toUV({ x: avg(ms, "x"), y: avg(ms, "y") }); };
  return [...strings].map((s) => ({ s, k: key(s) })).sort((a, b) => (Math.abs(b.k.v - a.k.v) > 1 ? b.k.v - a.k.v : a.k.u - b.k.u)).map((x) => x.s);
}

/* Give strings to inverters in numbering order, as evenly as the MPPT capacity allows, so each
 * inverter's strings are a contiguous block of roof. */
export function assignInverters(strings, inverters, spec) {
  const cap = spec.nMppt * spec.maxStringsPerMppt;
  const K = inverters.length;
  if (!K) return { ok: false, reason: "no inverters placed" };
  if (strings.length > K * cap) return { ok: false, reason: `${strings.length} strings need more than ${K} inverters x ${spec.nMppt} MPPT x ${spec.maxStringsPerMppt} = ${K * cap} inputs` };
  const base = Math.floor(strings.length / K), extra = strings.length % K;
  const out = [];
  let i = 0;
  inverters.forEach((inv, k) => { const n = base + (k < extra ? 1 : 0); for (const s of strings.slice(i, i + n)) out.push({ ...s, inverter: inv.id }); i += n; });
  return { ok: true, strings: out };
}

/* Spread one inverter's strings over its MPPTs: same length only, as evenly as possible, at most
 * maxStringsPerMppt each; MPPT 1 takes the first strings in numbering order. */
export function allocateMppt(strings, spec) {
  const byN = new Map();
  for (const s of strings) { const n = s.cols.flat().length; if (!byN.has(n)) byN.set(n, []); byN.get(n).push(s); }
  const groups = [...byN.entries()].sort((a, b) => b[1].length - a[1].length);
  const need = groups.reduce((t, [, g]) => t + Math.ceil(g.length / spec.maxStringsPerMppt), 0);
  if (need > spec.nMppt) return { ok: false, reason: `strings of ${groups.map(([n]) => n).join(" and ")} modules need ${need} MPPTs; the inverter has ${spec.nMppt}` };
  // MPPTs per group in proportion, at least the minimum each needs
  const mpptFor = groups.map(([, g]) => Math.ceil(g.length / spec.maxStringsPerMppt));
  let spare = spec.nMppt - need;
  while (spare > 0) {
    let bi = -1, bl = -1;
    groups.forEach(([, g], i) => { const load = g.length / mpptFor[i]; if (load > 1 && load > bl) { bl = load; bi = i; } });
    if (bi < 0) break;
    mpptFor[bi]++; spare--;
  }
  const out = [];
  let mppt = 1;
  groups.forEach(([, g], gi) => {
    const m = mpptFor[gi], base = Math.floor(g.length / m), extra = g.length % m;
    let i = 0;
    for (let k = 0; k < m; k++) { const n = base + (k < extra ? 1 : 0); g.slice(i, i + n).forEach((s, j) => out.push({ ...s, mppt: mppt, index: j + 1 })); i += n; if (n) mppt++; }
  });
  return { ok: true, strings: out, used: mppt - 1 };
}

export const stringLabel = (invLabel, mppt, index) => `${invLabel}-MPPT${mppt}-S${index}`;

/*
 * The MPPT rules, against the real module datasheet.
 *   mod  { pmax, voc, vmp, isc, imp, bVoc (%/C), bVmp (%/C) | gPmax & aIsc, vSysMax, source }
 *   spec the inverter (INVERTER_PRESETS shape)
 *   temps { lo, hi, source } ambient extremes; the roof-mount cell rise is added to hi
 * Returns per-MPPT rows and findings, each naming the figure it checked.
 */
export function checkMppts(stringsOfInverter, mod, spec, temps, { invLabel = "INV" } = {}) {
  const findings = [];
  if (!mod || !(mod.voc > 0) || !(mod.vmp > 0)) return { rows: [], findings: [{ severity: "error", rule: "datasheet", msg: "No module datasheet values: string voltages cannot be checked. PVcase's own module XDATA is often its placeholder and is not used." }] };
  const sz = sizeStrings({
    mod: { voc: mod.voc, vmp: mod.vmp, isc: mod.isc, pmax: mod.pmax, bVoc: mod.bVoc, bVmp: mod.bVmp ?? null, gPmax: mod.gPmax ?? null, aIsc: mod.aIsc ?? null,
      vmpNoct: null, noct: null, cells: null, ideality: null, vSysMax: mod.vSysMax ?? null },
    inv: { vMax: spec.vMpptMax, fpLo: spec.fpLo, vStart: null, trackLo: null, iMppt: spec.mpptIscMax, connMax: spec.maxStringsPerMppt, nMppt: spec.nMppt, acKva: spec.acKva },
    tSrc: [{ lo: temps?.lo ?? null, hi: temps?.hi ?? null }], siteT: { riseIdx: 0, margin: 0 }, frameP: 1, nSel: null,
  });
  if (sz.bad) findings.push({ severity: "error", rule: "temperatures", msg: "Site temperature extremes or the module's Vmp coefficient are missing, so cold Voc and hot Vmp cannot be worked out." });
  const byM = new Map();
  for (const s of stringsOfInverter) { if (!byM.has(s.mppt)) byM.set(s.mppt, []); byM.get(s.mppt).push(s); }
  const rows = [];
  const fmt = (v) => `${v.toFixed(0)} V`;
  for (const [m, ss] of [...byM.entries()].sort((a, b) => a[0] - b[0])) {
    const ns = [...new Set(ss.map((s) => s.cols.flat().length))];
    const n = ss.length, N = ns[0];
    const row = { mppt: m, strings: n, modules: ss.reduce((t, s) => t + s.cols.flat().length, 0), N: ns.length === 1 ? N : null,
      imp: n * mod.imp, isc: n * mod.isc, vmpStc: N * mod.vmp, vocStc: N * mod.voc,
      vocCold: sz.bad ? null : N * sz.vocCold1, vmpHot: sz.bad ? null : N * sz.vmpHot1 };
    rows.push(row);
    const tag = `${invLabel} MPPT${m}`;
    if (ns.length > 1) findings.push({ severity: "error", rule: "same-length", msg: `${tag}: strings of ${ns.join(" and ")} modules on one MPPT; only same-length strings may share an MPPT` });
    if (n > spec.maxStringsPerMppt) findings.push({ severity: "error", rule: "strings-per-mppt", msg: `${tag}: ${n} strings, at most ${spec.maxStringsPerMppt}` });
    if (row.imp > spec.mpptImax + 1e-9) findings.push({ severity: "error", rule: "mppt-current", measured: row.imp, msg: `${tag}: ${row.imp.toFixed(1)} A operating, ${spec.mpptImax} A per MPPT` });
    if (row.isc > spec.mpptIscMax + 1e-9) findings.push({ severity: "error", rule: "mppt-isc", measured: row.isc, msg: `${tag}: ${row.isc.toFixed(1)} A short-circuit, ${spec.mpptIscMax} A per MPPT` });
    if (mod.isc > spec.connectorImax + 1e-9) findings.push({ severity: "error", rule: "connector", measured: mod.isc, msg: `${tag}: string Isc ${mod.isc.toFixed(2)} A against ${spec.connectorImax} A per connector` });
    if (row.vocCold != null) {
      if (row.vocCold > spec.vAbsMax + 1e-9) findings.push({ severity: "error", rule: "voc-abs", measured: row.vocCold, msg: `${tag}: cold Voc ${fmt(row.vocCold)} above the ${spec.vAbsMax} V absolute maximum` });
      else if (row.vocCold > spec.vMpptMax + 1e-9) findings.push({ severity: "error", rule: "voc-mppt", measured: row.vocCold, msg: `${tag}: cold Voc ${fmt(row.vocCold)} above the ${spec.vMpptMax} V MPPT maximum, which trips the inverter's protection` });
    }
    if (row.vmpHot != null && row.vmpHot < spec.fpLo - 1e-9) findings.push({ severity: "error", rule: "vmp-hot", measured: row.vmpHot, msg: `${tag}: hot Vmp ${fmt(row.vmpHot)} below the ${spec.fpLo} V full-power floor` });
    if (row.vmpStc > spec.fpHi + 1e-9) findings.push({ severity: "warning", rule: "vmp-high", measured: row.vmpStc, msg: `${tag}: Vmp ${fmt(row.vmpStc)} above the ${spec.fpHi} V full-power window: the inverter derates` });
  }
  const vs = rows.map((r) => r.vmpStc);
  if (vs.length > 1 && Math.max(...vs) - Math.min(...vs) >= spec.mpptDiffMax) findings.push({ severity: "error", rule: "mppt-difference", msg: `${invLabel}: MPPT voltages differ by ${(Math.max(...vs) - Math.min(...vs)).toFixed(0)} V, under ${spec.mpptDiffMax} V required` });
  const pdc = rows.reduce((t, r) => t + r.modules, 0) * (mod.pmax || 0) / 1000;
  if (spec.pDcMax != null && pdc > spec.pDcMax + 1e-9) findings.push({ severity: "error", rule: "dc-power", measured: pdc, msg: `${invLabel}: ${pdc.toFixed(1)} kWp DC against the ${spec.pDcMax} kWp recommended maximum` });
  return { rows, findings, pdcKw: pdc, dcac: spec.acKva ? pdc / spec.acKva : null, per: { vocCold1: sz.vocCold1, vmpHot1: sz.vmpHot1, tcMin: sz.tcMin, tcMax: sz.tcMax, rise: RISE_TABLE[0].rise } };
}

/* Text rotation that reads upright in a view turned by viewDeg (east-up is 90): bottom-to-top is
 * acceptable, upside-down is not. Angles in degrees, anticlockwise, as DXF writes them. */
export function uprightAngle(angleDeg, viewDeg = 0) {
  let a = ((angleDeg + viewDeg) % 360 + 360) % 360;
  if (a > 90 && a <= 270) a = (a + 180) % 360;
  return ((a - viewDeg) % 360 + 360) % 360;
}
