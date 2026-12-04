/* Finding a table, a row and a value in a standard's PDF, from its text alone.
 *
 * PVhub does not ship the standards: they are copyrighted and this site is public. The user
 * loads their own licensed copy, which stays in their browser, and this finds the page each
 * value came from, so the page itself can be shown with the row and the value picked out.
 *
 * It works from pdf.js text items (string plus position), and it anchors on the table number
 * ("B.52.14") rather than a page number, because page numbers change between editions, printings
 * and the national adoptions (BS, EN, DIN) that renumber the front matter. It never assumes it
 * found the right thing: every result says what was matched and what was not, and a value that
 * is not on the row it expected is reported as such rather than highlighted somewhere close.
 *
 * Items: { str, x, y, w, h } with y measured up the page (PDF user space). No React.
 */

const norm = (s) => String(s).replace(/[–—−]/g, "-").replace(/\s+/g, " ").trim();

/* The ways a number can be printed: IEC uses a decimal comma, BS/EN adoptions often a point. */
export function numberForms(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return [String(v)];
  const out = new Set();
  const add = (s) => { out.add(s); out.add(s.replace(".", ",")); };
  add(String(n));
  for (const dp of [1, 2, 3, 4]) {
    const s = n.toFixed(dp);
    if (Number(s) === n) add(s);
  }
  return [...out];
}

const isTocLine = (s) => /\.{4,}|…{2,}|(\. ){4,}/.test(s);

/* Group items into lines, top to bottom. */
export function lines(items, tol = 2.5) {
  const rows = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    let r = rows.find((q) => Math.abs(q.y - it.y) < tol);
    if (!r) { r = { y: it.y, items: [] }; rows.push(r); }
    r.items.push(it);
  }
  rows.sort((a, b) => b.y - a.y);
  for (const r of rows) r.items.sort((a, b) => a.x - b.x);
  return rows.map((r) => ({ y: r.y, items: r.items, text: norm(r.items.map((i) => i.str).join(" ")) }));
}

/*
 * Which page holds a table. pages: [items per page]. ref.find: table numbers to look for.
 * expect: numbers that should appear on the table's page (row keys and values), to tell the
 * table itself from the contents list and from a sentence that merely cites it.
 * Returns { page (0-based) | null, score, why, candidates }.
 */
export function findTablePage(pages, ref, expect = []) {
  const ids = (ref.find || []).map((f) => norm(f));
  const forms = expect.flatMap(numberForms);
  const cands = [];
  pages.forEach((items, p) => {
    const L = lines(items);
    const text = L.map((l) => l.text).join("\n");
    let caption = 0, cite = 0, toc = 0;
    for (const l of L) {
      for (const id of ids) {
        const re = new RegExp(`(^|[^0-9A-Z.])Table\\s*${id.replace(/\./g, "\\.")}(?![0-9])`, "i");
        if (!re.test(l.text)) continue;
        if (isTocLine(l.text)) toc++;
        else if (/^\s*Table\s/i.test(l.text)) caption++;
        else cite++;
      }
    }
    if (!caption && !cite) return;
    const words = new Set(items.map((i) => norm(i.str)));
    const hits = forms.filter((f) => words.has(f)).length;
    const tocLines = L.filter((l) => isTocLine(l.text)).length;
    const score = caption * 10 + cite * 2 + hits * 3 - toc * 12 - tocLines * 0.5;
    cands.push({ page: p, score, caption, cite, toc, hits });
  });
  cands.sort((a, b) => b.score - a.score);
  const best = cands[0];
  if (!best || best.score <= 0) return { page: null, score: 0, why: `"Table ${ids[0]}" was not found as a table in this PDF.`, candidates: cands };
  return { page: best.page, score: best.score, candidates: cands,
    why: `Found "Table ${ids[0]}" ${best.caption ? "as a table caption" : "cited"} on page ${best.page + 1}${best.hits ? `, with ${best.hits} of the expected values on the page` : ""}.` };
}

/*
 * The cells to highlight on a page.
 *   want: [{ key, value }]   one per row in use (two for an interpolation)
 *   colHint: header text of the column (e.g. "D1"), used only to choose among equal values on a row
 * Returns { rows: [{ key, keyBox, valueBoxes, found, note }], ok }.
 */
export function locateCells(items, want, { colHint = [] } = {}) {
  const L = lines(items);
  const out = [];
  for (const w of want) {
    const keyForms = new Set(numberForms(w.key).map(norm));
    const valForms = new Set(numberForms(w.value).map(norm));
    let best = null;
    for (const l of L) {
      // the row key is the first numeric item on the line (the table's left column)
      const firstNum = l.items.find((i) => /^[0-9]+([.,][0-9]+)?$/.test(norm(i.str)));
      if (!firstNum || !keyForms.has(norm(firstNum.str))) continue;
      const vals = l.items.filter((i) => i !== firstNum && valForms.has(norm(i.str)));
      const cand = { line: l, key: firstNum, vals };
      if (!best || (vals.length && !best.vals.length)) best = cand;
      if (vals.length) break;
    }
    if (!best) { out.push({ key: w.key, found: false, note: `No row starting ${w.key} on this page.` }); continue; }
    let vals = best.vals;
    let note = null;
    if (vals.length > 1 && !colHint.length) note = `${vals.length} cells on this row read ${w.value}; all are marked.`;
    if (vals.length > 1 && colHint.length) {
      // pick the value under the column header named by the hint, if the header is on the page
      const hit = (i, h) => { const a = norm(i.str).toLowerCase(), b = norm(h).toLowerCase(); return a === b || (b.length > 2 && a.includes(b)); };
      const hdr = L.flatMap((l) => l.items).filter((i) => colHint.some((h) => hit(i, h)) && i.y > best.line.y);
      if (hdr.length) {
        const hx = hdr.sort((a, b) => a.y - b.y)[0];
        const cx = hx.x + (hx.w || 0) / 2;
        vals = [vals.reduce((m, v) => (Math.abs(v.x + (v.w || 0) / 2 - cx) < Math.abs(m.x + (m.w || 0) / 2 - cx) ? v : m))];
        note = `${best.vals.length} cells on this row read ${w.value}; the one under column ${hx.str} is marked.`;
      } else note = `${vals.length} cells on this row read ${w.value}; all are marked.`;
    }
    const box = (i) => ({ x: i.x, y: i.y, w: Math.max(i.w || 0, 4), h: Math.max(i.h || 0, 6) });
    const rowItems = best.line.items;
    const right = Math.max(...rowItems.map((i) => i.x + (i.w || 0)));
    out.push({ key: w.key, found: vals.length > 0, keyBox: box(best.key),
      rowBox: { x: best.key.x - 2, y: best.line.y, w: right - best.key.x + 4, h: Math.max(...rowItems.map((i) => i.h || 6)) },
      valueBoxes: vals.map(box),
      note: vals.length ? note : `The row for ${w.key} is here, but ${w.value} is not on it: check this copy is the edition PVhub's table follows.` });
  }
  return { rows: out, ok: out.every((r) => r.found) };
}

/* What to look up for one factor bracket from cableData: the row(s) in use and their values. */
export function wantFromBracket(br) {
  if (!br || !br.lo) return [];
  if (br.manual) return br.lo[0] === br.hi[0] ? [{ key: br.lo[0], value: br.lo[1] }] : [{ key: br.lo[0], value: br.lo[1] }, { key: br.hi[0], value: br.hi[1] }];
  if (br.lo[0] === br.hi[0]) return [{ key: br.lo[0], value: br.lo[1] }];
  return [{ key: br.lo[0], value: br.lo[1] }, { key: br.hi[0], value: br.hi[1] }];
}
