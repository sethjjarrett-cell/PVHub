/* Finding a table, a row and a value in a standard's PDF text (src/standardFind.js).
   Synthetic pages in the shape pdf.js returns: no standard's text is in this repository. */
import { numberForms, findTablePage, locateCells, wantFromBracket, lines } from '../src/standardFind.js';

let pass = 0, fail = 0;
const ok = (n, c, got) => { if (c) { pass++; console.log(`  PASS ${n}`); }
  else { fail++; console.log(`  FAIL ${n}` + (got !== undefined ? `  got ${got}` : '')); } };

/* a line of items at height y, one item per cell, x positions as given */
const row = (y, cells) => cells.map(([x, str]) => ({ str, x, y, w: str.length * 4.5, h: 9 }));
const contents = [...row(780, [[60, 'CONTENTS']]), ...row(760, [[60, 'Table B.52.14 – Correction factor for ambient air temperatures ........ 47']]),
  ...row(746, [[60, 'Table B.52.15 – Correction factor for ground temperatures ........ 48']])];
const prose = [...row(700, [[60, 'The factors of Table B.52.14 apply to cables in free air; see 5.2.']])];
const table14 = [
  ...row(760, [[60, 'Table B.52.14 – Correction factor for ambient air temperatures other than 30 °C']]),
  ...row(740, [[60, 'Ambient temperature'], [200, 'PVC'], [300, 'XLPE and EPR']]),
  ...row(726, [[60, '30'], [200, '1,00'], [300, '1,00']]),
  ...row(712, [[60, '35'], [200, '0,94'], [300, '0,96']]),
  ...row(698, [[60, '40'], [200, '0,87'], [300, '0,91']]),
  ...row(684, [[60, '45'], [200, '0,91'], [300, '0,91']]),
];
const pages = [contents, prose, table14];

console.log('--- number forms ---');
ok('0.96 is searched as 0,96 and 0.96', numberForms(0.96).includes('0,96') && numberForms(0.96).includes('0.96'));
ok('1 is also searched as 1,00', numberForms(1).includes('1,00'));
ok('a size of 6 is not turned into 6,0 only', numberForms(6).includes('6'));

console.log('--- the page ---');
const f = findTablePage(pages, { find: ['B.52.14'] }, [35, 0.96, 40, 0.91]);
ok('the table page is found, not the contents list or the sentence citing it', f.page === 2, f.page);
ok('it says how it found it', /table caption on page 3/.test(f.why), f.why);
const none = findTablePage(pages, { find: ['B.52.99'] }, []);
ok('a table that is not in the PDF is reported, not guessed', none.page === null && /not found/.test(none.why));
const b19 = findTablePage([[...row(760, [[60, 'Table B.52.19A – ducts']])], [...row(760, [[60, 'Table B.52.19 – something else']])]], { find: ['B.52.19A'] }, []);
ok('B.52.19A is not mistaken for B.52.19', b19.page === 0, b19.page);

console.log('--- the cells ---');
const one = locateCells(table14, [{ key: 35, value: 0.96 }], { colHint: ['XLPE'] });
ok('the row and the value are found', one.ok && one.rows[0].valueBoxes.length === 1);
ok('the value boxed is in the XLPE column', one.rows[0].valueBoxes[0].x === 300);
const interp = locateCells(table14, [{ key: 35, value: 0.96 }, { key: 40, value: 0.91 }], { colHint: ['XLPE'] });
ok('an interpolation marks both rows', interp.ok && interp.rows.length === 2 && interp.rows.every((r) => r.keyBox));
const dup = locateCells(table14, [{ key: 45, value: 0.91 }], { colHint: ['XLPE'] });
ok('where a row reads the same value twice, the column header decides', dup.rows[0].valueBoxes.length === 1 && dup.rows[0].valueBoxes[0].x === 300 && /under column/.test(dup.rows[0].note), dup.rows[0].note);
const dupNoHint = locateCells(table14, [{ key: 45, value: 0.91 }]);
ok('without a header to go on, both are marked and it says so', dupNoHint.rows[0].valueBoxes.length === 2 && /all are marked/.test(dupNoHint.rows[0].note));
const wrong = locateCells(table14, [{ key: 35, value: 0.95 }]);
ok('a value not on its row is reported, not boxed somewhere near', !wrong.ok && /is not on it/.test(wrong.rows[0].note) && wrong.rows[0].valueBoxes.length === 0);
const noRow = locateCells(table14, [{ key: 33, value: 0.97 }]);
ok('a row that is not on the page is reported', !noRow.ok && /No row starting 33/.test(noRow.rows[0].note));
ok('a value in the caption is never taken as a row', locateCells(table14, [{ key: 30, value: 1 }]).rows[0].keyBox.y === 726);

console.log('--- brackets ---');
ok('an exact lookup asks for one row', wantFromBracket({ value: 0.96, lo: [35, 0.96], hi: [35, 0.96] }).length === 1);
ok('an interpolation asks for both', wantFromBracket({ value: 0.935, lo: [35, 0.96], hi: [40, 0.91] }).length === 2);
ok('a constant 1 asks for nothing', wantFromBracket({ value: 1, lo: null, hi: null }).length === 0);
ok('lines group items by baseline', lines(table14).length === 6);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
