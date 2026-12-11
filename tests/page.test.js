// Browser test: node tests/page.test.js  (needs php with pdo_sqlite and the playwright package)
// Serves a temp copy of the site with an empty database, so the real data/ folder is never touched.
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpa-'));
fs.mkdirSync(path.join(dir, 'data'));
for (const f of ['index.html', 'save.php']) fs.copyFileSync(path.join(root, f), path.join(dir, f));
const PORT = 8000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const server = spawn('php', ['-S', `127.0.0.1:${PORT}`, '-t', dir], { stdio: 'ignore' });

let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function post(body) {
  const r = await fetch(`${BASE}/save.php`, { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`seed failed ${r.status}`);
}

(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/index.html'); break; } catch { await sleep(100); } }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const calls = [];
    page.on('request', r => { if (r.url().includes('save.php')) calls.push(r.method()); });
    await page.goto(BASE + '/index.html');
    await page.click('label[for=year-2027]');
    const grades = ['A+', 'A+', 'A+', 'A+', 'A+', 'A+'];
    for (let i = 0; i < 6; i++) await page.selectOption(`#list li:nth-child(${i + 1}) select`, grades[i]);

    await page.click('#calc');
    await sleep(500);
    check(calls.length === 0, `Calculate makes no request to save.php (saw ${calls.length})`);
    check(await page.isVisible('#add'), 'Add button is shown after Calculate');

    await page.click('#add');
    await page.waitForFunction(() => document.getElementById('add').textContent.startsWith('Added'));
    await sleep(500);
    const posts = calls.filter(m => m === 'POST').length;
    check(posts === 1, `Add button sends exactly one POST (saw ${posts}; all calls: ${calls.join(',')})`);
  } finally {
    await browser.close();
    server.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); server.kill(); process.exit(1); });
