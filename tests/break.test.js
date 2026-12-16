// Break pass on the report: node tests/break.test.js  (needs php with pdo_sqlite and the playwright package)
// Tries to make dashboard.html fail with odd data, bad responses, odd settings, races and repeated actions.
// Checks marked [defect] failed when this file was written; the rest held and stay here so they keep holding.
// Uses the throwaway server and test key from tests/report-fixtures.js. Most cases replace the export with a
// route that answers with hand-written CSV, so nothing touches data/ and the real key is never used.
const { chromium } = require('playwright');
const path = require('path');
const S = require(path.join(__dirname, '..', 'analysis.js'));
const F = require('./report-fixtures.js');

let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const sleep = F.sleep;

// ---- hand-written CSV in the export's format ----
const HEAD = 'class_of,levels,gpa,weighted_gpa,saved_at,first_saved_at,grade_basis,source';
const EMAIL = S.EMAIL_AT / 1000;
const ts = s => new Date(s * 1000).toISOString().slice(0, 19).replace('T', ' ');
const YEARS = ['2027', '2028', '2029', '2030'];
// One CSV line: class year, unweighted GPA, seconds after the email, link tag.
const line = (year, u, at, src = '1') => `${year},"CP,CP,HON,HON,ADV,ADV",${u},${(u + 0.15).toFixed(2)},${ts(EMAIL + at)},${ts(EMAIL + at)},term,${src}`;
const csv = lines => HEAD + '\n' + lines.join('\n') + '\n';
const spread = (n, step = 1000) => Array.from({ length: n }, (_, k) => line(YEARS[k % 4], +(3 + (k % 60) / 50).toFixed(2), 60 + k * step));
const BAD = /NaN|undefined|Infinity|\bnull\b/;

// ---- module-level cases (no browser) ----

// [defect] An unterminated quote swallows every line after it into one field. The 5 rows after the bad line were lost,
// but the page said "1 line of the export could not be read". Every data line must be either read or counted as unreadable.
{
  const ok = spread(10);
  const text = HEAD + '\n' + ok.slice(0, 5).join('\n') + '\n2027,"CP,CP,HON,HON,ADV,ADV,3.5,3.65,2026-12-14 03:00:00,2026-12-14 03:00:00,term,1\n' + ok.slice(5).join('\n') + '\n';
  const r = S.readCSV(text);
  check(r.records.length + r.malformed === 11, `[defect] unterminated quote: every one of the 11 data lines is read or counted as unreadable (read ${r.records.length}, counted ${r.malformed})`);
  // [defect, re-run of fd82b7c] With two open-quote lines, the second quote closes the first, so the lines between them
  // merge into one bad row: 10 data lines gave 7 read and 1 counted. No field the survey saves can hold a quote or a
  // line break (save.php checks every column), so a quote never legitimately spans lines in this export.
  const bad = '2027,"CP,CP,3.5,3.6,a,b,term,1';
  const two = S.readCSV(HEAD + '\n' + [...ok.slice(0, 5), bad, ok[5], bad, ok[6], ok[7]].join('\n') + '\n');
  check(two.records.length === 8 && two.malformed === 2, `[defect] two unterminated quotes: 8 of 10 data lines read and 2 counted (read ${two.records.length}, counted ${two.malformed})`);
}
// Held: a line with an extra field is counted and the rest are read; escaped quotes, CRLF and a BOM parse.
{
  const ok = spread(10);
  const r = S.readCSV(HEAD + '\n' + ok.slice(0, 5).join('\n') + '\n2027,"CP",3.5,3.6,x,y,term,1,EXTRA\n' + ok.slice(5).join('\n') + '\n');
  check(r.records.length === 10 && r.malformed === 1, `extra field: 10 read, 1 counted (${r.records.length}, ${r.malformed})`);
  const q = S.readCSV(HEAD + '\n"20""27","CP,CP,HON,HON,ADV,ADV",3.5,3.65,a,b,term,"1"\n');
  check(q.records.length === 1 && q.records[0].class_of === '20"27' && q.records[0].levels === 'CP,CP,HON,HON,ADV,ADV', 'quoted commas and doubled quotes parse');
  const c = S.readCSV('﻿' + (HEAD + '\n' + ok.join('\n')).replace(/\n/g, '\r\n'));
  check(c.records.length === 10 && c.malformed === 0 && c.records[0].class_of === '2027', 'CRLF line ends and a byte order mark parse');
}

// [defect] Student counts must be whole, positive numbers. A school size of 350.5 was shown as "of about 350.5", and class
// sizes of 0.4/0.3/0.2/0.1 were used, printing "The class sizes add up to 0.9999999999999999".
{
  check(!S.responseRate(30, '350.5').valid, '[defect] a fractional school size (350.5) is not used');
  const rows = S.load(S.parseCSV(csv(spread(30))));
  const m = S.classMix(rows, { 2027: '0.4', 2028: '0.3', 2029: '0.2', 2030: '0.1' });
  check(m.assumed === true, `[defect] fractional class sizes (0.4, 0.3, 0.2, 0.1) are not used (assumed: ${m.assumed})`);
}

// [defect] A class size smaller than the number of responses from that class is impossible, like a school size smaller
// than n (which is already refused). It was used: 2028 entered as 1 with 8 responses gave a school share of 0.4%,
// and the class-mix card then read "uneven" from input that can't be true.
{
  const rows = S.load(S.parseCSV(csv(spread(32))));   // 8 per class
  const m = S.classMix(rows, { 2027: '100', 2028: '1', 2029: '80', 2030: '70' });
  check(m.assumed === true || m.reason === 'smaller', `[defect] a class size smaller than that class's responses is not used (assumed: ${m.assumed}, 2028 school share ${(100 * m.years[1].schoolShare).toFixed(1)}%)`);
}

// Held: the reference mean is used only inside 0 to 4.33.
for (const [v, ok] of [['-1', false], ['4.34', false], ['5', false], ['4.335', false], ['4.33', true], ['0', true], ['', false]]) {
  check(S.reference([{ u: 3.5 }], v).valid === ok, `reference mean ${JSON.stringify(v)} ${ok ? 'is used' : 'is ignored'}`);
}

(async () => {
  const srv = await F.startServer();
  srv.keyOn(); srv.seed(F.topHeavy());
  const browser = await chromium.launch();
  // A page whose export answers with `answer.body` (or fails the way `answer.mode` says).
  const answer = { mode: 'csv', body: csv([]), delay: 0 };
  async function newPage(opts = {}) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
    const page = await ctx.newPage();
    page.errors = []; page.exports = 0;
    page.on('pageerror', e => page.errors.push(e.message));
    await page.route('**/export.php*', async r => {
      page.exports++;
      if (answer.delay) await sleep(answer.delay);
      if (answer.mode === 'real') return r.continue();
      if (answer.mode === 'abort') return r.abort();
      if (answer.mode === 'html') return r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Checking your browser</body></html>' });
      if (answer.mode === '500') return r.fulfill({ status: 500, contentType: 'text/plain', body: 'error' });
      return r.fulfill({ status: 200, contentType: 'text/csv; charset=utf-8', body: answer.body });
    });
    return page;
  }
  const openWithKey = async page => { await page.goto(srv.base + '/dashboard.html'); await page.fill('#key', F.KEY); await page.click('#keyform button'); await sleep(400); };
  const allText = page => page.evaluate(() => document.body.innerText + [...document.querySelectorAll('svg')].map(s => s.outerHTML).join(''));
  const set = (o) => Object.assign(answer, { mode: 'csv', delay: 0 }, o);

  try {
    // ---- 0, 1 and 2 rows, all GPAs equal: no NaN anywhere, on screen, in Present and in Print ----
    for (const [name, lines] of [['0 rows', []], ['1 row', spread(1)], ['2 rows', spread(2, 90000)], ['12 equal GPAs', Array.from({ length: 12 }, (_, k) => line('2029', 3.67, 60 + k * 7000))]]) {
      set({ body: csv(lines) });
      const p = await newPage(); await openWithKey(p);
      const n = await p.textContent('#asof [data-k=n]');
      let bad = (await allText(p)).match(BAD);
      await p.click('#present'); bad = bad || (await allText(p)).match(BAD); await p.click('#exit-present');
      await p.emulateMedia({ media: 'print' }); bad = bad || (await allText(p)).match(BAD);
      check(n === String(lines.length) && !bad && !p.errors.length, `${name}: renders with n = ${n} and no NaN, undefined or null on screen, in Present or in Print${bad ? ` (found "${bad[0]}")` : ''}${p.errors.length ? ' errors: ' + p.errors.join(' | ') : ''}`);
      await p.context().close();
    }

    // ---- empty first_saved_at, source, grade_basis; unknown class years; an unreadable GPA ----
    set({ body: HEAD + '\n' + [
      '2027,"CP,CP,HON,HON,ADV,ADV",3.5,3.6,2026-12-14 03:00:00,,term,1',
      ',"CP,CP,HON,HON,ADV,ADV",3.4,3.5,2026-12-14 03:00:00,2026-12-14 03:00:00,,',
      '2031,"CP,CP,HON,HON,ADV,ADV",3.3,3.4,,,term,1',
      'abc,"",3.2,,2026-12-15 03:00:00,2026-12-15 03:00:00,final,x',
      '2028,"CP,CP,HON,HON,ADV,ADV",,3.4,2026-12-15 03:00:00,2026-12-15 03:00:00,term,1',
    ].join('\n') + '\n' });
    {
      const p = await newPage(); await openWithKey(p);
      const flags = await p.textContent('#flags'), years = await p.textContent('#years');
      check(await p.textContent('#asof [data-k=n]') === '4' && !(await allText(p)).match(BAD) && !p.errors.length, 'empty fields: 4 readable rows, no NaN or errors');
      check(flags.includes('1 response has no link tag') && flags.includes('1 response says final grades') && flags.includes('1 row has a GPA we could not read'), 'empty fields: untagged, final-grade and unreadable rows are each noted');
      check(years.includes('Unknown class year'), 'empty and unknown class years get their own row');
      await p.context().close();
    }

    // ---- first open when the export fails: the person must see why ----
    // [defect] With an HTML page (a firewall check), no network, or a server error on the first load, the page stayed on the
    // key form with no message: report.js writes the reason to #updated, which is inside the hidden #app.
    for (const mode of ['html', 'abort', '500']) {
      set({ mode });
      const p = await newPage(); await openWithKey(p);
      const shown = await p.evaluate(() => [...document.querySelectorAll('#error, #updated')].filter(e => e.offsetParent !== null).map(e => e.textContent.trim()).join(' '));
      check(shown.length > 0, `[defect] first load gets ${mode === 'html' ? 'a page instead of CSV' : mode === 'abort' ? 'no network' : 'a 500'}: a message is visible (visible text: "${shown}")`);
      await p.context().close();
    }
    // [defect] Same on a reload with the key already stored in the tab.
    {
      set({ body: csv(spread(10)) });
      const p = await newPage(); await openWithKey(p);
      set({ mode: 'abort' }); await p.reload(); await sleep(500);
      const shown = await p.evaluate(() => [...document.querySelectorAll('#error, #updated')].filter(e => e.offsetParent !== null).map(e => e.textContent.trim()).join(' '));
      check(shown.length > 0, `[defect] reload with a stored key while the server is down: a message is visible (visible text: "${shown}")`);
      await p.context().close();
    }

    // ---- network drop mid-refresh keeps the last good view ----
    {
      set({ body: csv(spread(10)) });
      const p = await newPage(); await openWithKey(p);
      set({ mode: 'abort', delay: 300 }); await p.click('#refresh'); await sleep(700);
      check(await p.isVisible('#app') && await p.textContent('#asof [data-k=n]') === '10' && (await p.textContent('#updated')).includes('Showing data from'), 'network drops mid-refresh: last good view stays, with a message');
      await p.context().close();
    }

    // ---- [defect] Forget key while a refresh is running ----
    // The running request finished after Forget and showed the whole report again, with no key stored.
    {
      set({ mode: 'real' });
      const p = await newPage(); await openWithKey(p);
      set({ mode: 'real', delay: 500 }); await p.click('#refresh'); await p.click('#forget'); await sleep(1000);
      check(await p.isVisible('#gate') && !(await p.isVisible('#app')), `[defect] Forget key during a refresh: the report stays hidden (gate ${await p.isVisible('#gate')}, report ${await p.isVisible('#app')})`);
      await p.context().close();
    }

    // ---- auto-refresh for 10 cycles, toggling, and re-entering the key: one timer, no duplicates ----
    {
      set({ body: csv(spread(10)) });
      const ctx = await browser.newContext(); const p = await ctx.newPage(); let n = 0;
      await p.clock.install();
      await p.addInitScript(() => { window.__timers = 0; const si = window.setInterval; window.setInterval = (...a) => { window.__timers++; return si(...a); }; });
      await p.route('**/export.php*', r => { n++; r.fulfill({ status: 200, contentType: 'text/csv', body: answer.body }); });
      await p.goto(srv.base + '/dashboard.html'); await p.fill('#key', F.KEY); await p.click('#keyform button'); await p.waitForSelector('#app:not([hidden])');
      const tick = async k => { n = 0; for (let i = 0; i < k; i++) { await p.clock.runFor(60000); await sleep(150); } return n; };
      const got = await tick(10);
      const counts = await p.evaluate(() => [document.querySelectorAll('section.sec').length, document.querySelectorAll('.evidence').length, document.querySelectorAll('figure').length, document.querySelectorAll('#raw tbody tr').length]);
      check(got === 10 && counts.join() === '10,5,19,10', `auto-refresh: 10 requests in 10 minutes (${got}), sections/cards/figures/rows stay ${counts.join('/')}`);
      for (let i = 0; i < 6; i++) await p.click('#auto');
      check(await tick(5) === 5, 'auto toggled 6 times: still one request a minute');
      for (let i = 0; i < 3; i++) { await p.click('#forget'); await p.fill('#key', F.KEY); await p.click('#keyform button'); await p.waitForSelector('#app:not([hidden])'); }
      check(await tick(5) === 5, 'forget and re-enter the key 3 times: still one request a minute');
      await p.click('#auto');
      check(await tick(3) === 0, 'auto-refresh off: no requests');
      await ctx.close();
    }

    // ---- Present toggled 21 times and Print with zero rows ----
    {
      set({ body: csv([]) });
      const p = await newPage(); await openWithKey(p);
      for (let i = 0; i < 21; i++) await p.click(i % 2 ? '#exit-present' : '#present');
      check(await p.evaluate(() => document.body.classList.contains('present')) && !(await allText(p)).match(BAD), 'Present toggled 21 times with zero rows: ends in Present, no NaN');
      await p.keyboard.press('Escape');
      await p.emulateMedia({ media: 'print' });
      check(!(await p.isVisible('#toolbar')) && !(await p.isVisible('#s10')) && (await p.textContent('#summary')).includes('No responses yet'), 'Print with zero rows: no controls or raw table, says no responses yet');
      const pdf = await p.pdf({ format: 'Letter' });
      check(pdf.length > 10000, `Print with zero rows makes a PDF (${pdf.length} bytes)`);
      await p.context().close();
    }

    // ---- settings: school size, class sizes, reference mean ----
    {
      set({ body: csv(spread(30)) });
      const p = await newPage(); await openWithKey(p);
      await p.click('#settings > summary');
      const kpi = () => p.$eval('#kpis .kpi:nth-child(2)', e => e.innerText.replace(/\s+/g, ' '));
      for (const v of ['', '0', '-5']) {
        await p.fill('#pop', v);
        check(!(await p.textContent('#summary')).includes('response rate of') && (await kpi()).startsWith('–'), `school size ${JSON.stringify(v)}: no response rate`);
      }
      await p.fill('#pop', '10');
      // [defect] The summary says the size is smaller than n, but the KPI tile still says "enter school size".
      check(!(await kpi()).includes('enter school size'), `[defect] school size 10 with 30 responses: the KPI tile doesn't ask for a school size that was entered ("${await kpi()}")`);
      await p.fill('#pop', '30');
      check((await kpi()).startsWith('100.0%'), 'school size equal to n: 100.0%');
      await p.fill('#pop', '350');
      const cap = () => p.$eval('#evidence [data-check=class] figcaption', e => e.innerText);
      const sizes = async a => { for (const [i, y] of YEARS.entries()) await p.fill(`#size-${y}`, a[i]); };
      await sizes(['100', '', '', '']);
      check((await cap()).includes('Assumed'), 'one class size of four: treated as not entered');
      await sizes(['100', '90', '80', '-70']);
      check((await cap()).includes('Assumed'), 'a negative class size: treated as not entered');
      await sizes(['100', '90', '80', '70']);
      check((await cap()).includes('add up to 340, not the school size of 350'), 'class sizes that don\'t match the school size are noted');
      await sizes(['0.4', '0.3', '0.2', '0.1']);
      check(!/\d\.\d{4,}/.test(await cap()), `[defect] fractional class sizes: no long decimals on the page ("${(await cap()).slice(0, 70)}")`);
      await sizes(['', '', '', '']);
      for (const [v, verdict] of [['-1', 'unclear'], ['5', 'unclear'], ['4.34', 'unclear'], ['4.33', 'against'], ['0', 'supports']]) {
        await p.fill('#ref', v);
        check(await p.$eval('#evidence [data-check=our]', e => e.dataset.verdict) === verdict, `reference mean ${v}: card reads ${verdict}`);
      }
      check(!(await allText(p)).match(BAD), 'settings cases: no NaN anywhere');
      await p.context().close();
    }

    // ---- a viewer in another time zone sees the same report ----
    {
      set({ body: csv(spread(40, 600)) });
      const texts = [];
      for (const timezoneId of ['America/New_York', 'Asia/Hong_Kong', 'Pacific/Kiritimati', 'America/Los_Angeles']) {
        const p = await newPage({ timezoneId }); await openWithKey(p);
        texts.push((await p.$eval('#report', e => e.innerText)).replace(/Data as of[^\n]*/, '').replace(/Updated [^\n]*/, ''));
        await p.context().close();
      }
      check(texts.every(t => t === texts[0]), 'New York, Hong Kong, Kiritimati and Los Angeles viewers see the same report text');
    }

    // ---- 5,000 rows ----
    {
      set({ body: csv(Array.from({ length: 5000 }, (_, k) => line(YEARS[k % 4], +(2 + (k % 233) / 100).toFixed(2), 60 + k * 37, k % 3 ? '1' : '2'))) });
      const p = await newPage(); const t0 = Date.now(); await openWithKey(p);
      await p.waitForFunction(() => document.querySelector('#asof [data-k=n]')?.textContent === '5000', null, { timeout: 30000 });
      const ms = Date.now() - t0;
      check(!(await allText(p)).match(BAD) && !p.errors.length && await p.$$eval('#raw tbody tr', t => t.length) === 5000, `5,000 rows: renders every row with no NaN or errors (${ms} ms to first view)`);
      await p.context().close();
    }
  } finally {
    await browser.close(); srv.stop();
  }
  if (failed) { console.log(`${failed} failed`); process.exit(1); }
  console.log('all passed');
})().catch(e => { console.error(e); process.exit(1); });
