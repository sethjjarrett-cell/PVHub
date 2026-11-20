/* Roofs as surfaces: planes, the height at any point, and lines laid onto them.
 *
 * roofGeom.js holds one roof plane and what can be done to it. A building is several: faces at
 * different levels, parapets between them, rooms with floors and door heads that a tray has to
 * reach. This module is the surface they make together, and the operation everything on a roof
 * needs: given a line in plan, where is it in 3D.
 *
 * Coordinates are a local building frame in metres, x east and y north, as in a DXF. Site
 * coordinates (6- to 7-digit UTM) are taken off once on import and put back on export
 * (makeFrame), because a float32 GPU buffer or an SVG viewBox at 6,234,567.8 m loses the
 * millimetres. Most buildings sit a degree or two off grid north, so the frame also carries the
 * building axes: u along the building, v across it. Snapping and ortho work in (u, v).
 *
 * No React.
 */
import { fitPlane, zAt, pointInPolygon, signedArea } from "./roofGeom.js";

const d2r = (d) => (d * Math.PI) / 180;
const r2d = (r) => (r * 180) / Math.PI;

/* ------------------------------------------------------------------ frame */

/* origin {E, N} is subtracted from drawing coordinates on the way in and added on the way out;
 * rotDeg is the building's rotation from grid north, anticlockwise positive, the convention of
 * the reference scripts: u = x cos t + y sin t, v = -x sin t + y cos t. */
export function makeFrame({ origin = { E: 0, N: 0 }, rotDeg = 0 } = {}) {
  const t = d2r(rotDeg), c = Math.cos(t), s = Math.sin(t);
  return {
    origin, rotDeg,
    toLocal: (p) => ({ ...p, x: p.x - origin.E, y: p.y - origin.N }),
    toSite: (p) => ({ ...p, x: p.x + origin.E, y: p.y + origin.N }),
    toUV: (p) => ({ u: p.x * c + p.y * s, v: -p.x * s + p.y * c }),
    fromUV: (q) => ({ x: q.u * c - q.v * s, y: q.u * s + q.v * c }),
  };
}

/* An origin worth subtracting: the lower-left of the drawing's extent, rounded to 100 m so the
 * local numbers stay readable and the origin itself is a tidy figure to quote. Zero when the
 * drawing is already local. */
export function chooseOrigin(points) {
  const xs = points.map((p) => p.x).filter(Number.isFinite), ys = points.map((p) => p.y).filter(Number.isFinite);
  if (!xs.length) return { E: 0, N: 0 };
  const mx = Math.min(...xs), my = Math.min(...ys);
  const big = Math.max(Math.abs(mx), Math.abs(my)) > 10000;
  return big ? { E: Math.floor(mx / 100) * 100, N: Math.floor(my / 100) * 100 } : { E: 0, N: 0 };
}

/* ------------------------------------------------------------------ azimuth */

/* PVcase writes Azimuth referenced to south with east negative: -88 faces almost due east.
 * Compass azimuth is from north, clockwise, so it is 180 + the PVcase value. Adding 360 to a
 * negative PVcase value instead, the tempting shortcut, turns an east-facing roof west-facing. */
export const pvcaseToCompass = (a) => (((180 + Number(a)) % 360) + 360) % 360;
export function compassToPvcase(c) {
  let a = Number(c) - 180;
  while (a > 180) a -= 360;
  while (a <= -180) a += 360;
  return a;
}

/* ------------------------------------------------------------------ planes */

/* Pitch and facing (compass) of a plane z = ax + by + c. */
export function planeAngles(pl) {
  const slope = Math.hypot(pl.a, pl.b);
  let az = slope < 1e-9 ? null : r2d(Math.atan2(-pl.a, -pl.b));
  if (az != null) az = ((az % 360) + 360) % 360;
  return { pitch: r2d(Math.atan(slope)), azimuth: az };
}
/* Unit upward normal of a plane. */
export function planeNormal(pl) {
  const n = Math.hypot(pl.a, pl.b, 1);
  return { x: -pl.a / n, y: -pl.b / n, z: 1 / n };
}
/* A plane from pitch, compass facing and one point on it. */
export function planeFrom({ pitch, azimuth, through }) {
  const m = Math.tan(d2r(pitch));
  const dx = Math.sin(d2r(azimuth ?? 180)), dy = Math.cos(d2r(azimuth ?? 180));
  // downslope is (dx, dy), so the gradient (uphill) is -(dx, dy)·m
  const a = -m * dx, b = -m * dy;
  return { a, b, c: through.z - a * through.x - b * through.y };
}

/* Fit a plane to points and refuse it if they do not lie on one. Ten millimetres is the brief's
 * limit: above that it is two faces caught as one, not survey noise. */
export const PLANE_TOL = 0.01;
export function fitRoofPlane(pts, tol = PLANE_TOL) {
  const pl = fitPlane(pts);
  if (!pl) return { ok: false, reason: "fewer than three points not in a line" };
  return { ok: pl.residual <= tol, plane: { a: pl.a, b: pl.b, c: pl.c }, residual: pl.residual, pitch: pl.pitch, azimuth: pl.azimuth,
    reason: pl.residual <= tol ? null : `points lie up to ${(pl.residual * 1000).toFixed(0)} mm off one plane: two faces, not one` };
}

/* The roof surface of a PVcase-style polyface: keep the upward faces, drop walls (normal less
 * than 0.9 vertical) and the base faces at ground level, as the reference roofsurf.py does.
 * PVcase meshes can carry NaN vertices; those are dropped, never read as zero. */
export function topFacesOfMesh(verts, faces, { minZ = 0.5 } = {}) {
  const out = [];
  for (const f of faces) {
    const vs = f.map((i) => verts[Math.abs(i) - 1]).filter((p) => p && [p.x, p.y, p.z].every(Number.isFinite) && Math.abs(p.x) < 1e8);
    if (vs.length < 3) continue;
    const u = { x: vs[1].x - vs[0].x, y: vs[1].y - vs[0].y, z: vs[1].z - vs[0].z };
    const w = { x: vs[2].x - vs[0].x, y: vs[2].y - vs[0].y, z: vs[2].z - vs[0].z };
    let n = { x: u.y * w.z - u.z * w.y, y: u.z * w.x - u.x * w.z, z: u.x * w.y - u.y * w.x };
    const L = Math.hypot(n.x, n.y, n.z);
    if (L < 1e-9) continue;
    n = { x: n.x / L, y: n.y / L, z: n.z / L };
    if (n.z < 0) n = { x: -n.x, y: -n.y, z: -n.z };
    if (n.z < 0.9) continue;
    if (vs.reduce((s, p) => s + p.z, 0) / vs.length < minZ) continue;
    out.push({ poly: vs, normal: n });
  }
  return out;
}

/* ------------------------------------------------------------------ the surface */

const EDGE_TOL = 0.02;

function distToSeg(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  const t = L2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
function nearOrInside(p, poly, tol) {
  if (pointInPolygon(p, poly)) return true;
  for (let i = 0; i < poly.length; i++) if (distToSeg(p, poly[i], poly[(i + 1) % poly.length]) <= tol) return true;
  return false;
}

/* Rectangle around a polyline, for a parapet drawn as a centreline. */
export function stripAroundLine(line, width) {
  if (line.length < 2) return [];
  const h = width / 2, L = [], R = [];
  for (let i = 0; i < line.length; i++) {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
    const dx = b.x - a.x, dy = b.y - a.y, n = Math.hypot(dx, dy) || 1;
    const nx = -dy / n, ny = dx / n;
    L.push({ x: line[i].x + nx * h, y: line[i].y + ny * h });
    R.push({ x: line[i].x - nx * h, y: line[i].y - ny * h });
  }
  return [...L, ...R.reverse()];
}

/*
 * makeSurface({ roofs, parapets, levels })
 *   roofs    [{ id, outline: [{x,y}], plane: {a,b,c} }]
 *   parapets [{ id, line|poly, thickness, heightAboveRoof, status }]   top = higher side + height
 *   levels   [{ id, poly, z, label, status }]   fixed-height regions: a room at tray level, a yard
 *
 * heightAt(x, y) -> { z, kind, id } | null. Priority: a level region, then a parapet, then the
 * highest roof face containing the point (with a 20 mm edge tolerance). Highest-wins is what
 * makes a point on the line where two roofs meet read as the higher one, which every check that
 * samples along a wall has to allow for.
 */
export function makeSurface({ roofs = [], parapets = [], levels = [] } = {}) {
  const R = roofs.filter((r) => r.outline?.length >= 3 && r.plane);
  const roofZ = (p, tol = EDGE_TOL) => {
    let best = null;
    for (const r of R) {
      if (!nearOrInside(p, r.outline, tol)) continue;
      const z = zAt(r.plane, p.x, p.y);
      if (!best || z > best.z) best = { z, kind: "roof", id: r.id };
    }
    return best;
  };
  const roofMaxNear = (p, rad = 0.7) => {
    let m = null;
    for (const dx of [-rad, 0, rad]) for (const dy of [-rad, 0, rad]) {
      const h = roofZ({ x: p.x + dx, y: p.y + dy });
      if (h && (m == null || h.z > m)) m = h.z;
    }
    return m;
  };
  const P = parapets.map((q) => {
    const poly = q.poly || stripAroundLine(q.line, q.thickness ?? 0.2);
    return { ...q, poly };
  });
  /* A parapet stands the stated height above the higher roof either side. The roof heights are
   * read off the centreline's perpendicular at the point, so the top is level across the
   * parapet's thickness and follows the roofs along its length. */
  const parapetBase = (q, p) => {
    if (!q.line || q.line.length < 2) return roofMaxNear(p, Math.max(0.7, (q.thickness ?? 0.2) + 0.4));
    let best = null;
    for (let i = 0; i + 1 < q.line.length; i++) {
      const a = q.line[i], b = q.line[i + 1];
      const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
      const c = { x: a.x + t * dx, y: a.y + t * dy }, d = Math.hypot(p.x - c.x, p.y - c.y);
      if (!best || d < best.d) best = { d, c, nx: -dy / Math.sqrt(L2), ny: dx / Math.sqrt(L2) };
    }
    const off = (q.thickness ?? 0.2) / 2 + 0.02;
    let m = null;
    for (const k of [-1, 0, 1]) {
      const h = roofZ({ x: best.c.x + k * off * best.nx, y: best.c.y + k * off * best.ny });
      if (h && (m == null || h.z > m)) m = h.z;
    }
    return m;
  };
  const L = levels.filter((l) => l.poly?.length >= 3);
  const heightAt = (x, y) => {
    const p = { x, y };
    for (const l of L) if (pointInPolygon(p, l.poly)) return { z: l.z, kind: "level", id: l.id, status: l.status };
    for (const q of P) if (pointInPolygon(p, q.poly)) {
      const base = parapetBase(q, p);
      return { z: (base ?? 0) + (q.heightAboveRoof ?? 0.5), kind: "parapet", id: q.id, status: q.status || "assumed" };
    }
    return roofZ(p);
  };
  // Every boundary a line can step at.
  const boundaries = [];
  const ring = (poly, kind, id) => { for (let i = 0; i < poly.length; i++) boundaries.push({ a: poly[i], b: poly[(i + 1) % poly.length], kind, id }); };
  for (const r of R) ring(r.outline, "roof", r.id);
  for (const q of P) ring(q.poly, "parapet", q.id);
  for (const l of L) ring(l.poly, "level", l.id);
  /* The height a hit's own surface has at another point: a roof's plane carried to the
   * boundary, a level's fixed height. A drape uses it so the two sides of a step are each the
   * exact height of their own face at the boundary, not the height a probe found 60 mm away. */
  const heightOn = (hit, x, y) => {
    if (!hit) return null;
    if (hit.kind === "roof") { const r = R.find((q) => q.id === hit.id); return r ? zAt(r.plane, x, y) : hit.z; }
    return hit.z;
  };
  return { heightAt, heightOn, boundaries, roofs: R, parapets: P, levels: L, roofZ };
}

/* ------------------------------------------------------------------ drape */

function segIntersect(p, q, a, b) {
  const r = { x: q.x - p.x, y: q.y - p.y }, s = { x: b.x - a.x, y: b.y - a.y };
  const den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < 1e-14) return null;
  const t = ((a.x - p.x) * s.y - (a.y - p.y) * s.x) / den;
  const u = ((a.x - p.x) * r.y - (a.y - p.y) * r.x) / den;
  if (t < -1e-12 || t > 1 + 1e-12 || u < -1e-12 || u > 1 + 1e-12) return null;
  return t;
}

/* 3D Douglas-Peucker. A closed ring is split at the point farthest from its start so both halves
 * keep their corners. */
export function dp3d(pts, tol = 0.02, closed = false) {
  if (closed && pts.length > 3) {
    let ring = pts;
    const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    if (d3(ring[0], ring[ring.length - 1]) < 1e-6) ring = ring.slice(0, -1);
    let k = 0, m = -1;
    ring.forEach((p, i) => { const d = d3(p, ring[0]); if (d > m) { m = d; k = i; } });
    const a = dp3d(ring.slice(0, k + 1), tol), b = dp3d([...ring.slice(k), ring[0]], tol);
    return [...a.slice(0, -1), ...b.slice(0, -1)];
  }
  if (pts.length < 3) return pts.slice();
  const A = pts[0], B = pts[pts.length - 1];
  const AB = { x: B.x - A.x, y: B.y - A.y, z: B.z - A.z };
  const L2 = AB.x * AB.x + AB.y * AB.y + AB.z * AB.z;
  const dist = (P) => {
    if (L2 < 1e-18) return Math.hypot(P.x - A.x, P.y - A.y, P.z - A.z);
    let t = ((P.x - A.x) * AB.x + (P.y - A.y) * AB.y + (P.z - A.z) * AB.z) / L2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(P.x - A.x - t * AB.x, P.y - A.y - t * AB.y, P.z - A.z - t * AB.z);
  };
  let idx = -1, dmax = -1;
  for (let i = 1; i < pts.length - 1; i++) { const d = dist(pts[i]); if (d > dmax) { dmax = d; idx = i; } }
  if (dmax <= tol) return [A, B];
  return [...dp3d(pts.slice(0, idx + 1), tol).slice(0, -1), ...dp3d(pts.slice(idx), tol)];
}

/*
 * drape(path, surface, opts) -> { points: [{x,y,z}], steps, offSurface }
 *
 * The brief's section 5.3, which is the result of a run of failures on the reference project:
 *  1. take the line's own vertices and every crossing with a boundary (roof face, parapet, level);
 *  2. at a boundary, probe each side by min(60 mm, half the gap to the neighbouring point); a
 *     difference over 50 mm is a vertical step, emitted as two points at one x,y. Probing further
 *     than half the gap is what made spikes: the probe landed past the next boundary;
 *  3. merge points within 50 mm in plan (overlapping faces put boundaries millimetres apart), but
 *     never move an original vertex: a corner of the route stays where it was drawn;
 *  4. Douglas-Peucker in 3D at 20 mm, so a straight run is two points, not one every half metre.
 * Between boundaries a face is a plane, so the straight segment on it is exact; no sampling is
 * needed. Where nothing is underfoot the line takes `fallbackZ` and is reported as off the surface.
 */
export function drape(path, surface, { closed = false, stepTol = 0.05, probe = 0.06, mergeTol = 0.05, simplifyTol = 0.02, fallbackZ = 0, lift = 0 } = {}) {
  const pts = closed && path.length > 2 ? [...path, path[0]] : path.slice();
  if (pts.length < 2) return { points: pts.map((p) => ({ ...p, z: (surface.heightAt(p.x, p.y)?.z ?? fallbackZ) + lift })), steps: [], offSurface: 0 };
  // 1. stations along the path
  const st = [];
  let s0 = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i], q = pts[i + 1], L = Math.hypot(q.x - p.x, q.y - p.y);
    st.push({ s: s0, x: p.x, y: p.y, orig: true, bnd: false });
    for (const B of surface.boundaries) {
      const t = segIntersect(p, q, B.a, B.b);
      if (t == null || L <= 0) continue;
      // a boundary through a vertex marks that vertex as a boundary too (the dedupe merges them)
      st.push({ s: s0 + t * L, x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y), orig: false, bnd: true });
    }
    s0 += L;
  }
  const last = pts[pts.length - 1];
  st.push({ s: s0, x: last.x, y: last.y, orig: true, bnd: false });
  st.sort((a, b) => a.s - b.s || (b.orig - a.orig));
  // dedupe exact repeats, keeping the original flag
  const S = [];
  for (const p of st) {
    const q = S[S.length - 1];
    if (q && Math.abs(q.s - p.s) < 1e-9) { q.orig = q.orig || p.orig; q.bnd = q.bnd || p.bnd; continue; }
    S.push({ ...p });
  }
  const at = (s) => {
    let acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i], q = pts[i + 1], L = Math.hypot(q.x - p.x, q.y - p.y);
      if (s <= acc + L || i === pts.length - 2) { const f = L ? Math.max(0, Math.min(1, (s - acc) / L)) : 0; return { x: p.x + f * (q.x - p.x), y: p.y + f * (q.y - p.y) }; }
      acc += L;
    }
    return last;
  };
  let off = 0;
  const fb = (p) => (typeof fallbackZ === "function" ? fallbackZ(p) : fallbackZ);
  const zAtP = (p) => { const h = surface.heightAt(p.x, p.y); if (!h) { off++; return fb(p); } return h.z; };
  // the side of a boundary: which surface the probe lands on, evaluated at the boundary itself
  const zSide = (probeAt, p) => {
    const h = surface.heightAt(probeAt.x, probeAt.y);
    if (!h) { off++; return fb(p); }
    return surface.heightOn ? surface.heightOn(h, p.x, p.y) : h.z;
  };
  // 2. heights, with steps at boundaries
  const out = [];
  for (let n = 0; n < S.length; n++) {
    const p = S[n];
    if (!p.bnd) { out.push({ x: p.x, y: p.y, z: zAtP(p), orig: p.orig }); continue; }
    const hb = n > 0 ? Math.min(probe, (p.s - S[n - 1].s) / 2) : 0;
    const ha = n + 1 < S.length ? Math.min(probe, (S[n + 1].s - p.s) / 2) : 0;
    const zb = zSide(at(Math.max(0, p.s - hb)), p), za = zSide(at(Math.min(s0, p.s + ha)), p);
    if (Math.abs(zb - za) > stepTol) out.push({ x: p.x, y: p.y, z: zb, orig: p.orig }, { x: p.x, y: p.y, z: za, orig: p.orig });
    else out.push({ x: p.x, y: p.y, z: (zb + za) / 2, orig: p.orig });
  }
  // 3. merge close points, protecting original vertices
  const res = [];
  for (let i = 0; i < out.length;) {
    let j = i;
    while (j + 1 < out.length && Math.hypot(out[j + 1].x - out[i].x, out[j + 1].y - out[i].y) < mergeTol) j++;
    const cl = out.slice(i, j + 1);
    const keep = cl.find((c) => c.orig) || cl[0];
    const z0 = cl[0].z, z1 = cl[cl.length - 1].z;
    if (j === i || Math.abs(z1 - z0) <= stepTol) res.push({ x: keep.x, y: keep.y, z: j === i ? z0 : (z0 + z1) / 2 });
    else res.push({ x: keep.x, y: keep.y, z: z0 }, { x: keep.x, y: keep.y, z: z1 });
    i = j + 1;
  }
  // 4. simplify
  let simp = dp3d(res, simplifyTol, false);
  if (closed && simp.length > 1) {
    const a = simp[0], b = simp[simp.length - 1];
    if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-9) simp = simp.slice(0, -1);
  }
  if (lift) simp = simp.map((p) => ({ ...p, z: p.z + lift }));
  const steps = [];
  for (let i = 0; i + 1 < simp.length; i++) {
    const a = simp[i], b = simp[i + 1];
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-6 && Math.abs(a.z - b.z) > stepTol) steps.push({ x: a.x, y: a.y, from: a.z, to: b.z });
  }
  return { points: simp, steps, offSurface: off };
}

export const length3d = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y, (p.z ?? 0) - (pts[i - 1].z ?? 0)) : 0), 0);
export const length2d = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);

/* ------------------------------------------------------------------ section */

/*
 * A section along a line: the roof profile (the line draped, before simplification would hide
 * nothing because the faces are planar), and every listed object's height where the line passes
 * over it, as distances along the line. This is how the reference project found rows of modules
 * sitting 0.2 to 1.9 m off their roof.
 *   items [{ id, kind, poly: [{x,y,z}] }]   a module's four corners, a tray's ribbon, a parapet
 */
export function section(a, b, surface, items = []) {
  const prof = drape([a, b], surface, { simplifyTol: 0.001 });
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const along = (p) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / L;
  const profile = prof.points.map((p) => ({ s: along(p), z: p.z }));
  const hits = [];
  for (const it of items) {
    const poly = it.poly;
    if (!poly || poly.length < 3) continue;
    // crossings of the section line with the item's outline, with the item's height there
    const cuts = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const t = segIntersect(a, b, p, q);
      if (t == null) continue;
      const u = segIntersect(p, q, a, b);
      if (u == null) continue;
      cuts.push({ s: t * L, z: (p.z ?? 0) + u * ((q.z ?? 0) - (p.z ?? 0)) });
    }
    if (cuts.length < 2) continue;
    cuts.sort((x, y) => x.s - y.s);
    const c0 = cuts[0], c1 = cuts[cuts.length - 1];
    const mid = (c0.s + c1.s) / 2;
    const roof = surface.heightAt(a.x + ((b.x - a.x) * mid) / L, a.y + ((b.y - a.y) * mid) / L);
    hits.push({ id: it.id, kind: it.kind, s0: c0.s, s1: c1.s, z0: c0.z, z1: c1.z, roofZ: roof ? roof.z : null,
      gap: roof ? (c0.z + c1.z) / 2 - roof.z : null });
  }
  return { length: L, profile, hits, steps: prof.steps };
}

/* ------------------------------------------------------------------ rooms and levels */

/* A door head is the floor, plus a 2.1 m door, plus 150 mm for the tray to clear its frame. The
 * floor is asked for, never assumed: the inverter room on the reference project was at ground
 * level inside the building, not at roof level, and a tray designed for the roof would have come
 * in through the ceiling. */
export const DOOR_HEIGHT = 2.1, DOOR_CLEAR = 0.15;
export const doorHeadZ = (floorZ, door = DOOR_HEIGHT, clear = DOOR_CLEAR) => floorZ + door + clear;

/* Is a polygon wound anticlockwise (y north)? */
export const isCCW = (poly) => signedArea(poly) > 0;

/* ------------------------------------------------------------------ geometry hygiene (5.4) */

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function projectOnSeg(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  const t = L2 < 1e-18 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2;
  return { t, x: a.x + t * dx, y: a.y + t * dy };
}

/* Snap B's vertices onto A where they are within `tol` (1 mm): onto A's vertex if one is that
 * close, else onto A's edge. Shared roof edges in a real drawing are often 0.07 mm apart, which
 * is enough to make a union come back as two shapes with a sliver between them. */
export function snapOnto(B, A, tol = 0.001) {
  let n = 0;
  const out = B.map((p) => {
    let best = null;
    for (const q of A) { const d = dist(p, q); if (d < tol && (!best || d < best.d)) best = { d, x: q.x, y: q.y }; }
    if (!best) for (let i = 0; i < A.length; i++) {
      const pr = projectOnSeg(p, A[i], A[(i + 1) % A.length]);
      if (pr.t < 0 || pr.t > 1) continue;
      const d = Math.hypot(p.x - pr.x, p.y - pr.y);
      if (d < tol && (!best || d < best.d)) best = { d, x: pr.x, y: pr.y };
    }
    if (best && best.d > 0) n++;
    return best ? { x: best.x, y: best.y } : { x: p.x, y: p.y };
  });
  return { poly: out, snapped: n };
}

/* Insert into P every vertex of Q that lies on one of P's edges (a T-junction), so shared
 * stretches of boundary are made of identical segments on both sides. */
function splitAtVertices(P, Q, tol) {
  const out = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    out.push(a);
    const on = [];
    for (const q of Q) {
      const pr = projectOnSeg(q, a, b);
      if (pr.t <= 1e-9 || pr.t >= 1 - 1e-9) continue;
      if (Math.hypot(q.x - pr.x, q.y - pr.y) < tol && dist(q, a) > tol && dist(q, b) > tol) on.push({ t: pr.t, p: { x: q.x, y: q.y } });
    }
    on.sort((u, v) => u.t - v.t);
    for (const o of on) if (dist(o.p, out[out.length - 1]) > tol) out.push(o.p);
  }
  return out;
}

/*
 * Union of two polygons that touch along part of their boundary and do not overlap: the case a
 * roof merge is for. Both are split at each other's vertices, the shared segments (which then
 * run in opposite directions) cancel, and what is left is chained into one ring. Overlapping
 * shapes are refused rather than half-handled: area(result) must equal area(A) + area(B).
 * Returns { ok, ring, reason }. Result vertices are original vertices only, never moved.
 */
export function unionTouching(A0, B0, { tol = 1e-4 } = {}) {
  const ccw = (P) => (signedArea(P) < 0 ? [...P].reverse() : [...P]);
  const A = splitAtVertices(ccw(A0), ccw(B0), tol), B = splitAtVertices(ccw(B0), ccw(A0), tol);
  const edges = [];
  for (const P of [A, B]) for (let i = 0; i < P.length; i++) edges.push({ a: P[i], b: P[(i + 1) % P.length], dead: false });
  let shared = 0;
  for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
    const e = edges[i], f = edges[j];
    if (e.dead || f.dead) continue;
    if (dist(e.a, f.b) < tol && dist(e.b, f.a) < tol) { e.dead = f.dead = true; shared++; }
  }
  if (!shared) return { ok: false, reason: "the two roofs do not share any edge" };
  const live = edges.filter((e) => !e.dead);
  const ring = [];
  const used = new Set();
  let cur = live[0];
  ring.push(cur.a);
  used.add(cur);
  for (let guard = 0; guard < live.length + 2; guard++) {
    const nxt = live.find((e) => !used.has(e) && dist(e.a, cur.b) < tol);
    if (!nxt) break;
    ring.push(nxt.a); used.add(nxt); cur = nxt;
  }
  if (used.size !== live.length) return { ok: false, reason: "the joined outline is not one ring (the roofs touch at more than one place, leaving a hole)" };
  // drop exactly collinear and repeated points, which are T-junctions that are no longer corners
  const clean = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[(i - 1 + ring.length) % ring.length], p = ring[i], b = ring[(i + 1) % ring.length];
    const cr = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x);
    if (dist(p, a) > tol && Math.abs(cr) > 1e-9) clean.push(p);
  }
  const want = Math.abs(signedArea(A0)) + Math.abs(signedArea(B0)), got = Math.abs(signedArea(clean));
  if (Math.abs(want - got) > Math.max(1e-6, 1e-6 * want)) return { ok: false, reason: `the roofs do not meet edge to edge: the joined outline is ${Math.abs(got - want).toFixed(4)} m² ${got > want ? "larger" : "smaller"} than the two roofs, so they overlap or leave a gap` };
  return { ok: true, ring: clean, shared };
}

/* Ear clipping for a simple polygon; returns index triples. */
export function earClip(poly) {
  const n = poly.length;
  if (n < 3) return [];
  const sgn = signedArea(poly) > 0 ? 1 : -1;
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const idx = [...Array(n).keys()], tris = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < n * n) {
    let cut = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k - 1 + idx.length) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
      const a = poly[i0], b = poly[i1], c = poly[i2];
      if (sgn * cross(a, b, c) <= 1e-12) continue;
      let inside = false;
      for (const j of idx) {
        if (j === i0 || j === i1 || j === i2) continue;
        const p = poly[j];
        if (sgn * cross(a, b, p) >= 0 && sgn * cross(b, c, p) >= 0 && sgn * cross(c, a, p) >= 0) { inside = true; break; }
      }
      if (inside) continue;
      tris.push([i0, i1, i2]); idx.splice(k, 1); cut = true; break;
    }
    if (!cut) throw new Error("earClip: the outline is not a simple polygon");
  }
  tris.push(idx.slice());
  return tris;
}
