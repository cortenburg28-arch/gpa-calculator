// Shared by tests/dashboard.test.js and tests/screenshots.js: two seeded datasets and a throwaway server.
// Everything runs in a temp folder with a test key, so the real data/ folder and the real key are never touched.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const root = path.join(__dirname, '..');
const KEY = 'test-key-0123456789abcdef';
const EMAIL = Date.parse('2026-12-14T02:14:00Z');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// A small deterministic random number generator, so both datasets are the same on every run.
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const BONUS = { CP: 0, HON: 0.15, ADV: 0.30 };
const weighted = (u, levels) => +(u + levels.reduce((s, l) => s + BONUS[l], 0) / 6).toFixed(2);
const LEVELSETS = [
  ['CP', 'CP', 'HON', 'HON', 'ADV', 'ADV'], ['CP', 'HON', 'HON', 'ADV', 'ADV', 'ADV'], ['CP', 'CP', 'CP', 'HON', 'HON', 'ADV'],
  ['HON', 'HON', 'ADV', 'ADV', 'ADV', 'ADV'], ['CP', 'CP', 'CP', 'CP', 'HON', 'HON'],
];

// Row: { at: seconds after the email (first save), year, levels, u, w, src ('' = untagged), edit: seconds later }
// Dataset "ours": 49 responses (47 from the email, 2 from the random follow-up), top-heavy, none below 3.25, early responders a little higher, our classes over-represented,
// one burst of 5, one identical pair, two untagged, one edited, and three students with no Advanced course (a group under 5).
function topHeavy() {
  const r = rng(7), n = 47, rows = [];
  const us = Array.from({ length: n }, (_, k) => +(4.33 - 1.08 * ((k + 0.5) / n) ** 1.6).toFixed(2)); // 4.32 down to 3.25
  const order = us.map((u, k) => [k + (r() - 0.5) * 30, u]).sort((a, b) => a[0] - b[0]).map(x => x[1]); // mostly high first
  const years = [...Array(18).fill('2027'), ...Array(14).fill('2028'), ...Array(8).fill('2029'), ...Array(7).fill('2030')];
  for (let k = 0; k < n; k++) {
    const at = k < 30 ? 60 + k * 330 : 3 * 3600 + 600 + (k - 30) * 13000;   // 30 within 3 hours, 17 spread over two days
    const levels = k % 16 === 5 ? ['CP', 'CP', 'CP', 'HON', 'HON', 'HON'] : LEVELSETS[k % LEVELSETS.length];
    rows.push({ at, year: years[(k * 7) % n], levels, u: order[k], src: k === 40 || k === 44 ? '' : '1', edit: k === 3 ? 900 : 0 });
  }
  // A burst: rows 10 to 14 within 40 seconds.
  for (let k = 10; k <= 14; k++) rows[k].at = rows[10].at + (k - 10) * 10;
  // Identical records two minutes apart.
  Object.assign(rows[20], { year: '2028', levels: LEVELSETS[1], u: 3.9 }); Object.assign(rows[21], { year: '2028', levels: LEVELSETS[1], u: 3.9, at: rows[20].at + 120 });
  // Two responses from the random-sample link (?s=r): a group under 5, which Print and Present must mask.
  rows.push({ at: 2 * 86400 + 3600, year: '2029', levels: LEVELSETS[0], u: 3.5, src: 'r' }, { at: 2 * 86400 + 7200, year: '2030', levels: LEVELSETS[2], u: 3.8, src: 'r' });
  rows.forEach(x => { x.w = weighted(x.u, x.levels); });
  return rows;
}

// Dataset "symmetric": 40 responses centered near 3.10 with low GPAs present, even class mix, and 8 reminder responses
// (?s=2) whose GPAs are higher than the first wave's, so the early/late check points the other way.
function symmetric() {
  const n = 40, rows = [];
  const z = k => { const p = (k + 0.5) / n; return Math.sign(p - 0.5) * Math.sqrt(-1.6 * Math.log(1 - (2 * p - 1) ** 2)); }; // rough normal quantiles
  const us = Array.from({ length: n }, (_, k) => +Math.min(4.33, Math.max(0, 3.1 + 0.5 * z(k))).toFixed(2));
  const years = ['2027', '2028', '2029', '2030'];
  for (let k = 0; k < n; k++) {
    const late = k >= 30;  // the 8 reminder responses take the highest GPAs, plus 2 more untagged-free late ones
    const u = late ? us[k] : us[(k * 13) % 30];
    rows.push({ at: late ? 2 * 86400 + (k - 30) * 2000 : 120 + k * 900, year: years[k % 4], levels: LEVELSETS[(k * 3) % LEVELSETS.length], u, src: late && k < 38 ? '2' : '1' });
  }
  rows.forEach(x => { x.w = weighted(x.u, x.levels); });
  return rows;
}

function seedScript(dir, rows) {
  return `
$db = new PDO('sqlite:${dir}/data/gpa.sqlite');
$db->exec('DROP TABLE IF EXISTS results');
$db->exec('CREATE TABLE results (id TEXT PRIMARY KEY, class_of TEXT, levels TEXT, gpa REAL, weighted_gpa REAL, saved_at TEXT, first_saved_at TEXT, grade_basis TEXT, source TEXT)');
$rows = json_decode(base64_decode('${Buffer.from(JSON.stringify(rows)).toString('base64')}'), true);
$st = $db->prepare('INSERT INTO results VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
foreach ($rows as $i => $r) {
  $t = ${EMAIL / 1000} + $r['at'];
  $st->execute([sprintf('%08x-0000-4000-8000-%012x', $i, $i), $r['year'], implode(',', $r['levels']), $r['u'], $r['w'],
    gmdate('Y-m-d H:i:s', $t + ($r['edit'] ?? 0)), gmdate('Y-m-d H:i:s', $t), 'term', $r['src'] === '' ? null : $r['src']]);
}`;
}

// Starts php -S on a temp copy of the dashboard files. seed(rows) replaces the database; keyOn() writes the test key.
async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpa-report-'));
  fs.mkdirSync(path.join(dir, 'data'));
  for (const f of ['dashboard.html', 'analysis.js', 'report.js', 'save.php', 'export.php']) fs.copyFileSync(path.join(root, f), path.join(dir, f));
  const port = 8000 + Math.floor(Math.random() * 1000);
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', dir], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/dashboard.html'); break; } catch { await sleep(100); } }
  return {
    dir, base,
    keyOn: () => fs.writeFileSync(path.join(dir, 'data/export_key.txt'), KEY + '\n'),
    seed: rows => execFileSync('php', ['-r', seedScript(dir, rows)]),
    clear: () => fs.rmSync(path.join(dir, 'data/gpa.sqlite'), { force: true }),
    stop: () => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

// The same rows as dashboard.html would read them, for computing expected values with analysis.js in node.
function asRecords(rows) {
  const g = s => new Date(s * 1000).toISOString().slice(0, 19).replace('T', ' ');
  return rows.map(r => ({ class_of: r.year, levels: r.levels.join(','), gpa: String(r.u), weighted_gpa: String(r.w),
    saved_at: g(EMAIL / 1000 + r.at + (r.edit || 0)), first_saved_at: g(EMAIL / 1000 + r.at), grade_basis: 'term', source: r.src }));
}

module.exports = { KEY, topHeavy, symmetric, startServer, asRecords, sleep };
