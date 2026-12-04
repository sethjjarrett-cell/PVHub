/* The .xlsx writer (src/xlsx.js) and the string sizing workbook built on it. Structure only:
   recalculation is checked by hand in LibreOffice (see CLAUDE.md). */
import { unzipSync, strFromU8 } from 'fflate';
import { Workbook, validName, colName, calcRow, inputRow, calcHeader } from '../src/xlsx.js';
import { stringWorkbook } from '../src/stringWorkbook.js';
import { sizeStrings } from '../src/stringSizing.js';

let pass = 0, fail = 0;
const ok = (n, c, got) => { if (c) { pass++; console.log(`  PASS ${n}`); }
  else { fail++; console.log(`  FAIL ${n}` + (got !== undefined ? `  got ${got}` : '')); } };

console.log('--- names and columns ---');
ok('A, Z, AA, AZ, BA', [0, 25, 26, 51, 52].map(colName).join() === 'A,Z,AA,AZ,BA');
ok('Voc, I_design and N_max are valid names', ['Voc', 'I_design', 'N_max', 'bVmp_used'].every(validName));
ok('names that read as cells are refused (R20, N1, AB12)', !['R20', 'N1', 'AB12', 'R', 'C', 'R1C1'].some(validName));
ok('names with spaces or a leading digit are refused', !['V oc', '2x'].some(validName));

console.log('--- a workbook ---');
const wb = new Workbook({ title: 'test' });
const sh = wb.sheet('Calc');
inputRow(sh, { item: 'Isc', v: 14.65, unit: 'A', name: 'Isc' });
calcHeader(sh, 'Design current');
calcRow(sh, { item: 'I design', f: 'Isc*1.25', tool: 18.3125, name: 'I_design' });
let threw = false; try { sh.define('Isc', 1); } catch { threw = true; }
ok('a name used twice is refused', threw);
threw = false; try { wb.sheet('bad/name'); } catch { threw = true; }
ok('a sheet name Excel refuses is refused', threw);
const files = unzipSync(wb.toBytes());
const names = Object.keys(files);
ok('the package has its parts', ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/_rels/workbook.xml.rels'].every((n) => names.includes(n)));
const wbx = strFromU8(files['xl/workbook.xml']);
ok('defined names point at absolute cells', wbx.includes('<definedName name="Isc">\'Calc\'!$B$1</definedName>'));
ok('Excel is told to recalculate on opening', wbx.includes('fullCalcOnLoad="1"'));
const s1 = strFromU8(files['xl/worksheets/sheet1.xml']);
ok('formulas are written with their cached value', /<f>Isc\*1\.25<\/f><v>18\.3125<\/v>/.test(s1));
ok('a check cell compares Excel against PVhub', /ABS\(B4-C4\)/.test(s1));
ok('text is escaped', !/<t[^>]*>[^<]*&(?!amp;|lt;|gt;|quot;)/.test(s1));

console.log('--- the string sizing workbook ---');
const c = { mod: { voc: 51.81, vmp: 43.02, isc: 14.65, imp: 13.91, pmax: 595, bVoc: -0.25, bVmp: -0.29, gPmax: -0.34, aIsc: 0.05, vSysMax: 1000, vmpNoct: null, noct: null, cells: null, ideality: null },
  inv: { vMax: 1100, fpHi: 850, fpLo: 550, trackLo: 180, vStart: 200, iMppt: 48, connMax: 3, nMppt: 7, acKva: 150 },
  tSrc: [{ name: 'A', lo: -6, hi: 31 }, { name: 'B', lo: -3, hi: 35 }], siteT: { riseIdx: 0, margin: 3 }, frameP: 2, nSel: null };
const r = sizeStrings(c);
const sw = unzipSync(stringWorkbook({ ...c, r }).toBytes());
const sx = strFromU8(sw['xl/worksheets/sheet2.xml']);
const wx = strFromU8(sw['xl/workbook.xml']);
ok('N_max rounds down in the formula', sx.includes('<f>INT(V_ceiling/Voc_cold)</f>'));
ok('N_min rounds up', sx.includes('<f>ROUNDUP(V_fp_lo/Vmp_hot,0)</f>'));
ok('the temperature extremes are MIN and MAX, never an average', /<f>MIN\(B\d+:B\d+\)<\/f>/.test(sx) && /<f>MAX\(C\d+:C\d+\)<\/f>/.test(sx) && !/AVERAGE/.test(sx));
ok("the cached N_max is PVhub's", new RegExp(`<f>INT\\(V_ceiling/Voc_cold\\)</f><v>${r.nMax}</v>`).test(sx));
ok('every input the formulas use is a defined name', ['Voc', 'Vmp', 'bVoc', 'V_inv_max', 'V_fp_lo', 'T_rise', 'Margin', 'Frame_P'].every((n) => wx.includes(`name="${n}"`)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
