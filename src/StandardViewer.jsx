/* =====================================================================
   THE STANDARD, ON SCREEN

   Every factor the cable tabs use comes from a table in a standard,
   and checking it means finding that table and that row in your own
   copy. This puts the page itself under the number: load your PDF of
   the standard once, and every table in the working shows the page of
   the standard it came from, scrolled to the row, with the row marked
   and the value used boxed: green when it was read straight off a row,
   amber on both rows when it was interpolated between them, blue on
   the row a hand-entered value replaced.

   The standards are copyrighted, so PVhub does not ship them. Your copy
   is read from your disk and kept in this browser (IndexedDB) on this
   device; nothing is uploaded. Until one is loaded, the place where the
   page goes says so, rather than leaving the reader to wonder.

   Three pieces:
     StandardBar   the load / forget controls, once, at the top of a tab
     StandardPage  one lookup's page, inline beside the table it checks
     useStandards  the loaded files, shared, so loading in one place
                   fills every page on screen at once
   ===================================================================== */
import React, { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { ensurePdfWorker } from "./pdfText.js";
import { C } from "./ui.jsx";
import { getStandard, putStandard, deleteStandard } from "./standardStore.js";
import { findTablePage, locateCells, lines } from "./standardFind.js";

/* ---- the shared store: std id -> { name, doc, pages, pagesP } -------- */
const docs = new Map();
const tried = new Set();           // ids already looked for in IndexedDB
const errors = new Map();          // std id -> message
const listeners = new Set();
const notify = () => listeners.forEach((f) => f());

async function openDoc(id, rec) {
  ensurePdfWorker();
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(rec.bytes.slice(0)), verbosity: 0 }).promise;
  const d = { name: rec.name, doc, pages: null, pagesP: null };
  docs.set(id, d);
  return d;
}
async function restore(id) {
  if (tried.has(id)) return;
  tried.add(id);
  const rec = await getStandard(id);
  if (rec) { try { await openDoc(id, rec); } catch { /* unreadable: it will be asked for again */ } }
  notify();
}
/* Text of every page, extracted once per file however many pages on screen want it. */
function pageItems(d) {
  if (d.pages) return Promise.resolve(d.pages);
  if (!d.pagesP) d.pagesP = (async () => {
    const out = [];
    for (let p = 1; p <= d.doc.numPages; p++) {
      const page = await d.doc.getPage(p);
      const tc = await page.getTextContent();
      out.push(tc.items.filter((i) => i.str && i.str.trim()).map((i) => ({
        str: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0,
        h: i.height || Math.hypot(i.transform[2], i.transform[3]) || 8,
      })));
    }
    d.pages = out;
    return out;
  })();
  return d.pagesP;
}
export async function loadStandard(std, file) {
  errors.delete(std.id);
  try {
    const bytes = await file.arrayBuffer();
    const rec = { name: file.name, size: file.size, bytes, added: new Date().toISOString() };
    const old = docs.get(std.id);
    await openDoc(std.id, rec);
    try { old?.doc.destroy(); } catch { /* */ }
    if (!(await putStandard(std.id, rec))) errors.set(std.id, "This browser would not keep the file (a private window?): it works until the page is closed.");
  } catch (e) { errors.set(std.id, `That file could not be opened as a PDF: ${e.message}`); }
  notify();
}
export async function forgetStandard(std) {
  await deleteStandard(std.id);
  try { docs.get(std.id)?.doc.destroy(); } catch { /* */ }
  docs.delete(std.id);
  notify();
}
export function useStandards(ids) {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((t) => t + 1); listeners.add(f); return () => listeners.delete(f); }, []);
  useEffect(() => { ids.forEach(restore); }, [ids.join()]);
  return { docs: Object.fromEntries(ids.map((id) => [id, docs.get(id) || null])), errors: Object.fromEntries(ids.map((id) => [id, errors.get(id) || null])) };
}

const STATUS = {
  exact: { fill: "rgba(63,180,87,0.28)", stroke: "#3fb457", label: "the row it was read from (green)" },
  interp: { fill: "rgba(232,166,58,0.30)", stroke: "#e0a63a", label: "the two rows it was interpolated between (amber)" },
  manual: { fill: "rgba(61,149,234,0.22)", stroke: "#3d95ea", label: "the table row a hand-entered value replaced (blue)" },
  extrap: { fill: "rgba(160,110,220,0.25)", stroke: "#a06edc", label: "nothing: the value is past the table's last row" },
};

function LoadButton({ std, children }) {
  return (
    <label className="btn primary" style={{ cursor: "pointer" }}>{children || `Load your copy of ${std.name} (PDF)`}
      <input type="file" accept="application/pdf,.pdf" style={{ display: "none" }}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) loadStandard(std, f); e.target.value = ""; }} />
    </label>
  );
}

/* Once per tab: which standards the pages below come from, whether each is loaded, and the
 * buttons to load or forget them. */
export function StandardBar({ stds, what = "every table below" }) {
  const { docs: have, errors: errs } = useStandards(stds.map((s) => s.id));
  const all = stds.every((s) => have[s.id]);
  return (
    <div style={{ width: "100%", margin: "4px 0 12px", padding: "10px 12px", borderRadius: 6,
      background: all ? C.panel2 : "rgba(232,130,12,0.10)", border: `1px solid ${all ? C.line : C.accent}` }}>
      <div style={{ font: "600 12px system-ui", color: C.text, marginBottom: 4 }}>
        {all ? "The standard's own pages are shown below" : "See the page of the standard each value comes from"}
      </div>
      <div style={{ font: "11px/1.6 system-ui", color: C.muted, marginBottom: 8 }}>
        {all
          ? <>Under {what} is the page of your copy it was read from, scrolled to the row, with the row
            marked and the value used boxed.</>
          : <>Load your PDF of each standard once and {what} shows the actual page it was read from,
            scrolled to the row, with the row marked and the value used boxed. PVhub cannot include the
            standards: they are copyrighted and this site is public. Your file is read from your disk,
            kept in this browser on this device, and never uploaded.</>}
      </div>
      {stds.map((s) => (
        <div key={s.id} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "5px 0", font: "11.5px system-ui", color: C.muted }}>
          {have[s.id] ? (<>
            <span style={{ color: "#3fb457" }}>✓</span>
            <span><b style={{ color: C.text }}>{s.name}</b>: {have[s.id].name}, {have[s.id].doc.numPages} pages, held in this browser only.</span>
            <LoadButton std={s}>Replace</LoadButton>
            <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => forgetStandard(s)}>Forget it</button>
          </>) : (<>
            <LoadButton std={s} />
            <span>{s.title}</span>
          </>)}
          {errs[s.id] && <div className="warn" style={{ width: "100%" }}>⚠ {errs[s.id]}</div>}
        </div>
      ))}
    </div>
  );
}

/* The page, drawn, with the marks over it. In "row" view the box shows a window of the page
 * scrolled to the marked rows; "page" shows it whole. */
/* The table rows on a page that can be picked: a line whose first number is one of the keys
 * PVhub's own table holds. Anything else on the page (a footnote, a page number) is not a row. */
function pickableRows(items, keys) {
  if (!items || !keys?.length) return [];
  const want = new Set(keys.map(Number));
  return lines(items).flatMap((l) => {
    const first = l.items.find((i) => /^[0-9]+([.,][0-9]+)?$/.test(i.str.trim()));
    if (!first) return [];
    const k = Number(first.str.trim().replace(",", "."));
    if (!want.has(k)) return [];
    const right = Math.max(...l.items.map((i) => i.x + (i.w || 0)));
    return [{ key: k, box: { x: first.x - 2, y: l.y, w: right - first.x + 4, h: Math.max(...l.items.map((i) => i.h || 6)) } }];
  });
}

function PageCanvas({ d, pageIndex, boxes, status, zoom, view, items, keys, onPickKey }) {
  const ref = useRef(null);
  const [vp, setVp] = useState(null);
  const [hover, setHover] = useState(null);
  const rowsHere = onPickKey ? pickableRows(items, keys) : [];
  useEffect(() => {
    let cancelled = false, task = null;
    (async () => {
      const page = await d.doc.getPage(pageIndex + 1);
      const host = ref.current?.closest("[data-std-scroll]");
      const base = page.getViewport({ scale: 1 });
      const fit = host && host.clientWidth > 50 ? Math.min(1.8, (host.clientWidth - 4) / base.width) : 1.2;
      const viewport = page.getViewport({ scale: Math.max(0.3, fit * zoom) });
      const c = ref.current;
      if (!c || cancelled) return;
      const dpr = Math.min(2.5, (window.devicePixelRatio || 1) * 1.25);
      c.width = Math.round(viewport.width * dpr); c.height = Math.round(viewport.height * dpr);
      c.style.width = `${viewport.width}px`; c.style.height = `${viewport.height}px`;
      const ctx = c.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      task = page.render({ canvasContext: ctx, viewport });
      await task.promise.catch(() => {});
      if (!cancelled) setVp(viewport);
    })();
    return () => { cancelled = true; try { task?.cancel(); } catch { /* */ } };
  }, [d, pageIndex, zoom]);
  const rect = (b, pad = 2) => {
    const [x1, y1] = vp.convertToViewportPoint(b.x - pad, b.y - b.h * 0.3 - pad);
    const [x2, y2] = vp.convertToViewportPoint(b.x + b.w + pad, b.y + b.h + pad);
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  };
  // bring the marked rows into the window
  useEffect(() => {
    if (!vp) return;
    const host = ref.current?.closest("[data-std-scroll]");
    if (!host) return;
    const rows = boxes.filter((b) => b.rowBox).map((b) => rect(b.rowBox, 1));
    if (!rows.length || view === "page") { host.scrollTop = 0; return; }
    const top = Math.min(...rows.map((r) => r.y)), bot = Math.max(...rows.map((r) => r.y + r.h));
    host.scrollTop = Math.max(0, (top + bot) / 2 - host.clientHeight / 2);
    const vals = boxes.flatMap((b) => b.valueBoxes || []).map((b) => rect(b));
    if (vals.length && vp.width > host.clientWidth) host.scrollLeft = Math.max(0, vals[0].x + vals[0].w / 2 - host.clientWidth / 2);
  }, [vp, view, boxes]);
  const st = STATUS[status] || STATUS.exact;
  const rowAt = (e) => {
    if (!vp || !rowsHere.length) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - r.top;
    let best = null;
    for (const row of rowsHere) {
      const q = rect(row.box, 1);
      const dist = y < q.y ? q.y - y : y > q.y + q.h ? y - q.y - q.h : 0;
      if (dist < 4 && (!best || dist < best.dist)) best = { ...row, dist };
    }
    return best;
  };
  return (
    <div style={{ position: "relative", display: "inline-block", cursor: hover ? "pointer" : "default" }}
      onMouseMove={(e) => { const h = rowAt(e); if ((h?.key ?? null) !== (hover?.key ?? null)) setHover(h); }}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => { const h = rowAt(e); if (h) onPickKey(h.key); }}>
      <canvas ref={ref} style={{ display: "block", background: "#fff" }} />
      {vp && (
        <svg width={vp.width} height={vp.height} style={{ position: "absolute", left: 0, top: 0, pointerEvents: "none" }}>
          {hover && (() => { const q = rect(hover.box, 2); return <rect x={q.x} y={q.y} width={q.w} height={q.h} fill="rgba(232,130,12,0.10)" stroke="#e8820c" strokeWidth={1.5} strokeDasharray="5 3" rx={2} />; })()}
          {boxes.map((r, i) => (
            <g key={i}>
              {r.rowBox && (() => { const q = rect(r.rowBox, 1); return <rect x={q.x} y={q.y} width={q.w} height={q.h} fill={st.fill} opacity={0.6} />; })()}
              {(r.valueBoxes || []).map((b, k) => { const q = rect(b, 3); return <rect key={k} x={q.x} y={q.y} width={q.w} height={q.h} fill="none" stroke={st.stroke} strokeWidth={2.5} rx={2} />; })}
              {r.keyBox && (() => { const q = rect(r.keyBox); return <rect x={q.x} y={q.y} width={q.w} height={q.h} fill="none" stroke={st.stroke} strokeWidth={1.2} strokeDasharray="3 2" />; })()}
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}

/*
 * One lookup's page, inline.
 * lookup: { id, label, ref, want: [{key, value}], colHint, status: exact|interp|manual|extrap,
 *           used, unit, how }
 */
export function StandardPage({ lookup: L, onPick }) {
  const std = L?.ref?.std || null;
  const { docs: have } = useStandards(std ? [std.id] : []);
  const d = std ? have[std.id] : null;
  const [found, setFound] = useState(null);
  const [pageIx, setPageIx] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState("row");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [said, setSaid] = useState(null);
  const sig = L ? JSON.stringify([L.ref.table, L.want, L.colHint, L.status]) : "";
  useEffect(() => {
    setErr(null);
    if (!L || !d || !std || !L.want.length) { setFound(null); return; }
    let gone = false;
    (async () => {
      try {
        setBusy(true);
        const pages = await pageItems(d);
        if (gone) return;
        const f = findTablePage(pages, L.ref, L.want.flatMap((w) => [w.key, w.value]));
        if (f.page == null) { setFound({ page: null, why: f.why }); setBusy(false); return; }
        // a table that runs on: take the first page from the caption on where the rows are
        let pg = f.page, loc = locateCells(pages[pg], L.want, { colHint: L.colHint || [] });
        for (let k = 1; !loc.rows.some((r) => r.keyBox) && k <= 2 && pg + k < pages.length; k++) {
          const l2 = locateCells(pages[f.page + k], L.want, { colHint: L.colHint || [] });
          if (l2.rows.some((r) => r.keyBox)) { pg = f.page + k; loc = l2; break; }
        }
        setFound({ page: pg, why: f.why + (pg !== f.page ? ` The rows are on page ${pg + 1}, where the table continues.` : ""),
          boxes: loc.rows.filter((r) => r.keyBox), ok: loc.ok, notes: loc.rows.map((r) => r.note).filter(Boolean) });
        setPageIx(pg);
        setBusy(false);
      } catch (e) { if (!gone) { setErr(e.message); setBusy(false); } }
    })();
    return () => { gone = true; };
  }, [sig, d]);
  if (!L) return null;
  const st = STATUS[L.status] || STATUS.exact;
  const box = { width: "100%", marginTop: 8, borderRadius: 6, border: `1px solid ${C.line}`, background: C.panel, overflow: "hidden" };
  const head = (
    <div style={{ padding: "7px 10px", borderBottom: `1px solid ${C.line}`, font: "11px/1.55 system-ui", color: C.muted, borderLeft: `3px solid ${st.stroke}` }}>
      <b style={{ color: C.text }}>In the standard: {std ? `${std.name} Table ${L.ref.table}` : L.ref.column}</b>
      {std && <> · {L.ref.column}</>}
      <br />{L.label}: <b style={{ color: C.text, fontFamily: "var(--mono)" }}>{L.used ?? "—"}{L.unit ? ` ${L.unit}` : ""}</b>, {L.how}.
    </div>
  );
  if (!std) return <div style={box}>{head}<div style={{ padding: "8px 10px", font: "11px/1.55 system-ui", color: C.muted }}>{L.ref.note || "This value is not from a table in a standard, so there is no page to show."}</div></div>;
  if (!d) return (
    <div style={box}>{head}
      <div style={{ margin: 10, padding: "18px 14px", border: `1.5px dashed ${C.line}`, borderRadius: 6, textAlign: "center", font: "11.5px/1.6 system-ui", color: C.muted }}>
        <div style={{ color: C.text, marginBottom: 6 }}>The page of {std.name} with Table {L.ref.table} on it goes here, with {st.label} marked.</div>
        <LoadButton std={std} />
        <div style={{ marginTop: 6 }}>PVhub cannot include the standard (copyright). Your file stays in this browser.</div>
      </div>
    </div>
  );
  if (!L.want.length) return <div style={box}>{head}<div style={{ padding: "8px 10px", font: "11px/1.55 system-ui", color: C.warn }}>{L.status === "extrap" ? "The value is past the table's last row, so no row of the standard holds it: it is not IEC data." : "Nothing to look up for this value."}</div></div>;
  return (
    <div style={box}>{head}
      {err && <div className="warn" style={{ margin: 8 }}>⚠ {err}</div>}
      {busy && <div style={{ padding: "8px 10px", font: "11px system-ui", color: C.muted }}>Reading your copy of {std.name} (once per file)…</div>}
      {found && (<>
        <div style={{ padding: "6px 10px", font: "11px/1.55 system-ui", color: found.page == null || found.ok === false ? C.warn : C.muted }}>
          {found.why} {found.page != null && found.ok ? `Marked: ${st.label}.` : ""} {(found.notes || []).join(" ")}
        </div>
        {found.page != null && (<>
          <div style={{ display: "flex", gap: 6, alignItems: "center", padding: "0 10px 6px", flexWrap: "wrap" }}>
            <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} disabled={pageIx <= 0} onClick={() => setPageIx(pageIx - 1)}>← page</button>
            <span style={{ font: "11px var(--mono)", color: C.muted }}>page {pageIx + 1} of {d.doc.numPages}</span>
            <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} disabled={pageIx + 1 >= d.doc.numPages} onClick={() => setPageIx(pageIx + 1)}>page →</button>
            <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => setZoom(Math.max(0.5, +(zoom - 0.25).toFixed(2)))}>−</button>
            <span style={{ font: "11px var(--mono)", color: C.muted }}>{Math.round(zoom * 100)}%</span>
            <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => setZoom(Math.min(3, +(zoom + 0.25).toFixed(2)))}>+</button>
            <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => setView(view === "row" ? "page" : "row")}>{view === "row" ? "Whole page" : "Back to the row"}</button>
          </div>
          {onPick && L.keys?.length > 0 && (
            <div style={{ padding: "0 10px 6px", font: "600 11px system-ui", color: said ? "#3fb457" : C.accent }}>
              {said || "Click a row of the table on this page to use it."}
            </div>
          )}
          <div data-std-scroll="1" style={{ overflow: "auto", maxHeight: view === "row" ? 340 : 1100, width: "100%", background: "#fff", WebkitOverflowScrolling: "touch" }}>
            <PageCanvas d={d} pageIndex={pageIx} boxes={pageIx === found.page ? found.boxes : []} status={L.status} zoom={zoom} view={view}
              items={d.pages?.[pageIx]} keys={L.keys} onPickKey={onPick ? (k) => setSaid(onPick(k) || null) : null} />
          </div>
        </>)}
      </>)}
    </div>
  );
}
