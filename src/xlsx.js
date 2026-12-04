/* A small .xlsx writer: sheets of values and live formulas, named inputs, a handful of styles,
 * conditional colour on check cells, frozen header rows. Enough to hand someone a calculation
 * they can recompute in Excel, which is the point of every workbook PVhub exports.
 *
 * Why not a library: SheetJS's npm release is years stale and its maintained build lives off
 * npm, and ExcelJS is a megabyte for what is a zip of a few XML files. fflate, which PVhub
 * already ships for KMZ, does the zip.
 *
 * Formulas are written with the value PVhub calculated as the cached result, and the workbook
 * asks Excel to recalculate everything when it opens (fullCalcOnLoad). So the file shows the
 * tool's numbers in any viewer, and Excel's own on opening; where a sheet carries a check column
 * comparing the two, a disagreement shows the moment the file is opened.
 *
 * No React.
 */
import { zipSync, strToU8 } from "fflate";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  // characters XML 1.0 forbids
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

export function colName(i) {           // 0 -> A
  let s = "", n = i + 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
export const ref = (col, row, abs = false) => (abs ? `$${colName(col)}$${row}` : `${colName(col)}${row}`);

/* A defined name Excel will accept: letters, digits, underscore and dot, starting with a letter
 * or underscore, and not readable as a cell reference (R20, N1, A1) or as R/C. */
export function validName(n) {
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(n)) return false;
  if (/^[A-Za-z]{1,3}[0-9]+$/.test(n)) return false;
  if (/^[RrCc]$/.test(n)) return false;
  if (/^[Rr][0-9]*[Cc][0-9]*$/.test(n)) return false;
  return n.length <= 255;
}

/* ------------------------------------------------------------------ styles */

const BASE_STYLES = {
  title: { bold: true, size: 14 },
  subtitle: { italic: true, color: "FF5C6572" },
  section: { bold: true, size: 11.5, fill: "FFE8EEF5", border: true },
  head: { bold: true, color: "FFFFFFFF", fill: "FF31435F", border: true, wrap: true },
  label: { border: true },
  note: { italic: true, color: "FF5C6572", wrap: true },
  text: { border: true, wrap: true },
  input: { color: "FF1F4FD8", border: true, fill: "FFFFF7E6" },      // blue on pale amber: typed or imported
  calc: { border: true },                                            // black: a formula
  result: { bold: true, border: true },
  tool: { color: "FF5C6572", border: true },                         // what PVhub calculated
  check: { bold: true, border: true, align: "center" },
  code: { font: "Consolas", border: true, color: "FF31435F", wrap: true },
  hl: { border: true, fill: "FFD8F5D0", bold: true },                // the row a value was read from
  hlInterp: { border: true, fill: "FFFFE9B8", bold: true },          // a bracketing row of an interpolation
};

class Styles {
  constructor() {
    this.fonts = ['<font><sz val="10.5"/><name val="Calibri"/></font>'];
    this.fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
    this.borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>',
      '<border><left style="thin"><color rgb="FFD0D6DE"/></left><right style="thin"><color rgb="FFD0D6DE"/></right><top style="thin"><color rgb="FFD0D6DE"/></top><bottom style="thin"><color rgb="FFD0D6DE"/></bottom><diagonal/></border>'];
    this.numFmts = [];
    this.xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
    this.keys = new Map([["", 0]]);
  }
  fmtId(code) {
    if (!code) return 0;
    const builtin = { "0": 1, "0.00": 2, "#,##0": 3, "#,##0.00": 4, "0%": 9, "0.00%": 10, "@": 49 };
    if (builtin[code] != null) return builtin[code];
    let i = this.numFmts.findIndex((f) => f.code === code);
    if (i < 0) { this.numFmts.push({ id: 164 + this.numFmts.length, code }); i = this.numFmts.length - 1; }
    return this.numFmts[i].id;
  }
  index(spec = {}) {
    const key = JSON.stringify(spec);
    if (this.keys.has(key)) return this.keys.get(key);
    const font = `<font>${spec.bold ? "<b/>" : ""}${spec.italic ? "<i/>" : ""}<sz val="${spec.size || 10.5}"/>${spec.color ? `<color rgb="${spec.color}"/>` : ""}<name val="${spec.font || "Calibri"}"/></font>`;
    let fontId = this.fonts.indexOf(font); if (fontId < 0) { this.fonts.push(font); fontId = this.fonts.length - 1; }
    let fillId = 0;
    if (spec.fill) {
      const fill = `<fill><patternFill patternType="solid"><fgColor rgb="${spec.fill}"/><bgColor indexed="64"/></patternFill></fill>`;
      fillId = this.fills.indexOf(fill); if (fillId < 0) { this.fills.push(fill); fillId = this.fills.length - 1; }
    }
    const borderId = spec.border ? 1 : 0;
    const numFmtId = this.fmtId(spec.numFmt);
    const align = spec.wrap || spec.align ? `<alignment${spec.wrap ? ' wrapText="1" vertical="top"' : ""}${spec.align ? ` horizontal="${spec.align}"` : ""}/>` : "";
    const attrs = `numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${numFmtId ? ' applyNumberFormat="1"' : ""}${fontId ? ' applyFont="1"' : ""}${fillId ? ' applyFill="1"' : ""}${borderId ? ' applyBorder="1"' : ""}${align ? ' applyAlignment="1"' : ""}`;
    this.xfs.push(align ? `<xf ${attrs}>${align}</xf>` : `<xf ${attrs}/>`);
    const id = this.xfs.length - 1;
    this.keys.set(key, id);
    return id;
  }
  xml() {
    const nf = this.numFmts.length ? `<numFmts count="${this.numFmts.length}">${this.numFmts.map((f) => `<numFmt numFmtId="${f.id}" formatCode="${esc(f.code)}"/>`).join("")}</numFmts>` : "";
    const dxfs = '<dxfs count="2"><dxf><font><b/><color rgb="FF1E6B2E"/></font><fill><patternFill><bgColor rgb="FFD8F5D0"/></patternFill></fill></dxf><dxf><font><b/><color rgb="FF9C1C1C"/></font><fill><patternFill><bgColor rgb="FFFFD6D6"/></patternFill></fill></dxf></dxfs>';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${nf}<fonts count="${this.fonts.length}">${this.fonts.join("")}</fonts><fills count="${this.fills.length}">${this.fills.join("")}</fills><borders count="${this.borders.length}">${this.borders.join("")}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.xfs.length}">${this.xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>${dxfs}</styleSheet>`;
  }
}

/* ------------------------------------------------------------------ sheets */

/* A cell is a value (string, number, boolean, null) or { v, f, s, numFmt }:
 *   v  the value, or the cached result of a formula
 *   f  a formula, with or without its leading "="
 *   s  a style name from BASE_STYLES, or a style object; numFmt adds a number format */
class Sheet {
  constructor(wb, name, { widths = [], freeze = 0 } = {}) {
    if (name.length > 31 || /[\\/?*[\]:]/.test(name)) throw new Error(`xlsx: "${name}" is not a valid sheet name`);
    this.wb = wb; this.name = name; this.widths = widths; this.freeze = freeze;
    this.rows = []; this.merges = []; this.checks = [];
  }
  get next() { return this.rows.length + 1; }
  /* Append a row; returns its 1-based row number. */
  add(cells = [], { height = null } = {}) {
    this.rows.push({ cells, height });
    return this.rows.length;
  }
  blank() { return this.add([]); }
  merge(r1, c1, r2, c2) { this.merges.push(`${ref(c1, r1)}:${ref(c2, r2)}`); }
  /* Register cell (row, col) under a workbook-level name, so formulas can read =Voc*(1+...). */
  define(n, row, col = 1) {
    if (!validName(n)) throw new Error(`xlsx: "${n}" cannot be a defined name in Excel`);
    if (this.wb.names.some((x) => x.n.toLowerCase() === n.toLowerCase())) throw new Error(`xlsx: name "${n}" is used twice`);
    this.wb.names.push({ n, target: `'${this.name.replace(/'/g, "''")}'!${ref(col, row, true)}` });
    return n;
  }
  /* Colour a range by its text: "OK"/"PASS" green, anything in `bad` red. */
  checkColours(range) { this.checks.push(range); }
  xml(styles) {
    const cols = this.widths.length ? `<cols>${this.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
    const pane = this.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${this.freeze}" topLeftCell="A${this.freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
    const rows = this.rows.map((row, ri) => {
      const r = ri + 1;
      const cs = row.cells.map((c, ci) => cellXml(c, ref(ci, r), styles)).filter(Boolean).join("");
      return `<row r="${r}"${row.height ? ` ht="${row.height}" customHeight="1"` : ""}>${cs}</row>`;
    }).join("");
    const merges = this.merges.length ? `<mergeCells count="${this.merges.length}">${this.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : "";
    let prio = 1;
    const cf = this.checks.map((rg) => {
      const tl = rg.split(":")[0];
      return `<conditionalFormatting sqref="${rg}"><cfRule type="containsText" dxfId="0" priority="${prio++}" operator="containsText" text="OK"><formula>NOT(ISERROR(SEARCH("OK",${tl})))</formula></cfRule><cfRule type="containsText" dxfId="0" priority="${prio++}" operator="containsText" text="PASS"><formula>NOT(ISERROR(SEARCH("PASS",${tl})))</formula></cfRule><cfRule type="containsText" dxfId="1" priority="${prio++}" operator="containsText" text="DIFFERS"><formula>NOT(ISERROR(SEARCH("DIFFERS",${tl})))</formula></cfRule><cfRule type="containsText" dxfId="1" priority="${prio++}" operator="containsText" text="FAIL"><formula>NOT(ISERROR(SEARCH("FAIL",${tl})))</formula></cfRule></conditionalFormatting>`;
    }).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>${pane}<sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${rows}</sheetData>${merges}${cf}<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
  }
}

function cellXml(c, r, styles) {
  if (c === undefined || c === null || c === "") return "";
  const o = typeof c === "object" && !(c instanceof Date) ? c : { v: c };
  let spec = typeof o.s === "string" ? BASE_STYLES[o.s] : (o.s || null);
  if (o.numFmt) spec = { ...(spec || {}), numFmt: o.numFmt };
  const si = spec ? styles.index(spec) : 0;
  const sAttr = si ? ` s="${si}"` : "";
  const v = o.v;
  if (o.f) {
    const f = esc(String(o.f).replace(/^=/, ""));
    if (typeof v === "number" && Number.isFinite(v)) return `<c r="${r}"${sAttr}><f>${f}</f><v>${v}</v></c>`;
    if (typeof v === "boolean") return `<c r="${r}"${sAttr} t="b"><f>${f}</f><v>${v ? 1 : 0}</v></c>`;
    if (typeof v === "string") return `<c r="${r}"${sAttr} t="str"><f>${f}</f><v>${esc(v)}</v></c>`;
    return `<c r="${r}"${sAttr}><f>${f}</f></c>`;
  }
  if (v === undefined || v === null || v === "") return si ? `<c r="${r}"${sAttr}/>` : "";
  if (typeof v === "number") return Number.isFinite(v) ? `<c r="${r}"${sAttr}><v>${v}</v></c>` : `<c r="${r}"${sAttr} t="inlineStr"><is><t>${esc(String(v))}</t></is></c>`;
  if (typeof v === "boolean") return `<c r="${r}"${sAttr} t="b"><v>${v ? 1 : 0}</v></c>`;
  return `<c r="${r}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}

/* ------------------------------------------------------------------ workbook */

export class Workbook {
  constructor({ title = "", author = "PVhub" } = {}) {
    this.sheets = []; this.names = []; this.title = title; this.author = author;
  }
  sheet(name, opts) { const s = new Sheet(this, name, opts); this.sheets.push(s); return s; }
  /* The .xlsx as bytes. */
  toBytes({ created = new Date() } = {}) {
    const styles = new Styles();
    const sheetXml = this.sheets.map((s) => s.xml(styles));   // styles fill in as cells are written
    const iso = created.toISOString().replace(/\.\d{3}Z$/, "Z");
    const files = {
      "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${this.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
      "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`,
      "docProps/core.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(this.title)}</dc:title><dc:creator>${esc(this.author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`,
      "docProps/app.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>PVhub</Application></Properties>`,
      "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${this.sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>${this.names.length ? `<definedNames>${this.names.map((d) => `<definedName name="${d.n}">${esc(d.target)}</definedName>`).join("")}</definedNames>` : ""}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
      "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${this.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${this.sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
      "xl/styles.xml": styles.xml(),
    };
    sheetXml.forEach((x, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = x; });
    const u8 = {};
    for (const [k, v] of Object.entries(files)) u8[k] = strToU8(v);
    return zipSync(u8, { level: 6 });
  }
}

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/* Hand the bytes to the browser as a download. */
export function downloadXlsx(wb, filename) {
  const blob = new Blob([wb.toBytes()], { type: XLSX_MIME });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename.endsWith(".xlsx") ? filename : `${filename}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ------------------------------------------------------------------ calculation layout helpers
 *
 * Every PVhub workbook sets a calculation out the same way, so a reader learns it once:
 *   Item | Excel's own value (formula) | PVhub | Check | Unit | Formula as written | Why
 * The formula in column B is live; column C is what PVhub showed on screen; column D compares
 * them. Column F repeats the formula as text so it can be read without clicking into the cell. */
export const CALC_HEAD = ["Item", "Excel (live formula)", "PVhub", "Check", "Unit", "Formula", "Notes"];
export const CALC_WIDTHS = [40, 18, 14, 10, 9, 58, 70];
export function calcHeader(sh, title) {
  sh.add([{ v: title, s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }, { v: "", s: "section" }]);
  sh.add(CALC_HEAD.map((h) => ({ v: h, s: "head" })));
}
/* One calculated row. `f` is the formula (names allowed), `tool` PVhub's figure (number,
 * string or null), `dp` the decimals to show, `tol` the relative tolerance of the check. */
export function calcRow(sh, { item, f, tool, unit = "", note = "", dp = 3, name = null, tol = 1e-6, text = false }) {
  const r = sh.next;
  const numFmt = dp === 0 ? "0" : `0.${"0".repeat(dp)}`;
  const toolNum = typeof tool === "number" && Number.isFinite(tool);
  const exCell = { f, v: tool ?? undefined, s: "result", numFmt: text ? undefined : numFmt };
  const checkF = text || !toolNum
    ? (tool === null || tool === undefined ? `IF(ISBLANK(C${r}),"—",IF(B${r}=C${r},"OK","DIFFERS"))` : `IF(B${r}=C${r},"OK","DIFFERS")`)
    : `IF(ISNUMBER(B${r}),IF(ABS(B${r}-C${r})<=${tol}*MAX(1,ABS(C${r})),"OK","DIFFERS"),"DIFFERS")`;
  const checkV = tool === null || tool === undefined ? "—" : "OK";
  sh.add([
    { v: item, s: "label" }, exCell,
    { v: tool ?? undefined, s: "tool", numFmt: toolNum ? numFmt : undefined },
    { f: checkF, v: checkV, s: "check" },
    { v: unit, s: "label" }, { v: `=${String(f).replace(/^=/, "")}`, s: "code" }, { v: note, s: "note" },
  ]);
  if (name) sh.define(name, r, 1);
  return r;
}
/* One input row: label, value (blue), unit, source. */
export const INPUT_HEAD = ["Input", "Value", "", "", "Unit", "Source"];
export function inputHeader(sh, title) {
  sh.add([0, 1, 2, 3, 4, 5].map((i) => ({ v: i ? "" : title, s: "section" })));
  sh.add(INPUT_HEAD.map((h) => ({ v: h, s: "head" })));
}
export function inputRow(sh, { item, v, unit = "", source = "", name = null, dp = null }) {
  const r = sh.next;
  const numFmt = typeof v === "number" && dp != null ? (dp === 0 ? "0" : `0.${"0".repeat(dp)}`) : undefined;
  // laid out on the calculation grid: value under "Excel", unit under "Unit", source under "Formula"
  sh.add([{ v: item, s: "label" }, { v: v ?? undefined, s: "input", numFmt }, { v: "", s: "label" }, { v: "", s: "label" }, { v: unit, s: "label" }, { v: source, s: "note" }]);
  if (name) sh.define(name, r, 1);
  return r;
}
export function readMe(wb, { title, lines = [] }) {
  const sh = wb.sheet("Read me", { widths: [120] });
  sh.add([{ v: title, s: "title" }]);
  sh.add([{ v: `Exported from PVhub on ${new Date().toISOString().slice(0, 10)}`, s: "subtitle" }]);
  sh.blank();
  const std = [
    "How to read this workbook",
    "Blue cells on a pale background are inputs: what was typed in PVhub, or imported from another tab. Change one and every formula that uses it recalculates.",
    "Black cells in the 'Excel (live formula)' column are formulas. They recompute the calculation from the inputs, so the workbook is a second, independent working of what PVhub did.",
    "The 'PVhub' column is the figure PVhub showed on screen, as a plain value. The 'Check' column compares the two: OK when they agree, DIFFERS when they do not.",
    "The 'Formula' column repeats each formula as text, so it can be read without clicking into the cell. Named cells (Voc, Isc, I_design and so on) are listed under Formulas > Name Manager.",
    "Values read from a standard's table are inputs here, with the table and the row they came from. Where PVhub interpolated between two rows, both rows are given.",
  ];
  sh.add([{ v: std[0], s: "section" }]);
  for (const l of std.slice(1)) sh.add([{ v: l, s: "text" }], { height: 30 });
  if (lines.length) { sh.blank(); for (const l of lines) sh.add([{ v: l, s: l.endsWith(":") ? "section" : "text" }], { height: l.length > 110 ? 30 : null }); }
  return sh;
}
