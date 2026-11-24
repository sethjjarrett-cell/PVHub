/* The round-trip DXF document and the integrity checker (brief Phase 0).
   Accept when: a round trip writes a byte-equivalent tag stream, and the checker catches a
   deleted group member, a deleted hatch boundary and a stale reactor. */
import { parseDxfDoc, DxfDoc, E, diffDocs, fmtNum, tagKind, lwPoints, setLwPoints, polyVertices } from '../src/dxfDoc.js';
import { checkIntegrity, integritySummary } from '../src/dxfIntegrity.js';
import { DXF_TEMPLATE_2018 } from '../src/dxfTemplate.js';
import { buildFixture } from './fixtures/rooftopFixture.mjs';

let pass = 0, fail = 0;
const ok = (n, c, got) => { if (c) { pass++; console.log(`  PASS ${n}`); }
  else { fail++; console.log(`  FAIL ${n}` + (got !== undefined ? `  got ${got}` : '')); } };
const near = (n, a, b, t = 1e-9) => ok(n, Math.abs(a - b) <= t, a);
const errsLike = (res, re) => res.errors.some((e) => re.test(e.msg));

console.log('--- numbers and tag kinds ---');
ok('a double is written so it reads back to the same double', [0.1, 1 / 3, 512302.85391234, -7.5e-7, 6234567.000001].every((x) => Number(fmtNum(x)) === x));
ok('a tiny double is not written in exponent form', !/e/i.test(fmtNum(3e-9)), fmtNum(3e-9));
ok('a NaN is refused, never written', (() => { try { fmtNum(NaN); return false; } catch { return true; } })());
ok('kinds: 10 double, 70 int16, 90 int32, 1004 binary, 330 string', tagKind(10) === 'd' && tagKind(70) === 'i16' && tagKind(90) === 'i32' && tagKind(1004) === 'bin' && tagKind(330) === 's');
ok('kinds: 450-459 are int32 and 160-169 int64, per the DXF reference', [450, 453, 459].every((c) => tagKind(c) === 'i32') && tagKind(160) === 'i64' && tagKind(169) === 'i64');
ok('a very small double keeps 17 significant digits', [-6.4e-9, 1.2345678901234567e-12, 3e-30].every((x) => Number(fmtNum(x)) === x), fmtNum(-6.4e-9));

console.log('--- round trip ---');
{
  const d = parseDxfDoc(DXF_TEMPLATE_2018);
  ok('the empty template comes back byte for byte', d.toAscii() === DXF_TEMPLATE_2018);
  ok('the template carries $HANDSEED', !!d.header('$HANDSEED'));
  ok('the template is clean', checkIntegrity(d).ok);
  const crlf = DXF_TEMPLATE_2018.replace(/\n/g, '\r\n');
  ok('CRLF line endings are kept', parseDxfDoc(crlf).toAscii() === crlf);
  const odd = DXF_TEMPLATE_2018.replace('  0\nSECTION\n  2\nHEADER', '0\nSECTION\n2\nHEADER');
  ok('a group code not padded the usual way is written back as it was', parseDxfDoc(odd).toAscii() === odd);
}
{
  const f = buildFixture();
  const text = f.doc.toAscii();
  const a = parseDxfDoc(text);
  ok('the fixture round-trips byte for byte in ASCII', a.toAscii() === text);
  const bin = f.doc.toBinary();
  ok('binary output starts with the sentinel', String.fromCharCode(...bin.subarray(0, 18)) === 'AutoCAD Binary DXF');
  const b = parseDxfDoc(bin);
  ok('binary reads back to the same tag stream as ASCII', b.tagStream().join('\n') === a.tagStream().join('\n'));
  const bin2 = b.toBinary();
  ok('binary round-trips byte for byte', bin2.length === bin.length && bin2.every((x, i) => x === bin[i]));
  ok('a binary read written as ASCII reads back to the same tag stream', parseDxfDoc(b.toAscii()).tagStream().join('\n') === a.tagStream().join('\n'));
  ok('POLYLINE vertices are kept as its kids', a.entities({ type: 'POLYLINE' }).every((r) => r.kids && r.kids[r.kids.length - 1].t[0][1] === 'SEQEND'));
  const d = diffDocs(a, b);
  ok('an untouched round trip diffs empty', !d.added.length && !d.removed.length && !d.changed.length, JSON.stringify(d).slice(0, 200));
}
{ // a section with tags before its first record (ACDSDATA, behind every 3DSOLID PVcase writes),
  // and a HATCH carrying a code 450: the two things a real PVcase drawing tripped over
  const acds = '  0\nSECTION\n  2\nACDSDATA\n 70\n2\n 71\n6\n  0\nACDSSCHEMA\n 90\n0\n  1\nAcDb3DSolid_ASM_Data\n  0\nENDSEC\n';
  const hatch = '  0\nHATCH\n  5\nA1\n330\n1F\n100\nAcDbEntity\n  8\n0\n100\nAcDbHatch\n450\n0\n451\n0\n452\n1\n453\n2\n  1\nAFTER\n';
  const src = DXF_TEMPLATE_2018.replace('  2\nENTITIES\n', '  2\nENTITIES\n' + hatch).replace(/  0\nEOF\n?$/, acds + '  0\nEOF\n');
  const d = parseDxfDoc(src);
  ok('a section that opens with tags before its first record is read', !!d.section('ACDSDATA'));
  ok('...and written back with its records, not just its opening tags', d.toAscii() === src);
  const bin = d.toBinary(), b = parseDxfDoc(bin);
  ok('a binary file with a code 450 reads back in step (the tag after it intact)', b.entities({ type: 'HATCH' }).some((h) => b.get(h, 1) === 'AFTER'));
  ok('...and round-trips byte for byte', (() => { const o = b.toBinary(); return o.length === bin.length && o.every((x, i) => x === bin[i]); })());
  // a NaN with its sign bit set (how AutoCAD writes the NaN heights PVcase leaves) comes back as it was
  const neg = Uint8Array.from(bin); const at = (() => { const dv = new DataView(neg.buffer); for (let i = 22; i < neg.length - 10; i++) if (dv.getUint16(i, true) === 10 && neg[i + 2 + 8] === 20 && neg[i + 11] === 0) return i + 2; return -1; })();
  if (at > 0) { neg.set([0, 0, 0, 0, 0, 0, 0xf8, 0xff], at); const o = parseDxfDoc(neg).toBinary(); ok('a negative NaN round-trips with its sign', o.length === neg.length && o.every((x, i) => x === neg[i])); }
  else ok('a negative NaN round-trips with its sign (no double found to plant it in)', false);
}

console.log('--- editing in place ---');
{
  const f = buildFixture();
  const doc = parseDxfDoc(f.doc.toAscii());
  const poly = doc.entities({ layer: 'SOV - PV Allowed Area', type: 'LWPOLYLINE' })[0];
  const h = DxfDoc.handleOf(poly);
  const lp = lwPoints(doc, poly);
  setLwPoints(doc, poly, lp.ocs.map((p) => ({ x: p.x + 1, y: p.y })));
  const lp2 = lwPoints(doc, poly);
  near('points moved by exactly one metre', lp2.wcs[0].x - lp.wcs[0].x, 1, 1e-9);
  ok('the handle did not change', DxfDoc.handleOf(poly) === h);
  ok('the hatch link survived the edit', doc.reactors(poly).length === 1);
  const before = parseDxfDoc(f.doc.toAscii());
  const df = diffDocs(before, doc);
  ok('the diff names exactly the one record changed', df.changed.length === 1 && df.changed[0].handle === h && !df.added.length && !df.removed.length, JSON.stringify(df.changed.map((c) => c.handle)));
  ok('and names the codes that changed', df.changed[0].codes.includes(10) && !df.changed[0].codes.includes(8));
  const n0 = doc.maxHandle();
  const line = doc.addEntity(E.line({ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }, { layer: 'NEW LAYER' }));
  ok('a new entity gets a fresh handle above every other', BigInt('0x' + DxfDoc.handleOf(line)) > n0);
  ok('and $HANDSEED moves above it', BigInt('0x' + doc.header('$HANDSEED')[0][1]) > BigInt('0x' + DxfDoc.handleOf(line)));
  ok('its layer was added to the table', !!doc.tableEntry('LAYER', 'NEW LAYER'));
  ok('owned by model space', doc.owner(line) === doc.modelSpace);
  doc.xset(line, 'MY APP', [[1000, 'x']]);
  ok('an XDATA app is registered when it is first used', !!doc.tableEntry('APPID', 'MY APP'));
  ok('the edited document is still clean', checkIntegrity(doc).ok, integritySummary(checkIntegrity(doc)));
  // removing what something points at is refused
  let threw = false;
  try { doc.remove(poly); } catch (e) { threw = /referenced by HATCH/.test(e.message); }
  ok('removing a hatch boundary is refused, naming the hatch', threw);
  // removing a group the safe way leaves nothing dangling
  const g = doc.groups()[0];
  doc.removeGroup(g.name);
  ok('removing a group unhooks its members', g.members.every((m) => !doc.reactors(doc.byHandle(m)).includes(g.handle)));
  ok('and leaves the file clean', checkIntegrity(doc).ok, integritySummary(checkIntegrity(doc)));
  // a polyface's faces
  const mesh = doc.entities({ layer: 'PVcaseRM Roof Model' })[0];
  const pv = polyVertices(doc, mesh);
  ok('a roof mesh reads as a polyface with 8 vertices', pv.polyface && pv.verts.length === 8);
  ok('its triangles have every edge hidden', pv.faces.filter((f) => f.length === 3).every((f) => f.every((i) => i < 0)));
  ok('its walls are visible quads', pv.faces.filter((f) => f.length === 4).every((f) => f.every((i) => i > 0)));
}

console.log('--- the checker catches what AutoCAD refuses ---');
{
  const raw = (doc, rec) => { for (const s of doc.sections) { const i = s.recs ? s.recs.indexOf(rec) : -1; if (i >= 0) s.recs.splice(i, 1); } doc._index = null; };
  const fresh = () => parseDxfDoc(buildFixture().doc.toAscii());
  ok('the fixture as built is clean', checkIntegrity(fresh()).ok, integritySummary(checkIntegrity(fresh())));
  { // a deleted group member
    const doc = fresh();
    const g = doc.groups()[0];
    raw(doc, doc.byHandle(g.members[1]));
    const r = checkIntegrity(doc);
    ok('a deleted group member is caught', !r.ok && errsLike(r, /group "Roof Model .*": member .* does not exist/), integritySummary(r));
  }
  { // a deleted hatch boundary
    const doc = fresh();
    raw(doc, doc.entities({ layer: 'SOV - PV Allowed Area', type: 'LWPOLYLINE' })[0]);
    const r = checkIntegrity(doc);
    ok('a deleted hatch boundary is caught', !r.ok && errsLike(r, /HATCH .*: source boundary .* does not exist/), integritySummary(r));
  }
  { // a stale reactor
    const doc = fresh();
    const hatch = doc.entities({ type: 'HATCH' })[0];
    raw(doc, hatch);
    const r = checkIntegrity(doc);
    ok('a stale reactor (the hatch gone, the boundary still naming it) is caught', !r.ok && errsLike(r, /reactor .* does not exist/), integritySummary(r));
  }
  { // a member that lost its link back to the group
    const doc = fresh();
    const g = doc.groups()[0];
    const m = doc.byHandle(g.members[0]);
    doc.setReactors(m, []);
    ok('a group member without the group in its reactors is caught', errsLike(checkIntegrity(doc), /does not carry the group in its reactors/));
  }
  { // an unregistered XDATA app
    const doc = fresh();
    const e = doc.entities({ type: 'LWPOLYLINE' })[0];
    e.t.push([1001, 'NOT REGISTERED'], [1000, 'x']);
    ok('XDATA under an unregistered app is caught', errsLike(checkIntegrity(doc), /not registered in the APPID table/));
  }
  { // a handle seed below the handles
    const doc = fresh();
    doc.setHeader('$HANDSEED', 5, '10');
    ok('a $HANDSEED below the largest handle is caught', errsLike(checkIntegrity(doc), /\$HANDSEED/));
  }
  { // a duplicated handle
    const doc = fresh();
    const [a, b] = doc.entities({ type: 'MTEXT' });
    b.t[1] = [5, DxfDoc.handleOf(a)];
    doc._index = null;
    ok('a duplicated handle is caught', errsLike(checkIntegrity(doc), /used twice/));
  }
  { // an INSERT of an undefined block
    const doc = fresh();
    const ins = doc.entities({ type: 'INSERT' })[0];
    doc.set(ins, 2, 'NO SUCH BLOCK');
    ok('an INSERT of an undefined block is caught', errsLike(checkIntegrity(doc), /block "NO SUCH BLOCK" is not defined/));
  }
  { // a comma in a layer name: LT refuses the drawing, and nothing else here noticed
    const doc = fresh();
    doc.ensureLayer('SOV - Ribs (extended, assumed)');
    ok('a comma in a layer name is caught', errsLike(checkIntegrity(doc), /contains ","/));
    const ok2 = fresh(); ok2.ensureLayer('SOV - Parapets (assumed 0.5 m)');
    ok('...while brackets, dots and hyphens are not', checkIntegrity(ok2).ok, JSON.stringify(checkIntegrity(ok2).errors));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
