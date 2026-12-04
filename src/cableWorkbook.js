/* The DC, AC and MV cable calculations as Excel workbooks, to be checked by hand.
 *
 * Each workbook is built from the figures the tab has just shown (the derating chains, the volt
 * drop, the run table), so it cannot describe a different calculation from the one on screen.
 * What it adds is an independent working: every input is a named blue cell, every table value
 * is cited to its standard, table and column, every interpolation is rewritten as a formula over
 * the two rows it sits between, and every result is an Excel formula beside PVhub's figure with a
 * check that the two agree. A last sheet reproduces each table used with the rows in use marked:
 * green for a value read straight off a row, amber on both rows of an interpolation.
 *
 * No React.
 */
import { Workbook, readMe, inputRow, inputHeader, calcHeader, calcRow, CALC_WIDTHS } from "./xlsx.js";
import { baseRef, tempRef, groupRef, soilRef, depthRef, rRef, cite, tableRows, STD } from "./cableRefs.js";
import { LV_DUCT_SPACINGS, LV_DIRECT_SPACINGS, MV_SPACINGS, MV_TEMP_GROUND, MV_GROUP_DUCT, MV_GROUP_DIRECT } from "./cableData.js";

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const lit = (x) => String(Number(x));
const METHOD = { air: { label: "In air / on tray", p: "Air" }, duct: { label: "Buried duct", p: "Duct" }, ground: { label: "Direct buried", p: "Gnd" } };

/* A factor read from a table, as a formula: a constant when it sits on a row (or is clamped at
 * the table's end), the straight line between the two bracketing rows when it was interpolated,
 * written over the named variable so changing the input moves it. */
export function factorFormula(br, xName) {
  if (!br || br.value === null || br.value === undefined) return { f: '"not tabulated"', how: "past the last row the standard tabulates" };
  if (br.manual) return null;
  if (!br.lo || !br.hi) return { f: lit(br.value), how: "1 by definition (nothing to correct for)" };
  const [lx, ly] = br.lo, [hx, hy] = br.hi;
  if (lx === hx) return { f: lit(ly), how: br.clamped ? `clamped at the table's ${br.clamped === "lo" ? "first" : "last"} row (${lx})` : `read straight off the row for ${lx}` };
  return { f: `${lit(ly)}+(${lit(hy)}-${lit(ly)})*(${xName}-${lit(lx)})/(${lit(hx)}-${lit(lx)})`, how: `interpolated between the rows for ${lx} (${ly}) and ${hx} (${hy})` };
}

/* One factor: either a live formula from its table rows, or a hand-entered input with the table
 * value it replaced shown beside it. */
function factorRow(sh, { label, br, xName, name, ref }) {
  if (br && br.manual) {
    const r = inputRow(sh, { item: `${label} (entered by hand)`, v: br.value, name, dp: 3,
      source: `Entered by hand; the table gave ${br.auto == null ? "no value" : Number(br.auto).toFixed(3)} (${cite(ref)})` });
    return r;
  }
  const ff = factorFormula(br, xName);
  return calcRow(sh, { item: label, name, dp: 3, tool: num(br?.value), f: ff.f, note: `${cite(ref)}: ${ff.how}.` + (ref.note ? ` ${ref.note}` : "") });
}

const head4 = (sh, t) => inputHeader(sh, t);

/* The derating of one installation method: circuits, base rating, four factors, the derated
 * capacity and the verdict against the design current. */
function lvMethod(sh, { kind, install, ev, row, st, iName }) {
  const m = METHOD[install], P = m.p;
  const { chain, plan } = ev;
  const sp = install === "duct" ? LV_DUCT_SPACINGS : install === "ground" ? LV_DIRECT_SPACINGS : [{ value: "touching", label: "touching" }];
  head4(sh, `${m.label}: the cable and its grouping`);
  inputRow(sh, { item: "Cable size", v: row.size, unit: "mm²", name: `${P}_size` });
  inputRow(sh, { item: "Cables in parallel per pole", v: row.par, name: `${P}_par` });
  inputRow(sh, { item: "Circuits routed together", v: row.circ, name: `${P}_circ` });
  inputRow(sh, { item: "Other circuits in the same group", v: row.aux || 0, name: `${P}_aux` });
  inputRow(sh, { item: "Trenches the run is split across", v: install === "air" || !st.multiTrench ? 1 : st.trenches, name: `${P}_trenches`,
    source: install === "air" || !st.multiTrench ? "Trenching off: the whole run is one group (the conservative reading)" : "Each trench is its own thermal group" });
  inputRow(sh, { item: "Spacing", v: sp.find((s) => s.value === row.spacing)?.label || row.spacing, source: "Selects the grouping table's column" });
  calcHeader(sh, `${m.label}: derating`);
  calcRow(sh, { item: "Own circuits (circuits × parallel)", name: `${P}_own`, dp: 0, tool: num(ev.own), f: `${P}_circ*${P}_par`,
    note: "IEC 60364-5-52 B.52.18/19 NOTE 3: a circuit with m cables per pole in parallel counts as m circuits." });
  calcRow(sh, { item: "Circuits per group (per trench)", name: `${P}_group`, dp: 0, tool: num(plan.perTrench), f: `ROUNDUP((${P}_own+${P}_aux)/${P}_trenches,0)` });
  const bref = baseRef(kind, install);
  if (chain.baseManual) {
    inputRow(sh, { item: "Base rating (entered by hand)", v: chain.base, unit: "A", name: `${P}_base`, dp: 1,
      source: `Entered by hand, e.g. a manufacturer rating; the table gave ${chain.baseAuto == null ? "nothing" : chain.baseAuto} (${cite(bref)})` });
  } else if (chain.extrapolated && chain.extrapBasis) {
    const b = chain.extrapBasis;
    const t = kind === "dc" ? "DC" : "AC";
    calcRow(sh, { item: "Base rating (EXTRAPOLATED, not IEC data)", name: `${P}_base`, dp: 1, unit: "A", tool: num(chain.base),
      f: `(${lit(b.raw - b.slope * (row.size - b.to))}+${lit(b.slope)}*(${P}_size-${b.to}))*(1-${b.safetyPct}/100)`,
      note: `${t}: ${cite(bref)} stops before ${row.size} mm². The ${b.from} and ${b.to} mm² rows are extended in a straight line, less ${b.safetyPct}%. Real ratings flatten off, so this over-predicts: get a manufacturer figure.` });
  } else {
    inputRow(sh, { item: "Base rating", v: chain.base, unit: "A", name: `${P}_base`, source: `${cite(bref)}, ${row.size} mm² row` });
  }
  factorRow(sh, { label: install === "air" ? "Air temperature factor" : "Ground temperature factor", br: chain.fTemp, xName: install === "air" ? "T_air" : "T_gnd", name: `${P}_fT`, ref: tempRef(install) });
  if (plan.perTrench <= 1 && !chain.fGroup.manual) calcRow(sh, { item: "Grouping factor", name: `${P}_fG`, dp: 3, tool: 1, f: "1", note: "One circuit: nothing to group." });
  else factorRow(sh, { label: "Grouping factor", br: chain.fGroup, xName: `${P}_group`, name: `${P}_fG`, ref: groupRef(install) });
  if (install === "air" && !chain.fSoil.manual) calcRow(sh, { item: "Soil factor", name: `${P}_fS`, dp: 3, tool: 1, f: "1", note: "In air: no soil." });
  else factorRow(sh, { label: "Soil thermal resistivity factor", br: chain.fSoil, xName: "Soil", name: `${P}_fS`, ref: soilRef(install) });
  if (install === "air" && !chain.fDepth.manual) calcRow(sh, { item: "Depth factor", name: `${P}_fD`, dp: 3, tool: 1, f: "1", note: "In air: no depth." });
  else factorRow(sh, { label: "Burial depth factor", br: chain.fDepth, xName: "Depth", name: `${P}_fD`, ref: depthRef() });
  calcRow(sh, { item: "Total derating", name: `${P}_df`, dp: 4, tool: num(chain.df), f: `${P}_fT*${P}_fG*${P}_fS*${P}_fD` });
  calcRow(sh, { item: "Derated capacity per cable", name: `${P}_derated`, dp: 1, unit: "A", tool: num(chain.derated), f: `${P}_base*${P}_df` });
  calcRow(sh, { item: "Current per cable", name: `${P}_Icable`, dp: 2, unit: "A", tool: num(ev.perCable), f: `${iName}/${P}_par` });
  calcRow(sh, { item: "Utilisation", dp: 3, tool: chain.derated && ev.perCable != null ? ev.perCable / chain.derated : null, f: `IF(ISNUMBER(${P}_derated),${P}_Icable/${P}_derated,"—")`, note: "Current per cable over its derated capacity; above 1 the cable runs hot." });
  calcRow(sh, { item: "Carries the current?", text: true, tool: chain.derated == null || ev.perCable == null ? null : (ev.perCable <= chain.derated ? "PASS" : "FAIL"),
    f: `IF(ISNUMBER(${P}_derated),IF(${P}_Icable<=${P}_derated,"PASS","FAIL"),"—")`,
    note: ev.rec ? `Smallest size that carries it with this installation: ${ev.rec.size} mm².` : "" });
  sh.blank();
}

/* The tables behind a method's lookups, rows in use marked. */
function referenceSheet(wb, kind, evs, st, extraTables = []) {
  const sh = wb.sheet("IEC tables used", { widths: [22, 22, 14, 70] });
  sh.add([{ v: "The tables each value was read from", s: "title" }]);
  sh.add([{ v: "Green: the row the value was read from. Amber: the two rows an interpolated value sits between. Compare against your copy of the standard.", s: "subtitle" }]);
  sh.blank();
  const writeTable = (title, tbl, mark) => {
    sh.add([{ v: title, s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }]);
    sh.add([{ v: tbl.head[0], s: "head" }, { v: tbl.head[1], s: "head" }]);
    for (const [x, y] of tbl.rows) {
      const k = mark(x);
      const s = k === "exact" ? "hl" : k === "interp" ? "hlInterp" : "label";
      sh.add([{ v: x, s }, { v: y ?? "not tabulated", s }, k ? { v: k === "exact" ? "in use" : "bracket", s: "note" } : null]);
    }
    sh.blank();
  };
  const markBr = (br) => (x) => {
    if (!br || br.manual || !br.lo) return null;
    if (br.lo[0] === br.hi[0]) return x === br.lo[0] ? "exact" : null;
    return x === br.lo[0] || x === br.hi[0] ? "interp" : null;
  };
  for (const install of ["air", "duct", "ground"]) {
    const ev = evs[install];
    if (!ev) continue;
    const row = st.rows[install];
    const m = METHOD[install].label;
    writeTable(`${m}: ${cite(baseRef(kind, install))}`, tableRows(kind, "base", install), (x) => (x === row.size ? "exact" : null));
    writeTable(`${m}: ${cite(tempRef(install))}`, tableRows(kind, "temp", install), markBr(ev.chain.fTemp));
    if (ev.plan.perTrench > 1) writeTable(`${m}: ${cite(groupRef(install))}`, tableRows(kind, "group", install, { spacing: row.spacing }), markBr(ev.chain.fGroup));
    if (install !== "air") writeTable(`${m}: ${cite(soilRef(install))}`, tableRows(kind, "soil", install), markBr(ev.chain.fSoil));
  }
  for (const t of extraTables) writeTable(t.title, t.tbl, t.mark);
  return sh;
}

/* ------------------------------------------------------------------ DC */

export function dcCableWorkbook({ st, isc, imp, vmp, nMod, iAuto, iDesign, evs, vd }) {
  const wb = new Workbook({ title: "PVhub DC cable sizing" });
  readMe(wb, { title: "PVhub — DC string / array cable sizing workings", lines: [
    "What this checks:",
    "For each installation method: the cable's base current-carrying capacity, derated for air or ground temperature, grouping, soil and depth, against the design current. Then the volt drop and power loss over the run.",
    "Basis:",
    `${STD.lv.name} Annex B for the ratings and derating factors (H1Z2Z2-K copper, two loaded conductors); ${STD.r.name} for conductor resistance at 20 °C, corrected to the operating temperature. Design current is Isc × safety factor (IEC 62548).`,
    "Conventions kept in the formulas:",
    "Grouping counts circuits, not cables: m cables per pole in parallel count as m circuits. Splitting a run across trenches divides that count only if the trenches are thermally independent.",
    "Factors between tabulated rows are interpolated, never stepped to the row below. The depth factors are IEC 60287 derived, as in the source workbook, and are not an IEC 60364-5-52 table.",
  ] });
  const sh = wb.sheet("DC cable", { widths: CALC_WIDTHS });
  sh.add([{ v: "DC string / array cable — inputs and workings", s: "title" }]);
  sh.add([{ v: "Blue cells are inputs. Change one and every formula recalculates.", s: "subtitle" }]);
  sh.blank();
  head4(sh, "The string");
  inputRow(sh, { item: "Module Isc", v: num(isc), unit: "A", name: "Isc", source: st.iscOv != null ? "Entered on the DC tab" : "Module tab" });
  inputRow(sh, { item: "Module Imp", v: num(imp), unit: "A", name: "Imp", source: st.impOv != null ? "Entered on the DC tab" : "Module tab" });
  inputRow(sh, { item: "Module Vmp", v: num(vmp), unit: "V", name: "Vmp", source: st.vmpOv != null ? "Entered on the DC tab" : "Module tab" });
  inputRow(sh, { item: "Modules in series", v: num(nMod), name: "N_series", source: st.nModOv != null ? "Entered on the DC tab" : "String sizing" });
  inputRow(sh, { item: "Safety factor on Isc", v: st.sf, name: "SF", source: "IEC 62548: 1.25 × Isc" });
  inputRow(sh, { item: "Design current entered by hand", v: num(st.iOv), unit: "A", name: "I_override", source: "Blank: Isc × SF is used" });
  sh.blank();
  head4(sh, "Site conditions");
  inputRow(sh, { item: "Air temperature", v: st.tAir, unit: "°C", name: "T_air" });
  inputRow(sh, { item: "Ground temperature", v: st.tGnd, unit: "°C", name: "T_gnd" });
  inputRow(sh, { item: "Soil thermal resistivity", v: st.soil, unit: "K·m/W", name: "Soil", source: "IEC 60364-5-52 factors are referenced to 2.5 K·m/W" });
  inputRow(sh, { item: "Burial depth", v: st.depth, unit: "m", name: "Depth" });
  sh.blank();
  calcHeader(sh, "Design current");
  calcRow(sh, { item: "Isc × SF", name: "I_auto", dp: 2, unit: "A", tool: num(iAuto), f: "Isc*SF", note: "Irradiance above 1000 W/m² (cloud-edge enhancement) and a short-circuit current barely above the operating one: the cable itself has to carry it." });
  calcRow(sh, { item: "Design current in use", name: "I_design", dp: 2, unit: "A", tool: num(iDesign), f: "IF(ISNUMBER(I_override),I_override,I_auto)" });
  sh.blank();
  for (const install of ["air", "duct", "ground"]) lvMethod(sh, { kind: "dc", install, ev: evs[install], row: st.rows[install], st, iName: "I_design" });
  head4(sh, "Volt drop and power loss: inputs");
  const rr = rRef("dc");
  if (st.rMode === "manual") inputRow(sh, { item: "Conductor resistance (entered)", v: st.rManual, unit: "Ω/m", name: "R_use", source: "Entered directly" });
  else {
    inputRow(sh, { item: "Cable size for volt drop", v: st.vdSize, unit: "mm²", name: "VD_size" });
    inputRow(sh, { item: "Resistance at 20 °C", v: num(vd.r20), unit: "Ω/m", name: "R_20", source: `${cite(rr)}, ${st.vdSize} mm² row` });
    inputRow(sh, { item: "Conductor operating temperature", v: st.tCond, unit: "°C", name: "T_cond" });
  }
  inputRow(sh, { item: "Route length, one way", v: st.length, unit: "m", name: "L_route" });
  inputRow(sh, { item: "Loop factor (out and back)", v: st.loop, name: "Loop" });
  inputRow(sh, { item: "Volt drop limit", v: st.vdLimit, unit: "%", name: "VD_limit" });
  calcHeader(sh, "Volt drop and power loss");
  if (st.rMode !== "manual") calcRow(sh, { item: "Resistance at operating temperature", name: "R_use", dp: 7, unit: "Ω/m", tool: num(vd.rUse), f: "R_20*(1+0.00393*(T_cond-20))", note: "IEC 60228 gives R at 20 °C; copper's α is 0.00393 /K. A hot solar cable is far above 20 °C." });
  calcRow(sh, { item: "Total conductor length", name: "L_total", dp: 1, unit: "m", tool: num(vd.lTotal), f: "L_route*Loop", note: "A DC circuit is a loop: both legs drop volts." });
  calcRow(sh, { item: "String voltage at MPP", name: "V_string", dp: 1, unit: "V", tool: num(vd.vString), f: "Vmp*N_series" });
  calcRow(sh, { item: "String power at MPP", name: "P_string", dp: 1, unit: "W", tool: num(vd.pString), f: "V_string*Imp" });
  calcRow(sh, { item: "Volt drop", name: "dV", dp: 3, unit: "V", tool: num(vd.dV), f: "Imp*R_use*L_total" });
  calcRow(sh, { item: "Volt drop", dp: 3, unit: "%", tool: num(vd.dVpct), f: "dV/V_string*100" });
  calcRow(sh, { item: "Within the limit?", text: true, tool: vd.dVpct == null ? null : (vd.dVpct <= st.vdLimit ? "PASS" : "FAIL"), f: 'IF(dV/V_string*100<=VD_limit,"PASS","FAIL")' });
  calcRow(sh, { item: "Power loss", name: "P_loss", dp: 2, unit: "W", tool: num(vd.pLoss), f: "Imp^2*R_use*L_total" });
  calcRow(sh, { item: "Power loss", dp: 3, unit: "%", tool: num(vd.pLossPct), f: "P_loss/P_string*100", note: "For a DC string this equals the volt-drop percentage: the current is common to both." });
  calcRow(sh, { item: "Longest route at the limit", dp: 1, unit: "m", tool: num(vd.maxLen), f: "(VD_limit/100*V_string)/(Imp*R_use*Loop)" });
  sh.checkColours("D1:D400");
  referenceSheet(wb, "dc", evs, st, st.rMode === "manual" ? [] : [{ title: cite(rr), tbl: tableRows("dc", "r"), mark: (x) => (x === st.vdSize ? "exact" : null) }]);
  return wb;
}

/* ------------------------------------------------------------------ AC */

export function acCableWorkbook({ st, inv, linkedI, iDesign, evs, vd }) {
  const wb = new Workbook({ title: "PVhub AC cable sizing" });
  readMe(wb, { title: "PVhub — AC inverter-to-transformer cable sizing workings", lines: [
    "What this checks:",
    "For each installation method: base rating, derated for temperature, grouping, soil and depth, against the inverter's AC current. Then the three-phase volt drop with resistance and reactance, and the I²R loss.",
    "Basis:",
    `${STD.lv.name} Annex B (aluminium XLPE, three single-cores in trefoil); ${STD.r.name} class 2 aluminium resistance at 20 °C corrected to operating temperature; a typical trefoil reactance (not an IEC table).`,
    "Conventions kept in the formulas:",
    "Grouping counts circuits, not cables. Volt drop is checked on the run given, which on a layout is the longest: the losses are then for that run.",
  ] });
  const sh = wb.sheet("AC cable", { widths: CALC_WIDTHS });
  sh.add([{ v: "AC inverter-to-transformer cable — inputs and workings", s: "title" }]);
  sh.add([{ v: "Blue cells are inputs. Change one and every formula recalculates.", s: "subtitle" }]);
  sh.blank();
  head4(sh, "The circuit");
  inputRow(sh, { item: "Inverter apparent power", v: num(inv.acKva), unit: "kVA", name: "S_inv", source: "Inverter tab" });
  inputRow(sh, { item: "Inverter AC line voltage", v: num(inv.vAc), unit: "V", name: "V_ac", source: "Inverter tab" });
  inputRow(sh, { item: "Design current entered by hand", v: num(st.iOv), unit: "A", name: "I_override", source: "Blank: S / (√3 × V) is used. Prefer the datasheet's maximum output current." });
  sh.blank();
  head4(sh, "Site conditions");
  inputRow(sh, { item: "Air temperature", v: st.tAir, unit: "°C", name: "T_air" });
  inputRow(sh, { item: "Ground temperature", v: st.tGnd, unit: "°C", name: "T_gnd" });
  inputRow(sh, { item: "Soil thermal resistivity", v: st.soil, unit: "K·m/W", name: "Soil" });
  inputRow(sh, { item: "Burial depth", v: st.depth, unit: "m", name: "Depth" });
  sh.blank();
  calcHeader(sh, "Design current");
  calcRow(sh, { item: "S / (√3 × V)", name: "I_linked", dp: 2, unit: "A", tool: num(linkedI), f: 'IF(AND(ISNUMBER(S_inv),ISNUMBER(V_ac),V_ac>0),S_inv*1000/(SQRT(3)*V_ac),"—")' });
  calcRow(sh, { item: "Design current in use", name: "I_design", dp: 2, unit: "A", tool: num(iDesign), f: "IF(ISNUMBER(I_override),I_override,IF(ISNUMBER(I_linked),I_linked,0))" });
  sh.blank();
  for (const install of ["air", "duct", "ground"]) lvMethod(sh, { kind: "ac", install, ev: evs[install], row: st.rows[install], st, iName: "I_design" });
  head4(sh, "Volt drop and power loss: inputs");
  const rr = rRef("ac");
  if (st.rMode === "manual") {
    inputRow(sh, { item: "Resistance (entered)", v: st.rManual, unit: "Ω/m", name: "R_use" });
    inputRow(sh, { item: "Reactance (entered)", v: st.xManual, unit: "Ω/m", name: "X_use" });
  } else {
    inputRow(sh, { item: "Cable size for volt drop", v: st.vdSize, unit: "mm²", name: "VD_size" });
    inputRow(sh, { item: "Resistance at 20 °C", v: num(vd.r20), unit: "Ω/m", name: "R_20", source: `${cite(rr)}, ${st.vdSize} mm² row` });
    inputRow(sh, { item: "Conductor operating temperature", v: st.tCond, unit: "°C", name: "T_cond" });
    inputRow(sh, { item: "Reactance, trefoil", v: num(vd.xUse), unit: "Ω/m", name: "X_use", source: "Typical trefoil value at 50 Hz (not an IEC table)" });
  }
  inputRow(sh, { item: "Angle θ (cos θ = power factor)", v: st.theta, unit: "°", name: "Theta" });
  inputRow(sh, { item: "Reference line voltage", v: st.vRef, unit: "V", name: "V_ref" });
  inputRow(sh, { item: "Run length", v: st.length, unit: "m", name: "L_run" });
  inputRow(sh, { item: "Parallel cables per phase", v: Math.max(1, st.par), name: "N_par" });
  inputRow(sh, { item: "Volt drop limit", v: st.vdLimit, unit: "%", name: "VD_limit" });
  calcHeader(sh, "Volt drop and power loss");
  if (st.rMode !== "manual") calcRow(sh, { item: "Resistance at operating temperature", name: "R_use", dp: 8, unit: "Ω/m", tool: num(vd.rUse), f: "R_20*(1+0.00403*(T_cond-20))", note: "Aluminium's α is 0.00403 /K." });
  calcRow(sh, { item: "Effective impedance per phase", name: "Z_eff", dp: 8, unit: "Ω/m", tool: num(vd.zEff), f: "(R_use/N_par)*COS(RADIANS(Theta))+(X_use/N_par)*SIN(RADIANS(Theta))" });
  calcRow(sh, { item: "Volt drop", name: "dV", dp: 3, unit: "V", tool: num(vd.dV), f: "SQRT(3)*I_design*Z_eff*L_run" });
  calcRow(sh, { item: "Volt drop", dp: 3, unit: "%", tool: num(vd.dVpct), f: "dV/V_ref*100" });
  calcRow(sh, { item: "Within the limit?", text: true, tool: vd.dVpct == null ? null : (vd.dVpct <= st.vdLimit ? "PASS" : "FAIL"), f: 'IF(dV/V_ref*100<=VD_limit,"PASS","FAIL")' });
  calcRow(sh, { item: "Power loss", name: "P_loss", dp: 1, unit: "W", tool: num(vd.pLoss), f: "3*(I_design/N_par)^2*R_use*L_run*N_par" });
  calcRow(sh, { item: "Power loss, share of the inverter's real power", dp: 3, unit: "%", tool: num(vd.pLossPct), f: "P_loss/(S_inv*1000*MAX(0.1,COS(RADIANS(Theta))))*100" });
  calcRow(sh, { item: "Longest run at the limit", dp: 1, unit: "m", tool: num(vd.maxLen), f: "(VD_limit/100*V_ref)/(SQRT(3)*I_design*Z_eff)" });
  sh.checkColours("D1:D400");
  referenceSheet(wb, "ac", evs, st, st.rMode === "manual" ? [] : [{ title: cite(rr), tbl: tableRows("ac", "r"), mark: (x) => (x === st.vdSize ? "exact" : null) }]);
  return wb;
}

/* ------------------------------------------------------------------ MV */

export function mvCableWorkbook({ st, caps, runs, iInv, bom }) {
  const wb = new Workbook({ title: "PVhub MV cable sizing" });
  const mvRef = (t) => `${STD.mv.name} Table ${t}`;
  readMe(wb, { title: "PVhub — MV collector cable sizing workings", lines: [
    "What this checks:",
    "The derated capacity of every size in buried ducts and direct buried, then each run of the collector: the current it carries (building up along each branch), its utilisation, the volt drop and the cumulative drop back to the point of connection.",
    "Basis:",
    `${STD.mv.name} Annex B for 3 × 1c aluminium XLPE 19/33 kV in trefoil: base ratings ${mvRef("B.3")}, ground temperature ${mvRef("B.11")}, soil ${mvRef("B.14")} (direct) and ${mvRef("B.15")} (ducts), grouping ${mvRef("B.19")} (direct) and ${mvRef("B.21")} (ducts). Its soil factors are referenced to 1.5 K·m/W, not the 2.5 of the LV standard.`,
    "Conventions kept in the formulas:",
    "500 and 630 mm² are not in IEC 60502-2: they are extended from the 300 and 400 mm² rows less a safety reduction, and marked EXTRAPOLATED. Current accumulates along a branch and starts again at each new one.",
  ] });
  const sh = wb.sheet("Inputs", { widths: CALC_WIDTHS });
  sh.add([{ v: "MV collector cable — inputs", s: "title" }]);
  sh.blank();
  head4(sh, "The plant");
  inputRow(sh, { item: "MV voltage", v: st.kv, unit: "kV", name: "U_mv" });
  inputRow(sh, { item: "Inverter apparent power", v: st.kva, unit: "kVA", name: "S_inv" });
  sh.blank();
  head4(sh, "Installation");
  inputRow(sh, { item: "Ground temperature", v: st.tGnd, unit: "°C", name: "T_gnd" });
  inputRow(sh, { item: "Burial depth", v: st.depth, unit: "m", name: "Depth" });
  inputRow(sh, { item: "Soil thermal resistivity", v: st.soil, unit: "K·m/W", name: "Soil", source: "IEC 60502-2 factors are referenced to 1.5 K·m/W" });
  inputRow(sh, { item: "Extrapolation safety reduction", v: st.safety, unit: "%", name: "Safety" });
  inputRow(sh, { item: "Ducts: circuits adjacent", v: st.ductCirc, name: "Duct_circ" });
  inputRow(sh, { item: "Ducts: centre spacing", v: MV_SPACINGS.find((s) => s.value === st.ductSp)?.label || st.ductSp });
  inputRow(sh, { item: "Direct: circuits adjacent", v: st.dirCirc, name: "Dir_circ" });
  inputRow(sh, { item: "Direct: centre spacing", v: MV_SPACINGS.find((s) => s.value === st.dirSp)?.label || st.dirSp });
  sh.blank();
  head4(sh, "Runs");
  inputRow(sh, { item: "Angle θ (cos θ = power factor)", v: st.theta, unit: "°", name: "Theta" });
  inputRow(sh, { item: "Volt drop limit (cumulative)", v: st.vdLimit, unit: "%", name: "VD_limit" });
  inputRow(sh, { item: "Conductor temperature for R", v: st.tCond, unit: "°C", name: "T_cond", source: "20 °C reproduces a spreadsheet that uses the table value raw; 90 °C is the XLPE limit" });
  inputRow(sh, { item: "Cable length slack factor", v: st.slack, name: "Slack" });
  inputRow(sh, { item: "Spares on ordered length", v: st.spares, unit: "%", name: "Spares" });
  sh.blank();
  calcHeader(sh, "Design current");
  calcRow(sh, { item: "Current per inverter, referred to MV", name: "I_inv", dp: 3, unit: "A", tool: num(iInv), f: "S_inv/(SQRT(3)*U_mv)" });
  sh.checkColours("D1:D60");

  // Capacity by size
  const cap = wb.sheet("Capacity", { widths: [10, 10, 9, 9, 9, 9, 12, 10, 9, 9, 9, 9, 12, 12, 12, 46] });
  cap.add([{ v: "Derated capacity by size (formulas over the table values)", s: "title" }]);
  cap.add([{ v: "Each factor is the table value, or the straight line between its two bracketing rows over the named input. PVhub's derated figures are in the last columns with a check.", s: "subtitle" }]);
  const H = ["Size mm²", "Duct base A", "f temp", "f depth", "f soil", "f group", "Duct derated A", "Direct base A", "f temp", "f depth", "f soil", "f group", "Direct derated A", "R20 Ω/m", "X Ω/m", "PVhub duct / direct, check"];
  cap.add(H.map((h) => ({ v: h, s: "head" })));
  const c0 = cap.next;
  const fcell = (br, xName) => {
    if (br.manual) return { v: br.value, s: "input", numFmt: "0.000" };
    const ff = factorFormula(br, xName);
    return { f: ff.f, v: num(br.value) ?? undefined, s: "calc", numFmt: "0.000" };
  };
  for (const c of caps) {
    const r = cap.next;
    const d = c.duct, g = c.direct;
    const baseCell = (b, col) => (c.extrap
      ? { f: `(${lit(capBase(caps, 400, col))}+(${lit(capBase(caps, 400, col))}-${lit(capBase(caps, 300, col))})/100*(${c.size}-400))*(1-Safety/100)`, v: num(b), s: "calc", numFmt: "0.0" }
      : { v: num(b) ?? undefined, s: "input" });
    cap.add([
      { v: c.extrap ? `${c.size} EXTRAPOLATED` : c.size, s: c.extrap ? "hlInterp" : "label" },
      baseCell(d.base, "duct"), fcell(d.bT, "T_gnd"), fcell(d.bD, "Depth"), fcell(d.bS, "Soil"), fcell(d.bG, "Duct_circ"),
      { f: `IF(ISNUMBER(F${r}),B${r}*C${r}*D${r}*E${r}*F${r},"—")`, v: num(d.derated) ?? undefined, s: "result", numFmt: "0.0" },
      baseCell(g.base, "buried"), fcell(g.bT, "T_gnd"), fcell(g.bD, "Depth"), fcell(g.bS, "Soil"), fcell(g.bG, "Dir_circ"),
      { f: `IF(ISNUMBER(L${r}),H${r}*I${r}*J${r}*K${r}*L${r},"—")`, v: num(g.derated) ?? undefined, s: "result", numFmt: "0.0" },
      { v: c.r, s: "input", numFmt: "0.0000000" }, { v: c.x, s: "input", numFmt: "0.0000000" },
      { v: `${d.derated == null ? "—" : d.derated.toFixed(3)} / ${g.derated == null ? "—" : g.derated.toFixed(3)}`, s: "tool" },
      { f: `IF(AND(OR(NOT(ISNUMBER(G${r})),ABS(G${r}-${num(d.derated) ?? 0})<=0.000001*MAX(1,ABS(G${r}))),OR(NOT(ISNUMBER(M${r})),ABS(M${r}-${num(g.derated) ?? 0})<=0.000001*MAX(1,ABS(M${r})))),"OK","DIFFERS")`, v: "OK", s: "check" },
    ]);
  }
  const c1 = cap.next - 1;
  cap.checkColours(`Q${c0}:Q${c1}`);
  cap.blank();
  cap.add([{ v: `Sources: base ratings ${mvRef("B.3")} (to 400 mm²); temperature ${mvRef("B.11")}; depth: IEC 60287 derived, as in the source workbook; soil ${mvRef("B.15")} (ducts) and ${mvRef("B.14")} (direct); grouping ${mvRef("B.21")} (ducts) and ${mvRef("B.19")} (direct). R: IEC 60228 class 2 aluminium at 20 °C. X: trefoil.`, s: "note" }]);

  // Runs
  const rs = wb.sheet("Runs", { widths: [8, 8, 8, 10, 9, 9, 10, 10, 12, 12, 11, 12, 12, 11, 12, 11, 11, 10, 12, 10] });
  rs.add([{ v: "Collector runs: current builds up along each branch", s: "title" }]);
  rs.add([{ v: "Columns A to G are inputs. Derated capacity, R and X are looked up on the Capacity sheet by size.", s: "subtitle" }]);
  const RH = ["Branch", "From", "To", "Inverters", "Install", "Size mm²", "Route m", "Run A", "Cumulative A", "Derated A", "Utilisation", "R op Ω/m", "X Ω/m", "ΔV run V", "Cum ΔV V", "Cum ΔV %", "Cable m", "Verdict", "PVhub cum A / %", "Check"];
  rs.add(RH.map((h) => ({ v: h, s: "head" })));
  const r0 = rs.next;
  const capCol = (col) => `Capacity!$${col}$${c0}:$${col}$${c1}`;
  const sizeKey = `Capacity!$A$${c0}:$A$${c1}`;
  runs.forEach((rn, i) => {
    const r = rs.next;
    const first = i === 0;
    const sizeLabel = caps.find((c) => c.size === rn.size)?.extrap ? `${rn.size} EXTRAPOLATED` : rn.size;
    rs.add([
      { v: rn.branch, s: "input" }, { v: String(rn.from), s: "input" }, { v: String(rn.to), s: "input" }, { v: rn.inv, s: "input" },
      { v: rn.install, s: "input" }, { v: sizeLabel, s: "input" }, { v: rn.dist, s: "input" },
      { f: `D${r}*I_inv`, v: num(rn.runI), s: "calc", numFmt: "0.00" },
      { f: first ? `H${r}` : `IF(A${r}=A${r - 1},I${r - 1}+H${r},H${r})`, v: num(rn.cum), s: "result", numFmt: "0.00" },
      { f: `IF(E${r}="duct",INDEX(${capCol("G")},MATCH(F${r},${sizeKey},0)),INDEX(${capCol("M")},MATCH(F${r},${sizeKey},0)))`, v: num(rn.derated) ?? undefined, s: "calc", numFmt: "0.0" },
      { f: `IF(ISNUMBER(J${r}),I${r}/J${r},"—")`, v: rn.derated ? rn.cum / rn.derated : undefined, s: "calc", numFmt: "0.000" },
      { f: `INDEX(${capCol("N")},MATCH(F${r},${sizeKey},0))*(1+0.00403*(T_cond-20))`, s: "calc", numFmt: "0.00000000" },
      { f: `INDEX(${capCol("O")},MATCH(F${r},${sizeKey},0))`, s: "calc", numFmt: "0.00000000" },
      { f: `SQRT(3)*I${r}*(L${r}*COS(RADIANS(Theta))+M${r}*SIN(RADIANS(Theta)))*G${r}`, v: num(rn.dv), s: "calc", numFmt: "0.000" },
      { f: first ? `N${r}` : `IF(A${r}=A${r - 1},O${r - 1}+N${r},N${r})`, s: "calc", numFmt: "0.000" },
      { f: `O${r}/(U_mv*1000)*100`, v: num(rn.cumPct), s: "result", numFmt: "0.0000" },
      { f: `G${r}*3*Slack`, v: num(rn.len), s: "calc", numFmt: "0.0" },
      { f: `IF(AND(ISNUMBER(J${r}),I${r}<=J${r},P${r}<=VD_limit),"PASS","FAIL")`, v: rn.derated !== null && rn.cum <= rn.derated && rn.cumPct <= st.vdLimit ? "PASS" : "FAIL", s: "check" },
      { v: `${rn.cum.toFixed(4)} / ${rn.cumPct.toFixed(5)}`, s: "tool" },
      { f: `IF(AND(ABS(I${r}-${lit(rn.cum)})<=0.000001*MAX(1,ABS(I${r})),ABS(P${r}-${lit(rn.cumPct)})<=0.000001*MAX(1,ABS(P${r}))),"OK","DIFFERS")`, v: "OK", s: "check" },
    ]);
  });
  const r1 = rs.next - 1;
  rs.checkColours(`R${r0}:R${r1}`); rs.checkColours(`T${r0}:T${r1}`);
  rs.blank();
  // BOM by size
  rs.add([{ v: "Cable by size", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }]);
  rs.add(["Size mm²", "Runs", "Cable m", "With spares m", "PVhub m", "Check"].map((h) => ({ v: h, s: "head" })));
  const b0 = rs.next;
  for (const b of bom) {
    const r = rs.next;
    const key = caps.find((c) => c.size === b.size)?.extrap ? `${b.size} EXTRAPOLATED` : b.size;
    rs.add([{ v: key, s: "label" }, { f: `COUNTIF(F${r0}:F${r1},A${r})`, v: b.count, s: "calc" }, { f: `SUMIF(F${r0}:F${r1},A${r},Q${r0}:Q${r1})`, v: b.len, s: "calc", numFmt: "0.0" },
      { f: `C${r}*(1+Spares/100)`, v: b.withSpares, s: "result", numFmt: "0.0" }, { v: b.withSpares, s: "tool", numFmt: "0.0" },
      { f: `IF(ABS(D${r}-E${r})<=0.000001*MAX(1,ABS(E${r})),"OK","DIFFERS")`, v: "OK", s: "check" }]);
  }
  rs.checkColours(`F${b0}:F${rs.next - 1}`);
  // reference tables
  const ref = wb.sheet("IEC tables used", { widths: [18, 14, 14, 14, 14, 14, 50] });
  ref.add([{ v: "The shared lookups, rows in use marked", s: "title" }]);
  ref.add([{ v: "Green: read straight off the row. Amber: the two rows an interpolated value sits between.", s: "subtitle" }]);
  ref.blank();
  const anyCap = caps[0];
  const writeBr = (title, rows, br) => {
    ref.add([{ v: title, s: "section" }, { v: "", s: "section" }]);
    ref.add([{ v: "x", s: "head" }, { v: "factor", s: "head" }]);
    for (const [x, y] of rows) {
      const k = !br || br.manual || !br.lo ? null : br.lo[0] === br.hi[0] ? (x === br.lo[0] ? "hl" : null) : (x === br.lo[0] || x === br.hi[0] ? "hlInterp" : null);
      ref.add([{ v: x, s: k || "label" }, { v: y ?? "not tabulated", s: k || "label" }]);
    }
    ref.blank();
  };
  writeBr(`${mvRef("B.11")}: ground temperature, °C`, MV_TEMP_GROUND, anyCap.duct.bT);
  const colOf = (sp) => sp;
  writeBr(`${mvRef("B.21")}: grouping in ducts, ${MV_SPACINGS.find((s) => s.value === st.ductSp)?.label}, by circuits`, MV_GROUP_DUCT.filter((r) => r[colOf(st.ductSp)] != null).map((r) => [r.circuits, r[st.ductSp]]), anyCap.duct.bG);
  writeBr(`${mvRef("B.19")}: grouping direct, ${MV_SPACINGS.find((s) => s.value === st.dirSp)?.label}, by circuits`, MV_GROUP_DIRECT.filter((r) => r[colOf(st.dirSp)] != null).map((r) => [r.circuits, r[st.dirSp]]), anyCap.direct.bG);
  return wb;
}
function capBase(caps, size, col) {
  // the 300 and 400 mm² rows the extrapolation extends; read off the caps the tab built
  const c = caps.find((x) => x.size === size);
  return col === "duct" ? c.duct.base : c.direct.base;
}
