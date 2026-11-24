/* The reference checker that runs before every save.
 *
 * AutoCAD LT stops at "Press ENTER to continue" and throws the drawing away if any handle
 * reference is broken, and the ezdxf audit used on the reference project did not notice the
 * breaks that caused it. So this checks the links themselves, by walking every record:
 *
 *   - every handle is unique, and $HANDSEED is above all of them (or AutoCAD hands out
 *     duplicates on the next edit);
 *   - every owner exists (owner 0 is valid for a TABLE head and the root dictionary only);
 *   - every reactor exists;
 *   - every extension dictionary exists;
 *   - every member of every GROUP exists and carries that group in its reactors;
 *   - every associative HATCH's source boundaries exist (and, as a warning, point back);
 *   - every other pointer a record carries exists;
 *   - every XDATA app is registered in the APPID table;
 *   - every INSERT names a block that is defined; every layer an entity names is in the table
 *     (a warning: AutoCAD recreates a missing layer, it does not refuse the file).
 *
 * Errors are what makes AutoCAD refuse the file; warnings are what it repairs quietly. Each
 * finding names the record's type and handle so it can be found. No React.
 */
import { DxfDoc, isPointer } from "./dxfDoc.js";

const T = (r) => r.t[0][1];

export function checkIntegrity(doc) {
  const errors = [], warnings = [];
  const err = (rec, msg) => errors.push({ handle: rec ? DxfDoc.handleOf(rec) : null, type: rec ? T(rec) : null, msg });
  const warn = (rec, msg) => warnings.push({ handle: rec ? DxfDoc.handleOf(rec) : null, type: rec ? T(rec) : null, msg });

  // 1. handles unique
  const seen = new Map();
  let max = 0n;
  for (const [r] of doc.walk()) {
    const h = DxfDoc.handleOf(r);
    if (!h) { if (T(r) !== "CLASS" && T(r) !== "ENDTAB") warn(r, `${T(r)} has no handle`); continue; }
    if (seen.has(h)) err(r, `handle ${h} is used twice (${T(seen.get(h))} and ${T(r)})`);
    else seen.set(h, r);
    const n = BigInt("0x" + h);
    if (n > max) max = n;
  }
  const seed = doc.header("$HANDSEED");
  if (seed && seed[0]) {
    const s = BigInt("0x" + seed[0][1].trim());
    if (s <= max) errors.push({ handle: null, type: "HEADER", msg: `$HANDSEED ${seed[0][1].trim()} is not above the largest handle ${max.toString(16).toUpperCase()}` });
  }
  const exists = (h) => h === "0" || seen.has(h);

  // 1b. symbol names AutoCAD will accept. A comma in a layer name looks harmless and makes LT
  // refuse the whole drawing at "Press ENTER to continue": the -LAYER command reads commas as a
  // list separator, so a name carrying one cannot exist. Anonymous blocks (*U, *Model_Space) are
  // the one place a leading * is legal, and a STYLE that loads a shape file (70 bit 1) has no name.
  for (const tb of ["LAYER", "LTYPE", "STYLE", "DIMSTYLE", "UCS", "VIEW", "VPORT", "BLOCK_RECORD", "APPID"]) {
    for (const r of doc.table(tb)?.entries || []) {
      const name = doc.get(r, 2) ?? "";
      const bad = name.replace(tb === "BLOCK_RECORD" || tb === "VPORT" ? /^\*/ : /^$/, "").match(/[<>/\\":;?*|,=`]/);
      if (bad) err(r, `${tb} "${name}" contains "${bad[0]}", which AutoCAD does not allow in a name`);
      else if (!name.trim() && !(tb === "STYLE" && (Number(doc.get(r, 70)) & 1))) err(r, `${tb} ${DxfDoc.handleOf(r)} has no name`);
      else if (name.length > 255) err(r, `${tb} "${name.slice(0, 40)}..." is longer than 255 characters`);
    }
  }

  const rootDict = doc.section("OBJECTS")?.recs[0] || null;
  const appids = new Set((doc.table("APPID")?.entries || []).map((r) => (doc.get(r, 2) || "").toUpperCase()));
  const layers = new Set((doc.table("LAYER")?.entries || []).map((r) => (doc.get(r, 2) || "").toUpperCase()));
  const blocks = new Set((doc.table("BLOCK_RECORD")?.entries || []).map((r) => (doc.get(r, 2) || "").toUpperCase()));

  for (const [r, sec, parent] of doc.walk()) {
    const h = DxfDoc.handleOf(r);
    const ty = T(r);
    // 2. owner
    const o = doc.owner(r);
    if (o == null) { if (sec !== "CLASSES" && ty !== "SEQEND" && ty !== "ENDTAB") warn(r, `${ty} ${h} has no owner`); }
    else if (o === "0") {
      if (!(ty === "TABLE" || r === rootDict)) warn(r, `${ty} ${h} is owned by 0`);
    } else if (!seen.has(o)) err(r, `${ty} ${h}: owner ${o} does not exist`);
    // 3. reactors
    for (const x of doc.reactors(r)) if (!seen.has(x)) err(r, `${ty} ${h}: reactor ${x} does not exist`);
    // 4. extension dictionary
    const xd = doc.xdict(r);
    if (xd && !seen.has(xd)) err(r, `${ty} ${h}: extension dictionary ${xd} does not exist`);
    // 7. every other pointer, main tags only (XDATA 1005 handles are translated by AutoCAD on load)
    const end = DxfDoc.mainRange(r);
    let depth = 0, ownerSkipped = false;
    for (let i = 1; i < end; i++) {
      const [c, v] = r.t[i];
      if (c === 102) { depth += v.startsWith("{") ? 1 : v === "}" ? -1 : 0; continue; }
      if (depth || !isPointer(c)) continue;
      if (c === 330 && !ownerSkipped) { ownerSkipped = true; continue; }
      const hv = v.trim().toUpperCase();
      if (hv === "" || hv === "0") continue;
      if (!exists(hv)) {
        if (ty === "HATCH" && c === 330) err(r, `HATCH ${h}: source boundary ${hv} does not exist`);
        else if (ty === "GROUP" && c === 340) { /* reported below */ }
        else err(r, `${ty} ${h}: pointer ${hv} (code ${c}) does not exist`);
      }
    }
    for (const x of doc.xdata(r)) {
      if (!appids.has(x.app.toUpperCase())) err(r, `${ty} ${h}: XDATA app "${x.app}" is not registered in the APPID table`);
      for (const [c, v] of x.tags) if (c === 1005 && v.trim() !== "0" && !seen.has(v.trim().toUpperCase())) warn(r, `${ty} ${h}: XDATA handle ${v.trim()} under "${x.app}" does not exist`);
    }
    if (sec === "ENTITIES" || (sec === "BLOCKS" && ty !== "BLOCK" && ty !== "ENDBLK")) {
      const lay = doc.get(r, 8);
      if (lay && !layers.has(lay.toUpperCase()) && ty !== "SEQEND" && !parent) warn(r, `${ty} ${h}: layer "${lay}" is not in the layer table`);
      if (ty === "INSERT") {
        const b = doc.get(r, 2);
        if (!blocks.has((b || "").toUpperCase())) err(r, `INSERT ${h}: block "${b}" is not defined`);
      }
    }
    // 6. associative hatch boundaries point back
    if (ty === "HATCH" && doc.getNum(r, 71, 0) === 1) {
      for (let i = 1; i < end; i++) {
        const [c, v] = r.t[i];
        if (c !== 97) continue;
        const n = parseInt(v, 10);
        for (let k = 1; k <= n; k++) {
          const sh = r.t[i + k]?.[1]?.trim().toUpperCase();
          const src = sh && doc.byHandle(sh);
          if (src && !doc.reactors(src).includes(h)) warn(r, `HATCH ${h}: boundary ${sh} does not carry the hatch in its reactors`);
        }
      }
    }
  }

  // 5. groups
  for (const g of doc.groups()) {
    if (!g.rec) { err(doc.namedDict("ACAD_GROUP"), `group "${g.name}" points at ${g.handle}, which does not exist`); continue; }
    for (const m of g.members) {
      const mr = doc.byHandle(m);
      if (!mr) err(g.rec, `group "${g.name}": member ${m} does not exist`);
      else if (!doc.reactors(mr).includes(g.handle)) err(mr, `${T(mr)} ${m} is in group "${g.name}" but does not carry the group in its reactors`);
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

/* One line for an interface or a log. */
export function integritySummary(res) {
  if (res.ok && !res.warnings.length) return "File integrity: clean.";
  if (res.ok) return `File integrity: no errors, ${res.warnings.length} warning${res.warnings.length === 1 ? "" : "s"}.`;
  return `File integrity: ${res.errors.length} error${res.errors.length === 1 ? "" : "s"}. AutoCAD would refuse this file. First: ${res.errors[0].msg}`;
}
