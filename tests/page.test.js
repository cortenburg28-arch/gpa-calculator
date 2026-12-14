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
    const calls = [], errors = [], bodies = [];
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'assert') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => { if (r.url().includes('save.php')) { calls.push(r.method()); if (r.method() === 'POST') bodies.push(JSON.parse(r.postData())); } });
    await page.goto(BASE + '/index.html?s=r');
    check((await page.textContent('main > p.intro')).trim() === 'Anonymous survey for a Pomfret statistics project.', 'survey line at the top');
    check(await page.evaluate(() => document.querySelector('main').firstElementChild.classList.contains('intro')), 'survey line is the first thing on the page');
    await page.click('label[for=year-2027]');
    const line = 'Enter your six Fall 2026 term grades (from your fall report).';
    check((await page.textContent('#which')).trim() === line, 'fixed fall-term line is shown');
    check(await page.evaluate(() => document.getElementById('which').nextElementSibling?.id === 'list'), 'that line sits right above the class list');
    check(await page.$$eval('[name=basis]', es => es.length) === 0 && !(await page.textContent('body')).includes('These grades are'), 'no Term / Final toggle on the page');
    const grades = ['A+', 'A+', 'A+', 'A+', 'A+', 'A+'];
    for (let i = 0; i < 6; i++) await page.selectOption(`#list li:nth-child(${i + 1}) select`, grades[i]);

    const opts = await page.$$eval('#list li:first-child option', os => os.map(o => o.value));
    check(opts.includes('E') && !opts.includes('F'), 'failing grade is labelled E, not F');
    await page.click('#calc');
    await sleep(500);
    const [uw, wt] = await page.$$eval('#uw, #wt', es => es.map(e => ({ text: e.textContent, size: getComputedStyle(e).fontSize, top: e.getBoundingClientRect().top })));
    check(uw.text === '4.33' && wt.text === '4.33', `both GPAs shown (${uw.text}, ${wt.text})`);
    check(uw.size === wt.size && uw.top === wt.top, `side by side at equal size (${uw.size}/${wt.size}, top ${uw.top}/${wt.top})`);
    check(calls.length === 0, `Calculate makes no request to save.php (saw ${calls.length})`);
    check(await page.isVisible('#add'), 'Add button is shown after Calculate');
    check(await page.isEnabled('#add'), 'Add is enabled right after Calculate, with no toggle to choose');

    await page.click('#add');
    await page.waitForFunction(() => document.getElementById('add').textContent.startsWith('Added'));
    await sleep(500);
    const posts = calls.filter(m => m === 'POST').length;
    check(posts === 1, `Add button sends exactly one POST (saw ${posts}; all calls: ${calls.join(',')})`);
    check(bodies[0]?.s === 'r', `POST carries the ?s= tag (s: ${JSON.stringify(bodies[0]?.s)})`);
    check(bodies[0]?.basis === 'term', `POST body has basis "term" (basis: ${JSON.stringify(bodies[0]?.basis)})`);
    check((await page.textContent('#rank figcaption')).trim() === '1 response so far', 'under 20 responses only the count is shown');
    check(await page.isHidden('#rank svg'), 'no histogram under 20 responses');

    // 24 more students below this one, then the same browser adds again (same id, so still one row).
    for (let i = 0; i < 24; i++) {
      await post({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, year: '2028', levels: ['CP', 'CP', 'CP', 'HON', 'HON', 'ADV'],
                   gpa: +(2.5 + 0.07 * i).toFixed(2), weighted: +(2.6 + 0.07 * i).toFixed(2), basis: 'term' });
    }
    await page.reload();
    await page.click('#calc');
    await page.click('#add');
    await page.waitForFunction(() => document.getElementById('add').textContent.startsWith('Added'));
    await page.waitForSelector('#rank svg:not([hidden])');
    const cap = (await page.textContent('#rank figcaption')).trim();
    check(cap.startsWith('Higher than 96% of 25 responses'), `page shows 96% (${cap})`);
    check(cap.endsWith('Unweighted GPA'), 'rank is labelled unweighted');
    const under = await page.$$eval('#rank figcaption > *', es => es.map(e => [e.tagName, e.textContent]));
    check(under[0]?.[0] === 'STRONG' && under[1]?.[1] === 'Among students who chose to respond.', `"Among students who chose to respond." sits right under the rank (${JSON.stringify(under)})`);
    check(await page.evaluate(() => getComputedStyle(document.querySelector('#rank .who')).display) === 'block', 'that line is on its own line');
    const bars = await page.$$eval('#rank svg rect', rs => rs.map(r => r.getAttribute('fill-opacity')));
    check(bars.filter(o => o === '1').length === 1 && bars.at(-1) === '1', `exactly one bar marked, the top bin (${bars.length} bars)`);
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(200);
    await page.screenshot({ path: path.join(os.tmpdir(), 'gpa-result-phone.png'), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.screenshot({ path: path.join(os.tmpdir(), 'gpa-result.png'), fullPage: true });
    const self = await page.evaluate(() => [gpa(fall, false).toFixed(2), gpa(fall, true).toFixed(2)]);
    check(self[0] === '3.94' && self[1] === '4.07', `gpa self-check: ${self.join(' / ')} (want 3.94 / 4.07)`);
    // A failed save tells the student to reload.
    const p3 = await browser.newPage();
    await p3.route('**/save.php', r => r.request().method() === 'POST' ? r.fulfill({ status: 429, body: '{"ok":false}' }) : r.continue());
    await p3.goto(BASE + '/index.html');
    await p3.click('label[for=year-2029]');
    for (let i = 0; i < 6; i++) await p3.selectOption(`#list li:nth-child(${i + 1}) select`, 'B');
    await p3.click('#calc');
    await p3.click('#add');
    await p3.waitForFunction(() => document.getElementById('add').textContent.startsWith('Could not'));
    check(await p3.textContent('#add') === 'Could not save. Reload the page and try again.', `failed save message (${await p3.textContent('#add')})`);
    check(await p3.isEnabled('#add'), 'Add is enabled again after a failed save');
    await p3.close();

    // The top student, six A+ in ADV classes, can add a response (weighted adds up to 4.630000000000001 in floating point).
    const p4 = await browser.newPage();
    await p4.goto(BASE + '/index.html');
    await p4.click('label[for=year-2030]');
    for (let i = 0; i < 6; i++) {
      await p4.click(`label[for=lvl${i}-ADV]`);
      await p4.selectOption(`#list li:nth-child(${i + 1}) select`, 'A+');
    }
    await p4.click('#calc');
    check(await p4.textContent('#wt') === '4.63', `six A+ in ADV show weighted 4.63 (${await p4.textContent('#wt')})`);
    await p4.click('#add');
    await p4.waitForFunction(() => !document.getElementById('add').textContent.startsWith('Adding'));
    check((await p4.textContent('#add')).startsWith('Added'), `six A+ in ADV classes can be added (${await p4.textContent('#add')})`);
    await p4.close();

    // A browser that chose "final" on the old page (saved in localStorage) still sends basis "term" now.
    const p5 = await browser.newPage();
    const b5 = [];
    p5.on('request', r => { if (r.url().includes('save.php') && r.method() === 'POST') b5.push(JSON.parse(r.postData())); });
    await p5.goto(BASE + '/index.html');
    await p5.evaluate(() => localStorage.setItem('gpa', JSON.stringify({ year: '2028', basis: 'final',
      rows: Array.from({ length: 6 }, (_, i) => ({ name: `C${i}`, level: 'HON', grade: 'B+' })) })));
    await p5.reload();
    await p5.click('#calc');
    await p5.click('#add');
    await p5.waitForFunction(() => !document.getElementById('add').textContent.startsWith('Adding'));
    check(b5.length === 1 && b5[0].basis === 'term', `old saved "final" choice is ignored, POST sends "term" (${JSON.stringify(b5.map(b => b.basis))})`);
    check(!(await p5.evaluate(() => localStorage.getItem('gpa'))).includes('basis'), 'basis is no longer kept in localStorage');
    await p5.close();

    // A level that isn't CP, HON or ADV in the saved "gpa" key (any page on the same origin can write it) must not break the page.
    const p6 = await browser.newPage();
    const e6 = [];
    p6.on('pageerror', e => e6.push(e.message));
    await p6.goto(BASE + '/index.html');
    await p6.evaluate(() => localStorage.setItem('gpa', JSON.stringify({ year: '2029',
      rows: [{ name: 'X', level: 'XYZ', grade: 'A' }, { level: '"><img src=x>', grade: 'A' }] })));
    await p6.reload();
    check(e6.length === 0, `unknown saved level throws no error (${e6.join(' | ')})`);
    check(await p6.isVisible('#which') && await p6.isChecked('#lvl0-CP') && await p6.isChecked('#lvl1-CP'), 'unknown saved level falls back to CP and the form shows');
    await p6.close();

    // ?s= outside 1, 2, r becomes null; a missing one too.
    for (const [q, want] of [['?s=2', '2'], ['?s=zzz', null], ['?s=R', null], ['', null]]) {
      const p2 = await browser.newPage();
      await p2.goto(BASE + '/index.html' + q);
      const got = await p2.evaluate(() => source);
      check(got === want, `source for "${q}" is ${JSON.stringify(got)} (want ${JSON.stringify(want)})`);
      await p2.close();
    }
    check(errors.length === 0, `no console errors or failed self-checks (${errors.join(' | ')})`);
  } finally {
    await browser.close();
    server.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); server.kill(); process.exit(1); });
