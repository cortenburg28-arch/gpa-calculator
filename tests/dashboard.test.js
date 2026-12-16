// Browser test: node tests/dashboard.test.js  (needs php with pdo_sqlite and the playwright package)
// Serves a temp copy with a seeded database and a test key (tests/report-fixtures.js), so the real data/ folder and key are never touched.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const S = require(path.join(__dirname, '..', 'analysis.js'));
const F = require('./report-fixtures.js');

let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const sleep = F.sleep;

// Contrast ratio from WCAG 2: relative luminance of two sRGB colors.
const lum = hex => { const c = hex.replace('#', '').match(/../g).map(h => parseInt(h, 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const PAIRS = [['text', 'bg'], ['text', 'card'], ['text', 'fill'], ['muted', 'bg'], ['muted', 'card'], ['link', 'bg'], ['link', 'card'], ['btn-text', 'btn'], ['warn', 'warn-bg'], ['warn', 'card']];

(async () => {
  const srv = await F.startServer();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [], requests = [];
    // The wrong-key requests are refused on purpose; the browser logs those 403s as errors, so they don't count.
    page.on('console', m => { if (m.type() === 'error' && !m.text().includes('403') && !m.text().includes('ERR_FAILED')) errors.push(m.text()); });
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => requests.push(r.url()));
    const open = async () => { await page.fill('#key', F.KEY); await page.click('#keyform button'); };
    const text = sel => page.textContent(sel);
    const visible = sel => page.isVisible(sel);

    // ---- gate ----
    await page.goto(srv.base + '/dashboard.html');
    check(await visible('#gate') && !(await visible('#app')), 'asks for the key first');
    await open();
    await page.waitForFunction(() => document.getElementById('error').textContent.length > 0);
    check((await text('#error')).includes('Wrong key'), 'export turned off: shows the wrong-key message');

    // ---- empty state ----
    srv.keyOn();
    await open();
    await page.waitForSelector('#app:not([hidden])');
    const empty = await text('#report');
    check(/no responses yet/i.test(await text('#summary')), 'empty database: the summary says "No responses yet"');
    check(!/NaN|undefined|Infinity/.test(empty), 'empty database: no NaN, undefined or Infinity anywhere');
    check(await page.evaluate(() => [...document.querySelectorAll('svg')].every(s => !/NaN/.test(s.outerHTML))), 'empty database: no NaN in any chart');
    check(!/NaN|undefined/.test(await text('#toolbar')), 'empty database: toolbar is clean');

    // ---- seeded, top-heavy like ours ----
    const top = F.topHeavy();
    srv.seed(top);
    await page.click('#refresh'); await page.waitForFunction(n => document.querySelector('#asof [data-k=n]')?.textContent === String(n), top.length);
    const rows = S.load(F.asRecords(top)), u = rows.map(r => r.u), w = rows.map(r => r.w);

    // All ten sections, in order, with their numbers.
    const secs = await page.$$eval('section.sec', s => s.map(x => [x.id, x.querySelector('h2 .num')?.textContent, x.textContent.trim().length]));
    check(secs.length === 10 && secs.every(([id, num, len], k) => id === `s${k + 1}` && num === String(k + 1) && len > 40), `all ten sections render in order (${secs.map(s => s[0]).join(' ')})`);

    // Every number in the Summary equals analysis.js's output.
    const su = S.summary(u), sw = S.summary(w), rate = S.responseRate(rows.length, 350), V = S.verdicts(rows, {});
    const shown = await page.$$eval('#summary [data-k]', es => es.map(e => [e.dataset.k, e.dataset.v, e.textContent]));
    const want = { n: [rows.length, String(rows.length)], school: [350, '350'], rate: [rate.rate, `${(100 * rate.rate).toFixed(1)}%`],
      mean: [su.mean, su.mean.toFixed(2)], median: [su.median, su.median.toFixed(2)], sd: [su.sd, su.sd.toFixed(2)], wmean: [sw.mean, sw.mean.toFixed(2)],
      eldiff: [-V.earlyLateStats.diff, (-V.earlyLateStats.diff).toFixed(2)] };
    for (const [k, [v, t]] of Object.entries(want)) {
      const got = shown.find(s => s[0] === k);
      check(got && Math.abs(+got[1] - v) < 1e-9 && got[2] === t, `summary ${k} is ${t} (got ${got ? got[2] : 'nothing'})`);
    }
    check(shown.length === Object.keys(want).length, `summary shows exactly the checked numbers (${shown.map(s => s[0]).join(', ')})`);
    check((await text('#summary')).includes('probably higher than the true mean') && (await text('#summary')).includes('no margin of error'), 'summary states the judgment and the limits');
    check(await page.getAttribute('#summary [data-direction]', 'data-direction') === 'supports', 'top-heavy data: the summary names a sign that the mean is too high');
    const verdictsTop = await page.$$eval('#evidence .evidence', es => Object.fromEntries(es.map(e => [e.dataset.check, e.dataset.verdict])));
    check(verdictsTop.floor === 'supports' && verdictsTop.early === 'supports' && verdictsTop.class === 'uneven', `top-heavy evidence: ${JSON.stringify(verdictsTop)}`);
    const sumTop = await text('#summary'), evTop = await text('#evidence');

    // Every figure and table has a number, a title and a note on what it shows and can't show.
    const figs = await page.$$eval('#report figure', fs => fs.map(f => [f.querySelector('.fnum')?.textContent, !!f.querySelector('.ftitle'), f.querySelector(':scope > figcaption')?.textContent || '']));
    const bad = figs.filter(([num, title, cap]) => !num || !title || !cap.includes('Shows:') || !cap.includes("Can't show:"));
    check(figs.length >= 18 && !bad.length, `${figs.length} figures and tables, each numbered, titled and noted${bad.length ? ' (missing: ' + bad.map(b => b[0]).join(', ') + ')' : ''}`);
    const nums = figs.map(f => f[0]);
    check(new Set(nums).size === nums.length, 'figure and table numbers are unique');

    // Results and data quality.
    const kp = (await text('#kpis')).replace(/\s/g, '');
    check(kp.includes(`${rows.length}responses`) && kp.includes(`${su.mean.toFixed(2)}meanunweighted`) && kp.includes(`${sw.mean.toFixed(2)}meanweighted`), 'KPI tiles match the module');
    check(await page.$$eval('#histbox rect.bar', r => r.length) > 0 && await page.$$eval('#histbox rect.box', r => r.length) === 1, 'histogram with one box plot under it');
    check((await text('#describe')).includes(su.shape) && (await text('#describe')).includes('4.33'), 'generated paragraph names the shape and the 4.33 ceiling');
    check(await page.$$eval('#cumulative circle', c => c.length) === rows.length, 'cumulative chart has a point per response');
    const flags = await text('#flags');
    check(flags.includes('Burst:') && flags.includes('5 new responses') && flags.includes('Identical records:'), 'flags the burst and the identical pair');
    check(flags.includes('1 response was changed') && flags.includes('2 responses have no link tag'), 'notes the edited and untagged responses');
    const sens = S.sensitivity(rows);
    check((await text('#sens')).includes(sens.kept.mean.toFixed(2)) && (await text('#sens')).includes(String(sens.kept.n)), `with and without flagged responses (${sens.kept.n} kept)`);
    check(await page.$$eval('#raw tbody tr.flagged', t => t.length) === 7 && await page.$$eval('#raw tbody tr', t => t.length) === rows.length, 'raw table lists every response and shades the 7 flagged');
    check(!(await visible('#raw')), 'raw responses are collapsed by default');
    check((await text('#timeline')).includes('Sun, Dec 13, 9:14 PM ET') && (await text('#timeline')).includes('9:42 PM ET') && (await text('#timeline')).includes('No reminder had gone out'), 'timeline shows the email, the reply-all and no reminder');
    check((await text('#followup')).includes('Random follow-up'), 'random follow-up responses are compared in section 8');

    // School size and settings: persist in localStorage, never the key.
    await page.click('#settings > summary');
    await page.fill('#pop', '100');
    check((await text('#kpis')).includes(`${(100 * rows.length / 100).toFixed(1)}%`), 'changing school size updates the response rate');
    await page.fill('#pop', '10');
    check((await text('#summary')).includes('smaller than that') && !(await text('#summary')).includes('response rate of'), 'a school size smaller than n is not used');
    await page.fill('#pop', '360'); await page.fill('#ref', '3.50');
    check(await page.$eval('#evidence [data-check=our]', e => e.dataset.verdict) === 'supports', 'a reference mean of 3.50 is compared');
    check(await page.getAttribute('#summary [data-direction]', 'data-direction') === 'supports' && !!(await page.$('#summary [data-k=refdiff]')), 'the reference becomes the strongest sign');
    await page.fill('#ref', ''); await page.click('#settings > summary');
    await page.reload(); await page.waitForSelector('#app:not([hidden])');
    const stored = await page.evaluate(() => [localStorage.getItem('gpa-report-settings'), JSON.stringify(localStorage), sessionStorage.getItem('gpa-dashboard-key')]);
    check(await page.inputValue('#pop') === '360', 'settings persist after a reload');
    check(!stored[1].includes(F.KEY) && stored[2] === F.KEY, 'the key is in sessionStorage only, never localStorage');
    check(!(await page.content()).includes(F.KEY), 'the key is not in the page');

    // Refresh twice quickly makes one request; a dropped network keeps the last good view; a page instead of CSV is reported.
    requests.length = 0;
    await page.route('**/export.php*', async r => { await sleep(300); await r.continue(); }); // a slow server, so the second press lands mid-request
    await page.click('#refresh'); await page.click('#refresh'); await sleep(700);
    await page.unroute('**/export.php*');
    check(requests.filter(r => r.includes('export.php')).length === 1, `refresh pressed twice sends one request (${requests.filter(r => r.includes('export.php')).length})`);
    await page.route('**/export.php*', r => r.abort());
    await page.click('#refresh'); await sleep(300);
    check((await text('#updated')).includes('Could not reach') && (await text('#asof')).includes(`n = ${rows.length}`), 'network drop: message shown, last good view kept');
    await page.unroute('**/export.php*');
    await page.route('**/export.php*', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<html>check</html>' }));
    await page.click('#refresh'); await sleep(300);
    check((await text('#updated')).includes('Got a page instead of data') && (await text('#asof')).includes(`n = ${rows.length}`), 'a non-CSV response shows its message and keeps the view');
    await page.unroute('**/export.php*');
    await page.click('#refresh'); await sleep(300);

    // Download gives the same CSV.
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    check(csv.split('\n').filter(Boolean).length === rows.length + 1 && !csv.includes('00000000-0000'), 'download has every row and no browser ids');

    // ---- Print and Present: no controls, no raw rows, groups under 5 masked ----
    const followMean = () => page.$eval('#followup tbody tr:first-child td:nth-child(4)', td => [getComputedStyle(td.querySelector('.full')).display, getComputedStyle(td.querySelector('.masked')).display, td.innerText.trim()]);
    let fm = await followMean();
    check(fm[0] !== 'none' && fm[1] === 'none', `on screen the follow-up group (n = 2) shows its mean (${fm[2]})`);
    await page.click('#present');
    fm = await followMean();
    check(fm[0] === 'none' && fm[2] === 'n < 5', 'Present: a group under 5 shows its count but not its mean');
    check(!(await visible('#toolbar')) && !(await visible('#s10')) && !(await visible('#raw tbody tr')), 'Present: no controls and no raw responses');
    check(await page.$eval('body', b => parseFloat(getComputedStyle(b).fontSize)) >= 20, 'Present: larger type');
    await page.keyboard.press('Escape');
    check(await visible('#toolbar'), 'Escape leaves Present');
    await page.emulateMedia({ media: 'print' });
    fm = await followMean();
    check(fm[0] === 'none' && fm[2] === 'n < 5', 'Print: a group under 5 shows its count but not its mean');
    check(!(await visible('#toolbar')) && !(await visible('#s10')) && !(await visible('#toc')), 'Print: no controls, section nav or raw responses');
    check((await text('#asof')).includes('Data as of') && (await text('#asof')).includes(`n = ${rows.length}`), 'Print: title block has the data time and n');
    await page.emulateMedia({ media: 'screen' });

    // ---- the second dataset: roughly symmetric, low GPAs present ----
    const sym = F.symmetric();
    srv.seed(sym);
    await page.click('#refresh'); await page.waitForFunction(n => document.querySelector('#asof [data-k=n]')?.textContent === String(n), sym.length);
    const rows2 = S.load(F.asRecords(sym)), su2 = S.summary(rows2.map(r => r.u));
    check(await page.$eval('#summary [data-k=mean]', e => e.textContent) === su2.mean.toFixed(2), 'second dataset: summary mean matches the module');
    const dir2 = await page.getAttribute('#summary [data-direction]', 'data-direction');
    check(dir2 === 'against', `second dataset: summary says no clear sign and names the check that points the other way (${dir2})`);
    const verdictsSym = await page.$$eval('#evidence .evidence', es => Object.fromEntries(es.map(e => [e.dataset.check, e.dataset.verdict])));
    check(verdictsSym.floor === 'none' && verdictsSym.early === 'against' && verdictsSym.class === 'even', `symmetric evidence: ${JSON.stringify(verdictsSym)}`);
    check(await text('#summary') !== sumTop && await text('#evidence') !== evTop, 'the direction and evidence wording differ between the two datasets');
    check((await text('#evidence')).includes('shows no clear sign of bias'), 'a check without a sign of bias says so');
    check(!/NaN|undefined|Infinity/.test(await text('#report')), 'second dataset: no NaN or undefined');

    // ---- layout and accessibility ----
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      const vars = await page.evaluate(names => { const cs = getComputedStyle(document.documentElement); return Object.fromEntries(names.map(n => [n, cs.getPropertyValue(`--${n}`).trim()])); },
        [...new Set(PAIRS.flat())]);
      const low = PAIRS.map(([a, b]) => [a, b, ratio(vars[a], vars[b])]).filter(p => p[2] < 4.5);
      check(!low.length, `${scheme} theme: every text pair has contrast of at least 4.5:1${low.length ? ' (' + low.map(p => `${p[0]} on ${p[1]} ${p[2].toFixed(2)}`).join(', ') + ')' : ''}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await phone.goto(srv.base + '/dashboard.html'); await phone.fill('#key', F.KEY); await phone.click('#keyform button');
    await phone.waitForSelector('#app:not([hidden])'); await sleep(300);
    const overflow = () => phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(await overflow() <= 0, `no horizontal scroll at 390 px (${await overflow()} px)`);
    await phone.click('#tocd summary'); await phone.click('#settings > summary');
    check(await overflow() <= 0, 'no horizontal scroll at 390 px with the section list and settings open');
    await phone.click('#settings > summary'); await phone.click('#present');
    check(await overflow() <= 0, 'no horizontal scroll at 390 px when presenting');
    check(!(await phone.isVisible('#tocd ol a')) || await phone.isVisible('#tocd summary') === false, 'section nav is hidden when presenting');
    await phone.close();
    check(await page.$$eval('#report svg', s => s.every(x => x.getAttribute('role') === 'img' && (x.getAttribute('aria-label') || '').length > 20)), 'every chart has a text alternative');
    check(await page.$$eval('#report table', ts => ts.every(t => t.querySelector('th'))), 'every table has header cells');
    const tabbable = await page.$$eval('#toolbar button, #toolbar input, #toolbar summary', es => es.every(e => e.tabIndex >= 0));
    check(tabbable, 'every control can be reached with the keyboard');
    await page.focus('#refresh'); await page.keyboard.press('Tab');
    check(await page.evaluate(() => document.activeElement.id) === 'auto', 'Tab moves through the toolbar');

    // ---- privacy and network ----
    check(requests.every(r => r.startsWith(srv.base)), `every request goes to the page's own origin (${requests.length} requests)`);
    check(await page.$eval('meta[name=robots]', m => m.content) === 'noindex, nofollow', 'noindex is still set');

    // ---- forget key and wrong key ----
    await page.click('#forget');
    check(await visible('#gate') && await page.evaluate(() => !sessionStorage.getItem('gpa-dashboard-key')), 'forget key clears it');
    await page.fill('#key', 'not-the-key-0000000000'); await page.click('#keyform button');
    await page.waitForFunction(() => document.getElementById('error').textContent.length > 0);
    check(!(await visible('#app')), 'wrong key shows nothing');

    check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  } finally {
    await browser.close(); srv.stop();
  }
  if (failed) { console.log(`${failed} failed`); process.exit(1); }
  console.log('all passed');
})().catch(e => { console.error(e); process.exit(1); });
