// Security pass for the survey report: node tests/security.test.js  (needs php with pdo_sqlite and the playwright package; uses pdftotext if installed)
// Runs on a temp copy with a test key (tests/report-fixtures.js), so the real data/ folder and the real key are never touched.
// Hostile rows go straight into SQLite, past save.php's checks, so every text column the export carries holds HTML and script.
// FAIL is a defect to fix in this PR. OPEN is a known issue that can't be fixed without touching export.php (out of scope); it is reported, not counted.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const F = require('./report-fixtures.js');

const root = path.join(__dirname, '..');
let failed = 0, open = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const known = (ok, msg) => { console.log(`${ok ? 'PASS' : 'OPEN'} ${msg}`); if (!ok) open++; };
const KEYNAME = 'gpa-dashboard-key';
const EMAIL = Date.parse('2026-12-14T02:14:00Z') / 1000;
const ts = s => new Date((EMAIL + s) * 1000).toISOString().slice(0, 19).replace('T', ' ');

// A payload per column: breaks out of attributes, adds an image with a handler, a script, and an image on another origin.
const P = col => `"><img src=x id=xss-${col} onerror="window.__xss='${col}'"><script id=xss-s-${col}>window.__xss='${col}'</script><img src="https://example.invalid/${col}">'&amp;`;
const EXTRA = 'note<img src=x id=xss-header onerror=window.__xss=1>';   // an extra column whose name is HTML

// 12 early responses and 3 late ones (a group under 5), plus one hostile row per text column.
function hostileRows() {
  const L = 'CP,CP,HON,HON,ADV,ADV', rows = [];
  for (let k = 0; k < 12; k++) { const u = +(3.9 - k * 0.03).toFixed(2); rows.push({ class_of: '2027', levels: L, gpa: u, weighted_gpa: +(u + 0.15).toFixed(2), at: 300 + k * 600, source: '1' }); }
  [3.11, 3.37, 3.53].forEach((u, k) => rows.push({ class_of: '2029', levels: L, gpa: u, weighted_gpa: +(u + 0.15).toFixed(2), at: 5 * 3600 + k * 600, source: '1' }));
  const ok = (over, at) => ({ class_of: '2028', levels: L, gpa: 3.6, weighted_gpa: 3.75, at, source: '1', ...over });
  rows.push(ok({ class_of: P('class_of') }, 7300), ok({ levels: `CP,HON,${P('levels')},CP,CP,CP` }, 7400), ok({ source: P('source') }, 7500),
    ok({ grade_basis: P('grade_basis') }, 7600), ok({ first_saved_at: P('first_saved_at') }, 7700), ok({ saved_at: P('saved_at') }, 7800),
    ok({ weighted_gpa: P('weighted_gpa') }, 7900), ok({ gpa: P('gpa') }, 8000), ok({ extra: P('extra') }, 8100));
  return rows.map((r, i) => ({ id: P('id') + i, grade_basis: 'term', extra: '', ...r,
    first_saved_at: r.first_saved_at ?? ts(r.at), saved_at: r.saved_at ?? ts(r.at) }));
}
function seedHostile(dir) {
  const json = Buffer.from(JSON.stringify(hostileRows())).toString('base64');
  execFileSync('php', ['-r', `
$db = new PDO('sqlite:${dir}/data/gpa.sqlite');
$db->exec('DROP TABLE IF EXISTS results');
$db->exec('CREATE TABLE results (id TEXT PRIMARY KEY, class_of TEXT, levels TEXT, gpa REAL, weighted_gpa REAL, saved_at TEXT, first_saved_at TEXT, grade_basis TEXT, source TEXT, "${EXTRA}" TEXT)');
$st = $db->prepare('INSERT INTO results VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
foreach (json_decode(base64_decode('${json}'), true) as $r)
  $st->execute([$r['id'], $r['class_of'], $r['levels'], $r['gpa'], $r['weighted_gpa'], $r['saved_at'], $r['first_saved_at'], $r['grade_basis'], $r['source'], $r['extra']]);`]);
}

// Nothing from a payload became an element or ran.
const injected = page => page.evaluate(() => ({
  ids: [...document.querySelectorAll('[id^="xss-"]')].map(e => e.id), imgs: document.images.length,
  scripts: document.scripts.length, ran: window.__xss === undefined ? null : String(window.__xss),
}));
const clean = r => !r.ids.length && r.imgs === 0 && r.scripts === 2 && r.ran === null;

// Accessible text (aria-label, title, desc) that gives a mean or median for a group under 5.
const smallGroupLeaks = page => page.$$eval('#report [aria-label], #report title, #report desc', es => es
  .map(e => e.getAttribute('aria-label') || e.textContent || '')
  .flatMap(t => [...t.matchAll(/([^:;.]+?), (\d+) responses?, (median|mean) [\d.]+/g)].filter(m => +m[2] > 0 && +m[2] < 5).map(m => m[0].trim())));

function pdfText(file) {
  try { return execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }); } catch { return null; }
}
// Every stream inflated, so alt text in a tagged PDF can be searched.
function pdfRaw(file) {
  const zlib = require('zlib'), buf = fs.readFileSync(file);
  let out = buf.toString('latin1'), at = 0;
  while ((at = buf.indexOf('stream', at)) !== -1) {
    let s = at + 6; if (buf[s] === 13) s++; if (buf[s] === 10) s++;
    const e = buf.indexOf('endstream', s); if (e === -1) break;
    try { out += zlib.inflateSync(buf.subarray(s, e)).toString('latin1'); } catch { /* not deflated */ }
    at = e + 9;
  }
  return out;
}

(async () => {
  const srv = await F.startServer();
  const browser = await chromium.launch();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpa-sec-'));
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const requests = [], consoleLines = [];
    page.on('request', r => requests.push(r.url()));
    page.on('console', m => consoleLines.push(`${m.text()} ${m.location().url || ''}`));
    page.on('pageerror', e => consoleLines.push(e.message));

    // ---- 1. Without the key ----
    srv.keyOn(); seedHostile(srv.dir);
    await page.goto(srv.base + '/dashboard.html');
    await page.waitForTimeout(300);
    check(!requests.some(u => u.includes('export.php')), 'without the key: no request for the data');
    check(await page.isVisible('#gate') && !(await page.isVisible('#app')), 'without the key: only the key form is visible');
    check(await page.evaluate(() => !document.querySelector('#report [data-v]') && !document.getElementById('summary').textContent.trim() && !document.querySelector('#raw tr')),
      'without the key: no numbers, summary or response rows in the page');

    // ---- 2. Hostile rows, after the key ----
    await page.fill('#key', F.KEY); await page.click('#keyform button');
    await page.waitForSelector('#app:not([hidden])');
    await page.waitForTimeout(300);
    let r = await injected(page);
    check(clean(r), `screen: no payload became an element or ran (ids ${JSON.stringify(r.ids)}, images ${r.imgs}, scripts ${r.scripts}, ran ${r.ran})`);
    const raw = await page.textContent('#raw');
    check(raw.includes('id=xss-class_of') && raw.includes('id=xss-levels'), 'screen: class year and levels payloads show as plain text in the raw table');
    check(await page.evaluate(() => !/[<>]/.test([...document.querySelectorAll('#report [data-v]')].map(e => e.dataset.v).join(''))), 'screen: data-v attributes hold numbers only');
    await page.click('#rawd > summary'); await page.waitForTimeout(100);
    check(clean(await injected(page)), 'screen, raw table open: still nothing injected');

    await page.emulateMedia({ media: 'print' });
    r = await injected(page);
    check(clean(r), 'Print: nothing injected');
    check(!(await page.isVisible('#raw')) && !(await page.isVisible('#toolbar')), 'Print: raw responses and controls are hidden');
    let leaks = await smallGroupLeaks(page);
    check(!leaks.length, `Print: no chart text gives the mean or median of a group under 5${leaks.length ? ` (found: ${leaks.join(' | ')})` : ''}`);
    const pdfFile = path.join(tmp, 'report.pdf');
    await page.pdf({ path: pdfFile, format: 'Letter', tagged: true, printBackground: true });
    await page.emulateMedia({ media: 'screen' });
    const txt = pdfText(pdfFile), rawPdf = pdfRaw(pdfFile);
    if (txt === null) console.log('SKIP printed PDF text checks: pdftotext is not installed');
    else {
      check(!txt.includes(F.KEY), 'printed PDF: the key is not in the text');
      check(!txt.includes('xss-') && !txt.includes('Show every response'), 'printed PDF: no raw responses');
    }
    check(!rawPdf.includes(F.KEY), 'printed PDF: the key is not anywhere in the file');
    const altLeak = (rawPdf.match(/\/Alt\s*\(([^)]*)\)/g) || []).filter(a => /, [1-4] responses?, (median|mean) \d/.test(a));
    check(!altLeak.length, `printed PDF (tagged, as Chrome's Save as PDF makes it): alt text gives no mean or median for a group under 5${altLeak.length ? ` (found: ${altLeak.join(' | ')})` : ''}`);

    await page.click('#present');
    r = await injected(page);
    check(clean(r), 'Present: nothing injected');
    check(!(await page.isVisible('#raw')) && !(await page.isVisible('#toolbar')), 'Present: raw responses and controls are hidden');
    check(await page.$$eval('#report .mask', ms => ms.length > 0 && ms.every(m => getComputedStyle(m.querySelector('.full')).display === 'none')), 'Present: every masked mean and median is hidden');
    leaks = await smallGroupLeaks(page);
    check(!leaks.length, `Present: no chart text gives the mean or median of a group under 5${leaks.length ? ` (found: ${leaks.join(' | ')})` : ''}`);
    await page.click('#exit-present');

    // ---- 3. Where the key is, and where it isn't ----
    const where = await page.evaluate(k => ({
      session: sessionStorage.getItem('gpa-dashboard-key') === k,
      local: Object.keys(localStorage).some(n => n.includes(k) || (localStorage.getItem(n) || '').includes(k)),
      dom: document.documentElement.outerHTML.includes(k), input: document.getElementById('key').value,
      url: location.href.includes(k) || document.referrer.includes(k),
      links: [...document.querySelectorAll('[href],[src]')].some(e => (e.getAttribute('href') || e.getAttribute('src') || '').includes(k)),
    }), F.KEY);
    check(where.session, 'the key is in sessionStorage');
    check(!where.local, 'the key is not in localStorage');
    check(!where.dom && where.input === '', 'the key is not in the DOM, and the key field is cleared');
    check(!where.url && !where.links, 'the key is not in the page address or any link');
    const cookies = await ctx.cookies();
    check(!cookies.some(c => c.value.includes(F.KEY)), 'the key is not in a cookie');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
    check(dl.url().startsWith('blob:') && !dl.suggestedFilename().includes(F.KEY), 'Download CSV uses a local blob, not a link with the key');

    // A failed refresh: Chrome writes the failed request's address, key included, to the console.
    await page.route('**/export.php*', route => route.fulfill({ status: 500, body: 'error' }));
    await page.click('#refresh'); await page.waitForTimeout(500);
    await page.unroute('**/export.php*');
    known(!consoleLines.some(l => l.includes(F.KEY)), 'OPEN unless fixed: the key is not in the console after a failed refresh (export.php only reads ?key=, so a failed request logs its address with the key)');
    known(!requests.some(u => u.includes(F.KEY)), 'OPEN unless fixed: the key is not in a request address (it is sent as ?key=, so it lands in Vercel and Apache access logs)');
    check(await page.isVisible('#app') && clean(await injected(page)), 'after a failed refresh the last good view stays and is still clean');

    // ---- 4. Network ----
    const origin = new URL(srv.base).origin;
    const outside = requests.filter(u => !u.startsWith(origin) && !u.startsWith('blob:') && !u.startsWith('data:'));
    check(!outside.length, `every request goes to the page's own origin, hostile image URLs included (${requests.length} requests${outside.length ? `; outside: ${outside.join(', ')}` : ''})`);

    // ---- 5. Leaving: Forget key, and a key that stops working ----
    await page.click('#forget'); await page.waitForTimeout(200);
    let left = await page.evaluate(() => ({ rows: document.querySelectorAll('#raw tbody tr').length, nums: document.querySelectorAll('#report [data-v]:not([data-v=""])').length, payload: document.body.innerHTML.includes('xss-class_of') }));
    check(await page.isVisible('#gate') && await page.evaluate(() => !sessionStorage.getItem('gpa-dashboard-key')), 'Forget key clears the key and shows the key form');
    check(!left.rows && !left.nums && !left.payload, `Forget key: no response data is left in the page (${left.rows} raw rows, ${left.nums} numbers, payload text ${left.payload})`);

    await page.fill('#key', F.KEY); await page.click('#keyform button'); await page.waitForSelector('#app:not([hidden])');
    fs.writeFileSync(path.join(srv.dir, 'data/export_key.txt'), 'a-new-key-the-team-moved-to-0000\n');   // the key is changed on the server
    await page.click('#refresh'); await page.waitForSelector('#gate:not([hidden])');
    left = await page.evaluate(() => ({ rows: document.querySelectorAll('#raw tbody tr').length, nums: document.querySelectorAll('#report [data-v]:not([data-v=""])').length, payload: document.body.innerHTML.includes('xss-class_of') }));
    check(!left.rows && !left.nums && !left.payload, `key refused on refresh: no response data is left in the page (${left.rows} raw rows, ${left.nums} numbers, payload text ${left.payload})`);
    await ctx.close();
  } catch (e) {
    check(false, `security test crashed: ${e.stack || e}`);
  } finally {
    await browser.close(); srv.stop(); fs.rmSync(tmp, { recursive: true, force: true });
  }

  // ---- 6. Source ----
  const html = fs.readFileSync(path.join(root, 'dashboard.html'), 'utf8');
  const js = ['report.js', 'analysis.js'].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
  check(/<meta name="robots" content="noindex, nofollow">/.test(html), 'noindex, nofollow is set');
  const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  check(/script-src 'self'(;|$)/.test(csp) && /connect-src 'self'/.test(csp) && /default-src 'self'/.test(csp) && !/unsafe-eval/.test(csp), `the page's CSP allows only its own scripts and connections (${csp || 'missing'})`);
  check(!/(src|href)\s*=\s*["']?(https?:)?\/\//i.test(html) && !/url\(\s*["']?(https?:)?\/\//i.test(html) && !/@import/i.test(html), 'dashboard.html loads nothing from another origin');
  check(!/https?:\/\//.test(js) && !/\brequire\(\s*['"][^.]/.test(js) && !/\bimport\s*\(/.test(js), 'report.js and analysis.js reference no outside address and load no package');
  check(['package.json', 'package-lock.json', 'node_modules', 'yarn.lock', 'composer.json'].every(f => !fs.existsSync(path.join(root, f))), 'no dependency manifest was added');
  check((html.match(/<script\b/g) || []).length === 2 && /<script src="analysis\.js"><\/script>\s*<script src="report\.js"><\/script>/.test(html), 'the page loads only analysis.js and report.js, no inline script');
  const emails = [...new Set((html + js).match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || [])];
  check(emails.length === 1 && emails[0] === 'students@pomfret.org', `the only email address is the all-school list (${emails.join(', ')})`);
  // Names: the two authors are named on purpose (the email's signature and "Who did what"). No one else is.
  const count = (s, w) => (s.match(new RegExp(w, 'g')) || []).length;
  check(count(html, 'Cayden') === 2 && count(html, 'Christoph') === 2 && !/Cayden|Christoph/.test(js), 'only the two authors are named, twice each in dashboard.html, never in the scripts');

  console.log(failed ? `${failed} failed${open ? `, ${open} open` : ''}` : `all passed${open ? ` (${open} open, see OPEN lines)` : ''}`);
  process.exit(failed ? 1 : 0);
})();
