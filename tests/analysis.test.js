// Unit tests for analysis.js: node tests/analysis.test.js  (no dependencies)
// Every expected value is worked out by hand in the comments, so the test checks the arithmetic, not the code against itself.
const path = require('path');
const { spawnSync } = require('child_process');
const A = require(path.join(__dirname, '..', 'analysis.js'));

let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const near = (a, b) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) < 1e-9;
const same = (got, want, msg) => {
  const bad = Object.entries(want).filter(([k, v]) => Array.isArray(v) ? JSON.stringify(got[k]) !== JSON.stringify(v) : typeof v === 'number' ? !near(got[k], v) : got[k] !== v);
  check(!bad.length, `${msg}${bad.length ? ' (wrong: ' + bad.map(([k, v]) => `${k} ${got[k]} != ${v}`).join(', ') + ')' : ''}`);
};

// ---- summary ----

// n = 0: nothing to summarise. Every number is NaN (the page shows a dash), no outliers, no shape.
same(A.summary([]), { n: 0, mean: NaN, median: NaN, sd: NaN, min: NaN, q1: NaN, q3: NaN, max: NaN, iqr: NaN, outliers: [], shape: null }, 'n = 0');

// n = 1: [3.5]. Mean = median = 3.5. s needs n - 1 = 0 in the denominator, so it is undefined (NaN).
// Both halves are empty, so Q1 = Q3 = the value; IQR = 0. Too few to judge shape.
same(A.summary([3.5]), { n: 1, mean: 3.5, median: 3.5, sd: NaN, min: 3.5, q1: 3.5, q3: 3.5, max: 3.5, iqr: 0, outliers: [], shape: null }, 'n = 1');

// n = 2: [4.0, 3.0] (unsorted on purpose). Mean = 7 / 2 = 3.5, median = (3 + 4) / 2 = 3.5.
// Deviations -0.5 and 0.5, squares 0.25 + 0.25 = 0.5, divided by n - 1 = 1 gives 0.5, s = sqrt(0.5) = 0.70710678...
// Lower half [3.0] so Q1 = 3.0; upper half [4.0] so Q3 = 4.0; IQR = 1.
same(A.summary([4.0, 3.0]), { n: 2, mean: 3.5, median: 3.5, sd: Math.sqrt(0.5), min: 3, q1: 3, q3: 4, max: 4, iqr: 1, outliers: [], shape: null }, 'n = 2');

// Odd n = 5: [3.0, 3.3, 3.6, 3.9, 4.2]. Sum 18.0, mean 3.6, median 3.6 (middle value).
// Leaving out the median: lower half [3.0, 3.3] so Q1 = 3.15; upper half [3.9, 4.2] so Q3 = 4.05. IQR = 0.9.
// Fences: 3.15 - 1.35 = 1.80 and 4.05 + 1.35 = 5.40, so no outliers.
// Deviations -0.6, -0.3, 0, 0.3, 0.6; squares 0.36 + 0.09 + 0 + 0.09 + 0.36 = 0.90; / 4 = 0.225; s = sqrt(0.225) = 0.4743...
// Mean - median = 0, inside a tenth of s, so roughly symmetric.
same(A.summary([3.9, 3.0, 4.2, 3.3, 3.6]), { n: 5, mean: 3.6, median: 3.6, sd: Math.sqrt(0.225), min: 3, q1: 3.15, q3: 4.05, max: 4.2, iqr: 0.9, lowFence: 1.8, highFence: 5.4, outliers: [], shape: 'roughly symmetric' }, 'odd n = 5');

// Even n = 6: [2.5, 3.0, 3.5, 3.7, 4.0, 4.3]. Sum 21.0, mean 3.5. Median = (3.5 + 3.7) / 2 = 3.6.
// Lower half [2.5, 3.0, 3.5] so Q1 = 3.0; upper half [3.7, 4.0, 4.3] so Q3 = 4.0. IQR = 1.0. Fences 1.5 and 5.5, no outliers.
// Deviations -1, -0.5, 0, 0.2, 0.5, 0.8; squares 1 + 0.25 + 0 + 0.04 + 0.25 + 0.64 = 2.18; / 5 = 0.436; s = sqrt(0.436) = 0.6603...
// Mean - median = -0.1, and a tenth of s is 0.066, so -0.1 is further below: skewed left.
same(A.summary([2.5, 3.0, 3.5, 3.7, 4.0, 4.3]), { n: 6, mean: 3.5, median: 3.6, sd: Math.sqrt(0.436), q1: 3, q3: 4, iqr: 1, outliers: [], shape: 'skewed left' }, 'even n = 6');

// All equal: five 3.67s. Mean = median = 3.67, s = 0, IQR = 0, fences both 3.67, nothing outside them. Roughly symmetric.
same(A.summary([3.67, 3.67, 3.67, 3.67, 3.67]), { n: 5, mean: 3.67, median: 3.67, sd: 0, q1: 3.67, q3: 3.67, iqr: 0, outliers: [], shape: 'roughly symmetric' }, 'all values equal');

// With an outlier: [2.0, 3.6, 3.7, 3.8, 3.9, 4.0, 4.1]. n = 7, sum 25.1, mean 25.1 / 7 = 3.5857..., median 3.8.
// Lower half [2.0, 3.6, 3.7] so Q1 = 3.6; upper half [3.9, 4.0, 4.1] so Q3 = 4.0. IQR = 0.4.
// Low fence 3.6 - 0.6 = 3.0, high fence 4.0 + 0.6 = 4.6. 2.0 is below 3.0, so it is an outlier.
// Sum of squares: 4 + 12.96 + 13.69 + 14.44 + 15.21 + 16 + 16.81 = 93.11. Sxx = 93.11 - 25.1^2 / 7 = 93.11 - 90.00142857 = 3.10857143.
// s = sqrt(3.10857143 / 6) = 0.7198. Mean - median = -0.214, more than a tenth of s (0.072) below: skewed left.
same(A.summary([3.7, 2.0, 4.1, 3.6, 3.9, 3.8, 4.0]), { n: 7, mean: 25.1 / 7, median: 3.8, sd: Math.sqrt((93.11 - 25.1 ** 2 / 7) / 6), q1: 3.6, q3: 4.0, iqr: 0.4, lowFence: 3.0, highFence: 4.6, outliers: [2.0], shape: 'skewed left' }, 'set with an outlier');

// Mirror image: [3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 4.33]. Mean 25.63 / 7 = 3.6614, median 3.6. Gap +0.061.
// s: sum of squares 10.89 + 11.56 + 12.25 + 12.96 + 13.69 + 14.44 + 18.7489 = 94.5389; Sxx = 94.5389 - 25.63^2 / 7 = 0.69391; s = 0.3401.
// A tenth of s is 0.034 and the gap 0.061 is bigger: skewed right. Q1 3.4, Q3 3.8, IQR 0.4, high fence 4.4, so 4.33 is not an outlier.
same(A.summary([3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 4.33]), { mean: 25.63 / 7, median: 3.6, q1: 3.4, q3: 3.8, outliers: [], shape: 'skewed right' }, 'skewed right');

// Non-numbers are ignored, not counted as zeros.
same(A.summary([3, NaN, 4, undefined, null]), { n: 2, mean: 3.5 }, 'ignores values that are not numbers');

// fiveNum and median keep their old behaviour.
check(A.fiveNum([]) === null, 'fiveNum of nothing is null');
same(A.fiveNum([1, 2, 3, 4]), { min: 1, q1: 1.5, med: 2.5, q3: 3.5, max: 4 }, 'fiveNum n = 4: halves [1, 2] and [3, 4]');
check(near(A.median([5, 1, 3]), 3) && Number.isNaN(A.median([])), 'median');

// ---- floor ----
// [2.9, 3.0, 3.2, 3.33, 3.5, 4.0]: lowest 2.9. Below 3.00: only 2.9 (3.0 is not below), 1 of 6.
// Below 3.33: 2.9, 3.0, 3.2 (3.33 itself is not below), 3 of 6 = 0.5.
same(A.floor([3.5, 2.9, 3.0, 3.2, 3.33, 4.0]), { n: 6, lowest: 2.9, below300: 1, share300: 1 / 6, below333: 3, share333: 0.5 }, 'floor');
same(A.floor([]), { n: 0, lowest: NaN, below300: 0, share300: NaN, below333: 0, share333: NaN }, 'floor of nothing');

// ---- CSV and loading ----
const head = 'class_of,levels,gpa,weighted_gpa,saved_at,first_saved_at,grade_basis,source\n';
const csv = head
  + '2027,"CP,HON,ADV,ADV,CP,CP",3.9,4.05,2026-12-14 02:30:00,2026-12-14 02:20:00,term,1\n'
  + '2028,"CP,CP,CP,CP,CP,CP",3.5,3.5,2026-12-14 06:00:00,,term,\n'   // no first_saved_at: falls back to saved_at
  + 'broken,line\n'                                                     // wrong number of fields
  + '2029,"CP,CP,CP,CP,CP,CP",abc,3,2026-12-14 07:00:00,2026-12-14 07:00:00,term,1\n' // GPA not a number: dropped
  + '\n';
const read = A.readCSV(csv);
check(read.records.length === 3 && read.malformed === 1, `readCSV keeps 3 records and counts 1 malformed line (got ${read.records.length}, ${read.malformed})`);
check(read.records[0].levels === 'CP,HON,ADV,ADV,CP,CP', 'quoted commas stay inside the field');
const rows = A.load(read.records);
check(rows.length === 2, 'load drops a row whose GPA is not a number');
check(rows[1].t && rows[1].t.toISOString() === '2026-12-14T06:00:00.000Z' && rows[1].first === null, 'missing first_saved_at falls back to saved_at');
check(A.utc('not a date') === null && A.utc('') === null, 'unreadable times are null');
check(A.parseCSV('').length === 0 && A.parseCSV(head).length === 0, 'empty export and header-only export give no rows');

// ---- earlyLate ----
// Email at 02:14 UTC; the cutoff is 3 hours later, 05:14 UTC.
const mk = (u, time, src = '1', year = '2027', first = true) => ({ u, w: u, year, levels: ['CP'], src,
  first: first ? A.utc(time) : null, saved: A.utc(time), t: A.utc(time), i: 0 });
const early = [3.9, 4.0, 4.1, 3.8, 3.7].map((u, k) => mk(u, `2026-12-14 0${2 + (k % 3)}:3${k}:00`)); // 02:30 to 04:34, all early
const late = [3.4, 3.5, 3.6, 3.3, 3.2].map((u, k) => mk(u, `2026-12-14 1${k}:00:00`));             // 10:00 onwards, all late
const edge = mk(3.0, '2026-12-14 05:14:00');                                                          // exactly at the cutoff counts as early
const lateNoFirst = mk(2.5, '2026-12-15 12:00:00', '1', '2027', false);                               // no first_saved_at, saved_at is late
let el = A.earlyLate([...early, ...late, edge, lateNoFirst, mk(1.0, '2026-12-14 03:00:00', 'r')]);
// Early: 3.9, 4.0, 4.1, 3.8, 3.7, 3.0. Sum 22.5, n 6, mean 3.75. Median (3.8 + 3.9) / 2 = 3.85.
// Late: 3.4, 3.5, 3.6, 3.3, 3.2, 2.5. Sum 19.5, n 6, mean 3.25. Median (3.3 + 3.4) / 2 = 3.35.
// Difference late - early = -0.5. The ?s=r row is left out.
check(el.mode === 'time', 'fewer than 5 reminder responses: compares by time since the email');
same(el.early, { n: 6, mean: 3.75, median: 3.85 }, 'early group');
same(el.late, { n: 6, mean: 3.25, median: 3.35 }, 'late group (uses saved_at when first_saved_at is missing)');
check(near(el.diff, -0.5) && el.readable, 'difference -0.5, readable with 6 and 6');
// With 5 reminder responses (?s=2) it compares waves instead. Tag 1: the 5 early rows + edge = 6 rows, mean 3.75.
// Tag 2: 3.4, 3.5, 3.6, 3.3, 3.2 = 17.0 / 5 = 3.4. Difference -0.35.
el = A.earlyLate([...early, edge, ...late.map(r => ({ ...r, src: '2' }))]);
check(el.mode === 'wave' && el.early.n === 6 && el.late.n === 5 && near(el.diff, 3.4 - 3.75), 'with 5 reminder responses: compares tag 1 with tag 2');
el = A.earlyLate([...early, ...late.slice(0, 4)]);
check(!el.readable && el.late.n === 4, 'a group of 4 is not readable');
el = A.earlyLate([]);
check(el.early.n === 0 && el.late.n === 0 && !el.readable && Number.isNaN(el.diff), 'no rows: empty groups, no difference');

// Same groups whatever the viewer's time zone: run the grouping in two other zones and compare.
const script = `const A = require(${JSON.stringify(path.join(__dirname, '..', 'analysis.js'))});
  const rows = A.load(A.parseCSV(${JSON.stringify(head + early.concat(late, [edge]).map(r => `2027,CP,${r.u},${r.u},${r.t.toISOString().slice(0, 19).replace('T', ' ')},${r.t.toISOString().slice(0, 19).replace('T', ' ')},term,1`).join('\n'))}));
  const e = A.earlyLate(rows); console.log(JSON.stringify([e.early.n, e.late.n, e.early.mean, e.late.mean, new Date(2026, 11, 14).getTimezoneOffset()]));`;
const inZone = tz => JSON.parse(spawnSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: tz }, encoding: 'utf8' }).stdout);
const ny = inZone('America/New_York'), hk = inZone('Asia/Hong_Kong');
check(ny[4] !== hk[4], `the two runs really are in different zones (offsets ${ny[4]} and ${hk[4]} minutes)`);
check(JSON.stringify(ny.slice(0, 4)) === JSON.stringify(hk.slice(0, 4)) && ny[0] === 6 && ny[1] === 5, `earlyLate gives the same groups in New York and Hong Kong (${JSON.stringify(ny.slice(0, 4))})`);

// ---- classMix ----
// 10 rows: 2027 x4, 2028 x3, 2029 x2, 2030 x1, plus one unknown year that is left out of the shares.
const years = ['2027', '2027', '2027', '2027', '2028', '2028', '2028', '2029', '2029', '2030', '2031'].map(y => mk(3.5, '2026-12-14 03:00:00', '1', y));
let mix = A.classMix(years, null);
// Assumed equal: 25% each. 2027: 4 / 10 = 40%, +15 points. 2030: 1 / 10 = 10%, -15 points.
check(mix.assumed && mix.n === 10 && mix.unknown === 1, 'no class sizes: assumes four equal classes; 1 unknown year left out');
check(near(mix.years[0].diffPts, 15) && near(mix.years[3].diffPts, -15), '2027 is +15 points, 2030 is -15 points');
// Authors' classes 2027 + 2028: 7 / 10 = 70% against 50%, +20 points.
check(near(mix.authors.diffPts, 20), "the authors' classes together are +20 points");
// Real sizes 100, 100, 50, 50 (total 300): school shares 1/3, 1/3, 1/6, 1/6. 2029: 20% - 16.67% = +3.33 points.
mix = A.classMix(years, { 2027: '100', 2028: 100, 2029: 50, 2030: 50 });
check(!mix.assumed && near(mix.years[2].diffPts, 100 * (0.2 - 50 / 300)), 'entered class sizes give the school shares');
check(A.classMix(years, { 2027: 100, 2028: '', 2029: 50, 2030: 50 }).assumed, 'a blank class size falls back to equal classes');
check(A.classMix(years, { 2027: 100, 2028: 0, 2029: 50, 2030: 50 }).assumed, 'a zero class size falls back to equal classes');

// ---- sensitivity ----
// Five new responses inside 40 seconds are a burst; two identical records 2 minutes apart are flagged too.
const t = s => `2026-12-14 03:00:${String(s).padStart(2, '0')}`;
const burst = [3.0, 3.2, 3.4, 3.6, 3.8].map((u, k) => mk(u, t(k * 10)));
const quiet = [4.0, 4.2].map((u, k) => mk(u, `2026-12-14 0${5 + k}:00:00`));
const twinA = { ...mk(3.9, '2026-12-14 08:00:00'), year: '2028', levels: ['ADV'] }, twinB = { ...mk(3.9, '2026-12-14 08:02:00'), year: '2028', levels: ['ADV'] };
const all = [...burst, ...quiet, twinA, twinB].map((r, i) => ({ ...r, i }));
const sens = A.sensitivity(all);
// All 9: 3.0 + 3.2 + 3.4 + 3.6 + 3.8 + 4.0 + 4.2 + 3.9 + 3.9 = 33.0, mean 3.6667. Kept: only 4.0 and 4.2, mean 4.1. Removed 7.
check(sens.removed === 7 && near(sens.all.mean, 33 / 9) && near(sens.kept.mean, 4.1) && near(sens.diffMean, 4.1 - 33 / 9), 'sensitivity removes the 5 burst rows and the 2 identical records');
const fl = A.findFlags(all);
check(fl.bursts.length === 1 && fl.bursts[0].n === 5 && fl.twins.length === 1, 'findFlags finds one burst of 5 and one identical pair');
check(all.every(r => !('flags' in r)), 'findFlags does not change the rows');
check(A.sensitivity([]).removed === 0 && A.sensitivity([]).all.n === 0, 'sensitivity of nothing');

// ---- reference ----
// Rows 3.5 and 4.0: mean 3.75. Reference 3.40 gives 3.75 - 3.40 = +0.35.
const two = [mk(3.5, t(0)), mk(4.0, t(1))];
same(A.reference(two, '3.40'), { entered: true, valid: true, ref: 3.4, mean: 3.75, diff: 0.35 }, 'reference difference');
check(!A.reference(two, '').entered && !A.reference(two, null).entered, 'no reference entered');
check(!A.reference(two, 5).valid && !A.reference(two, -1).valid && !A.reference(two, 'abc').valid, 'a reference outside 0 to 4.33 is not used');

// ---- responseRate ----
same(A.responseRate(47, 350), { valid: true, rate: 47 / 350 }, 'response rate 47 of 350');
check(!A.responseRate(47, 0).valid && !A.responseRate(47, '').valid && A.responseRate(47, 40).reason === 'smaller', 'school size blank, 0, or smaller than n is not used');

// ---- verdicts ----
// Floor: 10+ responses and fewer than 5% below 3.00 points to a mean that is too high.
const top = Array.from({ length: 12 }, (_, k) => mk(3.3 + 0.08 * k, `2026-12-14 0${3 + (k % 2) * 5}:${String(k).padStart(2, '0')}:00`));
let v = A.verdicts(top, {});
check(v.floor === 'supports' && v.strongest === 'floor', 'top-heavy set: the floor is the strongest sign');
v = A.verdicts(top, { refMean: 3.2 });
check(v.reference === 'supports' && v.strongest === 'reference', 'a lower reference mean is a stronger sign than the floor');
const spread = Array.from({ length: 12 }, (_, k) => mk(2.2 + 0.15 * k, '2026-12-14 03:00:00'));
v = A.verdicts(spread, {});
check(v.floor === 'none' && v.direction === 'none', 'a set with low GPAs present shows no clear sign');
check(A.verdicts([], {}).direction === 'none' && A.verdicts([], {}).floor === 'unclear', 'no rows: nothing to read');

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all passed');
