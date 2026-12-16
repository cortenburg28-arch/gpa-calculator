// report.js: the private survey report. Reads the key-protected CSV from export.php (same origin; on Vercel a rewrite
// sends it to the server), works every number out in the browser with analysis.js, and fills in dashboard.html.
// Without the key it shows nothing. The key lives in sessionStorage only; settings live in localStorage and never hold it.
(() => {
  'use strict';
  const S = window.GPAStats;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const KEY = 'gpa-dashboard-key';            // sessionStorage only
  const SETTINGS = 'gpa-report-settings';     // localStorage: school size, class sizes, reference mean, auto-refresh
  const TZ = 'America/New_York';
  const REPLY_AT = new Date('2026-12-14T02:42:00Z');   // the reply-all joke, 9:42 PM ET
  const FROZEN_AT = new Date('2026-12-14T01:55:25Z');  // last change to index.html / save.php on main, 8:55 PM ET
  const TARGET = 30;                                    // the assignment asked for about 30 students
  const WAVES = { '1': ['First email (?s=1)', 'var(--c1)'], '2': ['Reminder (?s=2)', 'var(--c2)'], 'r': ['Random follow-up (?s=r)', 'var(--cr)'], '': ['No tag', 'var(--cn)'] };
  const DEFAULTS = { school: '350', sizes: { 2027: '', 2028: '', 2029: '', 2030: '' }, ref: '', refKind: 'school', auto: true };
  let csvText = '', timer = null, inflight = null, lastGoodAt = null;

  // ---------- formatting ----------
  const f2 = x => Number.isFinite(x) ? x.toFixed(2) : '–';
  const pct = (x, d = 0) => Number.isFinite(x) ? `${(100 * x).toFixed(d)}%` : '–';
  const pts = x => Number.isFinite(x) ? `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(0)} points` : '–';
  const signed = x => Number.isFinite(x) ? `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}` : '–';
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const fmt = (d, o) => d ? new Intl.DateTimeFormat('en-US', { timeZone: TZ, ...o }).format(d) : '–';
  const when = d => d ? `${fmt(d, { weekday: 'short', month: 'short', day: 'numeric' })}, ${fmt(d, { hour: 'numeric', minute: '2-digit' })} ET` : '–';
  const clock = d => fmt(d, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  // A number the tests can check against analysis.js: the shown text plus the raw value.
  const num = (k, v, text) => `<b data-k="${k}" data-v="${Number.isFinite(v) ? v : ''}">${text ?? f2(v)}</b>`;
  // Mean or median of a group: in Print and Present a group under 5 shows only its count.
  const masked = (n, text) => n > 0 && n < S.MIN_GROUP ? `<span class="mask"><span class="full">${text}</span><span class="masked">n &lt; 5</span></span>` : text;

  // ---------- settings ----------
  function loadSettings() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem(SETTINGS)) || {}; } catch { s = {}; }
    const str = v => (typeof v === 'string' || typeof v === 'number') ? String(v) : '';
    return {
      school: 'school' in s ? str(s.school) : DEFAULTS.school,
      sizes: Object.fromEntries(S.YEARS.map(y => [y, str(s.sizes && s.sizes[y])])),
      ref: str(s.ref), refKind: s.refKind === 'group' ? 'group' : 'school', auto: s.auto !== false,
    };
  }
  function readSettings() {
    return {
      school: $('pop').value.trim(), sizes: Object.fromEntries(S.YEARS.map(y => [y, $(`size-${y}`).value.trim()])),
      ref: $('ref').value.trim(), refKind: $('refkind').value === 'group' ? 'group' : 'school', auto: $('auto').checked,
    };
  }
  function applySettings(s) {
    $('pop').value = s.school; S.YEARS.forEach(y => { $(`size-${y}`).value = s.sizes[y]; });
    $('ref').value = s.ref; $('refkind').value = s.refKind; $('auto').checked = s.auto;
  }
  const saveSettings = () => { try { localStorage.setItem(SETTINGS, JSON.stringify(readSettings())); } catch { /* private mode: settings just don't persist */ } };

  // ---------- charts (SVG, one style everywhere) ----------
  const BIN = 0.25;
  function axisRange(values) {
    const lo = values.length ? Math.min(2, Math.floor(Math.min(...values) / BIN) * BIN) : 2;
    return [lo, 4.5];
  }
  // One box plot row: whiskers to the smallest and largest values that aren't outliers, outliers as open circles, mean as a diamond.
  function boxRow(s, X, y, h, labels = true) {
    if (!s.n) return '';
    const inside = v => v >= s.lowFence - 1e-9 && v <= s.highFence + 1e-9;
    const vals = s.values || [];
    const wlo = Math.min(...vals.filter(inside)), whi = Math.max(...vals.filter(inside));
    const mid = y + h / 2, d = 5;
    let g = `<line class="whisk" x1="${X(wlo)}" x2="${X(s.q1)}" y1="${mid}" y2="${mid}"/><line class="whisk" x1="${X(s.q3)}" x2="${X(whi)}" y1="${mid}" y2="${mid}"/>`
      + `<line class="whisk" x1="${X(wlo)}" x2="${X(wlo)}" y1="${y + 6}" y2="${y + h - 6}"/><line class="whisk" x1="${X(whi)}" x2="${X(whi)}" y1="${y + 6}" y2="${y + h - 6}"/>`
      + `<rect class="box" x="${X(s.q1)}" y="${y}" width="${Math.max(1, X(s.q3) - X(s.q1))}" height="${h}" rx="3"/>`
      + `<line class="med" x1="${X(s.median)}" x2="${X(s.median)}" y1="${y}" y2="${y + h}"/>`
      + `<path class="meanmark" d="M${X(s.mean)},${mid - d} L${X(s.mean) + d},${mid} L${X(s.mean)},${mid + d} L${X(s.mean) - d},${mid} Z"/>`
      + s.outliers.map(v => `<circle class="out" cx="${X(v)}" cy="${mid}" r="4"/>`).join('');
    if (labels) {
      g += `<text x="${X(s.q1) - 4}" y="${y + h + 16}" text-anchor="end">Q1 ${f2(s.q1)}</text>`
        + `<text class="val" x="${X(s.median)}" y="${y - 6}" text-anchor="middle">median ${f2(s.median)}</text>`
        + `<text x="${X(s.q3) + 4}" y="${y + h + 16}" text-anchor="start">Q3 ${f2(s.q3)}</text>`;
    }
    return g;
  }
  const withValues = values => ({ ...S.summary(values), values: values.filter(Number.isFinite) });

  function xAxis(X, lo, hi, y, W, L, R, title) {
    let g = `<line class="axis" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/>`;
    for (let v = lo; v <= hi + 1e-9; v += BIN) {
      const major = Math.abs(v * 2 - Math.round(v * 2)) < 1e-9;
      g += `<line class="axis" x1="${X(v)}" x2="${X(v)}" y1="${y}" y2="${y + (major ? 6 : 3)}"/>`;
      if (major) g += `<text x="${X(v)}" y="${y + 20}" text-anchor="middle">${v.toFixed(1)}</text>`;
    }
    return g + `<text x="${(L + W - R) / 2}" y="${y + 40}" text-anchor="middle">${title}</text>`;
  }

  // Charts are drawn at the width they will show at (360 to 720 units), so 12 px labels stay readable on phones.
  const chartW = id => Math.round(Math.max(340, Math.min(720, $(id).clientWidth || 720)));

  function histBox(values, W = 720) {
    if (!values.length) return '<p class="muted">No responses yet.</p>';
    const s = withValues(values);
    const L = 52, R = 20, T = 46, HH = W < 500 ? 150 : 190, boxY = T + HH + 46, boxH = 26, axY = boxY + boxH + 30, H = axY + 48;
    const [lo, hi] = axisRange(values), X = v => L + (v - lo) / (hi - lo) * (W - L - R);
    const nb = Math.round((hi - lo) / BIN), counts = Array(nb).fill(0);
    values.forEach(v => { counts[Math.min(nb - 1, Math.max(0, Math.floor((v - lo) / BIN + 1e-9)))]++; });
    const max = Math.max(...counts), Y = c => T + HH - c / max * HH;
    let g = '';
    // y axis: 0 and the largest count
    g += `<line class="axis" x1="${L}" x2="${L}" y1="${T}" y2="${T + HH}"/><text x="${L - 8}" y="${T + HH + 4}" text-anchor="end">0</text>`
      + `<text x="${L - 8}" y="${Y(max) + 4}" text-anchor="end">${max}</text><line class="grid" x1="${L}" x2="${W - R}" y1="${Y(max)}" y2="${Y(max)}"/>`
      + `<text transform="translate(14 ${T + HH / 2}) rotate(-90)" text-anchor="middle">Students</text>`;
    counts.forEach((c, k) => {
      const a = lo + k * BIN, x0 = X(a) + 1, w = Math.max(2, X(Math.min(a + BIN, Math.max(S.HI, a + 0.02))) - X(a) - 2); // the top bin stops at the 4.33 ceiling
      if (c) g += `<rect class="bar" x="${x0}" y="${Y(c)}" width="${w}" height="${T + HH - Y(c)}" rx="2"/><text class="val" x="${x0 + w / 2}" y="${Y(c) - 5}" text-anchor="middle">${c}</text>`;
    });
    g += `<line class="axis" x1="${L}" x2="${W - R}" y1="${T + HH}" y2="${T + HH}"/>`;
    g += `<line class="ceil" x1="${X(S.HI)}" x2="${X(S.HI)}" y1="${T - 34}" y2="${axY}"/><text class="ceil" x="${X(S.HI) - 4}" y="${T - 26}" text-anchor="end">4.33 ceiling (all A+)</text>`;
    g += boxRow(s, X, boxY, boxH);
    g += xAxis(X, lo, hi, axY, W, L, R, 'Unweighted GPA (grade points)');
    const label = `Histogram and box plot of ${s.n} unweighted GPAs. Lowest ${f2(s.min)}, Q1 ${f2(s.q1)}, median ${f2(s.median)}, Q3 ${f2(s.q3)}, highest ${f2(s.max)}, mean ${f2(s.mean)}. `
      + `Bins of 0.25 from ${lo.toFixed(2)}: ${counts.map((c, k) => `${(lo + k * BIN).toFixed(2)} has ${c}`).join(', ')}.`;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${g}</svg>`
      + `<p class="note">The box spans Q1 to Q3, the dark line is the median, the diamond is the mean, whiskers reach the lowest and highest values that aren't outliers, and open circles are outliers by the 1.5 × IQR rule.</p>`;
  }

  // Two box plots on one axis, for early against late responders. A group under 5 is hidden in Print and Present.
  function twoBoxes(groups, W = 720) {
    const all = groups.flatMap(g => g.values);
    if (!all.length) return '<p class="muted">No responses yet.</p>';
    const L = W < 500 ? 104 : 190, R = 20, T = 30, row = 80, axY = T + row * groups.length + 6, H = axY + 48;
    const [lo, hi] = axisRange(all), X = v => L + (v - lo) / (hi - lo) * (W - L - R);
    let g = '';
    groups.forEach((gr, k) => {
      const y = T + k * row + 14, s = withValues(gr.values);
      g += `<text x="${L - 12}" y="${y + 12}" text-anchor="end" class="val">${esc(gr.label)}</text><text x="${L - 12}" y="${y + 28}" text-anchor="end">n = ${gr.values.length}</text>`;
      const box = s.n ? boxRow(s, X, y, 22) : `<text x="${L}" y="${y + 16}">No responses</text>`;
      g += s.n && s.n < S.MIN_GROUP ? `<g class="full">${box}</g><text class="masked" x="${L}" y="${y + 16}">Fewer than 5 responses, not shown</text>` : box;
    });
    g += xAxis(X, lo, hi, axY, W, L, R, 'Unweighted GPA (grade points)');
    // A group under 5 gives only its count here: CSS can't hide an attribute, and Chrome copies this label into printed PDFs.
    const label = 'Box plots of unweighted GPA: ' + groups.map(gr => { const s = S.summary(gr.values); return s.n < S.MIN_GROUP ? `${gr.label}, ${s.n} responses (fewer than 5, not summarized)` : `${gr.label}, ${s.n} responses, median ${f2(s.median)}, mean ${f2(s.mean)}`; }).join('; ') + '.';
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${g}</svg>`;
  }

  function cumulative(rows, W = 720) {
    const pts = rows.filter(r => r.t).sort((a, b) => a.t - b.t);
    if (!pts.length) return '<p class="muted">No responses yet.</p>';
    const L = 52, R = 24, T = 34, HH = W < 500 ? 170 : 220, H = T + HH + 58;
    const t0 = Math.min(S.EMAIL_AT, +pts[0].t), t1 = Math.max(+pts[pts.length - 1].t, S.EMAIL_AT + 2 * 3600e3);
    const X = t => L + (t - t0) / (t1 - t0) * (W - L - R), Y = n => T + HH - n / pts.length * HH;
    let d = `M${X(t0)},${Y(0)}`;
    pts.forEach((p, k) => { d += ` H${X(+p.t)} V${Y(k + 1)}`; });
    d += ` H${X(t1)}`;
    // Ticks: every midnight ET for a long span, otherwise five evenly spaced times.
    const span = t1 - t0, long = span > 36 * 3600e3, ticks = [];
    if (long) { for (let t = Math.ceil(t0 / 3600e3) * 3600e3; t <= t1; t += 3600e3) if (+fmt(new Date(t), { hour: 'numeric', hourCycle: 'h23' }) === 0) ticks.push(t); }
    if (ticks.length < 2) { ticks.length = 0; for (let k = 0; k <= 4; k++) ticks.push(t0 + span * k / 4); }
    const tickFmt = long ? t => fmt(new Date(t), { month: 'short', day: 'numeric' }) : t => fmt(new Date(t), { weekday: 'short', hour: 'numeric' });
    const events = [[S.EMAIL_AT, 'Email', 0], [+REPLY_AT, 'Reply-all', 14]];
    const rem = pts.find(p => p.src === '2'); if (rem) events.push([+rem.t, 'First reminder response', 28]);
    const tgt = pts.length >= TARGET ? pts[TARGET - 1] : null;
    let g = `<line class="axis" x1="${L}" x2="${L}" y1="${T}" y2="${T + HH}"/><line class="axis" x1="${L}" x2="${W - R}" y1="${T + HH}" y2="${T + HH}"/>`
      + `<text x="${L - 8}" y="${T + HH + 4}" text-anchor="end">0</text><text x="${L - 8}" y="${Y(pts.length) + 4}" text-anchor="end">${pts.length}</text>`
      + `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(pts.length)}" y2="${Y(pts.length)}"/>`
      + `<text transform="translate(14 ${T + HH / 2}) rotate(-90)" text-anchor="middle">Responses so far</text>`;
    events.forEach(([t, name, dy]) => { if (t >= t0 && t <= t1) g += `<line class="event" x1="${X(t)}" x2="${X(t)}" y1="${T - 6 + dy}" y2="${T + HH}"/><text x="${X(t) + 4}" y="${T + dy}">${esc(name)}</text>`; });
    g += `<path class="step" d="${d}"/>`;
    g += pts.map((p, k) => `<circle cx="${X(+p.t)}" cy="${Y(k + 1)}" r="3" style="fill:${(WAVES[p.src] || WAVES[''])[1]}"/>`).join('');
    if (tgt) g += `<text class="val" x="${X(+tgt.t) + 6}" y="${Y(TARGET) + 4}">30th response</text>`;
    ticks.forEach(t => { const a = X(t) < L + 30 ? 'start' : X(t) > W - R - 30 ? 'end' : 'middle'; g += `<line class="axis" x1="${X(t)}" x2="${X(t)}" y1="${T + HH}" y2="${T + HH + 5}"/><text x="${X(t)}" y="${T + HH + 20}" text-anchor="${a}">${esc(tickFmt(t))}</text>`; });
    g += `<text x="${(L + W - R) / 2}" y="${T + HH + 44}" text-anchor="middle">Time (Eastern Time)</text>`;
    const used = Object.entries(WAVES).filter(([k]) => pts.some(p => p.src === k));
    const legend = `<p class="note">${used.map(([, [n, c]]) => `<span class="dot" style="background:${c}"></span>${esc(n)}`).join(' &nbsp; ')}</p>`;
    const label = `Step chart of cumulative responses from ${when(pts[0].t)} to ${when(pts[pts.length - 1].t)}, reaching ${pts.length}.`;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${g}</svg>${legend}`;
  }

  // ---------- tables ----------
  function groupTable(groups, label, total) {
    const head = `<thead><tr><th scope="col">${label}</th><th class="n" scope="col">n</th><th class="n" scope="col">Share</th><th class="n" scope="col">Mean</th><th class="n" scope="col">Median</th></tr></thead>`;
    const body = groups.map(([name, rs, color]) => {
      const u = rs.map(r => r.u), n = u.length;
      return `<tr><th scope="row">${color ? `<span class="dot" style="background:${color}"></span>` : ''}${esc(name)}</th><td class="n">${n}</td>`
        + `<td class="n">${total ? pct(n / total) : '–'}</td><td class="n">${masked(n, f2(S.mean(u)))}</td><td class="n">${masked(n, f2(S.median(u)))}</td></tr>`;
    }).join('');
    return head + `<tbody>${body}</tbody>`;
  }

  // ---------- the report ----------
  function render() {
    const parsed = S.readCSV(csvText), records = parsed.records, rows = S.load(records);
    const set = readSettings(), n = rows.length, u = rows.map(r => r.u), w = rows.map(r => r.w);
    const su = S.summary(u), sw = S.summary(w), rate = S.responseRate(n, set.school);
    const V = S.verdicts(rows, { classSizes: set.sizes, refMean: set.ref });
    const flags = S.findFlags(rows), sens = S.sensitivity(rows);
    const refLabel = set.refKind === 'group' ? "another group's random-sample estimate" : 'true school mean';
    const asOf = lastGoodAt || new Date();

    $('asof').innerHTML = `Data as of ${esc(when(asOf))} · n = ${num('n', n, String(n))}`;

    // 1. Summary
    if (!n) {
      $('summary').innerHTML = '<p>No responses yet. Every number in this report fills in from the survey export as responses arrive.</p>';
    } else {
      const s1 = rate.valid
        ? `<p>${num('n', n, String(n))} of about ${num('school', rate.size, String(rate.size))} students added their GPA to the study, a response rate of ${num('rate', rate.rate, pct(rate.rate, 1))}.</p>`
        : `<p>${num('n', n, String(n))} ${n === 1 ? 'student' : 'students'} added their GPA to the study. ${rate.reason === 'smaller' ? 'The school size under Settings is smaller than that, so we leave out the response rate.' : 'Enter the school size, a whole number, under Settings to see the response rate.'}</p>`;
      const s2 = `<p>Their mean unweighted GPA is ${num('mean', su.mean)} (median ${num('median', su.median)}${n > 1 ? `, standard deviation ${num('sd', su.sd)}` : ''}), and their mean weighted GPA is ${num('wmean', sw.mean)}.</p>`;
      const s3 = '<p>We judge that this mean is probably higher than the true mean for all Pomfret students, for two reasons: students who care about or are proud of their grades are more likely to open the email and add their GPA, and every student saw their GPA before choosing whether to add it.</p>';
      const sign = strongestText(V.strongest, V, refLabel), against = againstText(V.against, V, refLabel);
      const s4 = V.direction === 'supports' ? `<p data-direction="supports">The strongest sign of this in our own data: ${sign}.</p>`
        : V.direction === 'mixed' ? `<p data-direction="mixed">The strongest sign of this in our own data: ${sign}. One check points the other way: ${against}.</p>`
        : V.direction === 'against' ? `<p data-direction="against">Our own data shows no clear sign of this, and one check points the other way: ${against}. That still doesn't make the sample representative, because no check can see the students who didn't answer.</p>`
        : `<p data-direction="none">Our own data shows no clear sign of this. That still doesn't make the sample representative, because no check can see the students who didn't answer.</p>`;
      const s5 = `<p>These numbers describe the ${plural(n, 'student', 'students')} who chose to respond. They can't be used as an estimate of the whole school's mean GPA, and they come with no margin of error.</p>`;
      $('summary').innerHTML = s1 + s2 + s3 + s4 + s5;
    }

    // 3. How we collected the data
    const dated = rows.filter(r => r.t).sort((a, b) => a.t - b.t);
    const tl = [
      [FROZEN_AT, 'Last change to the survey page and server code (from the project\'s history). The survey has not changed since.'],
      [new Date(S.EMAIL_AT), 'All-school email sent to students@pomfret.org. Its link carries the tag ?s=1.'],
      [REPLY_AT, 'A student replied to all, joking that the link was a scam.'],
    ];
    if (dated.length) tl.push([dated[0].t, 'First response saved.']);
    if (dated.length >= TARGET) tl.push([dated[TARGET - 1].t, `Response number ${TARGET}, the assignment's target.`]);
    const rem = dated.find(r => r.src === '2'), fol = dated.find(r => r.src === 'r');
    if (rem) tl.push([rem.t, 'First response from the reminder link (?s=2).']);
    if (fol) tl.push([fol.t, 'First response from the random-sample follow-up (?s=r).']);
    if (dated.length) tl.push([dated[dated.length - 1].t, `Latest response saved (${plural(n, 'response', 'responses')} in all).`]);
    tl.sort((a, b) => a[0] - b[0]);
    $('timeline').innerHTML = tl.map(([d, what]) => `<tr><td class="nw">${esc(when(d))}</td><td>${esc(what)}</td></tr>`).join('')
      + (rem ? '' : '<tr><td class="nw">Reminder</td><td>No reminder had gone out as of Dec 16, and no response carries the reminder tag (?s=2).</td></tr>')
      + (dated.length ? '' : '<tr><td class="nw">Responses</td><td>No responses yet.</td></tr>');
    $('cumulative').innerHTML = cumulative(rows, chartW('cumulative'));
    $('cumnote').innerHTML = `<b>Shows:</b> how fast responses arrived after the email${dated.length >= TARGET ? `, and when we passed the assignment's target of ${TARGET}` : `. We have ${n} of the assignment's target of about ${TARGET}`}. Dots are colored by link tag. `
      + '<b>Can\'t show:</b> why students answered when they did, or how many opened the link and left.';
    $('pathn').textContent = n ? `${plural(n, 'response', 'responses')} so far. This is the only number we can count.` : 'No responses yet. This is the only number we can count.';

    // 5. Results
    const k = (v, l) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    $('kpis').innerHTML = k(n, 'responses') + k(rate.valid ? pct(rate.rate, 1) : '–', rate.valid ? `response rate (of about ${rate.size})` : rate.reason === 'smaller' ? 'response rate (school size is smaller than n)' : 'response rate (enter a whole-number school size)')
      + k(f2(su.mean), 'mean unweighted') + k(f2(su.median), 'median unweighted') + k(f2(su.sd), 'standard deviation, unweighted') + k(f2(sw.mean), 'mean weighted');
    $('histbox').innerHTML = histBox(u, chartW('histbox'));
    $('describe').innerHTML = describe(su, u);
    const line = (name, a, b) => `<tr><th scope="row">${name}</th><td class="n">${a}</td><td class="n">${b}</td></tr>`;
    $('uw').innerHTML = '<thead><tr><th scope="col">Statistic</th><th class="n" scope="col">Unweighted</th><th class="n" scope="col">Weighted</th></tr></thead><tbody>'
      + line('n', su.n, sw.n) + line('Mean', f2(su.mean), f2(sw.mean)) + line('Standard deviation', f2(su.sd), f2(sw.sd))
      + line('Minimum', f2(su.min), f2(sw.min)) + line('Q1', f2(su.q1), f2(sw.q1)) + line('Median', f2(su.median), f2(sw.median))
      + line('Q3', f2(su.q3), f2(sw.q3)) + line('Maximum', f2(su.max), f2(sw.max)) + line('IQR', f2(su.iqr), f2(sw.iqr))
      + line('Outliers (1.5 × IQR rule)', su.n ? su.outliers.length : '–', sw.n ? sw.outliers.length : '–')
      + line('Shape', esc(su.shape || '–'), esc(sw.shape || '–')) + '</tbody>';
    const unknown = rows.filter(r => !S.YEARS.includes(r.year));
    $('years').innerHTML = groupTable(S.YEARS.map(y => [`Class of ${y}`, rows.filter(r => r.year === y)]).concat(unknown.length ? [['Unknown class year', unknown]] : []), 'Class', n);
    const all = rows.flatMap(r => r.levels), per = l => n ? (all.filter(x => x === l).length / n).toFixed(1) : '–';
    $('levels').innerHTML = '<thead><tr><th scope="col">Level</th><th class="n" scope="col">Courses</th><th class="n" scope="col">Share of courses</th><th class="n" scope="col">Per respondent</th></tr></thead><tbody>'
      + [['CP', 'College Prep'], ['HON', 'Honors'], ['ADV', 'Advanced']].map(([key, name]) => {
        const c = all.filter(x => x === key).length;
        return `<tr><th scope="row">${name}</th><td class="n">${c}</td><td class="n">${all.length ? pct(c / all.length) : '–'}</td><td class="n">${per(key)}</td></tr>`;
      }).join('') + '</tbody>';
    const adv = r => r.levels.filter(l => l === 'ADV').length;
    $('byadv').innerHTML = groupTable([['None', rows.filter(r => adv(r) === 0)], ['1 or 2', rows.filter(r => adv(r) >= 1 && adv(r) <= 2)], ['3 or more', rows.filter(r => adv(r) >= 3)]], 'Advanced courses', n);

    // 6. Evidence
    $('evidence').innerHTML = evidence(V, su, rows, set, refLabel);

    // 7. Data quality
    const fl = [];
    for (const b of flags.bursts) fl.push(`<p class="alert"><strong>Burst:</strong> ${b.n} new responses between ${esc(when(b.from))} and ${esc(clock(b.to))} (5 or more inside 60 seconds).</p>`);
    for (const [x, y] of flags.twins) fl.push(`<p class="alert"><strong>Identical records:</strong> same class year, course levels and GPAs, saved at ${esc(when(x.t))} and ${esc(clock(y.t))}.</p>`);
    if (!flags.bursts.length && !flags.twins.length) fl.push(`<p>${n ? 'No bursts or identical records so far.' : 'No responses yet, so nothing to flag.'}</p>`);
    if (flags.edited.length) fl.push(`<p class="note">${plural(flags.edited.length, 'response was', 'responses were')} changed after the first save. Same browser, so the row was updated, not duplicated. Not a problem.</p>`);
    const untagged = rows.filter(r => !r.src).length;
    if (untagged) fl.push(`<p class="note">${plural(untagged, 'response has', 'responses have')} no link tag (opened without ?s=). That includes our own test responses, if any.</p>`);
    const finals = rows.filter(r => r.basis && r.basis !== 'term').length;
    if (finals) fl.push(`<p class="note">${plural(finals, 'response says', 'responses say')} final grades, which the survey page never sends. We keep them under our rule and note them here.</p>`);
    if (parsed.malformed) fl.push(`<p class="note">${plural(parsed.malformed, 'line', 'lines')} of the export could not be read and ${parsed.malformed === 1 ? 'is' : 'are'} left out.</p>`);
    if (records.length > n) fl.push(`<p class="note">${plural(records.length - n, 'row has', 'rows have')} a GPA we could not read and ${records.length - n === 1 ? 'is' : 'are'} left out.</p>`);
    $('flags').innerHTML = fl.join('');
    $('sens').innerHTML = '<thead><tr><th scope="col"></th><th class="n" scope="col">n</th><th class="n" scope="col">Mean</th><th class="n" scope="col">Median</th><th class="n" scope="col">SD</th></tr></thead><tbody>'
      + `<tr><th scope="row">Every response</th><td class="n">${sens.all.n}</td><td class="n">${f2(sens.all.mean)}</td><td class="n">${f2(sens.all.median)}</td><td class="n">${f2(sens.all.sd)}</td></tr>`
      + `<tr><th scope="row">Without flagged responses</th><td class="n">${sens.kept.n}</td><td class="n">${f2(sens.kept.mean)}</td><td class="n">${f2(sens.kept.median)}</td><td class="n">${f2(sens.kept.sd)}</td></tr></tbody>`;

    // 8. Conclusions
    $('conclude').textContent = n
      ? `The numbers in this report describe the ${plural(n, 'student', 'students')} who chose to respond. They can't be generalized to all Pomfret students. We can say what our respondents look like. We can't say what the school looks like.`
      : 'No responses yet. When they arrive, the numbers will describe only the students who chose to respond.';
    const rr = rows.filter(r => r.src === 'r'), rest = rows.filter(r => r.src !== 'r');
    $('followup').innerHTML = rr.length
      ? `<p>Some responses came through the random-sample link (?s=r). If those students were chosen at random and most of them answered, their mean is closer to the school's than ours. ${rr.length < S.MIN_GROUP ? 'With fewer than 5, it is too few to read yet.' : ''}</p>`
        + `<figure><p class="ftitle"><span class="fnum">Table 8.1</span>Random follow-up against everyone else</p><div class="tablewrap"><table>${groupTable([['Random follow-up (?s=r)', rr, WAVES.r[1]], ['Everyone else', rest]], 'Group', n)}</table></div>`
        + '<figcaption><b>Shows:</b> whether the randomly chosen students look different. <b>Can\'t show:</b> much while the follow-up group is small. In print and when presenting, groups under 5 show only their count.</figcaption></figure>'
      : '<p>We reserved the link tag ?s=r for a follow-up with randomly chosen students. No responses carry it yet.</p>';

    // 10. Raw table
    const sorted = [...rows].sort((a, b) => (b.t || 0) - (a.t || 0));
    $('raw').innerHTML = '<thead><tr><th scope="col">First saved</th><th scope="col">Class</th><th scope="col">Levels</th><th class="n" scope="col">Unweighted</th><th class="n" scope="col">Weighted</th><th scope="col">Wave</th><th scope="col">Flags</th></tr></thead><tbody>'
      + (sorted.length ? sorted.map(r => {
        const f = flags.byRow.get(r) || [];
        return `<tr class="${f.length ? 'flagged' : ''}"><td>${esc(when(r.t))}</td><td>${esc(r.year)}</td><td>${esc(r.levels.join(' '))}</td>`
          + `<td class="n">${f2(r.u)}</td><td class="n">${f2(r.w)}</td><td>${esc((WAVES[r.src] || [r.src || 'No tag'])[0])}</td><td>${esc(f.join(', '))}</td></tr>`;
      }).join('') : '<tr><td colspan="7">No responses yet.</td></tr>') + '</tbody>';
  }

  // The generated paragraph on shape, center, variability and outliers.
  function describe(s, u) {
    if (!s.n) return '<p>No responses yet.</p>';
    const top = u.filter(x => x >= 4).length;
    const shape = s.shape ? `The distribution of unweighted GPA is ${s.shape}.` : 'With fewer than 5 responses we don\'t judge the shape.';
    const out = s.outliers.length
      ? `By the 1.5 × IQR rule (below ${f2(s.lowFence)} or above ${f2(s.highFence)}), ${plural(s.outliers.length, 'response is an outlier', 'responses are outliers')}: ${s.outliers.map(f2).join(', ')}.`
      : `No response is an outlier by the 1.5 × IQR rule (below ${f2(s.lowFence)} or above ${f2(s.highFence)}).`;
    return `<p><span class="term">Shape.</span> ${shape} ${s.shape ? esc(S.SHAPE_RULE) : ''}</p>`
      + `<p><span class="term">Center.</span> The mean is ${f2(s.mean)} and the median is ${f2(s.median)}.${s.n >= 5 && s.shape === 'skewed left' ? ' The low values pull the mean below the median, so the median is the better summary of a typical respondent.' : ''}</p>`
      + `<p><span class="term">Variability.</span> ${s.n > 1 ? `The standard deviation is ${f2(s.sd)}, ` : ''}the IQR is ${f2(s.iqr)}, and the range runs from ${f2(s.min)} to ${f2(s.max)}.</p>`
      + `<p><span class="term">Outliers.</span> ${out}</p>`
      + `<p><span class="term">The ceiling.</span> No one can score above 4.33 (all A+), so the top of the distribution is cut off. ${plural(top, 'response sits', 'responses sit')} at 4.00 or above (${pct(top / s.n)}). A ceiling bunches values at the top and stretches the tail to the left, whoever responds.</p>`;
  }

  function strongestText(key, V, refLabel) {
    const fl = V.floorStats, el = V.earlyLateStats, rf = V.refStats;
    if (key === 'reference') return `our mean is ${num('refdiff', rf.diff, f2(rf.diff))} points above the ${refLabel} of ${f2(rf.ref)}`;
    if (key === 'earlyLate') return el.mode === 'wave'
      ? `students who answered the reminder averaged ${num('eldiff', -el.diff, f2(-el.diff))} points lower than those who answered the first email`
      : `students who added their GPA more than ${S.EARLY_HOURS} hours after the email averaged ${num('eldiff', -el.diff, f2(-el.diff))} points lower than the earlier ones`;
    if (key === 'floor') return `${fl.below300 ? `only ${num('below300', fl.below300, String(fl.below300))} of ${fl.n} responses (${pct(fl.share300)}) are` : `${num('below300', 0, 'none')} of the ${fl.n} responses is`} below a B average (3.00), and the lowest is ${num('lowest', fl.lowest)}`;
    return '';
  }
  function againstText(key, V, refLabel) {
    const el = V.earlyLateStats, rf = V.refStats;
    if (key === 'reference') return `our mean is ${f2(-rf.diff)} points below the ${refLabel} of ${f2(rf.ref)}`;
    if (key === 'earlyLate') return el.mode === 'wave'
      ? `students who answered the reminder averaged ${f2(el.diff)} points higher than those who answered the first email`
      : `students who added their GPA later averaged ${f2(el.diff)} points higher than the earlier ones`;
    return '';
  }

  const BADGE = { supports: 'Points to a mean that is too high', against: 'Points the other way', none: 'No clear sign', unclear: 'Too little data', uneven: 'Uneven mix', even: 'No clear sign', info: 'Context' };
  const card = (title, verdict, fig, reading, strength) =>
    `<div class="evidence" data-check="${title.split(' ')[0].toLowerCase()}" data-verdict="${verdict}"><h4>${title}<span class="verdict ${verdict}">${BADGE[verdict]}</span></h4>${fig}`
    + `<p class="reading">${reading}</p><p class="strength"><b>How strong:</b> ${strength}</p></div>`;

  function evidence(V, su, rows, set, refLabel) {
    const n = rows.length, fl = V.floorStats, el = V.earlyLateStats, mix = V.mixStats, rf = V.refStats;
    const out = [];
    // Floor
    const floorTable = `<figure><p class="ftitle"><span class="fnum">Table 6.1</span>The bottom of the distribution</p><div class="tablewrap"><table><tbody>`
      + `<tr><th scope="row">Lowest unweighted GPA</th><td class="n">${f2(fl.lowest)}</td></tr>`
      + `<tr><th scope="row">Below 3.00 (a B average)</th><td class="n">${fl.below300} of ${fl.n} (${pct(fl.share300)})</td></tr>`
      + `<tr><th scope="row">Below 3.33 (a B+ average)</th><td class="n">${fl.below333} of ${fl.n} (${pct(fl.share333)})</td></tr></tbody></table></div>`
      + '<figcaption><b>Shows:</b> how many respondents are near the bottom of the scale. <b>Can\'t show:</b> how many Pomfret students are there. We have no school-wide figure to compare with.</figcaption></figure>';
    out.push(card('Floor of the distribution', V.floor, floorTable,
      V.floor === 'unclear' ? `With ${plural(n, 'response', 'responses')}, there are too few to judge the bottom of the distribution. We read this check from 10 responses.`
        : V.floor === 'supports' ? `${fl.below300 ? `Only ${fl.below300} of ${fl.n} responses (${pct(fl.share300)}) are` : `None of the ${fl.n} responses is`} below 3.00, and the lowest is ${f2(fl.lowest)}. We would expect a whole school to have more students below a B average, so the bottom of the scale looks missing.`
        : `${fl.below300} of ${fl.n} responses (${pct(fl.share300)}) are below 3.00, and the lowest is ${f2(fl.lowest)}. The bottom of the scale is represented, so this check shows no clear sign of bias.`,
      V.floor === 'supports' ? `Moderate. We don't know how many Pomfret students are below 3.00, so this rests on our judgment that the real share is above ${pct(S.FLOOR_SHARE)}. It is the most direct look we have at who is missing.`
        : V.floor === 'none' ? 'Low-GPA students can be under-represented without being absent, so this doesn\'t show the sample is representative.'
        : 'None yet.'));
    // Early against late
    const groups = el.mode === 'wave'
      ? [{ label: 'First email', values: rows.filter(r => r.src === '1').map(r => r.u) }, { label: 'Reminder', values: rows.filter(r => r.src === '2').map(r => r.u) }]
      : [{ label: 'Within 3 hours', values: rows.filter(r => r.src !== 'r' && r.t && +r.t <= +el.cutoff).map(r => r.u) }, { label: 'Later', values: rows.filter(r => r.src !== 'r' && r.t && +r.t > +el.cutoff).map(r => r.u) }];
    const elFig = `<figure><p class="ftitle"><span class="fnum">Figure 6.1</span>Early and late responders</p>${twoBoxes(groups, Math.max(340, chartW('evidence') - 48))}`
      + '<figcaption><b>Shows:</b> the spread of GPAs in each group on one scale. <b>Can\'t show:</b> why a student answered early or late. In print and when presenting, a group under 5 is not drawn.</figcaption></figure>'
      + `<figure><p class="ftitle"><span class="fnum">Table 6.2</span>Early and late responders</p><div class="tablewrap"><table><thead><tr><th scope="col">Group</th><th class="n" scope="col">n</th><th class="n" scope="col">Mean</th><th class="n" scope="col">Median</th></tr></thead><tbody>`
      + [el.early, el.late].map(g => `<tr><th scope="row">${esc(g.label)}</th><td class="n">${g.n}</td><td class="n">${masked(g.n, f2(g.mean))}</td><td class="n">${masked(g.n, f2(g.median))}</td></tr>`).join('')
      + `<tr><th scope="row">Late minus early</th><td class="n"></td><td class="n">${el.readable ? signed(el.diff) : masked(Math.min(el.early.n, el.late.n), signed(el.diff))}</td><td class="n">${el.readable ? signed(el.diffMedian) : masked(Math.min(el.early.n, el.late.n), signed(el.diffMedian))}</td></tr></tbody></table></div>`
      + `<figcaption><b>Shows:</b> whether students who took longer to answer have lower GPAs. <b>Can't show:</b> the GPAs of students who never answered. Late responders are only a rough stand-in for them.${el.undated ? ` ${plural(el.undated, 'response has', 'responses have')} no save time and ${el.undated === 1 ? 'is' : 'are'} left out.` : ''}</figcaption></figure>`;
    const how = el.mode === 'wave'
      ? 'We compare students who answered the first email with those who answered the reminder.'
      : `No reminder wave has 5 responses, so we compare students who added their GPA within 3 hours of the email (by ${esc(when(el.cutoff))}) with those who added it later.`;
    const elRead = V.earlyLate === 'unclear' ? `${how} Too few to compare yet: we need at least 5 in each group (now ${el.early.n} and ${el.late.n}).`
      : V.earlyLate === 'supports' ? `${how} Late responders averaged ${f2(-el.diff)} points lower (${f2(el.late.mean)} against ${f2(el.early.mean)}). If late responders are more like students who never answered, the true mean is lower than ours.`
      : V.earlyLate === 'against' ? `${how} Late responders averaged ${f2(el.diff)} points higher (${f2(el.late.mean)} against ${f2(el.early.mean)}). This check points the other way: students who needed more time were not weaker students.`
      : `${how} The two means are within ${S.GAP.toFixed(2)} points of each other (${f2(el.late.mean)} against ${f2(el.early.mean)}). No clear sign of bias here.`;
    out.push(card('Early against late responders', V.earlyLate, elFig, elRead,
      V.earlyLate === 'unclear' ? 'None yet.' : `Weak to moderate. Late responders are only a rough stand-in for students who never answered, and groups of ${el.early.n} and ${el.late.n} can differ by chance.`));
    // Class mix
    const mixTable = `<figure><p class="ftitle"><span class="fnum">Table 6.3</span>Class year: our sample against the school</p><div class="tablewrap"><table><thead><tr><th scope="col">Class</th><th class="n" scope="col">n</th><th class="n" scope="col">Sample share</th><th class="n" scope="col">School share</th><th class="n" scope="col">Difference</th></tr></thead><tbody>`
      + mix.years.map(y => `<tr><th scope="row">${y.year}${S.AUTHOR_YEARS.includes(y.year) ? ' (an author\'s class)' : ''}</th><td class="n">${y.n}</td><td class="n">${pct(y.sampleShare)}</td><td class="n">${pct(y.schoolShare)}${mix.assumed ? '*' : ''}</td><td class="n">${pts(y.diffPts)}</td></tr>`).join('')
      + `</tbody></table></div><figcaption>${mix.assumed ? `* Assumed: ${mix.reason === 'smaller' ? 'a class size under Settings is smaller than that class\'s number of responses' : mix.reason === 'invalid' ? 'the class sizes under Settings must be four whole numbers' : 'no class sizes entered under Settings'}, so we treat the four classes as equal. ` : ''}`
      + `${!mix.assumed && Number.isFinite(rateSize(set)) && mix.schoolTotal !== rateSize(set) ? `The class sizes add up to ${mix.schoolTotal}, not the school size of ${rateSize(set)}. Shares use the class sizes. ` : ''}`
      + `${mix.unknown ? `${plural(mix.unknown, 'response has', 'responses have')} an unknown class year and ${mix.unknown === 1 ? 'is' : 'are'} left out. ` : ''}<b>Shows:</b> who chose to answer. <b>Can't show:</b> whether their grades differ from their classmates'.</figcaption></figure>`;
    out.push(card('Class mix against the school', V.classMix, mixTable,
      V.classMix === 'unclear' ? 'Too few responses to judge the class mix. We read this check from 10 responses.'
        : V.classMix === 'uneven' ? `Our two classes (2027 and 2028) make up ${pct(mix.authors.sampleShare)} of responses against about ${pct(mix.authors.schoolShare)} of the school, ${pts(mix.authors.diffPts)} more. Students who know us were more likely to answer.`
        : `Our two classes (2027 and 2028) make up ${pct(mix.authors.sampleShare)} of responses against about ${pct(mix.authors.schoolShare)} of the school. No clear pull toward the people who know us.`,
      V.classMix === 'uneven' ? 'Weak as evidence about GPA. It shows that answering depended on who you know, not that those students have higher grades.'
        : V.classMix === 'even' ? 'An even mix by class doesn\'t mean an even mix by GPA within each class.' : 'None yet.'));
    // Mean against median and shape
    const shapeTable = `<figure><p class="ftitle"><span class="fnum">Table 6.4</span>Mean, median and shape</p><div class="tablewrap"><table><tbody>`
      + `<tr><th scope="row">Mean</th><td class="n">${f2(su.mean)}</td></tr><tr><th scope="row">Median</th><td class="n">${f2(su.median)}</td></tr>`
      + `<tr><th scope="row">Mean minus median</th><td class="n">${signed(su.mean - su.median)}</td></tr><tr><th scope="row">Shape (Figure 5.1)</th><td class="n">${esc(su.shape || '–')}</td></tr></tbody></table></div>`
      + '<figcaption><b>Shows:</b> how the mean and median compare and what that says about shape. <b>Can\'t show:</b> bias. A skewed shape can come from the grades themselves.</figcaption></figure>';
    out.push(card('Mean against median and shape', 'info', shapeTable,
      !su.n ? 'No responses yet.' : su.shape
        ? `The mean is ${f2(su.mean)} and the median is ${f2(su.median)}, so the shape is ${su.shape}. Grades that bunch near a ceiling of 4.33 tend to look skewed left whoever answers.`
        : 'Too few responses to judge the shape.',
      'None on its own. The shape tells us which center to trust: when it is skewed, the median is the more resistant summary. It can\'t tell us whether the sample is biased.'));
    // Reference
    const refTable = rf.valid ? `<figure><p class="ftitle"><span class="fnum">Table 6.5</span>Our mean against a reference</p><div class="tablewrap"><table><tbody>`
      + `<tr><th scope="row">Our mean</th><td class="n">${f2(rf.mean)}</td></tr><tr><th scope="row">Reference (${esc(refLabel)})</th><td class="n">${f2(rf.ref)}</td></tr>`
      + `<tr><th scope="row">Ours minus reference</th><td class="n">${signed(rf.diff)}</td></tr></tbody></table></div>`
      + '<figcaption><b>Shows:</b> the gap between our mean and the reference. <b>Can\'t show:</b> how much of the gap is bias and how much is chance.</figcaption></figure>' : '';
    out.push(card('Our mean against a reference', rf.valid ? V.reference : 'unclear', refTable,
      !rf.entered ? 'No reference mean entered. If we learn the true school mean, or another group finds a mean from a random sample, it goes under Settings and this card compares.'
        : !rf.valid ? 'The reference mean entered is outside 0 to 4.33, so we ignore it.'
        : !n ? 'No responses yet.'
        : V.reference === 'supports' ? `Our mean is ${f2(rf.diff)} points above the ${esc(refLabel)} of ${f2(rf.ref)}.`
        : V.reference === 'against' ? `Our mean is ${f2(-rf.diff)} points below the ${esc(refLabel)} of ${f2(rf.ref)}. This check points the other way.`
        : `Our mean is within ${S.GAP.toFixed(2)} points of the ${esc(refLabel)} of ${f2(rf.ref)}. No clear sign of bias here.`,
      !rf.valid ? 'None yet.' : set.refKind === 'group' ? 'Moderate. Another group\'s random sample has its own chance variation, so a small gap could be luck.' : 'Strong. A true school mean is the parameter itself, so the gap is our bias plus our chance variation.'));
    return out.join('');
  }
  const rateSize = set => { const r = S.responseRate(0, set.school); return r.valid ? r.size : NaN; };

  // ---------- loading ----------
  // Before the first good load the report is hidden, so a problem shows under the key form instead.
  function status(msg) { if (lastGoodAt) $('updated').textContent = msg; else $('error').textContent = msg; }
  // Everything render() writes. Cleared when the key is forgotten or refused, so no response data stays in the page.
  const FILLED = ['asof', 'summary', 'timeline', 'cumulative', 'cumnote', 'pathn', 'kpis', 'histbox', 'describe', 'uw', 'years', 'levels', 'byadv', 'evidence', 'flags', 'sens', 'conclude', 'followup', 'raw', 'updated'];
  let generation = 0; // bumped by showGate, so a request that started before Forget key is thrown away
  function refresh() {
    if (inflight) return inflight;                  // pressing Refresh twice reuses the request already running
    inflight = load().finally(() => { inflight = null; });
    return inflight;
  }
  async function load() {
    const key = sessionStorage.getItem(KEY);
    if (!key) return showGate();
    const gen = generation, stale = () => gen !== generation || sessionStorage.getItem(KEY) !== key;
    const keep = lastGoodAt ? ` Showing data from ${clock(lastGoodAt)}.` : '';
    let res, text;
    try {
      res = await fetch(`export.php?key=${encodeURIComponent(key)}`, { cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer' });
      if (stale()) return;
      if (res.status === 403) { sessionStorage.removeItem(KEY); return showGate('Wrong key, or the export is turned off on the server.'); }
      if (!res.ok) { status(`Server error ${res.status} at ${clock(new Date())}. Will try again.${keep}`); return; }
      if (!(res.headers.get('content-type') || '').includes('csv')) { status(`Got a page instead of data at ${clock(new Date())} (a security check?). Reload the page.${keep}`); return; }
      text = await res.text();
    } catch {
      if (stale()) return;
      status(`Could not reach the server at ${clock(new Date())}. Will try again.${keep}`);
      return;
    }
    if (stale()) return;
    csvText = text; lastGoodAt = new Date(); $('error').textContent = '';
    $('gate').hidden = true; $('app').hidden = false;
    render();
    status(`Updated ${clock(lastGoodAt)} ET.`);
  }
  function showGate(msg = '') {
    clearInterval(timer); timer = null; generation++;
    csvText = ''; lastGoodAt = null;
    FILLED.forEach(id => { $(id).innerHTML = ''; });
    document.body.classList.remove('present');
    $('app').hidden = true; $('gate').hidden = false; $('error').textContent = msg; $('key').focus();
  }
  function schedule() { clearInterval(timer); timer = $('auto').checked && sessionStorage.getItem(KEY) ? setInterval(refresh, 60000) : null; }
  function setPresent(on) {
    document.body.classList.toggle('present', on);
    $('present').setAttribute('aria-pressed', String(on));
    if (on) { $('settings').open = false; $('exit-present').focus(); }
  }

  // ---------- wiring ----------
  applySettings(loadSettings());
  $('keyform').addEventListener('submit', e => {
    e.preventDefault();
    const key = $('key').value.trim(); $('key').value = '';
    if (!key) return;
    sessionStorage.setItem(KEY, key);
    refresh().then(schedule);
  });
  $('refresh').addEventListener('click', () => { refresh(); });
  $('auto').addEventListener('change', () => { saveSettings(); schedule(); });
  $('settings').addEventListener('input', () => { saveSettings(); if (lastGoodAt) render(); });
  $('settings').addEventListener('change', () => { saveSettings(); if (lastGoodAt) render(); });
  $('forget').addEventListener('click', () => { sessionStorage.removeItem(KEY); showGate(); });
  $('print').addEventListener('click', () => { $('settings').open = false; window.print(); });
  $('present').addEventListener('click', () => setPresent(!document.body.classList.contains('present')));
  $('exit-present').addEventListener('click', () => setPresent(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('present')) setPresent(false); });
  $('download').addEventListener('click', () => {
    if (!csvText) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csvText], { type: 'text/csv' }));
    a.download = `gpa-responses-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  // Redraw the charts at the new width after a resize (phones turning sideways, a window dragged narrower).
  let lastW = innerWidth, resizeT = null;
  addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (Math.abs(innerWidth - lastW) > 40 && lastGoodAt) { lastW = innerWidth; render(); } }, 200); });
  // Section nav: open on wide screens, a collapsed list on phones; highlights the section in view.
  const wide = matchMedia('(min-width: 1180px)');
  const syncToc = () => { $('tocd').open = wide.matches; };
  wide.addEventListener('change', syncToc); syncToc();
  $('tocd').addEventListener('click', e => { if (e.target.closest('a') && !wide.matches) $('tocd').open = false; });
  if ('IntersectionObserver' in window) {
    const links = [...document.querySelectorAll('#toc a')];
    const io = new IntersectionObserver(es => es.forEach(en => {
      if (en.isIntersecting) links.forEach(a => a.classList.toggle('on', a.getAttribute('href') === `#${en.target.id}`));
    }), { rootMargin: '-80px 0px -70% 0px' });
    document.querySelectorAll('section.sec').forEach(s => io.observe(s));
  }

  if (sessionStorage.getItem(KEY)) refresh().then(schedule); else showGate();
})();
