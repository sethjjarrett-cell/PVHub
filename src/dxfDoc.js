/* A round-trip DXF document.
 *
 * dxf.js writes R12 from nothing and dxfRead.js reads geometry out of a file; neither can open
 * a drawing, change three things and give it back with everything else as it was. That is what
 * a PVcase RoofMount drawing needs: it carries GROUPs, associative hatches, reactors, XDATA under
 * a dozen app IDs and objects this file has never heard of, and AutoCAD discards the whole
 * drawing if one handle reference is left pointing at nothing.
 *
 * So the document keeps every tag it reads, in order, as the strings it read them as. Nothing is
 * parsed into a model and regenerated: an edit changes the tags it names and no others, and a
 * file read and written untouched comes back tag for tag. Both ASCII and binary DXF are read;
 * either can be written.
 *
 * Shape:
 *   doc.sections : [{ name, head: [[code, value]], recs: [rec] }]   head is the HEADER's tags
 *   rec          : { t: [[code, value, rawCode?]], kids: [rec] | null }
 *                  kids holds a POLYLINE's VERTEXes, or an INSERT's ATTRIBs, ending at SEQEND.
 * Values are always strings, exactly as read (binary doubles become their shortest round-trip
 * decimal, which reads back to the same double). No React, no dependencies.
 */

const BIN_SENTINEL = "AutoCAD Binary DXF\r\n\x1a\0";

/* Value type of a group code, per the DXF reference's group code value types. */
export function tagKind(c) {
  if ((c >= 10 && c <= 59) || (c >= 110 && c <= 149) || (c >= 210 && c <= 239) ||
      (c >= 460 && c <= 469) || (c >= 1010 && c <= 1059)) return "d";
  if ((c >= 60 && c <= 79) || (c >= 170 && c <= 179) || (c >= 270 && c <= 289) ||
      (c >= 370 && c <= 389) || (c >= 400 && c <= 409) || (c >= 1060 && c <= 1070)) return "i16";
  // 450-459 are 32-bit ("Long" in the DXF reference); reading them as 64-bit desynchronises a
  // binary file at the first HATCH or IMAGE carrying one, and everything after it is noise.
  if ((c >= 90 && c <= 99) || (c >= 420 && c <= 429) || (c >= 440 && c <= 459) || c === 1071) return "i32";
  if (c >= 160 && c <= 169) return "i64";
  if (c >= 290 && c <= 299) return "i8";
  if ((c >= 310 && c <= 319) || c === 1004) return "bin";
  return "s";
}

/* Codes whose value is a handle pointing at another object. */
export const isPointer = (c) => (c >= 320 && c <= 369) || (c >= 390 && c <= 399) || c === 480 || c === 481 || c === 1005;

const stdCode = (c) => String(c).padStart(3, " ");

/* A double as DXF text: the shortest string that reads back to the same number, never in an
 * exponent form a strict reader might refuse, and never NaN, because a NaN in a DXF is how a
 * PVcase mesh vertex comes to sit at no place at all. */
export function fmtNum(x) {
  if (typeof x === "string") return x;
  if (!Number.isFinite(x)) throw new Error(`dxfDoc: refusing to write a non-finite number (${x})`);
  if (Math.abs(x) < 1e-80) return "0.0";
  let s = String(x);
  // A small number's fixed form needs 17 significant digits after its leading zeros, not 17
  // decimals: toFixed(17) kept about eight of a 1e-9 and the value no longer read back.
  if (/e-/i.test(s)) s = x.toFixed(Math.min(100, 17 + Math.ceil(-Math.log10(Math.abs(x))))).replace(/0+$/, "").replace(/\.$/, ".0");
  return /[.e]/i.test(s) ? s : s + ".0";
}
const fmtInt = (x) => String(Math.round(Number(x)));
/* A value for a code, formatted for its kind. */
export function val(code, x) {
  if (typeof x === "string") return x;
  const k = tagKind(code);
  return k === "d" ? fmtNum(x) : (k === "s" || k === "bin") ? String(x) : fmtInt(x);
}

/* ------------------------------------------------------------------ reading */

function tagsFromAscii(text) {
  const lines = text.split(/\r?\n/);
  const tags = [];
  let i = 0;
  for (; i + 1 < lines.length; i += 2) {
    const rc = lines[i];
    const c = parseInt(rc, 10);
    if (!Number.isFinite(c)) throw new Error(`dxfDoc: line ${i + 1} is not a group code (${JSON.stringify(rc.slice(0, 20))})`);
    const v = lines[i + 1];
    tags.push(rc === stdCode(c) ? [c, v] : [c, v, rc]);
    if (c === 0 && v === "EOF") { i += 2; break; }
  }
  return { tags, tail: lines.slice(i).join("\n") };
}

function tagsFromBinary(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder("utf-8");
  const tags = [];
  let p = BIN_SENTINEL.length;
  const str = () => { let e = p; while (e < bytes.length && bytes[e] !== 0) e++; const s = dec.decode(bytes.subarray(p, e)); p = e + 1; return s; };
  while (p < bytes.length) {
    const c = dv.getUint16(p, true); p += 2;
    const k = tagKind(c);
    let v;
    if (k === "s") v = str();
    // PVcase leaves NaN in some vertex heights and AutoCAD writes it with the sign bit set; keep
    // the sign so an untouched file still comes back byte for byte.
    else if (k === "d") { const x = dv.getFloat64(p, true); v = Number.isFinite(x) ? fmtNum(x) : (Number.isNaN(x) && dv.getUint8(p + 7) & 0x80 ? "-NaN" : String(x)); p += 8; }
    else if (k === "i16") { v = String(dv.getInt16(p, true)); p += 2; }
    else if (k === "i32") { v = String(dv.getInt32(p, true)); p += 4; }
    else if (k === "i64") { v = dv.getBigInt64(p, true).toString(); p += 8; }
    else if (k === "i8") { v = String(dv.getUint8(p)); p += 1; }
    else {
      const n = dv.getUint8(p); p += 1;
      v = Array.from(bytes.subarray(p, p + n), (b) => b.toString(16).padStart(2, "0").toUpperCase()).join(""); p += n;
    }
    tags.push([c, v]);
    if (c === 0 && v === "EOF") break;
  }
  return { tags, tail: "" };
}

const OPENS_KIDS = (rec) => {
  const ty = rec.t[0][1];
  if (ty === "POLYLINE") return true;
  if (ty === "INSERT") return rec.t.some(([c, v]) => c === 66 && v.trim() === "1");
  return false;
};

/* Parse a DXF from text, an ArrayBuffer or a Uint8Array. */
export function parseDxfDoc(input) {
  let bytes = null, text = null;
  if (typeof input === "string") text = input;
  else bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = false;
  if (bytes) {
    const head = String.fromCharCode(...bytes.subarray(0, BIN_SENTINEL.length));
    if (head === BIN_SENTINEL) binary = true;
    else text = new TextDecoder("utf-8").decode(bytes);
  }
  const eol = text && /\r\n/.test(text.slice(0, 4000)) ? "\r\n" : "\n";
  const { tags, tail } = binary ? tagsFromBinary(bytes) : tagsFromAscii(text.replace(/^﻿/, ""));

  const sections = [];
  let i = 0;
  while (i < tags.length) {
    const [c, v] = tags[i];
    if (c === 0 && v === "EOF") break;
    if (c === 999) { i++; continue; }
    if (!(c === 0 && v === "SECTION")) throw new Error(`dxfDoc: expected SECTION, found ${c} ${v}`);
    const name = tags[i + 1][1];
    const sec = { name, open: [tags[i], tags[i + 1]], head: null, recs: [], close: null };
    i += 2;
    if (name === "HEADER") {
      sec.head = [];
      while (!(tags[i][0] === 0 && tags[i][1] === "ENDSEC")) sec.head.push(tags[i++]);
    } else {
      let cur = null, parent = null;
      while (!(tags[i][0] === 0 && tags[i][1] === "ENDSEC")) {
        const t = tags[i];
        if (t[0] === 0) {
          cur = { t: [t], kids: null };
          if (parent) {
            parent.kids.push(cur);
            if (t[1] === "SEQEND") parent = null;
          } else sec.recs.push(cur);
        } else if (cur) cur.t.push(t);
        // ACDSDATA (the ACIS data behind 3DSOLIDs, which PVcase writes its modules as) opens with
        // 70/71 before its first record. Kept as the section's head, written back where it was.
        else (sec.head ||= []).push(t);
        i++;
        // A POLYLINE's own tags end where the next 0 begins; only then do we know it has kids.
        if (cur && !parent && i < tags.length && tags[i][0] === 0 && (sec.name === "ENTITIES" || sec.name === "BLOCKS") &&
            OPENS_KIDS(cur) && (tags[i][1] === "VERTEX" || tags[i][1] === "ATTRIB" || tags[i][1] === "SEQEND")) {
          cur.kids = []; parent = cur;
        }
      }
    }
    sec.close = tags[i];
    sections.push(sec);
    i++;
  }
  return new DxfDoc({ sections, eol, binary, tail, eof: tags[i] || [0, "EOF"] });
}

/* ------------------------------------------------------------------ the document */

const typeOf = (rec) => rec.t[0][1];

export class DxfDoc {
  constructor({ sections, eol = "\r\n", binary = false, tail = "", eof = [0, "EOF"] }) {
    this.sections = sections; this.eol = eol; this.binary = binary; this.tail = tail; this.eof = eof;
    this._index = null;
  }

  section(name) { return this.sections.find((s) => s.name === name) || null; }

  /* Every record, kids included, with the section it is in. */
  *walk() {
    for (const s of this.sections) {
      if (!s.recs) continue;
      for (const r of s.recs) {
        yield [r, s.name, null];
        if (r.kids) for (const k of r.kids) yield [k, s.name, r];
      }
    }
  }

  /* ---- handles */
  static handleOf(rec) {
    for (let i = 1; i < Math.min(rec.t.length, 4); i++) {
      const [c, v] = rec.t[i];
      if (c === 5 || c === 105) return v.trim().toUpperCase();
    }
    return null;
  }
  get index() {
    if (!this._index) {
      const m = new Map();
      for (const [r] of this.walk()) { const h = DxfDoc.handleOf(r); if (h) m.set(h, r); }
      this._index = m;
    }
    return this._index;
  }
  byHandle(h) { return h == null ? null : this.index.get(String(h).toUpperCase()) || null; }

  maxHandle() {
    let m = 0n;
    for (const h of this.index.keys()) { const n = BigInt("0x" + h); if (n > m) m = n; }
    return m;
  }
  newHandle() {
    if (this._next == null) {
      const seed = this.header("$HANDSEED");
      const s = seed && seed[0] ? BigInt("0x" + seed[0][1].trim()) : 0n;
      const mx = this.maxHandle() + 1n;
      this._next = s > mx ? s : mx;
    }
    const h = this._next.toString(16).toUpperCase();
    this._next += 1n;
    this.setHeader("$HANDSEED", 5, this._next.toString(16).toUpperCase());
    return h;
  }

  /* ---- header variables: [[code, value]] after the 9 tag */
  header(name) {
    const h = this.section("HEADER")?.head;
    if (!h) return null;
    const i = h.findIndex(([c, v]) => c === 9 && v === name);
    if (i < 0) return null;
    const out = [];
    for (let j = i + 1; j < h.length && h[j][0] !== 9; j++) out.push(h[j]);
    return out;
  }
  setHeader(name, code, value) {
    const h = this.section("HEADER")?.head;
    if (!h) return;
    const i = h.findIndex(([c, v]) => c === 9 && v === name);
    if (i < 0) { h.push([9, name], [code, val(code, value)]); return; }
    h[i + 1] = [code, val(code, value)];
  }

  /* ---- tags on a record. "Main" tags are those outside 102 {...} groups and before XDATA. */
  static mainRange(rec) {
    let end = rec.t.findIndex(([c]) => c === 1001);
    if (end < 0) end = rec.t.length;
    return end;
  }
  get(rec, code, nth = 0) {
    const end = DxfDoc.mainRange(rec);
    let depth = 0, n = 0;
    for (let i = 1; i < end; i++) {
      const [c, v] = rec.t[i];
      if (c === 102) { depth += v.startsWith("{") ? 1 : v === "}" ? -1 : 0; continue; }
      if (depth === 0 && c === code && n++ === nth) return v;
    }
    return null;
  }
  getNum(rec, code, dflt = null) { const v = this.get(rec, code); return v == null ? dflt : Number(v); }
  getAll(rec, code) {
    const end = DxfDoc.mainRange(rec), out = [];
    let depth = 0;
    for (let i = 1; i < end; i++) {
      const [c, v] = rec.t[i];
      if (c === 102) { depth += v.startsWith("{") ? 1 : v === "}" ? -1 : 0; continue; }
      if (depth === 0 && c === code) out.push(v);
    }
    return out;
  }
  /* Set the first main occurrence of a code; if absent, insert it after `after` (a code) or at the
   * end of the main tags. Returns the record. */
  set(rec, code, value, { after = null } = {}) {
    const end = DxfDoc.mainRange(rec);
    let depth = 0;
    for (let i = 1; i < end; i++) {
      const [c, v] = rec.t[i];
      if (c === 102) { depth += v.startsWith("{") ? 1 : v === "}" ? -1 : 0; continue; }
      if (depth === 0 && c === code) { rec.t[i] = [code, val(code, value)]; return rec; }
    }
    let at = end;
    if (after != null) {
      for (let i = end - 1; i > 0; i--) if (rec.t[i][0] === after) { at = i + 1; break; }
    }
    rec.t.splice(at, 0, [code, val(code, value)]);
    return rec;
  }
  /* Replace the run of tags between the first `from` code and the last `to`-family code. Used by
   * geometry setters where the point list changes length. */
  static replaceRun(rec, startIdx, endIdx, tags) { rec.t.splice(startIdx, endIdx - startIdx, ...tags); }

  type(rec) { return typeOf(rec); }
  layer(rec) { return this.get(rec, 8); }

  /* ---- ownership, reactors, extension dictionary */
  owner(rec) { return this.get(rec, 330)?.trim().toUpperCase() ?? null; }
  static group102(rec, name) {
    const i = rec.t.findIndex(([c, v]) => c === 102 && v === "{" + name);
    if (i < 0) return null;
    let j = i + 1;
    while (j < rec.t.length && !(rec.t[j][0] === 102 && rec.t[j][1] === "}")) j++;
    return [i, j];
  }
  reactors(rec) {
    const g = DxfDoc.group102(rec, "ACAD_REACTORS");
    if (!g) return [];
    return rec.t.slice(g[0] + 1, g[1]).filter(([c]) => c === 330).map(([, v]) => v.trim().toUpperCase());
  }
  setReactors(rec, handles) {
    const g = DxfDoc.group102(rec, "ACAD_REACTORS");
    const body = handles.map((h) => [330, h]);
    if (g) {
      if (!handles.length) rec.t.splice(g[0], g[1] - g[0] + 1);
      else rec.t.splice(g[0] + 1, g[1] - g[0] - 1, ...body);
      return;
    }
    if (!handles.length) return;
    // Reactors go straight after the handle, before any extension dictionary and the owner.
    const hi = rec.t.findIndex(([c], i) => i > 0 && (c === 5 || c === 105));
    rec.t.splice(hi + 1, 0, [102, "{ACAD_REACTORS"], ...body, [102, "}"]);
  }
  addReactor(rec, h) { const r = this.reactors(rec); if (!r.includes(h)) this.setReactors(rec, [...r, h]); }
  removeReactor(rec, h) { const r = this.reactors(rec); if (r.includes(h)) this.setReactors(rec, r.filter((x) => x !== h)); }
  xdict(rec) {
    const g = DxfDoc.group102(rec, "ACAD_XDICTIONARY");
    if (!g) return null;
    const t = rec.t.slice(g[0] + 1, g[1]).find(([c]) => c === 360);
    return t ? t[1].trim().toUpperCase() : null;
  }

  /* ---- XDATA: [{ app, tags: [[code, value]] }] */
  xdata(rec) {
    const s = rec.t.findIndex(([c]) => c === 1001);
    if (s < 0) return [];
    const out = [];
    for (let i = s; i < rec.t.length; i++) {
      const [c, v] = rec.t[i];
      if (c === 1001) out.push({ app: v, tags: [] });
      else out[out.length - 1].tags.push([c, v]);
    }
    return out;
  }
  xget(rec, app) { return this.xdata(rec).find((x) => x.app === app)?.tags ?? null; }
  /* Replace one app's XDATA (or add it). The app is registered in the APPID table if it is not
   * already, because AutoCAD rejects XDATA under an unregistered name. */
  xset(rec, app, tags) {
    this.ensureAppId(app);
    const all = this.xdata(rec);
    const i = all.findIndex((x) => x.app === app);
    const fresh = tags.map(([c, v]) => [c, val(c, v)]);
    if (i >= 0) all[i].tags = fresh; else all.push({ app, tags: fresh });
    this._writeXdata(rec, all);
  }
  xremove(rec, app) { this._writeXdata(rec, this.xdata(rec).filter((x) => x.app !== app)); }
  _writeXdata(rec, all) {
    const s = rec.t.findIndex(([c]) => c === 1001);
    if (s >= 0) rec.t.length = s;
    for (const x of all) rec.t.push([1001, x.app], ...x.tags);
  }

  /* ---- symbol tables */
  table(name) {
    const sec = this.section("TABLES");
    if (!sec) return null;
    const i = sec.recs.findIndex((r) => typeOf(r) === "TABLE" && this.get(r, 2) === name);
    if (i < 0) return null;
    let j = i + 1;
    while (j < sec.recs.length && typeOf(sec.recs[j]) !== "ENDTAB") j++;
    return { head: sec.recs[i], entries: sec.recs.slice(i + 1, j), at: i, end: j, sec };
  }
  tableEntry(table, name) {
    const t = this.table(table);
    return t ? t.entries.find((r) => (this.get(r, 2) || "").toUpperCase() === String(name).toUpperCase()) || null : null;
  }
  /* Add a table entry by copying the first existing one and renaming it: the copy carries every
   * pointer and flag the version expects, which a record assembled from memory would not. */
  _addTableEntry(table, name, patch = () => {}) {
    const t = this.table(table);
    if (!t || !t.entries.length) throw new Error(`dxfDoc: no ${table} table to add ${name} to`);
    const src = t.entries[0];
    const rec = { t: src.t.slice(0, DxfDoc.mainRange(src)).map((x) => [x[0], x[1]]), kids: null };
    const h = this.newHandle();
    // drop any reactor / xdictionary group copied from the source
    const clean = [];
    let depth = 0;
    for (const tg of rec.t) {
      if (tg[0] === 102) { depth += tg[1].startsWith("{") ? 1 : tg[1] === "}" ? -1 : 0; continue; }
      if (depth) continue;
      clean.push(tg);
    }
    rec.t = clean;
    for (const tg of rec.t) { if (tg[0] === 5 || tg[0] === 105) tg[1] = h; }
    this.set(rec, 2, name);
    this.set(rec, 70, 0);
    patch(rec);
    t.sec.recs.splice(t.end, 0, rec);
    const n = t.entries.length + 1;
    this.set(t.head, 70, n);
    this.index.set(h, rec);
    return rec;
  }
  ensureAppId(name) {
    return this.tableEntry("APPID", name) || this._addTableEntry("APPID", name);
  }
  ensureLayer(name, { color = 7, linetype = null } = {}) {
    const have = this.tableEntry("LAYER", name);
    if (have) return have;
    return this._addTableEntry("LAYER", name, (r) => {
      this.set(r, 62, color);
      if (linetype && this.tableEntry("LTYPE", linetype)) this.set(r, 6, linetype);
      // Defpoints carries 290 0 (do not plot); a copied layer must plot.
      r.t = r.t.filter(([c]) => c !== 290);
    });
  }
  blockRecord(name) { return this.tableEntry("BLOCK_RECORD", name); }
  get modelSpace() { return DxfDoc.handleOf(this.blockRecord("*Model_Space")); }

  /* ---- adding and removing records */
  /* Add an entity (tags from E.*) to model space, or to a block. Handles are assigned to it and
   * to its kids, and its owner is set. Returns the record. */
  addEntity(rec, { block = null } = {}) {
    const ownerH = block ? DxfDoc.handleOf(this.blockRecord(block)) : this.modelSpace;
    if (!ownerH) throw new Error(`dxfDoc: no block record ${block || "*Model_Space"}`);
    this._stamp(rec, ownerH);
    const layer = this.get(rec, 8);
    if (layer) this.ensureLayer(layer);
    if (block) {
      const sec = this.section("BLOCKS");
      const bi = sec.recs.findIndex((r) => typeOf(r) === "BLOCK" && this.get(r, 2) === block);
      let ei = bi + 1;
      while (ei < sec.recs.length && typeOf(sec.recs[ei]) !== "ENDBLK") ei++;
      sec.recs.splice(ei, 0, rec);
    } else this.section("ENTITIES").recs.push(rec);
    return rec;
  }
  _stamp(rec, ownerH) {
    const h = this.newHandle();
    rec.t.splice(1, 0, [5, h]);
    // owner goes after any 102 groups that follow the handle
    let at = 2;
    while (at < rec.t.length && rec.t[at][0] === 102) {
      while (at < rec.t.length && !(rec.t[at][0] === 102 && rec.t[at][1] === "}")) at++;
      at++;
    }
    rec.t.splice(at, 0, [330, ownerH]);
    this.index.set(h, rec);
    if (rec.kids) for (const k of rec.kids) this._stamp(k, h);
    return h;
  }
  /* A new object in the OBJECTS section, owned by `owner`. */
  addObject(rec, owner) {
    this._stamp(rec, owner);
    this.section("OBJECTS").recs.push(rec);
    return rec;
  }

  /* Every record that points at handle h, other than through its own owner relationship to a
   * parent record (a VERTEX naming its POLYLINE is not a reference to keep it alive). */
  referencesTo(h) {
    h = String(h).toUpperCase();
    const out = [];
    for (const [r, , parent] of this.walk()) {
      if (parent && DxfDoc.handleOf(parent) === h) continue;
      const own = DxfDoc.handleOf(r);
      if (own === h) continue;
      for (const [c, v] of r.t) {
        if ((isPointer(c) || c === 1005) && v.trim().toUpperCase() === h) { out.push({ rec: r, code: c }); break; }
      }
    }
    return out;
  }

  /* Remove a record. Refuses, listing what still points at it, unless every referrer is the
   * record's owner (model space, a block record) or a reactor link we are allowed to unhook. This
   * is the rule the brief learned the hard way: delete in the safe order, never leave a pointer to
   * nothing behind. `unhook: true` removes this handle from other records' reactor lists. */
  remove(rec, { unhook = true } = {}) {
    const h = DxfDoc.handleOf(rec);
    // An extension dictionary belongs to its entity and goes with it, with what it owns.
    const owned = [];
    const collect = (oh) => {
      for (const [r] of this.walk()) if (this.owner(r) === oh && typeOf(r) !== "VERTEX" && typeOf(r) !== "SEQEND" && !owned.includes(r)) { owned.push(r); collect(DxfDoc.handleOf(r)); }
    };
    const xd = this.xdict(rec);
    if (xd && this.byHandle(xd)) { owned.push(this.byHandle(xd)); collect(xd); }
    const ownedH = new Set(owned.map((r) => DxfDoc.handleOf(r)));
    const refs = this.referencesTo(h).filter(({ rec: r, code }) => {
      if (ownedH.has(DxfDoc.handleOf(r))) return false;
      if (code === 330 && this.reactors(r).includes(h) && unhook) return false;
      if (code === 330 && DxfDoc.handleOf(r) === this.owner(rec)) return false;
      return true;
    });
    // A referrer whose only link is being this record's owner is fine (a dictionary owning it is not).
    const blocking = refs.filter(({ rec: r }) => !(this.owner(rec) === DxfDoc.handleOf(r) && typeOf(r) === "BLOCK_RECORD"));
    if (blocking.length) {
      const what = blocking.map(({ rec: r, code }) => `${typeOf(r)} ${DxfDoc.handleOf(r)} (code ${code})`).join(", ");
      throw new Error(`dxfDoc: ${typeOf(rec)} ${h} is still referenced by ${what}`);
    }
    if (unhook) for (const [r] of this.walk()) if (this.reactors(r).includes(h)) this.removeReactor(r, h);
    for (const o of owned) {
      const sec = this.section("OBJECTS");
      const k = sec.recs.indexOf(o);
      if (k >= 0) sec.recs.splice(k, 1);
      this.index.delete(DxfDoc.handleOf(o));
    }
    for (const s of this.sections) {
      if (!s.recs) continue;
      const i = s.recs.indexOf(rec);
      if (i >= 0) { s.recs.splice(i, 1); break; }
    }
    this.index.delete(h);
    if (rec.kids) for (const k of rec.kids) this.index.delete(DxfDoc.handleOf(k));
  }

  /* ---- groups */
  namedDict(name) {
    const root = this.section("OBJECTS")?.recs[0];
    if (!root) return null;
    const t = root.t;
    for (let i = 0; i < t.length - 1; i++) if (t[i][0] === 3 && t[i][1] === name) return this.byHandle(t[i + 1][1]);
    return null;
  }
  dictEntries(dict) {
    const out = [];
    for (let i = 0; i < dict.t.length - 1; i++) if (dict.t[i][0] === 3 && (dict.t[i + 1][0] === 350 || dict.t[i + 1][0] === 360)) out.push({ name: dict.t[i][1], handle: dict.t[i + 1][1].trim().toUpperCase(), at: i });
    return out;
  }
  groups() {
    const d = this.namedDict("ACAD_GROUP");
    if (!d) return [];
    return this.dictEntries(d).map(({ name, handle }) => {
      const rec = this.byHandle(handle);
      return { name, handle, rec, members: rec ? this.getAll(rec, 340).map((v) => v.trim().toUpperCase()) : [] };
    });
  }
  group(name) { return this.groups().find((g) => g.name === name) || null; }
  addGroup(name, members, { description = "", selectable = true } = {}) {
    const d = this.namedDict("ACAD_GROUP");
    if (!d) throw new Error("dxfDoc: no ACAD_GROUP dictionary");
    const dh = DxfDoc.handleOf(d);
    const rec = { t: [[0, "GROUP"], [102, "{ACAD_REACTORS"], [330, dh], [102, "}"], [100, "AcDbGroup"], [300, description], [70, "0"], [71, selectable ? "1" : "0"]], kids: null };
    this.addObject(rec, dh);
    // the stamp put the handle at 1 and the owner after the reactor group: as AutoCAD writes it
    const gh = DxfDoc.handleOf(rec);
    this.setGroupMembers(rec, members);
    d.t.push([3, name], [350, gh]);
    return rec;
  }
  /* Set a group's members, keeping each member's reactor link to the group in step: added
   * members gain it, dropped ones lose it. */
  setGroupMembers(grec, members) {
    const gh = DxfDoc.handleOf(grec);
    const hs = members.map((m) => (typeof m === "string" ? m.toUpperCase() : DxfDoc.handleOf(m)));
    const old = this.getAll(grec, 340).map((v) => v.trim().toUpperCase());
    grec.t = grec.t.filter(([c]) => c !== 340);
    const at = DxfDoc.mainRange(grec);
    grec.t.splice(at, 0, ...hs.map((h) => [340, h]));
    for (const h of old) if (!hs.includes(h)) { const r = this.byHandle(h); if (r) this.removeReactor(r, gh); }
    for (const h of hs) { const r = this.byHandle(h); if (r) this.addReactor(r, gh); }
  }
  /* Delete a group: unhook it from its members and the dictionary first, then the object. */
  removeGroup(name) {
    const g = this.group(name);
    if (!g) return false;
    for (const h of g.members) { const r = this.byHandle(h); if (r) this.removeReactor(r, g.handle); }
    const d = this.namedDict("ACAD_GROUP");
    const e = this.dictEntries(d).find((x) => x.name === name);
    d.t.splice(e.at, 2);
    g.rec.t = g.rec.t.filter(([c]) => c !== 340);
    this.remove(g.rec);
    return true;
  }

  /* ---- entities */
  entities({ type = null, layer = null } = {}) {
    const sec = this.section("ENTITIES");
    if (!sec) return [];
    return sec.recs.filter((r) => (!type || (Array.isArray(type) ? type.includes(typeOf(r)) : typeOf(r) === type)) &&
      (!layer || this.get(r, 8) === layer));
  }

  /* ---- writing */
  *_tags() {
    for (const s of this.sections) {
      yield* s.open;
      if (s.head) yield* s.head;
      for (const r of s.recs) { yield* r.t; if (r.kids) for (const k of r.kids) yield* k.t; }
      yield s.close;
    }
    yield this.eof;
  }
  toAscii() {
    const out = [];
    for (const t of this._tags()) { out.push(t[2] ?? stdCode(t[0]), t[1]); }
    return out.join(this.eol) + this.eol + (this.tail && this.tail !== "" ? this.tail : "");
  }
  toBinary() {
    const enc = new TextEncoder();
    const parts = [];
    let size = 0;
    const push = (u8) => { parts.push(u8); size += u8.length; };
    push(new Uint8Array([...BIN_SENTINEL].map((ch) => ch.charCodeAt(0))));
    for (const [c, v] of this._tags()) {
      const code = new Uint8Array(2); new DataView(code.buffer).setUint16(0, c, true); push(code);
      const k = tagKind(c);
      if (k === "s") { push(enc.encode(v)); push(new Uint8Array([0])); }
      else if (k === "d") { const b = new Uint8Array(8); const dv = new DataView(b.buffer); dv.setFloat64(0, Number(v), true); if (v === "-NaN") dv.setUint8(7, dv.getUint8(7) | 0x80); push(b); }
      else if (k === "i16") { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, parseInt(v, 10), true); push(b); }
      else if (k === "i32") { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, parseInt(v, 10), true); push(b); }
      else if (k === "i64") { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(v.trim()), true); push(b); }
      else if (k === "i8") push(new Uint8Array([parseInt(v, 10) & 255]));
      else {
        const hex = v.trim();
        const b = new Uint8Array(1 + hex.length / 2);
        b[0] = hex.length / 2;
        for (let i = 0; i < hex.length; i += 2) b[1 + i / 2] = parseInt(hex.slice(i, i + 2), 16);
        push(b);
      }
    }
    const out = new Uint8Array(size);
    let p = 0;
    for (const u of parts) { out.set(u, p); p += u.length; }
    return out;
  }
  /* The tag stream as one comparable string: code and value, nothing about formatting. */
  tagStream() {
    const out = [];
    for (const [c, v] of this._tags()) out.push(c + "\u0001" + canon(c, v));
    return out;
  }
}

/* ------------------------------------------------------------------ entity builders
 *
 * Each returns a record without handle or owner; DxfDoc.addEntity stamps both. Subclass markers
 * and tag order follow what AutoCAD writes for AC1032. Points are {x, y, z}. */

const common = (type, sub, { layer = "0", color = null, linetype = null, lineweight = null } = {}) => {
  const t = [[0, type], [100, "AcDbEntity"], [8, layer]];
  if (linetype != null) t.push([6, linetype]);
  if (color != null) t.push([62, String(color)]);
  if (lineweight != null) t.push([370, String(lineweight)]);
  if (sub) t.push([100, sub]);
  return t;
};
const xyz = (p, base = 10) => [[base, fmtNum(p.x)], [base + 10, fmtNum(p.y)], [base + 20, fmtNum(p.z ?? 0)]];
const ext = (n) => (n && (Math.abs(n.x) > 1e-12 || Math.abs(n.y) > 1e-12 || Math.abs(n.z - 1) > 1e-12)) ? xyz(n, 210) : [];

export const E = {
  /* points in OCS: {x, y} with optional bulge b */
  lwpolyline(points, { closed = false, elevation = 0, extrusion = null, ...o } = {}) {
    const t = common("LWPOLYLINE", "AcDbPolyline", o);
    t.push([90, String(points.length)], [70, closed ? "1" : "0"]);
    if (elevation) t.push([38, fmtNum(elevation)]);
    for (const p of points) { t.push([10, fmtNum(p.x)], [20, fmtNum(p.y)]); if (p.b) t.push([42, fmtNum(p.b)]); }
    t.push(...ext(extrusion));
    return { t, kids: null };
  },
  polyline3d(points, { closed = false, ...o } = {}) {
    const t = common("POLYLINE", "AcDb3dPolyline", o);
    t.push([66, "1"], [10, "0.0"], [20, "0.0"], [30, "0.0"], [70, String(8 | (closed ? 1 : 0))]);
    const lay = o.layer || "0";
    const kids = points.map((p) => ({ t: [[0, "VERTEX"], [100, "AcDbEntity"], [8, lay], [100, "AcDbVertex"], [100, "AcDb3dPolylineVertex"], ...xyz(p), [70, "32"]], kids: null }));
    kids.push({ t: [[0, "SEQEND"], [100, "AcDbEntity"], [8, lay]], kids: null });
    return { t, kids };
  },
  /* vertices [{x,y,z}], faces [[i,j,k(,l)]] 0-based; a negative index draws that edge invisible
   * (pass -(i+1) for vertex i), which is how a triangulated roof top hides its diagonals. */
  polyface(vertices, faces, o = {}) {
    const t = common("POLYLINE", "AcDbPolyFaceMesh", o);
    t.push([66, "1"], [10, "0.0"], [20, "0.0"], [30, "0.0"], [70, "64"], [71, String(vertices.length)], [72, String(faces.length)]);
    const lay = o.layer || "0";
    const kids = vertices.map((p) => ({ t: [[0, "VERTEX"], [100, "AcDbEntity"], [8, lay], [100, "AcDbVertex"], [100, "AcDbPolyFaceMeshVertex"], ...xyz(p), [70, "192"]], kids: null }));
    for (const f of faces) {
      const ft = [[0, "VERTEX"], [100, "AcDbEntity"], [8, lay], [100, "AcDbFaceRecord"], [10, "0.0"], [20, "0.0"], [30, "0.0"], [70, "128"]];
      f.forEach((ix, k) => ft.push([71 + k, String(ix)]));
      kids.push({ t: ft, kids: null });
    }
    kids.push({ t: [[0, "SEQEND"], [100, "AcDbEntity"], [8, lay]], kids: null });
    return { t, kids };
  },
  line(a, b, o = {}) {
    const t = common("LINE", "AcDbLine", o);
    t.push(...xyz(a), ...xyz(b, 11));
    return { t, kids: null };
  },
  face3d(pts, o = {}) {
    const t = common("3DFACE", "AcDbFace", o);
    const q = pts.length === 3 ? [...pts, pts[2]] : pts;
    q.forEach((p, i) => t.push(...xyz(p, 10 + i)));
    return { t, kids: null };
  },
  text(p, height, value, { rotation = 0, align = null, extrusion = null, ...o } = {}) {
    const t = common("TEXT", "AcDbText", o);
    t.push(...xyz(p), [40, fmtNum(height)], [1, value]);
    if (rotation) t.push([50, fmtNum(rotation)]);
    if (align) t.push([72, String(align.h ?? 1)], ...xyz(p, 11));
    t.push(...ext(extrusion));
    t.push([100, "AcDbText"]);
    if (align && align.v) t.push([73, String(align.v)]);
    return { t, kids: null };
  },
  mtext(p, height, value, { attach = 5, rotation = 0, extrusion = null, ...o } = {}) {
    const t = common("MTEXT", "AcDbMText", o);
    t.push(...xyz(p), [40, fmtNum(height)], [41, "0.0"], [71, String(attach)], [72, "1"], [1, value]);
    t.push(...ext(extrusion));
    if (rotation) t.push([50, fmtNum(rotation)]);
    return { t, kids: null };
  },
  /* insert point in OCS */
  insert(block, p, { rotation = 0, extrusion = null, scale = null, ...o } = {}) {
    const t = common("INSERT", "AcDbBlockReference", o);
    t.push([2, block], ...xyz(p));
    if (scale) t.push([41, fmtNum(scale.x)], [42, fmtNum(scale.y)], [43, fmtNum(scale.z ?? 1)]);
    if (rotation) t.push([50, fmtNum(rotation)]);
    t.push(...ext(extrusion));
    return { t, kids: null };
  },
  /* a solid hatch on one polyline boundary; `source` (handles) makes it associative */
  hatch(points, { source = [], color = null, elevation = 0, ...o } = {}) {
    const t = common("HATCH", "AcDbHatch", { ...o, color });
    t.push([10, "0.0"], [20, "0.0"], [30, fmtNum(elevation)], [210, "0.0"], [220, "0.0"], [230, "1.0"], [2, "SOLID"], [70, "1"], [71, source.length ? "1" : "0"], [91, "1"]);
    t.push([92, String(source.length ? 3 : 3)], [72, "0"], [73, "1"], [93, String(points.length)]);
    for (const p of points) t.push([10, fmtNum(p.x)], [20, fmtNum(p.y)]);
    t.push([97, String(source.length)], ...source.map((h) => [330, h]));
    t.push([75, "0"], [76, "1"], [98, "0"]);
    return { t, kids: null };
  },
};

/* Define a block (BLOCK_RECORD, BLOCK ... ENDBLK) holding `entities` (records from E). */
export function addBlock(doc, name, entities = [], { layer = "0" } = {}) {
  if (doc.blockRecord(name)) return doc.blockRecord(name);
  const br = doc._addTableEntry("BLOCK_RECORD", name, (r) => {
    // a plain block has no layout
    doc.set(r, 340, "0");
  });
  const brh = DxfDoc.handleOf(br);
  const sec = doc.section("BLOCKS");
  const begin = { t: [[0, "BLOCK"], [100, "AcDbEntity"], [8, layer], [100, "AcDbBlockBegin"], [2, name], [70, "0"], [10, "0.0"], [20, "0.0"], [30, "0.0"], [3, name], [1, ""]], kids: null };
  const end = { t: [[0, "ENDBLK"], [100, "AcDbEntity"], [8, layer], [100, "AcDbBlockEnd"]], kids: null };
  doc._stamp(begin, brh);
  doc._stamp(end, brh);
  sec.recs.push(begin, end);
  for (const e of entities) doc.addEntity(e, { block: name });
  return br;
}

/* ------------------------------------------------------------------ geometry readers */

/* The arbitrary axis algorithm: the OCS of an extrusion direction. */
export function ocsAxes(n) {
  const len = Math.hypot(n.x, n.y, n.z) || 1;
  const N = { x: n.x / len, y: n.y / len, z: n.z / len };
  let ax = (Math.abs(N.x) < 1 / 64 && Math.abs(N.y) < 1 / 64)
    ? { x: N.z, y: 0, z: -N.x }          // Wy x N
    : { x: -N.y, y: N.x, z: 0 };         // Wz x N
  const al = Math.hypot(ax.x, ax.y, ax.z);
  ax = { x: ax.x / al, y: ax.y / al, z: ax.z / al };
  const ay = { x: N.y * ax.z - N.z * ax.y, y: N.z * ax.x - N.x * ax.z, z: N.x * ax.y - N.y * ax.x };
  return { ax, ay, az: N };
}
export const ocsToWcs = (o, p) => ({
  x: o.ax.x * p.x + o.ay.x * p.y + o.az.x * p.z,
  y: o.ax.y * p.x + o.ay.y * p.y + o.az.y * p.z,
  z: o.ax.z * p.x + o.ay.z * p.y + o.az.z * p.z,
});
export const wcsToOcs = (o, p) => ({
  x: o.ax.x * p.x + o.ax.y * p.y + o.ax.z * p.z,
  y: o.ay.x * p.x + o.ay.y * p.y + o.ay.z * p.z,
  z: o.az.x * p.x + o.az.y * p.y + o.az.z * p.z,
});
export function extrusionOf(doc, rec) {
  const x = doc.getNum(rec, 210), y = doc.getNum(rec, 220), z = doc.getNum(rec, 230);
  return x == null ? { x: 0, y: 0, z: 1 } : { x, y, z };
}

/* LWPOLYLINE vertices in WCS, and its raw OCS points. */
export function lwPoints(doc, rec) {
  const end = DxfDoc.mainRange(rec);
  const xs = [], ys = [], bs = [];
  for (let i = 1; i < end; i++) {
    const [c, v] = rec.t[i];
    if (c === 10) { xs.push(Number(v)); bs.push(0); }
    else if (c === 20) ys.push(Number(v));
    else if (c === 42 && bs.length) bs[bs.length - 1] = Number(v);
  }
  const el = doc.getNum(rec, 38, 0);
  const o = ocsAxes(extrusionOf(doc, rec));
  const ocs = xs.map((x, i) => ({ x, y: ys[i], b: bs[i] }));
  const wcs = ocs.map((p) => ocsToWcs(o, { x: p.x, y: p.y, z: el }));
  const closed = (doc.getNum(rec, 70, 0) & 1) === 1;
  return { ocs, wcs, closed, elevation: el };
}
/* Rewrite an LWPOLYLINE's points in place (OCS {x, y, b?}); every other tag stays. */
export function setLwPoints(doc, rec, pts, { closed = null, elevation = null, extrusion = null } = {}) {
  const end = DxfDoc.mainRange(rec);
  let first = -1, last = -1;
  for (let i = 1; i < end; i++) {
    const c = rec.t[i][0];
    if (c === 10 || c === 20 || c === 40 || c === 41 || c === 42 || c === 91) { if (first < 0) first = i; last = i; }
  }
  const run = [];
  for (const p of pts) { run.push([10, fmtNum(p.x)], [20, fmtNum(p.y)]); if (p.b) run.push([42, fmtNum(p.b)]); }
  if (first < 0) { first = end; last = end - 1; }
  rec.t.splice(first, last - first + 1, ...run);
  doc.set(rec, 90, pts.length);
  if (closed != null) doc.set(rec, 70, (doc.getNum(rec, 70, 0) & ~1) | (closed ? 1 : 0));
  if (elevation != null) doc.set(rec, 38, elevation, { after: 70 });
  if (extrusion) setExtrusion(doc, rec, extrusion);
}
export function setExtrusion(doc, rec, n) {
  const end = DxfDoc.mainRange(rec);
  const i = rec.t.findIndex(([c], k) => k < end && c === 210);
  const tags = [[210, fmtNum(n.x)], [220, fmtNum(n.y)], [230, fmtNum(n.z)]];
  if (i >= 0) rec.t.splice(i, 3, ...tags);
  else rec.t.splice(end, 0, ...tags);
}

/* POLYLINE vertices: points (WCS for 3D and polyface; OCS+elevation for 2D) and, for a polyface,
 * the face records with their signed 1-based indices. */
export function polyVertices(doc, rec) {
  const flags = doc.getNum(rec, 70, 0);
  const verts = [], faces = [];
  for (const k of rec.kids || []) {
    if (typeOf(k) !== "VERTEX") continue;
    const vf = doc.getNum(k, 70, 0);
    if ((flags & 64) && (vf & 128) && !(vf & 64)) {
      faces.push([71, 72, 73, 74].map((c) => doc.getNum(k, c, 0)).filter((x) => x !== 0));
      continue;
    }
    verts.push({ x: doc.getNum(k, 10, NaN), y: doc.getNum(k, 20, NaN), z: doc.getNum(k, 30, 0), rec: k });
  }
  return { verts, faces, closed: (flags & 1) === 1, polyface: (flags & 64) === 64, is3d: (flags & 8) === 8 };
}
export function setVertexLocation(doc, vrec, p) {
  doc.set(vrec, 10, p.x); doc.set(vrec, 20, p.y); doc.set(vrec, 30, p.z ?? 0);
}

/* ------------------------------------------------------------------ diff */

/* A value compared as what it means: a double as its number (ASCII "1e+20" and a binary 1e20
 * are the same value), an integer without padding, anything else as written. */
export function canon(c, v) {
  const k = tagKind(c);
  if (k === "d") { const x = Number(v); return Number.isNaN(x) ? v.trim() : String(x); }
  if (k === "i16" || k === "i32" || k === "i64" || k === "i8") return v.trim();
  return v;
}

/* Compare two documents record by record, keyed by handle. SEQEND records are skipped: some
 * writers renumber them on save, which is harmless and would otherwise bury the real changes. */
export function diffDocs(a, b) {
  const map = (d) => {
    const m = new Map();
    for (const [r] of d.walk()) { if (typeOf(r) === "SEQEND") continue; const h = DxfDoc.handleOf(r); if (h) m.set(h, r); }
    return m;
  };
  const A = map(a), B = map(b);
  const added = [], removed = [], changed = [];
  const key = (r) => r.t.map(([c, v]) => c + "=" + canon(c, v));
  for (const [h, r] of A) {
    const s = B.get(h);
    if (!s) { removed.push({ handle: h, type: typeOf(r), layer: a.get(r, 8) }); continue; }
    const ka = key(r), kb = key(s);
    if (ka.join("\n") === kb.join("\n")) continue;
    const ca = new Map(), cb = new Map();
    for (const [c, v] of r.t) ca.set(c, (ca.get(c) || []).concat(canon(c, v)));
    for (const [c, v] of s.t) cb.set(c, (cb.get(c) || []).concat(canon(c, v)));
    const codes = [...new Set([...ca.keys(), ...cb.keys()])].filter((c) => (ca.get(c) || []).join("|") !== (cb.get(c) || []).join("|"));
    const kidsChanged = (r.kids?.length || 0) !== (s.kids?.length || 0);
    changed.push({ handle: h, type: typeOf(r), layer: a.get(r, 8), codes, kidsChanged });
  }
  for (const [h, r] of B) if (!A.has(h)) added.push({ handle: h, type: typeOf(r), layer: b.get(r, 8) });
  // kids are diffed through their own handles above; a changed vertex count shows on the parent
  return { added, removed, changed };
}
