/* =====================================================================
   THE STANDARD, ON SCREEN

   Every factor the cable tabs use comes from a table in a standard,
   and checking it means finding that table and that row in your own
   copy. This puts the page itself beside the number: load your PDF of
   the standard once, and each lookup opens the page it came from with
   the row marked and the value used picked out, green when it was read
   straight off a row, amber on both rows when it was interpolated
   between them.

   The standards are copyrighted, so PVhub does not ship them. Your copy
   is read from your disk and kept in this browser (IndexedDB) on this
   device; nothing is uploaded. Without one, the table as PVhub holds it
   is shown instead, marked the same way.
   ===================================================================== */
import React, { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { ensurePdfWorker } from "./pdfText.js";
import { C } from "./ui.jsx";
import { getStandard, putStandard, deleteStandard } from "./standardStore.js";
import { findTablePage, locateCells } from "./standardFind.js";
import { cite } from "./cableRefs.js";

const docs = new Map();      // std id -> { name, doc, pages: items[] | null }

async function openDoc(id, rec) {
  ensurePdfWorker();
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(rec.bytes.slice(0)), verbosity: 0 }).promise;
  const d = { name: rec.name, doc, pages: null };
  docs.set(id, d);
  return d;
}
async function pageItems(d, onProgress) {
  if (d.pages) return d.pages;
  const out = [];
  for (let p = 1; p <= d.doc.numPages; p++) {
    const page = await d.doc.getPage(p);
    const tc = await page.getTextContent();
    out.push(tc.items.filter((i) => i.str && i.str.trim()).map((i) => ({
      str: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0,
      h: i.height || Math.hypot(i.transform[2], i.transform[3]) || 8,
    })));
    if (onProgress && p % 10 === 0) onProgress(p, d.doc.numPages);
  }
  d.pages = out;
  return out;
}

const STATUS = {
  exact: { fill: "rgba(63,180,87,0.28)", stroke: "#3fb457", label: "the row it was read from (green)" },
  interp: { fill: "rgba(232,166,58,0.30)", stroke: "#e0a63a", label: "the two rows it was interpolated between (amber)" },
  manual: { fill: "rgba(61,149,234,0.22)", stroke: "#3d95ea", label: "the table row a hand-entered value replaced (blue)" },
  extrap: { fill: "rgba(160,110,220,0.25)", stroke: "#a06edc", label: "nothing: the value is past the table's last row" },
};

function Page({ d, pageIndex, boxes, status, scaleWanted }) {
  const ref = useRef(null);
  const [vp, setVp] = useState(null);
  useEffect(() => {
    let cancelled = false, task = null;
    (async () => {
      const page = await d.doc.getPage(pageIndex + 1);
      const host = ref.current?.closest("[data-std-scroll]");
      const base = page.getViewport({ scale: 1 });
      const fit = host ? Math.min(scaleWanted, (host.clientWidth - 4) / base.width) : scaleWanted;
      const viewport = page.getViewport({ scale: Math.max(0.4, fit) });
      const c = ref.current;
      if (!c || cancelled) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      c.width = viewport.width * dpr; c.height = viewport.height * dpr;
      c.style.width = `${viewport.width}px`; c.style.height = `${viewport.height}px`;
      const ctx = c.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      task = page.render({ canvasContext: ctx, viewport });
      await task.promise.catch(() => {});
      if (!cancelled) setVp(viewport);
    })();
    return () => { cancelled = true; try { task?.cancel(); } catch { /* */ } };
  }, [d, pageIndex, scaleWanted]);
  const st = STATUS[status] || STATUS.exact;
  const rect = (b, pad = 2) => {
    const [x1, y1] = vp.convertToViewportPoint(b.x - pad, b.y - b.h * 0.3 - pad);
    const [x2, y2] = vp.convertToViewportPoint(b.x + b.w + pad, b.y + b.h + pad);
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  };
  return (
    <div style={{ position: "relative", display: "inline-block" }}>
      <canvas ref={ref} style={{ display: "block", background: "#fff", borderRadius: 4 }} />
      {vp && (
        <svg width={vp.width} height={vp.height} style={{ position: "absolute", left: 0, top: 0, pointerEvents: "none" }}>
          {boxes.map((r, i) => (
            <g key={i}>
              {r.rowBox && (() => { const q = rect(r.rowBox, 1); return <rect x={q.x} y={q.y} width={q.w} height={q.h} fill={st.fill} opacity={0.55} />; })()}
              {(r.valueBoxes || []).map((b, k) => { const q = rect(b); return <rect key={k} x={q.x} y={q.y} width={q.w} height={q.h} fill="none" stroke={st.stroke} strokeWidth={2.5} rx={2} />; })}
              {r.keyBox && (() => { const q = rect(r.keyBox); return <rect x={q.x} y={q.y} width={q.w} height={q.h} fill="none" stroke={st.stroke} strokeWidth={1.2} strokeDasharray="3 2" />; })()}
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}

/* The table as PVhub holds it, marked the same way: the fallback when no PDF is loaded, and the
 * thing to compare the PDF against when one is. */
function HeldTable({ table, want, status }) {
  if (!table?.rows?.length) return null;
  const keys = new Set(want.map((w) => w.key));
  const st = STATUS[status] || STATUS.exact;
  return (
    <table style={{ borderCollapse: "collapse", font: "12px var(--mono)", marginTop: 6 }}>
      <thead><tr>{table.head.map((h) => <th key={h} style={{ padding: "3px 10px", borderBottom: `1px solid ${C.line}`, color: C.muted, font: "600 10.5px system-ui", textAlign: "right" }}>{h}</th>)}</tr></thead>
      <tbody>{table.rows.map(([x, y]) => (
        <tr key={x} style={{ background: keys.has(x) ? st.fill : "transparent" }}>
          <td style={{ padding: "2px 10px", textAlign: "right", color: C.text }}>{x}</td>
          <td style={{ padding: "2px 10px", textAlign: "right", color: keys.has(x) ? "#fff" : C.text, fontWeight: keys.has(x) ? 700 : 400 }}>{y ?? "—"}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

/*
 * lookups: [{ id, label, ref, want: [{key, value}], colHint, status: exact|interp|manual|extrap,
 *             used: number, how: string, table: {head, rows} }]
 */
export function StandardViewer({ lookups, title = "Check each value against your copy of the standard" }) {
  const [sel, setSel] = useState(lookups[0]?.id || null);
  const [have, setHave] = useState({});         // std id -> name
  const [busy, setBusy] = useState(null);
  const [found, setFound] = useState(null);     // { page, why, boxes, ok, notes }
  const [pageIx, setPageIx] = useState(null);
  const [zoom, setZoom] = useState(1.4);
  const [err, setErr] = useState(null);
  const L = lookups.find((l) => l.id === sel) || lookups[0];
  const stds = [...new Map(lookups.filter((l) => l.ref.std).map((l) => [l.ref.std.id, l.ref.std])).values()];
  useEffect(() => {
    (async () => {
      const h = {};
      for (const s of stds) {
        if (docs.has(s.id)) { h[s.id] = docs.get(s.id).name; continue; }
        const rec = await getStandard(s.id);
        if (rec) { try { await openDoc(s.id, rec); h[s.id] = rec.name; } catch { /* unreadable: ask again */ } }
      }
      setHave(h);
    })();
  }, [stds.map((s) => s.id).join()]);
  const d = L?.ref.std ? docs.get(L.ref.std.id) : null;
  useEffect(() => {
    setFound(null); setErr(null);
    if (!L || !d || !L.ref.std) return;
    let gone = false;
    (async () => {
      try {
        setBusy("Reading the PDF's text (once per file)…");
        const pages = await pageItems(d, (p, n) => !gone && setBusy(`Reading the PDF's text: page ${p} of ${n}…`));
        if (gone) return;
        const expect = L.want.flatMap((w) => [w.key, w.value]);
        const f = findTablePage(pages, L.ref, expect);
        if (f.page == null) { setFound({ page: null, why: f.why }); setPageIx(null); setBusy(null); return; }
        // the table may run on to the next page: take the first page where the rows are found
        let pg = f.page, loc = locateCells(pages[pg], L.want, { colHint: L.colHint || [] });
        for (let k = 1; !loc.rows.some((r) => r.keyBox) && k <= 2 && pg + k < pages.length; k++) {
          const l2 = locateCells(pages[pg + k], L.want, { colHint: L.colHint || [] });
          if (l2.rows.some((r) => r.keyBox)) { pg += k; loc = l2; break; }
        }
        setFound({ page: pg, why: f.why + (pg !== f.page ? ` The rows are on the next page (${pg + 1}), where the table continues.` : ""), boxes: loc.rows.filter((r) => r.keyBox), ok: loc.ok, notes: loc.rows.map((r) => r.note).filter(Boolean) });
        setPageIx(pg);
        setBusy(null);
      } catch (e) { setErr(e.message); setBusy(null); }
    })();
    return () => { gone = true; };
  }, [sel, d, have]);
  const load = async (std, file) => {
    setErr(null);
    try {
      const bytes = await file.arrayBuffer();
      const rec = { name: file.name, size: file.size, bytes, added: new Date().toISOString() };
      await openDoc(std.id, rec);
      const kept = await putStandard(std.id, rec);
      setHave((h) => ({ ...h, [std.id]: file.name }));
      if (!kept) setErr("This browser would not keep the file (a private window?): it works until the page is closed.");
    } catch (e) { setErr(`That file could not be opened as a PDF: ${e.message}`); }
  };
  const forget = async (std) => {
    await deleteStandard(std.id);
    const d0 = docs.get(std.id);
    try { d0?.doc.destroy(); } catch { /* */ }
    docs.delete(std.id);
    setHave((h) => { const n = { ...h }; delete n[std.id]; return n; });
  };
  if (!L) return null;
  const st = STATUS[L.status] || STATUS.exact;
  return (
    <div style={{ width: "100%" }}>
      <div style={{ font: "600 12px system-ui", color: C.text, marginBottom: 6 }}>{title}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        {lookups.map((l) => (
          <button key={l.id} className={`btn${l.id === L.id ? " primary" : ""}`} style={{ padding: "4px 9px", fontSize: 11.5 }} onClick={() => setSel(l.id)}>{l.label}</button>
        ))}
      </div>
      <div className="readout" style={{ width: "100%", borderLeft: `3px solid ${st.stroke}` }}>
        <b>{L.label}: {L.used == null ? "—" : L.used}</b>{L.unit ? ` ${L.unit}` : ""} — {L.how}
        <br /><span style={{ color: C.muted }}>{cite(L.ref)}{L.ref.note ? `. ${L.ref.note}` : ""}</span>
      </div>
      {stds.map((s) => (
        <div key={s.id} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "8px 0", font: "11.5px system-ui", color: C.muted }}>
          {have[s.id] ? (<>
            <span>Your copy of <b style={{ color: C.text }}>{s.name}</b>: {have[s.id]}, held in this browser only.</span>
            <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => forget(s)}>Forget it</button>
          </>) : (<>
            <label className="btn" style={{ cursor: "pointer" }}>Load your copy of {s.name} (PDF)
              <input type="file" accept="application/pdf,.pdf" style={{ display: "none" }} onChange={(e) => e.target.files[0] && load(s, e.target.files[0])} /></label>
            <span>PVhub cannot include the standard (it is copyrighted). Your file stays in this browser on this device and is never uploaded.</span>
          </>)}
        </div>
      ))}
      {err && <div className="warn">⚠ {err}</div>}
      {!L.ref.std && <div className="readout">{L.ref.note || "This value is not from a table in a standard, so there is no page to show."}</div>}
      {L.ref.std && !d && (
        <div className="readout" style={{ width: "100%" }}>
          Without your PDF, here is the table as PVhub holds it, with {st.label} marked:
          <HeldTable table={L.table} want={L.want} status={L.status} />
        </div>
      )}
      {busy && <div className="readout">{busy}</div>}
      {d && found && (
        <div style={{ marginTop: 6 }}>
          <div style={{ font: "11.5px/1.55 system-ui", color: found.ok === false ? C.warn : C.muted, marginBottom: 6 }}>
            {found.why} {found.page != null && (found.ok ? `Marked: ${st.label}.` : "")} {(found.notes || []).join(" ")}
          </div>
          {found.page != null && (<>
            <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6, flexWrap: "wrap" }}>
              <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} disabled={pageIx <= 0} onClick={() => setPageIx(pageIx - 1)}>← page</button>
              <span style={{ font: "11px var(--mono)", color: C.muted }}>page {pageIx + 1} of {d.doc.numPages}</span>
              <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} disabled={pageIx + 1 >= d.doc.numPages} onClick={() => setPageIx(pageIx + 1)}>page →</button>
              <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => setZoom(Math.max(0.6, zoom - 0.2))}>−</button>
              <button className="btn" style={{ padding: "2px 8px", fontSize: 11 }} onClick={() => setZoom(Math.min(3, zoom + 0.2))}>+</button>
            </div>
            <div data-std-scroll="1" style={{ overflow: "auto", maxHeight: 900, width: "100%" }}>
              <Page d={d} pageIndex={pageIx} boxes={pageIx === found.page ? found.boxes : []} status={L.status} scaleWanted={zoom} />
            </div>
            <details style={{ marginTop: 6 }}><summary style={{ font: "11px system-ui", color: C.muted, cursor: "pointer" }}>The same table as PVhub holds it</summary>
              <HeldTable table={L.table} want={L.want} status={L.status} /></details>
          </>)}
        </div>
      )}
    </div>
  );
}
