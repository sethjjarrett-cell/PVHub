/* The string sizing calculation as an Excel workbook, to be checked by hand.
 *
 * Every input the String Sizing tab used is written as a named blue cell, and every step of
 * src/stringSizing.js is rewritten as an Excel formula over those names, beside the figure PVhub
 * showed and a check that the two agree. The formulas are a second, independent working: if
 * PVhub and Excel disagree, the Check column says DIFFERS on opening.
 *
 * The conventions are the tab's own and the formulas keep them: the temperature extremes are
 * MIN of the lows and MAX of the highs, never averaged; N_max rounds down (INT) and N_min up
 * (ROUNDUP), because one module more over-volts the inverter on the coldest morning and one fewer
 * drops out of the full-power window on the hottest afternoon. No React.
 */
import { Workbook, readMe, inputRow, inputHeader, calcHeader, calcRow, CALC_WIDTHS } from "./xlsx.js";
import { RISE_TABLE } from "./stringSizing.js";

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function stringWorkbook({ mod, inv, tSrc, siteT, frameP, nSel, r, project = "" }) {
  const wb = new Workbook({ title: "PVhub string sizing" });
  const rise = RISE_TABLE[siteT.riseIdx];
  readMe(wb, {
    title: "PVhub — string sizing workings",
    lines: [
      "What this checks:",
      "The longest string the inverter can take on the coldest morning (open-circuit voltage against the inverter and module maximum), the shortest that stays in the inverter's full-power window on the hottest afternoon, the recommended length, and how many strings each MPPT input takes.",
      "Basis:",
      "IEC 62548 approach. Cell temperatures: T_cell,min = T_low - margin; T_cell,max = T_high + mounting rise + margin. Voltages corrected linearly from STC (25 C) with the module's temperature coefficients.",
      "Conventions kept in the formulas:",
      "T_low is the MIN of every source's low and T_high the MAX of every source's high; averaging would soften exactly the extreme the check exists for.",
      "N_max rounds DOWN (INT) and N_min rounds UP (ROUNDUP). The recommendation trades modules for frame divisibility and falls back to N_max if the divisible length drops below N_min.",
      "The minimum uses the inverter's FULL-POWER lower bound from its P-V curve, not the MPPT tracking lower bound on the datasheet front page.",
      project ? `Project: ${project}` : "",
    ].filter(Boolean),
  });
  const sh = wb.sheet("String sizing", { widths: CALC_WIDTHS });
  sh.add([{ v: "String sizing — inputs and workings", s: "title" }]);
  sh.add([{ v: "Blue cells are inputs. Change one and every formula below recalculates.", s: "subtitle" }]);
  sh.blank();
  const head = (t) => inputHeader(sh, t);
  head("Module (STC nameplate)");
  inputRow(sh, { item: "Voc", v: num(mod.voc), unit: "V", name: "Voc", source: "Module datasheet" });
  inputRow(sh, { item: "Vmp", v: num(mod.vmp), unit: "V", name: "Vmp", source: "Module datasheet" });
  inputRow(sh, { item: "Isc", v: num(mod.isc), unit: "A", name: "Isc", source: "Module datasheet" });
  inputRow(sh, { item: "Imp", v: num(mod.imp), unit: "A", name: "Imp", source: "Module datasheet" });
  inputRow(sh, { item: "Pmax", v: num(mod.pmax), unit: "Wp", name: "Pmax", source: "Module datasheet" });
  inputRow(sh, { item: "Maximum system voltage", v: num(mod.vSysMax), unit: "V", name: "V_sys", source: "Module datasheet (blank: the inverter's limit alone)" });
  inputRow(sh, { item: "β Voc", v: num(mod.bVoc), unit: "%/°C", name: "bVoc", source: "Module datasheet" });
  inputRow(sh, { item: "β Vmp (datasheet, if published)", v: num(mod.bVmp), unit: "%/°C", name: "bVmp_ds", source: "Module datasheet; blank if not published" });
  inputRow(sh, { item: "γ Pmax", v: num(mod.gPmax), unit: "%/°C", name: "gPmax", source: "Module datasheet" });
  inputRow(sh, { item: "α Isc", v: num(mod.aIsc), unit: "%/°C", name: "aIsc", source: "Module datasheet" });
  inputRow(sh, { item: "Vmp at NOCT (third route only)", v: num(mod.vmpNoct), unit: "V", name: "Vmp_NOCT", source: "Module datasheet" });
  inputRow(sh, { item: "NOCT", v: num(mod.noct), unit: "°C", name: "NOCT", source: "Module datasheet" });
  inputRow(sh, { item: "Cells in series", v: num(mod.cells), unit: "", name: "Cells", source: "Module datasheet" });
  inputRow(sh, { item: "Diode ideality factor", v: num(mod.ideality), unit: "", name: "Ideality", source: "Typical 1.0 to 1.5" });
  sh.blank();
  head("Inverter / MPPT");
  inputRow(sh, { item: "Maximum DC input voltage", v: num(inv.vMax), unit: "V", name: "V_inv_max", source: "Inverter datasheet" });
  inputRow(sh, { item: "Full-power window, upper", v: num(inv.fpHi), unit: "V", name: "V_fp_hi", source: "Inverter P-V curve" });
  inputRow(sh, { item: "Full-power window, lower", v: num(inv.fpLo), unit: "V", name: "V_fp_lo", source: "Inverter P-V curve (not the tracking range)" });
  inputRow(sh, { item: "MPPT tracking lower", v: num(inv.trackLo), unit: "V", name: "V_track_lo", source: "Inverter datasheet" });
  inputRow(sh, { item: "Start-up voltage", v: num(inv.vStart), unit: "V", name: "V_start", source: "Inverter datasheet" });
  inputRow(sh, { item: "Maximum current per MPPT", v: num(inv.iMppt), unit: "A", name: "I_mppt", source: "Inverter datasheet" });
  inputRow(sh, { item: "Maximum strings per MPPT (connectors)", v: num(inv.connMax), unit: "", name: "Conn_max", source: "Inverter datasheet" });
  inputRow(sh, { item: "MPPT inputs", v: num(inv.nMppt), unit: "", name: "N_mppt", source: "Inverter datasheet" });
  inputRow(sh, { item: "AC rating at design ambient", v: num(inv.acKva), unit: "kVA", name: "S_ac", source: "Inverter datasheet" });
  sh.blank();
  sh.add([{ v: "Site temperatures (every source; the extremes are taken, never the average)", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }]);
  sh.add(["Source", "Low °C", "High °C", ""].map((h) => ({ v: h, s: "head" })));
  const t0 = sh.next;
  for (const t of tSrc) sh.add([{ v: t.name, s: "label" }, { v: num(t.lo) ?? undefined, s: "input" }, { v: num(t.hi) ?? undefined, s: "input" }]);
  const t1 = sh.next - 1;
  sh.blank();
  head("Mounting, margins and frame");
  inputRow(sh, { item: `Temperature rise over ambient (${rise.label})`, v: rise.rise, unit: "K", name: "T_rise", source: "PVhub's mounting table" });
  inputRow(sh, { item: "Safety margin (applied both ways)", v: num(siteT.margin), unit: "K", name: "Margin", source: "Entered" });
  inputRow(sh, { item: "Modules per frame row (P)", v: num(frameP), unit: "", name: "Frame_P", source: "Frame tab" });
  inputRow(sh, { item: "String length chosen by hand", v: num(nSel), unit: "modules", name: "N_selected", source: "Blank: the recommendation is used" });
  sh.blank();

  calcHeader(sh, "Workings");
  const route3 = "((Vmp_NOCT-Vmp)-Cells*Ideality*0.00008617*(273.15+NOCT)*LN(0.8))/Vmp/(NOCT-25)*100";
  calcRow(sh, { item: "1  β Vmp used", name: "bVmp_used", dp: 4, unit: "%/°C", tool: num(r.bVmpUsed),
    f: `IF(ISNUMBER(bVmp_ds),bVmp_ds,IF(AND(ISNUMBER(gPmax),ISNUMBER(aIsc)),gPmax-aIsc,IF(AND(ISNUMBER(Vmp_NOCT),ISNUMBER(NOCT),ISNUMBER(Cells),ISNUMBER(Ideality)),${route3},"no route")))`,
    note: `Datasheet value if published, else γPmax − αIsc, else the NOCT delta corrected for irradiance. PVhub used: ${r.method}.` });
  calcRow(sh, { item: "2  T_low (coldest source)", name: "T_low", dp: 1, unit: "°C", tool: num(r.tLo), f: `MIN(B${t0}:B${t1})`, note: "The MIN of every low. Averaging would soften the very extreme the check is for." });
  calcRow(sh, { item: "    T_high (hottest source)", name: "T_high", dp: 1, unit: "°C", tool: num(r.tHi), f: `MAX(C${t0}:C${t1})`, note: "The MAX of every high." });
  calcRow(sh, { item: "3  Cell temperature, minimum", name: "Tc_min", dp: 1, unit: "°C", tool: num(r.tcMin), f: "T_low-Margin", note: "A module at dawn is at ambient: no sun, no rise." });
  calcRow(sh, { item: "    Cell temperature, maximum", name: "Tc_max", dp: 1, unit: "°C", tool: num(r.tcMax), f: "T_high+T_rise+Margin", note: "Ambient plus the rise for the mounting." });
  calcRow(sh, { item: "4  Voc at minimum cell temperature (per module)", name: "Voc_cold", dp: 3, unit: "V", tool: r.bad ? null : num(r.vocCold1), f: "Voc*(1+bVoc/100*(Tc_min-25))", note: "Voltage rises as the cell cools; this is the highest a module ever reaches." });
  calcRow(sh, { item: "    Vmp at maximum cell temperature (per module)", name: "Vmp_hot", dp: 3, unit: "V", tool: r.bad ? null : num(r.vmpHot1), f: "Vmp*(1+bVmp_used/100*(Tc_max-25))", note: "The lowest working voltage, on the hottest afternoon." });
  calcRow(sh, { item: "    Vmp at minimum cell temperature (per module)", name: "Vmp_cold", dp: 3, unit: "V", tool: r.bad ? null : num(r.vmpCold1), f: "Vmp*(1+bVmp_used/100*(Tc_min-25))", note: "The highest working voltage." });
  calcRow(sh, { item: "5  Voltage ceiling", name: "V_ceiling", dp: 0, unit: "V", tool: num(r.ceiling), f: "IF(ISNUMBER(V_sys),MIN(V_inv_max,V_sys),V_inv_max)", note: "The lower of the inverter's maximum input and the module's system voltage." });
  calcRow(sh, { item: "6  N_max: longest string (rounded DOWN)", name: "N_max", dp: 0, unit: "modules", tool: r.bad ? null : num(r.nMax), f: "INT(V_ceiling/Voc_cold)", note: "Rounded down: one module more over-volts the inverter on the coldest morning." });
  calcRow(sh, { item: "7  N_min: shortest string (rounded UP)", name: "N_min", dp: 0, unit: "modules", tool: r.bad ? null : num(r.nMin), f: "ROUNDUP(V_fp_lo/Vmp_hot,0)", note: "Rounded up: one module fewer drops out of the full-power window on the hottest afternoon." });
  calcRow(sh, { item: "8  Longest length divisible by P", name: "N_div", dp: 0, unit: "modules", tool: r.bad ? null : num(r.nDivCand), f: "N_max-MOD(N_max,MAX(1,Frame_P))", note: "Whole frame rows per string." });
  calcRow(sh, { item: "    N_rec: recommended length", name: "N_rec", dp: 0, unit: "modules", tool: num(r.nRec), f: 'IF(N_max>=N_min,IF(N_div>=N_min,N_div,N_max),"no valid length")', note: "The divisible length if it is still at least N_min, else N_max." });
  calcRow(sh, { item: "    N in use", name: "N_used", dp: 0, unit: "modules", tool: num(r.N), f: 'IF(ISNUMBER(N_selected),N_selected,IF(ISNUMBER(N_rec),N_rec,1))', note: "A length chosen by hand wins; otherwise the recommendation." });
  calcRow(sh, { item: "9  String Voc on the coldest morning", dp: 1, unit: "V", tool: r.bad ? null : num(r.vocColdN), f: "N_used*Voc_cold" });
  calcRow(sh, { item: "    ... within the voltage ceiling?", text: true, tool: r.bad ? null : (r.vocColdN <= r.ceiling ? "PASS" : "FAIL"), f: 'IF(N_used*Voc_cold<=V_ceiling,"PASS","FAIL")' });
  calcRow(sh, { item: "    String Vmp on the hottest afternoon", dp: 1, unit: "V", tool: r.bad ? null : num(r.vmpHotN), f: "N_used*Vmp_hot" });
  calcRow(sh, { item: "    ... above the full-power lower bound?", text: true, tool: r.bad ? null : (r.vmpHotN >= inv.fpLo ? "PASS" : "FAIL"), f: 'IF(N_used*Vmp_hot>=V_fp_lo,"PASS","FAIL")' });
  calcRow(sh, { item: "    String Vmp when cold", dp: 1, unit: "V", tool: r.bad ? null : num(r.vmpColdN), f: "N_used*Vmp_cold" });
  calcRow(sh, { item: "    ... below the full-power upper bound (no derating)?", text: true, tool: r.bad ? null : (r.vmpColdN <= inv.fpHi ? "PASS" : "FAIL"), f: 'IF(N_used*Vmp_cold<=V_fp_hi,"PASS","FAIL")', note: "Above it the inverter still works but limits power: a yield question, not a safety one." });
  calcRow(sh, { item: "10 Start-up voltage in use", name: "V_start_used", dp: 0, unit: "V", tool: num(r.startV), f: 'IF(COUNT(V_start,V_track_lo)=0,"none given",MAX(V_start,V_track_lo))', note: "The higher of the start-up voltage and the tracking lower bound." });
  calcRow(sh, { item: "    Modules needed to start on a hot morning", dp: 0, unit: "modules", tool: num(r.nStart), f: 'IF(ISNUMBER(V_start_used),ROUNDUP(V_start_used/Vmp_hot,0),"—")' });
  calcRow(sh, { item: "11 Strings per MPPT by current", name: "Str_by_I", dp: 0, unit: "strings", tool: num(r.byIsc), f: 'IF(AND(ISNUMBER(I_mppt),Isc>0),INT(I_mppt/Isc),"—")', note: "Rounded down: the MPPT's current limit divided by one string's Isc." });
  calcRow(sh, { item: "    Strings per MPPT", name: "Str_par", dp: 0, unit: "strings", tool: num(r.strPar), f: 'IF(AND(ISNUMBER(Str_by_I),ISNUMBER(Conn_max)),MIN(Conn_max,Str_by_I),IF(ISNUMBER(Str_by_I),Str_by_I,IF(ISNUMBER(Conn_max),Conn_max,"—")))', note: "The lower of the connector limit and the current headroom." });
  calcRow(sh, { item: "    Power per string", name: "P_string", dp: 0, unit: "Wp", tool: num(r.pString), f: "N_used*Pmax" });
  calcRow(sh, { item: "    Power per MPPT", name: "P_mppt", dp: 0, unit: "Wp", tool: num(r.pMppt), f: 'IF(ISNUMBER(Str_par),Str_par*P_string,"—")' });
  calcRow(sh, { item: "    DC power per inverter", name: "P_inv", dp: 0, unit: "Wp", tool: num(r.pInv), f: 'IF(ISNUMBER(P_mppt),P_mppt*N_mppt,"—")' });
  calcRow(sh, { item: "    DC/AC ratio", dp: 3, unit: "", tool: num(r.dcac), f: 'IF(AND(ISNUMBER(P_inv),ISNUMBER(S_ac),S_ac>0),P_inv/1000/S_ac,"—")', note: "At full strings on every input." });
  sh.checkColours("D1:D200");
  return wb;
}
