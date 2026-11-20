/* PVcase RoofMount data: read, flush check and fix, and the roof merge (brief Phase 4).
   Accept when the fixture merges to one roof, one area, a label per edge, the slope remapped,
   the mesh's triangle edges invisible, and the file integrity clean. */
import { buildFixture } from './fixtures/rooftopFixture.mjs';
import { readPvcase, flushCheck, flushFix, mergeRoofs, pv, pvSet, L, roofMeshGeometry, slopeSidesFor, offsetStrip } from '../src/pvcaseRoof.js';
import { parseDxfDoc, DxfDoc, diffDocs, polyVertices, E } from '../src/dxfDoc.js';
import { checkIntegrity, integritySummary } from '../src/dxfIntegrity.js';
import { zAt, signedArea } from '../src/roofGeom.js';

let pass = 0, fail = 0;
const ok = (n, c, got) => { if (c) { pass++; console.log(`  PASS ${n}`); }
  else { fail++; console.log(`  FAIL ${n}` + (got !== undefined ? `  got ${got}` : '')); } };
const near = (n, a, b, t = 1e-9) => ok(n, Math.abs(a - b) <= t, a);
const count = (xs) => xs.reduce((a, c) => ((a[c] = (a[c] || 0) + 1), a), {});

console.log('--- XDATA values ---');
{
  const f = buildFixture();
  const e = f.doc.entities({ type: 'LWPOLYLINE' })[0];
  const long = JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ Id: `gen-${i}`, Name: `Generation ${i}` })));
  pvSet(f.doc, e, 'Generations', long);
  ok('a long value is written as 1004 chunks', f.doc.xget(e, 'PVcaseRM Generations').every(([c]) => c === 1004));
  ok('and reads back whole', pv(f.doc, e, 'Generations') === long);
  ok('every field is its own app ID', f.doc.xdata(e).every((x) => x.app.startsWith('PVcaseRM ')));
}

console.log('--- reading ---');
const f0 = buildFixture();
const m0 = readPvcase(f0.doc, f0.frame);
{
  ok('three roofs read', m0.roofs.length === 3);
  const A = m0.roofs.find((r) => r.id === f0.roofs.A.id), C = m0.roofs.find((r) => r.id === f0.roofs.C.id);
  ok('outlines come back in the local frame, not at UTM size', A.outline.every((p) => Math.abs(p.x) < 100 && Math.abs(p.y) < 100));
  ok('a height label per edge', A.heights.length === 4 && A.heights.map((h) => h.edge).sort().join() === '0,1,2,3');
  ok('the plane is taken from the roof mesh', A.planeSource === 'mesh');
  near('pitch 3 degrees', A.pitch, 3, 1e-9);
  near('facing compass 88 (east, the building turned 2 degrees)', A.azimuth, 88, 1e-9);
  ok('PVcase Azimuth -92 read and shown as compass 88', A.settings.Azimuth === '-92' && A.pvcaseAzimuthAsCompass === 88);
  ok('slope arrow read with its two sides', A.slope.length === 2 && A.slope.every((s) => s.first === 0 && s.second === 2));
  ok('offsets read by edge', A.offsets.map((o) => `${o.edge}:${o.dist}`).sort().join() === '1:1,2:1');
  ok('the roof\'s group found', A.group && A.group.name.startsWith('Roof Model '));
  ok('a flat roof reads pitch 0 with no slope arrow', C.pitch < 1e-9 && C.slope.length === 0);
  ok('sixteen modules', m0.modules.length === 16);
  ok('each module knows its PV area', count(m0.modules.map((m) => m.areaId === f0.roofs.A.id ? 'A' : m.areaId === f0.roofs.B.id ? 'B' : '?')).A === 13);
  ok('a warning that PVcase electrical values are placeholders', m0.warnings.some((w) => /placeholder/.test(w)));
  // without a mesh, the plane comes from the labels
  const doc = parseDxfDoc(f0.doc.toAscii());
  const grp = doc.groups().find((g) => g.name === A.group.name);
  doc.removeGroup(grp.name);
  for (const h of A.meshes) doc.remove(doc.byHandle(h));
  const A2 = readPvcase(doc, f0.frame).roofs.find((r) => r.id === A.id);
  ok('with no mesh, the plane comes from the edge heights', A2.planeSource === 'edge heights' && Math.abs(A2.pitch - 3) < 1e-6, A2.planeSource);
}

console.log('--- flush ---');
{
  const f = buildFixture();
  let m = readPvcase(f.doc, f.frame);
  const c = flushCheck(m);
  const k = count(c.map((x) => x.status));
  ok('11 flush, 4 sitting 0.2 m high, 1 laid flat', k.flush === 11 && k.move === 4 && k.retilt === 1, JSON.stringify(k));
  near('the high row is found 200 mm off', c.find((x) => x.status === 'move').worst, 0.2, 1e-9);
  near('the flat module is 3 degrees off the roof normal', c.find((x) => x.status === 'retilt').tiltErrDeg, 3, 1e-6);
  const before = parseDxfDoc(f.doc.toAscii());
  const fx = flushFix(f.doc, f.frame, m);
  ok('four moved vertically and one re-tilted', fx.log.moved === 4 && fx.log.retilted === 1);
  ok('every corner within a micrometre of its roof after', fx.log.worstResidual < 1e-6, fx.log.worstResidual);
  ok('a re-tilt keeps the plan centre: the worst corner moves under 2 mm on a 3 degree roof', fx.log.worstPlanShift < 0.002, fx.log.worstPlanShift);
  m = readPvcase(f.doc, f.frame);
  ok('all sixteen flush on a second check', flushCheck(m).every((x) => x.status === 'flush'));
  const d = diffDocs(before, f.doc);
  ok('only the five module INSERTs changed, nothing added or removed', d.changed.length === 5 && d.changed.every((x) => x.type === 'INSERT') && !d.added.length && !d.removed.length, JSON.stringify(d.changed.map((x) => x.type)));
  ok('the vertical moves changed only the insert point', d.changed.filter((x) => x.codes.length === 3 || x.codes.every((c) => [10, 20, 30].includes(c))).length >= 4);
  ok('integrity clean after', checkIntegrity(f.doc).ok);
}

console.log('--- merge ---');
{
  const f = buildFixture();
  const m = readPvcase(f.doc, f.frame);
  const idA = f.roofs.A.id, idB = f.roofs.B.id, idC = f.roofs.C.id;
  const before = parseDxfDoc(f.doc.toAscii());
  const noC = mergeRoofs(f.doc, f.frame, m, idA, idC);
  ok('a roof 1.4 m lower is refused as not coplanar', !noC.ok && /not coplanar/.test(noC.reason), noC.reason);
  ok('and the refusal changed nothing', f.doc.toAscii() === before.toAscii());
  const r = mergeRoofs(f.doc, f.frame, m, idA, idB);
  ok('A and B merge', r.ok, r.reason);
  ok('the 0.07 mm joint was snapped', r.log.some((l) => /2 vertexes .* snapped/.test(l)));
  ok('integrity clean', r.integrity.ok, integritySummary(r.integrity));
  ok('nothing was skipped', !r.skipped.length, r.skipped.join('; '));
  const m2 = readPvcase(f.doc, f.frame);
  ok('two roofs remain', m2.roofs.length === 2);
  const A = m2.roofs.find((x) => x.id === idA);
  ok('the merged outline has six corners', A.outline.length === 6);
  near('and the area of both', Math.abs(signedArea(A.outline)), 520, 1e-6);
  const a0 = f.outlines.A[0];
  ok('vertex 0 is still the first roof\'s vertex 0', Math.hypot(A.outline[0].x - a0.x, A.outline[0].y - a0.y) < 1e-6);
  ok('winding kept', Math.sign(signedArea(A.outline)) === Math.sign(signedArea(f.outlines.A)));
  ok('one height label per edge', A.heights.length === 6 && A.heights.map((h) => h.edge).sort().join() === '0,1,2,3,4,5', A.heights.map((h) => h.edge).join());
  ok('each label carries the plane height at its edge midpoint', A.heights.every((h) => {
    const p = A.outline[h.edge], q = A.outline[(h.edge + 1) % 6];
    return Math.abs(h.z - zAt(f.plane, (p.x + q.x) / 2, (p.y + q.y) / 2)) < 1e-9;
  }));
  const sides = A.slope.map((s) => `${s.first}/${s.second}`);
  // west edge (old 3) and east edge (old 1) of A in the new numbering
  const west = A.outline.findIndex((p, i) => { const q = A.outline[(i + 1) % 6]; return Math.abs(p.x - q.x) < 1 && p.y > q.y && p.x < 1; });
  const east = A.outline.findIndex((p, i) => { const q = A.outline[(i + 1) % 6]; return Math.abs(p.x - q.x) < 1 && q.y > p.y && p.x > 29; });
  ok('the slope arrow is remapped to the same two sides', sides.every((s) => s === `${west}/${east}`), `${sides} vs ${west}/${east}`);
  const offs = A.offsets.map((o) => o.dist).sort().join();
  ok('offsets: A east and B west kept, A south trimmed, B north (the joint) removed', A.offsets.length === 3 && offs === '0.5,1,1', A.offsets.map((o) => `${o.edge}:${o.dist}`).join());
  const trimmed = A.offsets.find((o) => o.dist === 1 && o.edge !== east);
  const tv = polyVertices(f.doc, trimmed.rec).verts.map((p) => f.frame.toUV(f.frame.toLocal(p)));
  near('the trimmed offset runs only along the 10 m still on the outline', Math.hypot(tv[1].u - tv[0].u, tv[1].v - tv[0].v), 10, 1e-6);
  ok('one mesh, in the group', A.meshes.length === 1 && f.doc.group(A.group.name).members.includes(A.meshes[0]));
  const pvm = polyVertices(f.doc, f.doc.byHandle(A.meshes[0]));
  ok('the mesh has 12 vertices: 6 down, 6 up', pvm.verts.length === 12);
  ok('its triangles have every edge invisible', pvm.faces.filter((x) => x.length === 3).length === 8 && pvm.faces.filter((x) => x.length === 3).every((x) => x.every((i) => i < 0)));
  ok('the mesh kept the old mesh\'s XDATA', pv(f.doc, f.doc.byHandle(A.meshes[0]), 'GroupId') === A.group.name);
  ok('the second roof\'s group is gone', !f.doc.groups().some((g) => g.name === m.roofs.find((x) => x.id === idB).group.name));
  ok('nothing in the drawing still names the second roof', f.doc.entities().every((e) => !f.doc.xdata(e).some((x) => x.tags.some(([, v]) => v === idB))));
  ok('all 16 modules are in the one area now', m2.modules.filter((x) => x.areaId === idA).length === 16);
  ok('and on the surviving roof\'s generation', m2.modules.filter((x) => x.areaId === idA).every((x) => x.generationId === f.roofs.A.generationId));
  ok('the merged roof is planar within a micrometre', A.residual < 1e-6);
  const d = diffDocs(before, f.doc);
  ok('the diff shows the removal', d.removed.some((x) => x.type === 'GROUP') && d.removed.some((x) => x.layer === L.roof));
  ok('and that the allowed-area hatch was not touched', !d.changed.some((x) => x.type === 'HATCH') && !d.removed.some((x) => x.type === 'HATCH'));
  // round trip of the merged file
  const again = parseDxfDoc(f.doc.toAscii());
  ok('the merged file reads back clean', checkIntegrity(again).ok);
}
{
  // a hatch on the roof being removed: the merge leaves it and says so rather than break the file
  const f = buildFixture();
  const B = readPvcase(f.doc, f.frame).roofs.find((r) => r.id === f.roofs.B.id);
  const pts = B.outline.map((p) => f.frame.toSite(p));
  const h = f.doc.addEntity(E.hatch(pts, { source: [B.handle] }));
  f.doc.addReactor(B.rec, DxfDoc.handleOf(h));
  const r = mergeRoofs(f.doc, f.frame, readPvcase(f.doc, f.frame), f.roofs.A.id, f.roofs.B.id);
  ok('an outline a hatch still uses is left in place and reported', r.ok && r.skipped.some((s) => /referenced by HATCH/.test(s)), r.skipped.join('; '));
  ok('and the file stays clean', r.integrity.ok, integritySummary(r.integrity));
}

console.log('--- helpers ---');
{
  const ring = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }];
  const g = roofMeshGeometry(ring, { a: 0, b: 0, c: 3 });
  ok('a box roof mesh: 4 walls, 2 + 2 triangles', g.faces.length === 8 && g.verts.length === 8);
  const s = offsetStrip(ring, 0, 1);
  ok('an offset strip lies inside the roof', s.every((p) => p.y >= 0 && p.y <= 1));
  const sides = slopeSidesFor(ring, { a: -0.05, b: 0, c: 5 });
  ok('a roof falling east runs between its west and east edges', sides[0] === 3 && sides[1] === 1, sides.join());
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
