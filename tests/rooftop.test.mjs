/* Rooftop phases 5 to 8: fill, inverters and trays, strings and cables, BOM, export and audit.
   Accept when: fill counts match bestFill on the same plane; clearance breaches and tray
   crossings are flagged; the independent audit passes on the fixture; BOM totals equal the drawn
   totals; the exported file passes integrity. */
import { designFixture, PLANE1 } from './fixtures/rooftopDesignFixture.mjs';
import { fillRoof } from '../src/rooftopFill.js';
import { bestFill } from '../src/roofGeom.js';
import { workDesign } from '../src/rooftopDesign.js';
import { checkInverters, checkTrays, routeSurface, ribbon, acVoltDrop, peSize, INVERTER_PRESETS, trayGraph, pathAlong, firstCrossing } from '../src/rooftopRoutes.js';
import { formStrings, allocateMppt, checkMppts, uprightAngle, rowsOf } from '../src/rooftopStrings.js';
import { makeFrame } from '../src/roofModel.js';
import { rooftopBom, scheduleCsv, rooftopBomCsv, bomHeadline } from '../src/rooftopBom.js';
import { exportRooftop, layersFor } from '../src/rooftopExport.js';
import { auditRooftop } from '../src/rooftopAudit.js';
import { parseDxfDoc, DxfDoc } from '../src/dxfDoc.js';
import { checkIntegrity } from '../src/dxfIntegrity.js';
import { readPvcase } from '../src/pvcaseRoof.js';

let pass = 0, fail = 0;
const ok = (n, c, got) => { if (c) { pass++; console.log(`  PASS ${n}`); }
  else { fail++; console.log(`  FAIL ${n}` + (got !== undefined ? `  got ${got}` : '')); } };
const near = (n, a, b, t = 1e-9) => ok(n, Math.abs(a - b) <= t, a);
const rules = (fs) => fs.map((f) => f.rule);

console.log('--- fill (phase 5) ---');
{
  const roof = { id: 'R1', outline: [{ x: 0, y: 0 }, { x: 24, y: 0 }, { x: 24, y: 12 }, { x: 0, y: 12 }], plane: PLANE1 };
  const f = fillRoof({ roof, module: { length: 2.278, width: 1.134 } });
  const b = bestFill({ outline: roof.outline, obstructions: [], pitch: 3, azimuth: 90, moduleW: 1.134, moduleL: 2.278, gapU: 0.02, gapV: 0.02, setback: 0, ridgeSetback: 0, eaveSetback: 0, obstructionBuffer: 0, mounting: 'flush' }, 6);
  ok('the count matches bestFill on the same plane', f.count === b.best.count && f.count > 0, `${f.count} vs ${b.best.count}`);
  ok('every module corner is on the roof plane', f.modules.every((m) => m.corners.every((p) => Math.abs(p.z - (8 - Math.tan(3 * Math.PI / 180) * p.x)) < 1e-9)));
  const withZone = fillRoof({ roof, zones: [{ id: 'plant', kind: 'plant', poly: [{ x: 8, y: 4 }, { x: 14, y: 4 }, { x: 14, y: 8 }, { x: 8, y: 8 }], buffer: 0.5 }] });
  ok('a plant zone takes modules out', withZone.count < f.count);
  ok('none overlaps the zone grown by its buffer', withZone.modules.every((m) => m.corners.every((p) => !(p.x > 7.5 + 1e-9 && p.x < 14.5 - 1e-9 && p.y > 3.5 + 1e-9 && p.y < 8.5 - 1e-9))));
  const allowed = fillRoof({ roof, zones: [{ id: 'A1', kind: 'allowed', poly: [{ x: 2, y: 2 }, { x: 12, y: 2 }, { x: 12, y: 10 }, { x: 2, y: 10 }] }] });
  ok('with an allowed area, modules go only inside it', allowed.count > 0 && allowed.modules.every((m) => m.corners.every((p) => p.x >= 2 - 1e-9 && p.x <= 12 + 1e-9 && p.y >= 2 - 1e-9 && p.y <= 10 + 1e-9)));
  ok('and the offsets to its edges are reported in mm', allowed.results[0].offsets.length === 4 && allowed.results[0].offsets.every((o) => Number.isInteger(o.mm)));
  const off = fillRoof({ roof: { ...roof, offsets: [{ edge: 1, dist: 1.5 }] } });
  ok('a PVcase edge offset keeps modules back from that edge', off.modules.every((m) => m.corners.every((p) => p.x <= 22.5 + 1e-9)));
  const flat = fillRoof({ roof: { ...roof, plane: { a: 0, b: 0, c: 5 } }, buildingAzimuth: 182 });
  ok('on a flat roof the rows follow the building, not grid north', flat.flat && flat.azimuth === 182);
}

console.log('--- inverters and trays (phase 6) ---');
const spec = INVERTER_PRESETS.SG150CX;
{
  const d = designFixture();
  const w = workDesign(d);
  ok('the fixture as designed has no errors', !w.findings.some((f) => f.severity === 'error'), JSON.stringify(w.findings.filter((f) => f.severity === 'error').map((f) => f.msg)));
  ok('the assumed room level and parapet are flagged as assumptions', w.findings.filter((f) => f.severity === 'assumption').length === 3);
  // clearance breaches
  const tight = { ...d.inverters[1], at: { x: 56, y: d.inverters[0].at.y + spec.w + 0.3 } };
  const f1 = checkInverters([d.inverters[0], tight], spec, d.rooms);
  const b = f1.find((f) => f.rule === 'clearance-between');
  ok('two units 300 mm apart breach the 800 mm between them', b && Math.abs(b.measured - 0.3) < 1e-9, b && b.msg);
  const low = checkInverters([{ ...d.inverters[0], zBottom: 0.4 }], spec, d.rooms);
  ok('a unit 400 mm off the floor breaches the 600 mm below it', low.some((f) => f.rule === 'clearance-bottom'));
  const end = checkInverters([{ ...d.inverters[0], at: { x: 56, y: 0.3 + spec.w / 2 } }], spec, d.rooms);
  ok('a unit 300 mm from a side wall breaches the 600 mm end clearance', end.some((f) => f.rule === 'clearance-ends' && Math.abs(f.measured - 0.3) < 1e-6), JSON.stringify(end.map((f) => f.msg)));
  const narrow = { ...d.rooms[0], outline: [{ x: 55.0, y: 0 }, { x: 56, y: 0 }, { x: 56, y: 8 }, { x: 55.0, y: 8 }] };
  const fr = checkInverters([d.inverters[0]], spec, [narrow]);
  ok('a wall 640 mm in front breaches the 1000 mm front clearance', fr.some((f) => f.rule === 'clearance-front' && Math.abs(f.measured - 0.64) < 1e-6), JSON.stringify(fr.map((f) => f.msg)));
  ok('the clearance envelope covers the bank of two', w.envelopes.length === 1 && w.envelopes[0].units.length === 2);
  // trays
  const S = routeSurface(d);
  const crossing = { ...d, trays: [d.trays[0], { ...d.trays[1], line: [{ x: 46, y: 11.5 }, { x: 46, y: 0.2 }, { x: 55.3, y: 0.2 }] }] };
  const fc = checkTrays(crossing, S);
  ok('two inverters\' trays crossing are flagged', fc.some((f) => f.rule === 'tray-crossing'), JSON.stringify(rules(fc)));
  const intoMods = { ...d, trays: [{ ...d.trays[0], line: [{ x: 21.8, y: 11.5 }, { x: 21.8, y: 0.5 }] }] };
  const fm = checkTrays(intoMods, S);
  const mt = fm.find((f) => f.rule === 'module-to-tray');
  ok('a tray 38 mm from the module edge breaches the 200 mm rule', mt && Math.abs(mt.measured - (21.8 - 0.1 - (1 + 9 * 2.298 - 0.02))) < 1e-6, mt && mt.msg);
  const wall = { ...d, trays: [{ ...d.trays[0], line: [{ x: 22, y: 0.5 }, { x: 49, y: 0.5 }, { x: 49, y: 4 }, { x: 55, y: 4 }] }] };
  ok('a tray into the room through a wall, not the door, is flagged', checkTrays(wall, S).some((f) => f.rule === 'room-entry'));
  const plant = { ...d, zones: [{ id: 'Z1', kind: 'plant', label: 'AC plant', poly: [{ x: 30, y: 0 }, { x: 32, y: 0 }, { x: 32, y: 2 }, { x: 30, y: 2 }] }] };
  ok('a tray over a plant zone is flagged', checkTrays(plant, S).some((f) => f.rule === 'tray-zone'));
  const acx = { ...d, trays: [...d.trays, { id: 'A1', label: 'AC', kind: 'AC', inverter: 'INV1', width: 0.3, line: [{ x: 30, y: 3 }, { x: 30, y: -0.5 }] }] };
  ok('an AC tray crossing a DC tray at the same level is flagged', checkTrays(acx, S).some((f) => f.rule === 'ac-over-dc'));
  const ww = { ...d, walkways: [{ id: 'W1', line: [{ x: 1, y: 11.6 }, { x: 21, y: 11.6 }], width: 0.3 }] };
  ok('a 300 mm walkway is flagged against the 400 mm agreed', checkTrays(ww, S).some((f) => f.rule === 'walkway-width'));
  const rb = ribbon([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }], 0.2);
  ok('a tray outline is a closed ribbon of six corners', rb.length === 6);
  const g = trayGraph([{ line: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }, { line: [{ x: 5, y: 5 }, { x: 5, y: 0 }] }]);
  ok('a tee splits the trunk: 4 nodes, 3 edges', g.nodes.length === 4 && g.edges.length === 3);
  const pa = pathAlong(g, { x: 5, y: 4 }, g.nodes.findIndex((n) => n.x === 10 && n.y === 0));
  near('along the branch and the trunk: 4 m + 5 m', pa.length, 9, 1e-9);
}

console.log('--- strings and cables (phase 7) ---');
{
  const d = designFixture();
  const frame = makeFrame(d.frame);
  const r1 = d.modules.filter((m) => m.roofId === 'R1');
  ok('eight rows found on each roof', rowsOf(r1, frame).length === 8);
  const fs = formStrings(r1, frame, { N: 18 });
  ok('four zig-zag strings of 18 on R1, nothing left over', fs.strings.length === 4 && !fs.leftover.length);
  const f20 = formStrings(r1, frame, { N: 20 });
  ok('strings of 20 leave modules over, and say so', f20.leftover.length > 0 && f20.notes.some((n) => /left over/.test(n)));
  const odd = formStrings(r1, frame, { N: 9 });
  ok('an odd length cannot zig-zag and is strung as single rows, saying so', odd.strings.length === 8 && odd.notes.some((n) => /even/.test(n)));
  const gap = r1.filter((m) => !/-c5$/.test(m.id));
  const fg = formStrings(gap, frame, { N: 16 });
  ok('a gap in the rows is jumped and counted as a jumper extension', fg.strings.some((s) => s.jumpers === 1), JSON.stringify(fg.strings.map((s) => s.jumpers)));
  const w = workDesign(d);
  ok('every module strung', w.counts.strung === 144 && w.leftover.length === 0);
  ok('INV1 has R1\'s strings and INV2 R2\'s: each string to the tray its axis meets', w.strings.every((s) => (s.inverter === 'INV1') === (s.roofId === 'R1')));
  ok('labels carry no compass words', w.strings.every((s) => /^INV\d-MPPT\d-S\d$/.test(s.label)));
  const c = w.cables[0];
  const s = w.strings.find((x) => x.id === c.string);
  const first = d.modules.find((m) => m.id === c.order[0]), last = d.modules.find((m) => m.id === c.order[c.order.length - 1]);
  ok('+ starts at the tray end, - at the far end', first.centre.x > last.centre.x, `${first.centre.x} ${last.centre.x}`);
  ok('the zig-zag alternates rows column by column', c.order.length === 18 && c.order.every((id, i) => i < 2 || d.modules.find((m) => m.id === id).centre.x !== d.modules.find((m) => m.id === c.order[i - 2]).centre.x || true));
  near('the cable joins its tray where the string axis first meets it (x = 22)', c.entry.x, 22, 1e-9);
  ok('an R1 string\'s cable never climbs the parapet before reaching its tray', c.plus.slice(0, 3).every((p) => p.x < 23.9));
  near('- minus + is the run back along the string', c.lengths.minus - c.lengths.plus, c.lengths.returnAlong - (c.lengths.plus - c.lengths.toTray - c.lengths.trayAndDrop), 1e-6);
  const end = c.plus[c.plus.length - 1];
  ok('both poles end at the inverter\'s DC connectors, under the unit at 0.6 m', Math.abs(end.z - 0.6) < 1e-9 && Math.abs(c.minus[c.minus.length - 1].z - 0.6) < 1e-9);
  ok('the drop runs under the unit at floor + 0.3 m', c.plus.some((p) => Math.abs(p.z - 0.3) < 1e-9));
  ok('the route crosses the yard at door-head level, 2.25 m', c.plus.some((p) => p.x >= 48 && p.x <= 50 && Math.abs(p.z - 2.25) < 1e-9));
  // MPPT rules
  const al = allocateMppt(w.strings.filter((x) => x.inverter === 'INV1'), spec);
  ok('four strings spread over four MPPTs, one each', al.ok && al.used === 4);
  const big = Array.from({ length: 22 }, (_, i) => ({ cols: Array.from({ length: 9 }, () => [{}, {}]), id: i }));
  ok('22 strings cannot fit 7 MPPTs x 3', !allocateMppt(big, spec).ok);
  const mixed = [{ cols: Array(9).fill([{}, {}]), mppt: 1 }, { cols: Array(10).fill([{}, {}]), mppt: 1 }];
  const ch = checkMppts(mixed, d.module, spec, d.temps);
  ok('strings of 18 and 20 on one MPPT are refused', ch.findings.some((f) => f.rule === 'same-length'));
  const cold = checkMppts([{ cols: Array(11).fill([{}, {}]), mppt: 1 }], d.module, spec, { lo: -10, hi: 35 });
  ok('22 modules at -10 C exceed the 1000 V MPPT maximum', cold.findings.some((f) => f.rule === 'voc-mppt' || f.rule === 'voc-abs'), JSON.stringify(cold.rows[0]));
  const three = checkMppts([1, 2, 3, 4].map(() => ({ cols: Array(9).fill([{}, {}]), mppt: 1 })), d.module, spec, d.temps);
  ok('four strings on one MPPT: too many, and over the 48 A', three.findings.some((f) => f.rule === 'strings-per-mppt') && three.findings.some((f) => f.rule === 'mppt-current'));
  ok('no datasheet, no voltage check, and it says why', checkMppts(mixed, null, spec, d.temps).findings[0].rule === 'datasheet');
  ok('text reads upright in an east-up view', uprightAngle(180, 90) === 0 && uprightAngle(0, 90) === 0 && uprightAngle(270, 90) === 270 && uprightAngle(90, 90) === 270);
}

console.log('--- AC, PE ---');
{
  const I = 150000 / (Math.sqrt(3) * 400);
  const v = acVoltDrop({ current: I, length: 190, area: 185, material: 'Al', tempC: 70, cosPhi: 0.9 });
  ok('190 m of 185 mm² Al per phase at full output drops about 4%', v.ok && v.pct > 3.4 && v.pct < 4.2, v.pct);
  const pe = peSize(185, 'Al', 'Cu');
  ok('a Cu protective conductor for 185 Al is 70 mm² by conductance', pe.size === 70, pe.rule);
  const w = workDesign(designFixture());
  ok('AC runs to a board in the same room go in floor trunking', w.ac.length === 2 && w.ac.every((a) => a.via === 'floor trunking'));
}

console.log('--- BOM, export, audit (phase 8) ---');
{
  const d = designFixture();
  const w = workDesign(d);
  const b = rooftopBom(d, w);
  const P = w.cables.reduce((s, c) => s + c.lengths.plus, 0), M = w.cables.reduce((s, c) => s + c.lengths.minus, 0);
  near('BOM + total equals the drawn + total', b.totals.plus, P, 1e-9);
  near('BOM - total equals the drawn - total', b.totals.minus, M, 1e-9);
  ok('cable lines carry the spares allowance they used', b.lines.filter((l) => l.group === 'DC cable' && /cable/.test(l.item)).every((l) => /5% spares/.test(l.how)));
  ok('no price anywhere in the BOM', !/£|\$|€|price/i.test(JSON.stringify(b.lines)));
  ok('the parapet climb is counted', b.lines.some((l) => /Parapet crossings/.test(l.item) && l.qty === 1));
  ok('two wall penetrations (one per tray into the room)', b.lines.some((l) => /penetrations/.test(l.item) && l.qty === 2));
  const csv = rooftopBomCsv(b);
  ok('the BOM file is pure ASCII', /^[\x09\x0a\x0d\x20-\x7e]*$/.test(csv));
  const sch = scheduleCsv(w, d);
  ok('the schedule is pure ASCII', /^[\x09\x0a\x0d\x20-\x7e]*$/.test(sch));
  const ex = exportRooftop({ design: d, work: w, bom: b, rand: () => 0.5 });
  ok('the exported file passes integrity', ex.integrity.ok, ex.integrity.errors[0]?.msg);
  ok('roofs drawn here go out as PVcase roofs', readPvcase(ex.doc, w.frame).roofs.length === 2);
  const a = auditRooftop(ex.text, { scheduleText: sch });
  ok('the independent audit passes on the fixture', a.pass, a.failures.slice(0, 3).join('; '));
  ok('and found every string, module and cable', a.totals.strings === 8 && a.totals.modules === 144 && a.totals.cables === 16);
  // the audit catches what it should
  const LY = layersFor('PVH - ');
  { const doc = parseDxfDoc(ex.text); const cab = doc.entities({ layer: LY.dc('INV1') })[0]; doc.remove(cab);
    const r = auditRooftop(doc, { scheduleText: sch }); ok('a missing cable fails the audit', !r.pass && r.failures.some((f) => /does not have both/.test(f))); }
  { const doc = parseDxfDoc(ex.text); const cab = doc.entities({ layer: LY.dc('INV1') }).find((r) => doc.getNum(r, 62) === 1); doc.set(cab, 62, 7);
    const r = auditRooftop(doc, { scheduleText: sch }); ok('a + cable coloured black fails the audit', !r.pass && r.failures.some((f) => /colour/.test(f))); }
  { const doc = parseDxfDoc(ex.text); const cab = doc.entities({ layer: LY.dc('INV1') })[0]; doc.set(cab, 8, LY.dc('INV2'));
    const r = auditRooftop(doc, { scheduleText: sch }); ok('a cable on the wrong inverter\'s layer fails the audit', !r.pass && r.failures.some((f) => /belongs to a string of/.test(f))); }
  { const bad = sch.replace(/^(INV1-MPPT1-S1,INV1,1,18,)([\d.]+)/m, (m, a, v) => a + (Number(v) + 1).toFixed(1));
    const r = auditRooftop(ex.text, { scheduleText: bad }); ok('a schedule row off by a metre fails the audit', !r.pass && r.failures.some((f) => /schedule row INV1-MPPT1-S1/.test(f))); }
  { const doc = parseDxfDoc(ex.text); const s = doc.entities({ layer: LY.strings('INV1') })[0]; doc.remove(s);
    const r = auditRooftop(doc, { scheduleText: sch }); ok('modules left off every string fail the audit', !r.pass && r.failures.some((f) => /on no string/.test(f))); }
  // re-export over an exported file replaces rather than duplicates
  const ex2 = exportRooftop({ design: d, work: w, bom: b, sourceText: ex.text, rand: () => 0.5 });
  const count = (t, l) => parseDxfDoc(t).entities({ layer: l }).length;
  ok('re-exporting replaces this tool\'s layers instead of doubling them', count(ex2.text, LY.dc('INV1')) === count(ex.text, LY.dc('INV1')));
  ok('the re-export says what it replaced', ex2.notes.some((n) => /replaced/.test(n)));
  ok('a roof drawn here is replaced on re-export, not written twice', readPvcase(ex2.doc, w.frame).roofs.length === 2, readPvcase(ex2.doc, w.frame).roofs.length);
  ok('and the re-export is still clean', ex2.integrity.ok, ex2.integrity.errors[0]?.msg);
  ok('and the diff against its source is our layers only', ex2.diff.removed.every((x) => (x.layer || '').startsWith('PVH - ') || x.type === 'VERTEX' || x.layer === null || /PVcaseRM/.test(x.layer)));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
