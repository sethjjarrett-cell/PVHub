/* Where every tabulated cable value comes from: standard, table, column. One list, read by the
 * on-screen working, the Excel workbooks and the standard viewer, so the three always cite the
 * same row of the same table. No React.
 *
 * `find` is what the standard viewer searches a PDF's text for to land on the right page; the
 * table number is the anchor because page numbers change between editions and printings.
 *
 * The table numbers are the ones cableData.js has always cited. Numbering moves between editions
 * of IEC 60364-5-52, so the viewer is also the check on them: it shows the page it found and
 * says when the value it was looking for is not on it.
 */
import {
  DC_CCC, AC_CCC, LV_TEMP_AIR, LV_TEMP_GROUND, LV_GROUP_AIR, LV_GROUP_DUCT, LV_GROUP_DIRECT,
  LV_SOIL_DUCT, LV_SOIL_DIRECT, DC_R20, AL_R20, LV_DUCT_SPACINGS, LV_DIRECT_SPACINGS,
} from "./cableData.js";

export const STD = {
  lv: { id: "iec60364-5-52", name: "IEC 60364-5-52", title: "Low-voltage electrical installations, Part 5-52: wiring systems" },
  r: { id: "iec60228", name: "IEC 60228", title: "Conductors of insulated cables" },
  mv: { id: "iec60502-2", name: "IEC 60502-2", title: "Power cables 1 kV to 30 kV, Part 2" },
};

/* The base current-carrying capacity of one size, by cable kind and installation. */
export function baseRef(kind, install) {
  const col = install === "air" ? null : install === "duct" ? "D1" : "D2";
  if (kind === "dc") return install === "air"
    ? { std: STD.lv, table: "B.52.12", find: ["B.52.12"], column: "Method E, 2 loaded conductors, copper, XLPE/EPR",
        colHint: ["E"], what: "base current-carrying capacity" }
    : { std: STD.lv, table: "B.52.4", find: ["B.52.4"], column: `Method ${col}, 2 loaded conductors, copper, XLPE/EPR`,
        colHint: [col], what: "base current-carrying capacity" };
  return install === "air"
    ? { std: STD.lv, table: "B.52.13", find: ["B.52.13"], column: "Method F, trefoil, aluminium, XLPE/EPR", colHint: ["F"], what: "base current-carrying capacity" }
    : { std: STD.lv, table: "B.52.4", find: ["B.52.4"], column: `Method ${col}, aluminium, XLPE/EPR`, colHint: [col], what: "base current-carrying capacity" };
}
export const tempRef = (install) => install === "air"
  ? { std: STD.lv, table: "B.52.14", find: ["B.52.14"], column: "XLPE and EPR, ambient air (30 °C base)", colHint: ["XLPE"], what: "ambient air temperature factor" }
  : { std: STD.lv, table: "B.52.15", find: ["B.52.15"], column: "XLPE and EPR, ground (20 °C base)", colHint: ["XLPE"], what: "ground temperature factor" };
export const groupRef = (install) => install === "air"
  ? { std: STD.lv, table: "B.52.17", find: ["B.52.17"], column: "Item 1: bunched in air, on a surface, embedded or enclosed", colHint: ["1"], what: "grouping factor" }
  : install === "duct"
    ? { std: STD.lv, table: "B.52.19A", find: ["B.52.19A", "B.52.19"], column: "Multi-core cables in ducts in the ground, by duct-to-duct clearance", colHint: [], what: "grouping factor" }
    : { std: STD.lv, table: "B.52.18", find: ["B.52.18"], column: "Cables laid directly in the ground, by cable-to-cable clearance", colHint: [], what: "grouping factor" };
export const soilRef = (install) => ({ std: STD.lv, table: "B.52.16", find: ["B.52.16"],
  column: install === "duct" ? "In buried ducts (2.5 K·m/W base)" : "Direct buried (2.5 K·m/W base)", colHint: [], what: "soil thermal resistivity factor" });
export const depthRef = () => ({ std: null, table: null, find: [], column: "Depth of laying (0.8 m base), IEC 60287 derived, as used in the source workbook",
  what: "depth factor", note: "Not an IEC 60364-5-52 table: there is no page of that standard to show for it." });
export const rRef = (kind) => kind === "dc"
  ? { std: STD.r, table: "3", find: ["Table 3"], column: "Class 5 flexible copper, tinned (maximum resistance at 20 °C)", colHint: ["tinned"], what: "conductor resistance at 20 °C" }
  : { std: STD.r, table: "2", find: ["Table 2"], column: "Class 2 stranded aluminium (maximum resistance at 20 °C)", colHint: ["Aluminium"], what: "conductor resistance at 20 °C" };

export const cite = (r) => (r.std ? `${r.std.name} Table ${r.table}, ${r.column}` : r.column);

/* The table rows behind each lookup, for the reference sheet and the on-screen fallback. */
export function tableRows(kind, factor, install, extra = {}) {
  if (factor === "base") {
    const t = kind === "dc" ? DC_CCC : AC_CCC;
    return { head: ["Size mm²", "Rating A"], rows: t.map((r) => [r.size, r[install]]) };
  }
  if (factor === "temp") return { head: ["Temperature °C", "Factor"], rows: install === "air" ? LV_TEMP_AIR : LV_TEMP_GROUND };
  if (factor === "soil") return { head: ["Resistivity K·m/W", "Factor"], rows: install === "duct" ? LV_SOIL_DUCT : LV_SOIL_DIRECT };
  if (factor === "group") {
    if (install === "air") return { head: ["Circuits", "Factor"], rows: LV_GROUP_AIR };
    const t = install === "duct" ? LV_GROUP_DUCT : LV_GROUP_DIRECT;
    const sp = install === "duct" ? LV_DUCT_SPACINGS : LV_DIRECT_SPACINGS;
    const col = extra.spacing;
    return { head: ["Circuits", `Factor (${sp.find((s) => s.value === col)?.label || col})`], rows: t.filter((r) => r[col] != null).map((r) => [r.circuits, r[col]]) };
  }
  if (factor === "r") return { head: ["Size mm²", "R at 20 °C, Ω/km"], rows: (kind === "dc" ? DC_R20 : AL_R20).map((r) => [r.size, Number((r.r * 1000).toPrecision(4))]) };
  return { head: [], rows: [] };
}
