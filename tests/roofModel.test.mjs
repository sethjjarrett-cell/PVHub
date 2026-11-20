/* Roof surfaces and draping (brief Phase 1).
   Accept when: a draped path has steps only at real level changes, no spikes, original vertices
   unmoved, and the vertex count after simplification minimal. */
import { makeFrame, chooseOrigin, pvcaseToCompass, compassToPvcase, planeAngles, planeFrom, planeNormal, fitRoofPlane,
  topFacesOfMesh, makeSurface, drape, dp3d, section, unionTouching, snapOnto, earClip, doorHeadZ, length3d } from '../src/roofModel.js';
import { signedArea } from '../src/roofGeom.js';

let pass = 0, fail = 0;
const ok = (n, c, got) => { if (c) { pass++; console.log(`  PASS ${n}`); }
  else { fail++; console.log(`  FAIL ${n}` + (got !== undefined ? `  got ${got}` : '')); } };
const near = (n, a, b, t = 1e-9) => ok(n, Math.abs(a - b) <= t, a);
const fmt = (pts) => JSON.stringify(pts.map((p) => [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)]));

console.log('--- frame ---');
{
  const f = makeFrame({ origin: { E: 512300, N: 6234500 }, rotDeg: 2 });
  const p = { x: 512345.678, y: 6234512.345 };
  const l = f.toLocal(p), back = f.toSite(l);
  near('local and back to site to the micrometre', Math.hypot(back.x - p.x, back.y - p.y), 0, 1e-6);
  const uv = f.toUV({ x: 10, y: 3 }), xy = f.fromUV(uv);
  near('building axes and back', Math.hypot(xy.x - 10, xy.y - 3), 0, 1e-12);
  const e = f.toUV(f.fromUV({ u: 1, v: 0 }));
  near('u stays u', e.u, 1, 1e-12);
  const fu = f.fromUV({ u: 1, v: 0 });
  near('+u points 2 degrees north of east', (Math.atan2(fu.y, fu.x) * 180) / Math.PI, 2, 1e-9);
  const o = chooseOrigin([{ x: 512345.6, y: 6234567.8 }, { x: 512400, y: 6234600 }]);
  ok('an origin is chosen off UTM-sized numbers, rounded to 100 m', o.E === 512300 && o.N === 6234500, JSON.stringify(o));
  ok('a drawing already local keeps origin 0', chooseOrigin([{ x: 3, y: 4 }]).E === 0);
}

console.log('--- azimuth ---');
ok('PVcase -88 is compass 92 (east-facing)', pvcaseToCompass(-88) === 92);
ok('PVcase 0 is compass 180 (south)', pvcaseToCompass(0) === 180);
ok('PVcase 90 is compass 270 (west)', pvcaseToCompass(90) === 270);
ok('PVcase 180 is compass 0 (north)', pvcaseToCompass(180) === 0);
ok('compass 92 is PVcase -88, not 272', compassToPvcase(92) === -88);
ok('compass to PVcase and back for every whole degree', [...Array(360).keys()].every((c) => pvcaseToCompass(compassToPvcase(c)) === c));

console.log('--- planes ---');
{
  const pl = planeFrom({ pitch: 3, azimuth: 92, through: { x: 0, y: 0, z: 8 } });
  const a = planeAngles(pl);
  near('pitch round-trips', a.pitch, 3, 1e-12);
  near('azimuth round-trips', a.azimuth, 92, 1e-9);
  const n = planeNormal(pl);
  ok('the normal leans downslope (east)', n.x > 0 && n.z > 0.99);
  const pts = [{ x: 0, y: 0, z: 1 }, { x: 10, y: 0, z: 1 }, { x: 10, y: 10, z: 1 }, { x: 0, y: 10, z: 1.3 }];
  const f = fitRoofPlane(pts);
  ok('four points 300 mm off one plane are refused as two faces', !f.ok && /two faces/.test(f.reason), f.reason);
  ok('a few mm of survey noise is accepted', fitRoofPlane([{ x: 0, y: 0, z: 1 }, { x: 10, y: 0, z: 1.002 }, { x: 10, y: 10, z: 0.999 }, { x: 0, y: 10, z: 1 }]).ok);
  const verts = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 0, y: 0, z: 4 }, { x: 1, y: 0, z: 4 }, { x: 1, y: 1, z: 4 }, { x: NaN, y: 0, z: 4 }];
  const faces = [[-1, -2, -3], [-4, -5, -6], [1, 2, 5, 4], [-4, -5, -7]];
  const top = topFacesOfMesh(verts, faces);
  ok('the mesh top is kept; the base, the wall and the NaN face are dropped', top.length === 1 && top[0].poly.every((p) => p.z === 4), top.length);
}

console.log('--- drape ---');
const m3 = Math.tan((3 * Math.PI) / 180);
const A = { id: 'A', outline: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 12 }, { x: 0, y: 12 }], plane: { a: -m3, b: 0, c: 8 } };
const C = { id: 'C', outline: [{ x: 30, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 12 }, { x: 30, y: 12 }], plane: { a: 0, b: 0, c: 5 } };
{
  const S = makeSurface({ roofs: [A, C] });
  ok('the line where two roofs meet reads as the higher', Math.abs(S.heightAt(30, 6).z - (8 - 30 * m3)) < 1e-9);
  const path = [{ x: 5, y: 6 }, { x: 35, y: 6 }, { x: 35, y: 10 }];
  const r = drape(path, S);
  ok('one step, where the level really changes', r.steps.length === 1 && r.steps[0].x === 30, JSON.stringify(r.steps));
  near('the step drops from the upper roof\'s own height at the edge', r.steps[0].from, 8 - 30 * m3, 1e-9);
  near('to the lower roof', r.steps[0].to, 5, 1e-9);
  ok('the minimal vertex count: start, step top, step foot, corner, end', r.points.length === 5, fmt(r.points));
  ok('original vertices are unmoved', path.every((p) => r.points.some((q) => q.x === p.x && q.y === p.y)));
  const zs = r.points.map((p) => p.z);
  ok('no spike: every height is between the lowest and highest roof', Math.min(...zs) >= 5 - 1e-9 && Math.max(...zs) <= 8 + 1e-9);
  near('3D length counts the step', length3d(r.points), Math.hypot(25, 25 * m3) + (8 - 30 * m3 - 5) + 5 + 4, 1e-9);
}
{
  // coplanar neighbours with a 0.07 mm gap and a 3 mm overlap: no steps, no extra vertices
  const B = { id: 'B', outline: [{ x: 0, y: -8 }, { x: 20, y: -8 }, { x: 20, y: -0.00007 }, { x: 0, y: -0.00007 }], plane: A.plane };
  const Bo = { id: 'Bo', outline: [{ x: 0, y: -8 }, { x: 20, y: -8 }, { x: 20, y: 0.003 }, { x: 0, y: 0.003 }], plane: A.plane };
  for (const [name, Bx] of [['a 0.07 mm gap', B], ['a 3 mm overlap', Bo]]) {
    const r = drape([{ x: 10, y: -6 }, { x: 10, y: 6 }], makeSurface({ roofs: [A, Bx] }));
    ok(`across ${name} between coplanar roofs: a straight line, two points`, r.points.length === 2 && !r.steps.length, fmt(r.points));
  }
  // a route corner 20 mm from a boundary keeps its place
  const S = makeSurface({ roofs: [A, C] });
  const path = [{ x: 5, y: 6 }, { x: 29.98, y: 6 }, { x: 29.98, y: 11 }, { x: 35, y: 11 }];
  const r = drape(path, S);
  ok('a corner 20 mm from a boundary is not moved onto it', r.points.some((p) => p.x === 29.98 && p.y === 6) && r.points.some((p) => p.x === 29.98 && p.y === 11), fmt(r.points));
  ok('and the step, 20 mm from it, is taken at the corner rather than adding a vertex', r.steps.length === 1 && r.steps[0].x === 29.98, JSON.stringify(r.steps));
  // a closed ring round the step
  const ring = drape([{ x: 25, y: 2 }, { x: 35, y: 2 }, { x: 35, y: 4 }, { x: 25, y: 4 }], S, { closed: true });
  ok('a closed ring crossing the step twice steps twice', ring.steps.length === 2, JSON.stringify(ring.steps));
  ok('and has its four corners plus two points per step', ring.points.length === 8, fmt(ring.points));
}
{
  // up and over an assumed parapet on the joint
  const S = makeSurface({ roofs: [A, C], parapets: [{ id: 'P', line: [{ x: 30, y: 0 }, { x: 30, y: 12 }], thickness: 0.2, heightAboveRoof: 0.5 }] });
  const r = drape([{ x: 5, y: 6 }, { x: 35, y: 6 }], S);
  ok('a parapet is climbed and descended: two steps', r.steps.length === 2, JSON.stringify(r.steps));
  const top = r.points.find((p) => Math.abs(p.x - 29.9) < 1e-9 && p.z > 6.5).z;
  near('its top is 0.5 m above the higher side', top, 8 - (30 - 0.12) * m3 + 0.5, 1e-9);
  ok('the parapet is flagged as assumed', S.heightAt(30, 6).status === 'assumed');
  // a fixed-height level: a yard where trays run at door-head level
  const S2 = makeSurface({ roofs: [A], levels: [{ id: 'yard', poly: [{ x: 30, y: 0 }, { x: 34, y: 0 }, { x: 34, y: 12 }, { x: 30, y: 12 }], z: doorHeadZ(0) }] });
  near('a door head is floor + 2.1 m + 150 mm', doorHeadZ(0), 2.25, 1e-12);
  const r2 = drape([{ x: 25, y: 6 }, { x: 33, y: 6 }], S2);
  ok('a route into a room level steps down to the door head', r2.steps.length === 1 && Math.abs(r2.points[r2.points.length - 1].z - 2.25) < 1e-9, fmt(r2.points));
  const r3 = drape([{ x: 25, y: 6 }, { x: 50, y: 6 }], makeSurface({ roofs: [A] }), { fallbackZ: 0 });
  ok('a route off every surface takes the fallback and says so', r3.offSurface > 0 && r3.points[r3.points.length - 1].z === 0);
}

console.log('--- simplification ---');
{
  const pts = [...Array(11).keys()].map((i) => ({ x: i, y: 0, z: i * 0.1 }));
  ok('a straight 3D run is two points', dp3d(pts).length === 2);
  const L = [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 5, z: 0 }];
  ok('a corner is kept', dp3d(L).length === 3);
  const wob = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0.01, z: 0 }, { x: 2, y: 0, z: 0 }];
  ok('a 10 mm wobble under the 20 mm tolerance goes', dp3d(wob).length === 2);
  const sq = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 2, z: 0 }, { x: 0, y: 2, z: 0 }];
  ok('a closed ring keeps its four corners only', dp3d(sq, 0.02, true).length === 4);
}

console.log('--- section ---');
{
  const S = makeSurface({ roofs: [A, C] });
  const at = (x, y) => ({ x, y, z: 8 - x * m3 });
  const modOn = { id: 'on', kind: 'module', poly: [at(10, 5), at(12, 5), at(12, 7), at(10, 7)] };
  const modOff = { id: 'off', kind: 'module', poly: [at(20, 5), at(22, 5), at(22, 7), at(20, 7)].map((p) => ({ ...p, z: p.z + 0.4 })) };
  const s = section({ x: 5, y: 6 }, { x: 35, y: 6 }, S, [modOn, modOff]);
  ok('the section of a stepped roof steps once, at 25 m along', s.steps.length === 1 && Math.abs(s.profile.find((p, i, a) => i && Math.abs(p.s - a[i - 1].s) < 1e-9).s - 25) < 1e-9);
  const on = s.hits.find((h) => h.id === 'on'), off = s.hits.find((h) => h.id === 'off');
  near('a module on the roof sits at gap 0', on.gap, 0, 1e-9);
  near('a module 0.4 m off its roof is found 0.4 m off', off.gap, 0.4, 1e-9);
}

console.log('--- union, snap and triangulation ---');
{
  const Ao = A.outline, Bo = [{ x: 0, y: -8 }, { x: 20, y: -8 }, { x: 20, y: -0.00007 }, { x: 0, y: -0.00007 }];
  const raw = unionTouching(Ao, Bo);
  ok('without snapping, roofs 0.07 mm apart are refused', !raw.ok && /edge to edge|do not share/.test(raw.reason), raw.reason);
  const sn = snapOnto(Bo, Ao, 0.001);
  ok('two joint vertices snap', sn.snapped === 2, sn.snapped);
  const u = unionTouching(Ao, sn.poly);
  ok('snapped, they join into one outline of six corners', u.ok && u.ring.length === 6, u.reason || u.ring.length);
  near('with the area of both', Math.abs(signedArea(u.ring)), 360 + 160, 1e-9);
  ok('every corner is an original corner', u.ring.every((p) => [...Ao, ...sn.poly].some((q) => q.x === p.x && q.y === p.y)));
  const over = unionTouching(Ao, [{ x: 10, y: -4 }, { x: 40, y: -4 }, { x: 40, y: 0 }, { x: 25, y: 5 }]);
  ok('overlapping roofs are refused', !over.ok, over.reason);
  const Lsh = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 3 }, { x: 0, y: 3 }];
  const tris = earClip(Lsh);
  const ta = tris.reduce((s, [a, b, c]) => s + Math.abs(signedArea([Lsh[a], Lsh[b], Lsh[c]])), 0);
  ok('an L-shape triangulates into n - 2 triangles', tris.length === 4);
  near('covering exactly its area', ta, 6, 1e-12);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
