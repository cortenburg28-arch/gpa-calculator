// Browser test: node tests/dashboard.test.js  (needs php with pdo_sqlite and the playwright package)
// Serves a temp copy with a seeded database and a test key, so the real data/ folder is never touched.
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpa-dash-'));
fs.mkdirSync(path.join(dir, 'data'));
for (const f of ['dashboard.html', 'save.php', 'export.php']) fs.copyFileSync(path.join(root, f), path.join(dir, f));
const KEY = 'test-key-0123456789abcdef';
const PORT = 8000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;

let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Rows: [first_saved_at offset in seconds, class_of, levels, gpa, weighted, source, edited seconds later]
const L = 'CP,CP,HON,HON,ADV,ADV';
const rows = [
  [0, '2027', L, 3.9, 4.05, '1'], [3600, '2028', L, 3.5, 3.65, '1'], [7200, '2027', L, 3.7, 3.85, '1', 900],
  [10800, '2029', 'CP,CP,CP,CP,CP,CP', 3.0, 3.0, '1'], [14400, '2030', L, 3.33, 3.48, '1'],
  // a burst: five new responses inside 30 seconds
  [20000, '2027', L, 4.0, 4.15, '1'], [20005, '2027', L, 3.8, 3.95, '1'], [20010, '2028', L, 3.6, 3.75, '1'],
  [20020, '2027', L, 4.1, 4.25, '1'], [20030, '2029', L, 3.4, 3.55, '1'],
  // two identical records two minutes apart
  [30000, '2028', 'ADV,ADV,ADV,ADV,ADV,ADV', 4.2, 4.5, '2'], [30120, '2028', 'ADV,ADV,ADV,ADV,ADV,ADV', 4.2, 4.5, '2'],
  // reminder wave and an untagged response
  [40000, '2030', L, 2.9, 3.05, '2'], [50000, '2027', L, 3.95, 4.1, ''],
];
const seed = `
$db = new PDO('sqlite:${dir}/data/gpa.sqlite');
$db->exec('CREATE TABLE results (id TEXT PRIMARY KEY, class_of TEXT, levels TEXT, gpa REAL, weighted_gpa REAL, saved_at TEXT, first_saved_at TEXT, grade_basis TEXT, source TEXT)');
$rows = json_decode('${JSON.stringify(rows)}', true);
$t0 = strtotime('2026-12-14 02:00:00 UTC');
$st = $db->prepare('INSERT INTO results VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
foreach ($rows as $i => $r) {
  $first = gmdate('Y-m-d H:i:s', $t0 + $r[0]);
  $saved = gmdate('Y-m-d H:i:s', $t0 + $r[0] + ($r[6] ?? 0));
  $st->execute([sprintf('%08x-0000-4000-8000-%012x', $i, $i), $r[1], $r[2], $r[3], $r[4], $saved, $first, 'term', $r[5] === '' ? null : $r[5]]);
}`;

(async () => {
  const server = spawn('php', ['-S', `127.0.0.1:${PORT}`, '-t', dir], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/dashboard.html'); break; } catch { await sleep(100); } }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    // The wrong-key requests are refused on purpose; the browser logs those 403s as errors, so they don't count.
    page.on('console', m => { if (m.type() === 'error' && !m.text().includes('403')) errors.push(m.text()); });
    page.on('pageerror', e => errors.push(e.message));

    // No key file on the server yet: the export is off, so any key is refused.
    await page.goto(BASE + '/dashboard.html');
    check(await page.isVisible('#gate') && !(await page.isVisible('#dash')), 'asks for the key first');
    await page.fill('#key', KEY); await page.click('#keyform button');
    await page.waitForFunction(() => document.getElementById('error').textContent.length > 0);
    check((await page.textContent('#error')).includes('Wrong key'), 'export turned off: shows the wrong-key message');

    // Key file present but no database yet: empty dashboard, no errors.
    fs.writeFileSync(path.join(dir, 'data/export_key.txt'), KEY + '\n');
    await page.fill('#key', KEY); await page.click('#keyform button');
    await page.waitForSelector('#dash:not([hidden])');
    check((await page.textContent('#kpis')).includes('0responses'), 'empty database shows 0 responses');
    check((await page.textContent('#fivenum')).includes('No responses yet'), 'empty database has no summary');

    // Seeded database.
    execFileSync('php', ['-r', seed]);
    await page.click('#refresh'); await sleep(400);
    const kpis = await page.textContent('#kpis');
    const u = rows.map(r => r[3]), n = u.length, mean = u.reduce((s, x) => s + x, 0) / n;
    check(kpis.includes(`${n}responses`), `counts ${n} responses`);
    check(kpis.includes(`${mean.toFixed(2)}mean unweighted`), `mean unweighted is ${mean.toFixed(2)}`);
    check(kpis.includes(`${(100 * n / 350).toFixed(1)}%`), 'response rate uses the school size');
    await page.fill('#pop', '100'); await sleep(100);
    check((await page.textContent('#kpis')).includes(`${(100 * n / 100).toFixed(1)}%`), 'changing school size updates the response rate');

    const sorted = [...u].sort((a, b) => a - b), med = (sorted[6] + sorted[7]) / 2;
    check(kpis.includes(`${med.toFixed(2)}median unweighted`), `median unweighted is ${med.toFixed(2)}`);
    // n = 14: lower half is the 7 smallest, upper half the 7 largest; Q1 and Q3 are their medians.
    check((await page.textContent('#fivenum')).includes(`Q1 ${sorted[3].toFixed(2)}`) && (await page.textContent('#fivenum')).includes(`Q3 ${sorted[10].toFixed(2)}`), 'quartiles use the textbook halves');

    const flags = await page.textContent('#flags');
    check(flags.includes('Burst:') && flags.includes('5 new responses'), 'flags the burst of 5 responses inside a minute');
    check(flags.includes('Identical records:') && flags.includes('4.20'), 'flags the two identical records');
    check(flags.includes('1 response was changed'), 'notes the edited response');
    check(flags.includes('1 response has no link tag'), 'notes the untagged response');
    check(await page.$$eval('#raw tr.flagged', t => t.length) === 7, 'highlights the 7 flagged rows in the table');
    check(await page.$$eval('#raw tr', t => t.length) === n + 1, 'lists every response');

    const waves = await page.textContent('#waves');
    const w = waves.replace(/\s/g, '');
    check(w.includes('Firstemail10') && w.includes('Reminder3') && w.includes('Notag1'), 'counts by wave: 10 first email, 3 reminder, 1 untagged');
    const years = (await page.textContent('#years')).replace(/\s/g, '');
    check(years.includes('Classof20276') && years.includes('+18pts'), 'class of 2027: 6 responses, 18 points over 25%');
    check(await page.$$eval('#timeline circle', c => c.length) === n, 'timeline has a point per response');
    check(await page.$$eval('#hist rect', r => r.length) > 0, 'histogram drawn');

    // Download gives the same CSV.
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    check(csv.split('\n').filter(Boolean).length === n + 1 && !csv.includes('00000000-0000'), 'download has every row and no browser ids');

    // Forget key returns to the gate and clears it from the tab.
    await page.click('#forget');
    check(await page.isVisible('#gate') && await page.evaluate(() => !sessionStorage.getItem('gpa-dashboard-key')), 'forget key clears it');
    // A wrong key is refused.
    await page.fill('#key', 'not-the-key-0000000000'); await page.click('#keyform button');
    await page.waitForFunction(() => document.getElementById('error').textContent.length > 0);
    check(!(await page.isVisible('#dash')), 'wrong key shows nothing');

    check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  } finally {
    await browser.close(); server.kill(); fs.rmSync(dir, { recursive: true, force: true });
  }
  if (failed) { console.log(`${failed} failed`); process.exit(1); }
  console.log('all passed');
})().catch(e => { console.error(e); process.exit(1); });
