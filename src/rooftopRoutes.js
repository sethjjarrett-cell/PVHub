/* Inverters, rooms, trays and walkways on a roof, the rules the designer and client settled on
 * for them, and the routes every DC and AC cable takes.
 *
 * The rules are the brief's section 6, each written as a check that names what it measured:
 *   - module edge to tray 200 mm, DC tray 200 mm wide, tray to walkway 200 mm, walkway 400 mm,
 *     walkway to module 150 to 450 mm;
 *   - one tray per inverter, no crossings between different inverters' trays;
 *   - trays off plant and restriction zones (cables may pass under a walkway);
 *   - into a room over the door head, never down through a roof;
 *   - an AC route crossing a DC tray keeps about 1 m between them;
 *   - inverter clearances from the datasheet, not from the drawing.
 * The routes: a string's cable leaves its end module along the string axis to the FIRST point
 * that line meets its own inverter's tray (the "shortest" join sent cables straight across a roof
 * and over a parapet on the reference project), then the tray centreline in 3D, then the drop.
 *
 * Plan coordinates are the local building frame (x east, y north, metres). No React.
 */
import { makeSurface, drape, length3d, length2d, doorHeadZ, stripAroundLine } from "./roofModel.js";
import { pointInPolygon } from "./roofGeom.js";
import { AL_R20, CU_R20, AL_X_TREFOIL, DC_R20 } from "./cableData.js";

/* ------------------------------------------------------------------ catalogue and rules */

/* The worked example in the brief, from the maker's manual as quoted there. Confirm it against
 * the current datasheet before relying on it; any other inverter is entered by hand. */
export const INVERTER_PRESETS = {
  "SG150CX": {
    model: "Sungrow SG150CX", source: "brief worked example (Sungrow user manual); confirm against the current datasheet",
    w: 1.025, h: 0.795, d: 0.36, massKg: 100,
    clearance: { between: 0.8, ends: 0.6, top: 0.6, bottom: 0.6, front: 1.0 },
    acKva: 150, nMppt: 7, maxStringsPerMppt: 3, mpptImax: 48, mpptIscMax: 66, connectorImax: 30,
    vMpptMax: 1000, vAbsMax: 1100, fpLo: 550, fpHi: 850, mpptDiffMax: 200, pDcMax: null,
    dc: { side: "bottom", pairs: 21, maxMm2: 6 }, ac: { side: "right", minMm2: 120, maxMm2: 300, conductorsPerPhase: 1 },
  },
};

export const TRAY_RULES = {
  moduleToTray: 0.2, dcTrayWidth: 0.2, trayToWalkway: 0.2, walkwayWidth: 0.4,
  walkwayToModuleMin: 0.15, walkwayToModuleMax: 0.45, acOverDcClear: 1.0, acTierRise: 0.25,
};

/* ------------------------------------------------------------------ small geometry */

const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const len = (a) => Math.hypot(a.x, a.y);
const unit = (a) => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
const dirOf = (deg) => ({ x: Math.sin((deg * Math.PI) / 180), y: Math.cos((deg * Math.PI) / 180) });

export function segIntersection(p, q, a, b) {
  const r = sub(q, p), s = sub(b, a), den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < 1e-14) return null;
  const t = ((a.x - p.x) * s.y - (a.y - p.y) * s.x) / den;
  const u = ((a.x - p.x) * r.y - (a.y - p.y) * r.x) / den;
  if (t < -1e-12 || t > 1 + 1e-12 || u < -1e-12 || u > 1 + 1e-12) return null;
  return { t, u, x: p.x + t * r.x, y: p.y + t * r.y };
}
function distPtSeg(p, a, b) {
  const ab = sub(b, a), L2 = dot(ab, ab);
  const t = L2 < 1e-18 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / L2));
  return { d: len(sub(p, add(a, mul(ab, t)))), t };
}
export function segSegDist(p, q, a, b) {
  if (segIntersection(p, q, a, b)) return 0;
  return Math.min(distPtSeg(p, a, b).d, distPtSeg(q, a, b).d, distPtSeg(a, p, q).d, distPtSeg(b, p, q).d);
}
const segs = (line, closed = false) => {
  const out = [];
  for (let i = 0; i + 1 < line.length; i++) out.push([line[i], line[i + 1]]);
  if (closed && line.length > 2) out.push([line[line.length - 1], line[0]]);
  return out;
};
export function lineToPolyDist(line, poly) {
  if (line.some((p) => pointInPolygon(p, poly))) return 0;
  let best = Infinity;
  for (const [p, q] of segs(line)) for (const [a, b] of segs(poly, true)) best = Math.min(best, segSegDist(p, q, a, b));
  return best;
}
export function lineToLineDist(A, B) {
  let best = Infinity;
  for (const [p, q] of segs(A)) for (const [a, b] of segs(B)) best = Math.min(best, segSegDist(p, q, a, b));
  return best;
}

/* The outline of a tray (or a walkway) of width w along an open polyline: flat ends, mitred
 * corners with a limit, so a sharp turn does not throw a spike out. */
export function ribbon(line, w, mitreLimit = 5) {
  const h = w / 2, n = line.length;
  if (n < 2) return [];
  const L = [], R = [];
  for (let i = 0; i < n; i++) {
    const dPrev = i > 0 ? unit(sub(line[i], line[i - 1])) : null, dNext = i < n - 1 ? unit(sub(line[i + 1], line[i])) : null;
    const nrm = (d) => ({ x: -d.y, y: d.x });
    let off;
    if (!dPrev) off = mul(nrm(dNext), h);
    else if (!dNext) off = mul(nrm(dPrev), h);
    else {
      const m = unit(add(nrm(dPrev), nrm(dNext)));
      const c = dot(m, nrm(dNext));
      const k = Math.min(mitreLimit, 1 / Math.max(1e-6, c));
      off = mul(m, h * k);
    }
    L.push(add(line[i], off)); R.push(sub(line[i], off));
  }
  return [...L, ...R.reverse()];
}

/* ------------------------------------------------------------------ inverters */

/*
 * inv { id, label, at: {x,y} (centre of the back, on the wall), faceDeg (compass the front faces),
 *       roomId, zBottom, db }
 * The unit's plan rectangle, its front and right-hand directions (right as seen from in front,
 * where the AC box is on the reference unit), and its connector points.
 */
export function inverterGeometry(inv, spec, room = null) {
  const f = dirOf(inv.faceDeg ?? 0);
  const right = { x: -f.y, y: f.x };
  const w = spec.w, d = spec.d;
  const floorZ = room?.floorZ ?? inv.floorZ ?? 0;
  const zBottom = inv.zBottom ?? floorZ + (spec.clearance?.bottom ?? 0.6);
  const back0 = sub(inv.at, mul(right, w / 2)), back1 = add(inv.at, mul(right, w / 2));
  const rect = [back0, back1, add(back1, mul(f, d)), add(back0, mul(f, d))];
  const centre = add(inv.at, mul(f, d / 2));
  return { f, right, rect, centre, floorZ, zBottom, zTop: zBottom + spec.h,
    dcGap: sub(inv.at, mul(right, w / 2 + (spec.clearance?.between ?? 0.8) / 4)),
    acGap: add(inv.at, mul(right, w / 2 + (spec.clearance?.between ?? 0.8) / 4)) };
}

/* The clearance envelope round a bank of units on one wall: the bank's extent along the wall plus
 * the end clearance each side, and the front clearance out from the wall. Drawn as the maker
 * draws it, one envelope for the bank, because per-unit boxes overlap and read as breaches. */
export function clearanceEnvelopes(inverters, spec, rooms = []) {
  const banks = [];
  for (const inv of inverters) {
    const g = inverterGeometry(inv, spec, rooms.find((r) => r.id === inv.roomId));
    const bank = banks.find((b) => Math.abs(dot(b.f, g.f) - 1) < 1e-3 && Math.abs(dot(sub(inv.at, b.origin), b.f)) < 0.05);
    if (bank) bank.units.push({ inv, g }); else banks.push({ f: g.f, right: g.right, origin: inv.at, units: [{ inv, g }] });
  }
  return banks.map((b) => {
    const s = b.units.flatMap(({ g }) => g.rect.map((p) => dot(sub(p, b.origin), b.right)));
    const s0 = Math.min(...s) - spec.clearance.ends, s1 = Math.max(...s) + spec.clearance.ends;
    const dd = spec.d + spec.clearance.front;
    const P = (u, v) => add(b.origin, add(mul(b.right, u), mul(b.f, v)));
    return { units: b.units.map((u) => u.inv.id), poly: [P(s0, 0), P(s1, 0), P(s1, dd), P(s0, dd)],
      dividers: b.units.slice(0, -1).map(() => null) };
  });
}

function rayToPoly(o, d, poly, maxD = 50) {
  let best = null;
  for (const [a, b] of segs(poly, true)) {
    const x = segIntersection(o, add(o, mul(d, maxD)), a, b);
    if (x && x.t * maxD > 1e-6 && (!best || x.t < best)) best = x.t;
  }
  return best == null ? null : best * maxD;
}

/* Clearance checks, each with the measured figure. */
export function checkInverters(inverters, spec, rooms = []) {
  const out = [];
  const c = spec.clearance;
  const G = inverters.map((inv) => ({ inv, room: rooms.find((r) => r.id === inv.roomId) || null, g: null }));
  for (const x of G) x.g = inverterGeometry(x.inv, spec, x.room);
  const mm = (m) => `${Math.round(m * 1000)} mm`;
  for (let i = 0; i < G.length; i++) {
    const A = G[i];
    if (!A.room) out.push({ rule: "room", severity: "warning", ids: [A.inv.id], msg: `${A.inv.label || A.inv.id} is in no room: its floor level is assumed to be ${A.g.floorZ} m` });
    else if (A.room.status !== "surveyed") out.push({ rule: "level", severity: "assumption", ids: [A.inv.id], msg: `${A.inv.label || A.inv.id}: floor level of ${A.room.label || A.room.id} (${A.room.floorZ} m) is assumed until surveyed` });
    const below = A.g.zBottom - A.g.floorZ;
    if (below < c.bottom - 1e-9) out.push({ rule: "clearance-bottom", severity: "error", ids: [A.inv.id], measured: below, msg: `${A.inv.label || A.inv.id}: ${mm(below)} below the unit, ${mm(c.bottom)} required` });
    if (A.room?.ceilingZ != null) {
      const above = A.room.ceilingZ - A.g.zTop;
      if (above < c.top - 1e-9) out.push({ rule: "clearance-top", severity: "error", ids: [A.inv.id], measured: above, msg: `${A.inv.label || A.inv.id}: ${mm(above)} above the unit, ${mm(c.top)} required` });
    }
    for (let j = i + 1; j < G.length; j++) {
      const B = G[j];
      const sameWall = Math.abs(dot(A.g.f, B.g.f) - 1) < 1e-3 && Math.abs(dot(sub(B.inv.at, A.inv.at), A.g.f)) < 0.3;
      if (sameWall) {
        const ds = Math.abs(dot(sub(B.inv.at, A.inv.at), A.g.right)) - spec.w;
        if (ds < c.between - 1e-9) out.push({ rule: "clearance-between", severity: "error", ids: [A.inv.id, B.inv.id], measured: ds, msg: `${A.inv.label || A.inv.id} and ${B.inv.label || B.inv.id} are ${mm(Math.max(0, ds))} apart, ${mm(c.between)} required between units` });
      }
    }
    // ends and front, against the room's walls and the other units
    const others = G.filter((x) => x !== A).map((x) => x.g.rect);
    const obstacles = [...(A.room ? [A.room.outline] : []), ...others];
    for (const [side, dir] of [["left", mul(A.g.right, -1)], ["right", A.g.right]]) {
      if (!A.room) break;
      const o = add(A.inv.at, add(mul(dir, spec.w / 2 + 1e-4), mul(A.g.f, spec.d / 2)));
      const dw0 = rayToPoly(o, dir, A.room.outline);
      const dWall = dw0 == null ? null : dw0 + 1e-4;
      const dUnit = others.reduce((m, r) => { const e = rayToPoly(o, dir, r); return e != null && (m == null || e < m) ? e : m; }, null);
      // a neighbouring unit on that side is the "between" rule, already checked; only a wall is an end
      if (dWall != null && (dUnit == null || dWall < dUnit) && dWall < c.ends - 1e-9) out.push({ rule: "clearance-ends", severity: "error", ids: [A.inv.id], measured: dWall, msg: `${A.inv.label || A.inv.id}: ${mm(dWall)} from its ${side} side to the wall, ${mm(c.ends)} required` });
    }
    for (const k of [-0.45, 0, 0.45]) {
      const o = add(A.inv.at, add(mul(A.g.right, k * spec.w), mul(A.g.f, spec.d + 1e-4)));
      let d = null;
      for (const ob of obstacles) { const e = rayToPoly(o, A.g.f, ob); if (e != null && (d == null || e + 1e-4 < d)) d = e + 1e-4; }
      if (d != null && d < c.front - 1e-9) { out.push({ rule: "clearance-front", severity: "error", ids: [A.inv.id], measured: d, msg: `${A.inv.label || A.inv.id}: ${mm(d)} clear in front, ${mm(c.front)} required` }); break; }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ the routing surface */

/* Roofs, parapets, and rooms as levels: inside a room trays run at high level, at the door head,
 * which is where they came in. A room's floor is always the room's own figure, never assumed. */
export function routeSurface({ roofs = [], parapets = [], rooms = [], levels = [] }) {
  return makeSurface({
    roofs, parapets,
    levels: [...rooms.map((r) => ({ id: r.id, poly: r.outline, z: r.trayZ ?? doorHeadZ(r.floorZ), status: r.status || "assumed" })), ...levels],
  });
}

/* Which inverters a string could reach: those whose DC tray its axis meets, from either end,
 * nearest first. A string whose axis meets no tray of an inverter is not offered to it, which is
 * what stops a cable being sent across a roof and over a parapet to a tray it does not line up
 * with. */
export function reachableInverters(cols, design) {
  const ms = cols.flat();
  const c = { x: ms.reduce((s, m) => s + m.centre.x, 0) / ms.length, y: ms.reduce((s, m) => s + m.centre.y, 0) / ms.length };
  const mid = (pair) => ({ x: pair.reduce((s, m) => s + m.centre.x, 0) / pair.length, y: pair.reduce((s, m) => s + m.centre.y, 0) / pair.length });
  const a = mid(cols[0]), b = mid(cols[cols.length - 1]);
  const ax = len(sub(b, a)) > 1e-9 ? unit(sub(b, a)) : { x: 1, y: 0 };
  const out = [];
  for (const inv of design.inverters || []) {
    const trays = (design.trays || []).filter((t) => t.kind === "DC" && t.inverter === inv.id);
    const runs = [firstCrossing(b, ax, trays), firstCrossing(a, mul(ax, -1), trays)].filter(Boolean).map((x) => x.run);
    if (runs.length) out.push({ inverter: inv.id, run: Math.min(...runs) });
  }
  return out.sort((p, q) => p.run - q.run);
}

export function trayCentre3d(tray, surface) {
  const lift = (tray.lift ?? 0) + (tray.tier ? TRAY_RULES.acTierRise * tray.tier : 0);
  return drape(tray.line, surface, { lift }).points;
}

/* ------------------------------------------------------------------ tray rules */

export function checkTrays(design, surface = routeSurface(design)) {
  const out = [];
  const R = TRAY_RULES;
  const trays = design.trays || [], walks = design.walkways || [], mods = design.modules || [];
  const zones = (design.zones || []).filter((z) => z.kind === "plant" || z.kind === "restriction");
  const name = (t) => t.label || t.id;
  const mm = (m) => `${Math.round(m * 1000)} mm`;
  const dcByInv = new Map();
  for (const t of trays) {
    if (!t.inverter) out.push({ rule: "tray-owner", severity: "error", ids: [t.id], msg: `${name(t)} belongs to no inverter` });
    if (t.kind === "DC" && t.inverter) dcByInv.set(t.inverter, (dcByInv.get(t.inverter) || 0) + 1);
    if (t.kind === "DC" && Math.abs(t.width - R.dcTrayWidth) > 1e-9) out.push({ rule: "tray-width", severity: "warning", ids: [t.id], measured: t.width, msg: `${name(t)} is ${mm(t.width)} wide; the agreed DC tray is ${mm(R.dcTrayWidth)}` });
    // modules
    let dmin = Infinity, worst = null;
    for (const m of mods) {
      const d = lineToPolyDist(t.line, m.corners) - t.width / 2;
      if (d < dmin) { dmin = d; worst = m.id; }
    }
    if (mods.length && dmin < R.moduleToTray - 1e-6) out.push({ rule: "module-to-tray", severity: "error", ids: [t.id, worst], measured: dmin, msg: `${name(t)} comes ${mm(Math.max(0, dmin))} from a module edge, ${mm(R.moduleToTray)} agreed` });
    for (const z of zones) {
      const d = lineToPolyDist(t.line, z.poly) - t.width / 2 - (z.buffer ?? 0);
      if (d < -1e-9) out.push({ rule: "tray-zone", severity: "error", ids: [t.id, z.id], msg: `${name(t)} runs over ${z.kind} zone ${z.label || z.id}` });
    }
    for (const w of walks) {
      const crosses = segs(t.line).some(([p, q]) => segs(w.line).some(([a, b]) => segIntersection(p, q, a, b)));
      if (crosses) continue; // the walkway bridges the tray
      const d = lineToLineDist(t.line, w.line) - t.width / 2 - w.width / 2;
      if (d < R.trayToWalkway - 1e-6) out.push({ rule: "tray-to-walkway", severity: "warning", ids: [t.id, w.id], measured: d, msg: `${name(t)} is ${mm(Math.max(0, d))} from walkway ${w.label || w.id}, ${mm(R.trayToWalkway)} agreed` });
    }
    // rooms: in over a door head, never through a wall or a roof
    for (const r of design.rooms || []) {
      for (const [p, q] of segs(t.line)) for (const [a, b] of segs(r.outline, true)) {
        const x = segIntersection(p, q, a, b);
        if (!x) continue;
        const door = (r.doors || []).find((dr) => {
          const s = distPtSeg(x, dr.a, dr.b);
          const L = len(sub(dr.b, dr.a));
          return s.d < 0.05 && s.t * L >= t.width / 2 - 1e-6 && (1 - s.t) * L >= t.width / 2 - 1e-6;
        });
        if (!door) out.push({ rule: "room-entry", severity: "error", ids: [t.id, r.id], at: { x: x.x, y: x.y }, msg: `${name(t)} enters ${r.label || r.id} through a wall, not over the door head` });
      }
    }
  }
  for (const inv of design.inverters || []) if (!dcByInv.get(inv.id)) out.push({ rule: "tray-owner", severity: "warning", ids: [inv.id], msg: `${inv.label || inv.id} has no DC tray` });
  // tray against tray
  for (let i = 0; i < trays.length; i++) for (let j = i + 1; j < trays.length; j++) {
    const A = trays[i], B = trays[j];
    if (A.inverter === B.inverter && A.kind === B.kind) continue;
    for (const [p, q] of segs(A.line)) for (const [a, b] of segs(B.line)) {
      const x = segIntersection(p, q, a, b);
      if (x && A.kind === "DC" && B.kind === "DC") out.push({ rule: "tray-crossing", severity: "error", ids: [A.id, B.id], at: { x: x.x, y: x.y }, msg: `${name(A)} crosses ${name(B)}: swap their lanes and let string cables pass over the neighbouring tray instead` });
      if (x && A.kind !== B.kind) {
        const [ac, dc] = A.kind === "AC" ? [A, B] : [B, A];
        const za = zOnLine(trayCentre3d(ac, surface), x), zd = zOnLine(trayCentre3d(dc, surface), x);
        if (za != null && zd != null && Math.abs(za - zd) < R.acOverDcClear - 1e-6) out.push({ rule: "ac-over-dc", severity: "warning", ids: [ac.id, dc.id], at: { x: x.x, y: x.y }, measured: Math.abs(za - zd), msg: `${name(ac)} crosses ${name(dc)} with ${mm(Math.abs(za - zd))} between them; cross where the DC is already elevated and keep about ${mm(R.acOverDcClear)}` });
      }
    }
    if (A.kind === "DC" && B.kind === "DC") {
      const d = lineToLineDist(A.line, B.line) - A.width / 2 - B.width / 2;
      if (d < -1e-6 && !out.some((o) => o.rule === "tray-crossing" && o.ids.includes(A.id) && o.ids.includes(B.id))) out.push({ rule: "tray-overlap", severity: "error", ids: [A.id, B.id], msg: `${name(A)} and ${name(B)} overlap` });
    }
  }
  // doors: the DC trays through one door must fit within it side by side
  for (const r of design.rooms || []) for (const dr of r.doors || []) {
    const thru = trays.filter((t) => t.kind === "DC" && segs(t.line).some(([p, q]) => { const x = segIntersection(p, q, dr.a, dr.b); return !!x; }));
    const wsum = thru.reduce((s, t) => s + t.width, 0), dw = len(sub(dr.b, dr.a));
    if (wsum > dw + 1e-6) out.push({ rule: "door-width", severity: "error", ids: [r.id, ...thru.map((t) => t.id)], msg: `${thru.length} DC trays (${mm(wsum)}) through a ${mm(dw)} door of ${r.label || r.id}` });
  }
  // walkways
  for (const w of walks) {
    if (w.width < R.walkwayWidth - 1e-9) out.push({ rule: "walkway-width", severity: "error", ids: [w.id], measured: w.width, msg: `walkway ${w.label || w.id} is ${mm(w.width)} wide, ${mm(R.walkwayWidth)} agreed` });
    if (mods.length) {
      const d = Math.min(...mods.map((m) => lineToPolyDist(w.line, m.corners))) - w.width / 2;
      if (d < R.walkwayToModuleMin - 1e-6) out.push({ rule: "walkway-to-module", severity: "error", ids: [w.id], measured: d, msg: `walkway ${w.label || w.id} is ${mm(Math.max(0, d))} from a module, at least ${mm(R.walkwayToModuleMin)} agreed` });
      else if (d > R.walkwayToModuleMax + 1e-6) out.push({ rule: "walkway-to-module", severity: "info", ids: [w.id], measured: d, msg: `walkway ${w.label || w.id} is ${mm(d)} from the nearest module, more than the ${mm(R.walkwayToModuleMax)} needed` });
    }
  }
  return out;
}

/* Height of a 3D polyline at the plan point nearest p. */
export function zOnLine(pts3, p) {
  let best = null;
  for (let i = 0; i + 1 < pts3.length; i++) {
    const a = pts3[i], b = pts3[i + 1];
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) continue;
    const s = distPtSeg(p, a, b);
    if (!best || s.d < best.d - 1e-9) best = { d: s.d, z: a.z + s.t * (b.z - a.z) };
  }
  return best ? best.z : null;
}

/* ------------------------------------------------------------------ tray networks */

/* The DC tray network of one inverter as a graph: every centreline vertex, plus every point where
 * two of its centrelines meet (a tee or a crossing). */
export function trayGraph(trays) {
  const lines = trays.map((t) => t.line.map((p) => ({ x: p.x, y: p.y })));
  // split each line where another of the set touches or crosses it
  const cuts = lines.map(() => []);
  for (let i = 0; i < lines.length; i++) for (let j = 0; j < lines.length; j++) {
    if (i === j) continue;
    for (let k = 0; k + 1 < lines[i].length; k++) {
      const p = lines[i][k], q = lines[i][k + 1];
      for (let m = 0; m + 1 < lines[j].length; m++) {
        const x = segIntersection(p, q, lines[j][m], lines[j][m + 1]);
        if (x) cuts[i].push({ k, t: x.t, x: x.x, y: x.y });
      }
      for (const e of [lines[j][0], lines[j][lines[j].length - 1]]) {
        const s = distPtSeg(e, p, q);
        if (s.d < 0.02) cuts[i].push({ k, t: s.t, x: p.x + s.t * (q.x - p.x), y: p.y + s.t * (q.y - p.y) });
      }
    }
  }
  const nodes = [], edges = [];
  const nodeAt = (p) => {
    let i = nodes.findIndex((n) => Math.hypot(n.x - p.x, n.y - p.y) < 0.02);
    if (i < 0) { nodes.push({ x: p.x, y: p.y }); i = nodes.length - 1; }
    return i;
  };
  lines.forEach((ln, li) => {
    for (let k = 0; k + 1 < ln.length; k++) {
      const pts = [{ t: 0, x: ln[k].x, y: ln[k].y }, ...cuts[li].filter((c) => c.k === k), { t: 1, x: ln[k + 1].x, y: ln[k + 1].y }].sort((a, b) => a.t - b.t);
      for (let m = 0; m + 1 < pts.length; m++) {
        const a = nodeAt(pts[m]), b = nodeAt(pts[m + 1]);
        if (a !== b) edges.push({ a, b, line: li, L: Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y) });
      }
    }
  });
  return { nodes, edges };
}

/* Shortest path along a graph from a point on one of its edges to node `to`, as plan points. */
export function pathAlong(graph, from, toNode) {
  // put `from` on its edge
  let best = null;
  graph.edges.forEach((e, i) => {
    const s = distPtSeg(from, graph.nodes[e.a], graph.nodes[e.b]);
    if (!best || s.d < best.d) best = { i, ...s };
  });
  if (!best) return null;
  const e = graph.edges[best.i];
  const N = graph.nodes.length;
  const adj = Array.from({ length: N + 1 }, () => []);
  for (const g of graph.edges) { adj[g.a].push([g.b, g.L]); adj[g.b].push([g.a, g.L]); }
  const pa = graph.nodes[e.a], pb = graph.nodes[e.b];
  const P = { x: pa.x + best.t * (pb.x - pa.x), y: pa.y + best.t * (pb.y - pa.y) };
  adj[N].push([e.a, best.t * e.L], [e.b, (1 - best.t) * e.L]);
  adj[e.a].push([N, best.t * e.L]); adj[e.b].push([N, (1 - best.t) * e.L]);
  const dist = new Array(N + 1).fill(Infinity), prev = new Array(N + 1).fill(-1), done = new Array(N + 1).fill(false);
  dist[N] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i <= N; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0 || u === toNode) break;
    done[u] = true;
    for (const [v, w] of adj[u]) if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; prev[v] = u; }
  }
  if (!Number.isFinite(dist[toNode])) return null;
  const out = [];
  for (let u = toNode; u >= 0; u = prev[u]) out.push(u === N ? P : graph.nodes[u]);
  return { points: out.reverse(), length: dist[toNode] };
}

/* ------------------------------------------------------------------ drops */

/* From a tray's end at the inverter wall down to the unit's DC connectors: across to the gap
 * beside the unit at tray level, down the wall in the gap, under the unit at about floor + 0.3 m,
 * up into the connectors on its underside (the reference unit's DC is on the underside). */
export function dcDrop(inv, spec, room, trayEnd3) {
  const g = inverterGeometry(inv, spec, room);
  const zLoop = g.floorZ + 0.3, zIn = g.zBottom;
  const under = { x: g.centre.x, y: g.centre.y };
  return [trayEnd3, { x: g.dcGap.x, y: g.dcGap.y, z: trayEnd3.z }, { x: g.dcGap.x, y: g.dcGap.y, z: zLoop }, { ...under, z: zLoop }, { ...under, z: zIn }];
}
/* The AC leaves the box on the right-hand side: down to the loop height, across to the gap on that
 * side, then up (to an AC tray) or down (to floor trunking) to `toZ`. */
export function acDrop(inv, spec, room, toZ) {
  const g = inverterGeometry(inv, spec, room);
  const zLoop = g.floorZ + 0.3;
  const box = add(g.centre, mul(g.right, spec.w / 2 - 0.05));
  return [{ ...box, z: g.zBottom }, { ...box, z: zLoop }, { x: g.acGap.x, y: g.acGap.y, z: zLoop }, { x: g.acGap.x, y: g.acGap.y, z: toZ }];
}
export const dcDropStart = (inv, spec, room) => inverterGeometry(inv, spec, room).dcGap;

/* ------------------------------------------------------------------ DC cables */

/* Where a ray from `o` along `d` first meets any of `trays` (their centrelines). */
export function firstCrossing(o, d, trays, maxD = 500) {
  let best = null;
  const far = add(o, mul(d, maxD));
  for (const t of trays) for (const [a, b] of segs(t.line)) {
    const x = segIntersection(o, far, a, b);
    if (x && x.t * maxD > 1e-6 && (!best || x.t < best.t)) best = { ...x, tray: t.id, run: x.t * maxD };
  }
  return best;
}

/*
 * The + and - cables of one string.
 *   cols      [[a, b], ...] module pairs (column by column), each module { id, centre: {x,y,z} }
 *   inv, spec, room, trays (this inverter's DC trays), surface
 * Tries both ends of the string and takes the one whose cable is shorter, joining the tray at the
 * first crossing along the string axis from that end. Returns null with a reason if neither end's
 * axis meets the inverter's tray.
 */
export function stringCables({ cols, inv, spec, room, trays, surface, lift = 0.05 }) {
  if (!cols.length) return { ok: false, reason: "empty string" };
  const mid = (pair) => ({ x: pair.reduce((s, m) => s + m.centre.x, 0) / pair.length, y: pair.reduce((s, m) => s + m.centre.y, 0) / pair.length });
  const c0 = mid(cols.flat());
  const ends = [{ key: "first", pair: cols[0] }, { key: "last", pair: cols[cols.length - 1] }];
  const dropStart = dcDropStart(inv, spec, room);
  const graph = trayGraph(trays);
  if (!graph.nodes.length) return { ok: false, reason: `${inv.label || inv.id} has no DC tray` };
  let target = 0, td = Infinity;
  graph.nodes.forEach((n, i) => { const d = Math.hypot(n.x - dropStart.x, n.y - dropStart.y); if (d < td) { td = d; target = i; } });
  const trayLift = trays[0]?.lift ?? 0;
  const tries = [];
  for (const e of ends) {
    const m = mid(e.pair);
    let d = sub(m, c0);
    if (len(d) < 1e-9) d = { x: 1, y: 0 };
    d = unit(d);
    if (cols.length > 1) { const a = mid(cols[0]), b = mid(cols[cols.length - 1]); d = unit(e.key === "first" ? sub(a, b) : sub(b, a)); }
    const x = firstCrossing(m, d, trays);
    if (!x) continue;
    const along = pathAlong(graph, x, target);
    if (!along) continue;
    // the same surface and lift the tray itself is draped on, so the cable follows its steps
    const trayPath = drape(along.points, surface, { lift: trayLift }).points;
    const entry3 = trayPath[0];
    const drop = dcDrop(inv, spec, room, trayPath[trayPath.length - 1]);
    const ordered = e.key === "first" ? cols : [...cols].reverse();
    const near = mid(ordered[0]), far = mid(ordered[ordered.length - 1]);
    const zz = [];
    ordered.forEach((pair, j) => zz.push(...(j % 2 === 0 ? pair : [...pair].reverse())));
    const roofPt = (p) => drape([p], surface, { lift }).points[0];
    const onRoof = (pts) => drape(pts, surface, { lift }).points;
    const plusHead = onRoof([zz[0].centre, near]);
    const toTray = [roofPt(near), entry3];
    const ret = onRoof([zz[zz.length - 1].centre, far, near]);
    const tail = [...trayPath.slice(1), ...drop.slice(1)];
    const plus = [...plusHead, entry3, ...tail];
    const minus = [...ret, entry3, ...tail];
    tries.push({ end: e.key, order: zz.map((m) => m.id), plus, minus, entry: entry3, axisRun: x.run,
      lengths: { plus: length3d(plus), minus: length3d(minus), returnAlong: length3d(ret), toTray: length3d(toTray), trayAndDrop: length3d([entry3, ...tail]) } });
  }
  if (!tries.length) return { ok: false, reason: `neither end of the string lines up with ${inv.label || inv.id}'s tray: extend the tray across the string's axis, or give the string to another inverter` };
  tries.sort((a, b) => (a.lengths.plus + a.lengths.minus) - (b.lengths.plus + b.lengths.minus));
  return { ok: true, ...tries[0], alternatives: tries.length };
}

/* ------------------------------------------------------------------ AC */

/* Single-core per phase, three-phase volt drop: sqrt(3) I L (R cos phi + X sin phi) / V. R is
 * IEC 60228 at 20 C corrected to the operating temperature, the same rule as the cable tabs. */
export function acVoltDrop({ current, length, area, material = "Al", tempC = 70, cosPhi = 1, voltage = 400 }) {
  const tbl = material === "Cu" ? CU_R20 : AL_R20;
  const row = tbl.find((r) => r.size === area);
  if (!row) return { ok: false, reason: `${area} mm² is not in the IEC 60228 ${material} table` };
  const alpha = material === "Cu" ? 0.00393 : 0.00403;
  const R = row.r * (1 + alpha * (tempC - 20));
  const X = (AL_X_TREFOIL.find((r) => r.size === area) || { x: 0.00009 }).x;
  const sin = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
  const dV = Math.sqrt(3) * current * length * (R * cosPhi + X * sin);
  return { ok: true, dV, pct: (100 * dV) / voltage, R, X, alpha, row };
}
/* DC string volt drop over the loop (+ and - lengths), class 5 tinned copper. */
export function dcVoltDrop({ current, loopLength, area = 6, tempC = 70, voltage }) {
  const row = DC_R20.find((r) => r.size === area);
  if (!row) return { ok: false, reason: `${area} mm² is not in the PV cable table` };
  const R = row.r * (1 + 0.00393 * (tempC - 20));
  const dV = current * loopLength * R;
  return { ok: true, dV, pct: voltage ? (100 * dV) / voltage : null, R };
}

/* A protective conductor of a different material from the phase must carry at least half the
 * phase conductor's conductance: S_pe >= S/2 x rho_pe / rho_phase. Rounded up to a standard size. */
const STD = [1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150, 185, 240, 300, 400];
export function peSize(phaseArea, phaseMat = "Al", peMat = "Cu") {
  const rho = { Cu: 0.017241, Al: 0.028264 };
  const need = (phaseArea / 2) * (rho[peMat] / rho[phaseMat]);
  const size = STD.find((s) => s >= need - 1e-9) ?? null;
  return { need, size, rule: `S/2 by conductance: ${phaseArea}/2 x ${rho[peMat]}/${rho[phaseMat]} = ${need.toFixed(1)} mm² ${peMat}` };
}

/* The AC route of an inverter: out of the box, onto the AC tray network (or floor trunking to a
 * board in the same room), along it to the board, down into the board's bottom entry. */
export function acRoute({ inv, spec, room, db, trays, surface }) {
  const dbRoom = db.room || null;
  if (!trays.length) {
    if (room && dbRoom && room.id === dbRoom.id) {
      const floor = (room.floorZ ?? 0) + 0.05;
      const out = acDrop(inv, spec, room, floor);
      const end = out[out.length - 1];
      const path = [...out, { x: db.at.x, y: end.y, z: floor }, { x: db.at.x, y: db.at.y, z: floor }, { x: db.at.x, y: db.at.y, z: db.entryZ ?? floor + 0.25 }];
      return { ok: true, points: path, via: "floor trunking", length: length3d(path) };
    }
    return { ok: false, reason: `no AC tray from ${inv.label || inv.id} to ${db.label || db.id}, and they are not in the same room` };
  }
  const g = inverterGeometry(inv, spec, room);
  const graph = trayGraph(trays);
  let target = 0, td = Infinity;
  graph.nodes.forEach((n, i) => { const d = Math.hypot(n.x - db.at.x, n.y - db.at.y); if (d < td) { td = d; target = i; } });
  const along = pathAlong(graph, g.acGap, target);
  if (!along) return { ok: false, reason: `the AC tray does not reach ${db.label || db.id}` };
  const tray3 = drape(along.points, surface, { lift: TRAY_RULES.acTierRise }).points;
  const up = acDrop(inv, spec, room, tray3[0].z);
  const endT = tray3[tray3.length - 1];
  const down = [endT, { x: db.at.x, y: db.at.y, z: endT.z }, { x: db.at.x, y: db.at.y, z: db.entryZ ?? ((dbRoom?.floorZ ?? 0) + 0.3) }];
  const path = [...up, ...tray3.slice(1), ...down.slice(1)];
  return { ok: true, points: path, via: "AC tray", length: length3d(path) };
}

export { length3d, length2d, stripAroundLine };
