// analysis.js: the statistics behind the survey report. Pure functions, no DOM, no network.
// dashboard.html loads it with a script tag (as window.GPAStats); node tests load it with require().
// Level: The Practice of Statistics 6e, chapters 1 to 4. Descriptive statistics only.
(function (root) {
  'use strict';

  const HI = 4.33;                                   // top of the unweighted scale (A+)
  const YEARS = ['2027', '2028', '2029', '2030'];
  const AUTHOR_YEARS = ['2027', '2028'];             // the two of us are in these classes
  const EMAIL_AT = Date.parse('2026-12-14T02:14:00Z'); // all-school email, Sun Dec 13 2026, 9:14 PM ET
  const EARLY_HOURS = 3;                             // "early" = first saved within 3 hours of the email
  const MIN_GROUP = 5;                               // a group smaller than this is too small to read
  const BURST_N = 5, BURST_S = 60, TWIN_S = 600;     // 5+ new responses inside 60 s; identical records within 10 min
  const EPS = 1e-9;                                  // guards comparisons on exact edges against float error
  const SHAPE_RULE = 'We call the shape skewed left when the mean is below the median by more than a tenth of the standard deviation, '
    + 'skewed right when it is above the median by more than that, and roughly symmetric otherwise. With fewer than 5 responses we do not judge the shape.';

  // ---------- Reading the export ----------

  // CSV with quoted fields, as fputcsv writes it. Returns the records plus how many lines had the wrong number of fields.
  // An unterminated quote would swallow every later line into one field, so that line is counted as unreadable and
  // parsing starts again on the next line: every data line ends up either read or counted.
  function readCSV(text) {
    text = String(text ?? '').replace(/^﻿/, '');
    const lines = []; let unterminated = 0;
    while (true) {
      let row = [], f = '', q = false, rowStart = 0;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
        else if (c === '"') q = true;
        else if (c === ',') { row.push(f); f = ''; }
        else if (c === '\n') { row.push(f); lines.push(row); row = []; f = ''; rowStart = i + 1; }
        else if (c !== '\r') f += c;
      }
      if (!q) { if (f || row.length) { row.push(f); lines.push(row); } break; }
      unterminated++;
      const nl = text.indexOf('\n', rowStart);
      if (nl < 0) break;
      text = text.slice(nl + 1);
    }
    if (!lines.length) return { records: [], malformed: unterminated };
    const head = lines.shift();
    const blank = r => r.length === 1 && r[0] === '';
    const good = lines.filter(r => r.length === head.length);
    return {
      records: good.map(r => Object.fromEntries(head.map((h, i) => [h, r[i]]))),
      malformed: unterminated + lines.filter(r => r.length !== head.length && !blank(r)).length,
    };
  }
  const parseCSV = text => readCSV(text).records;

  // SQLite datetime('now') is UTC "YYYY-MM-DD HH:MM:SS". Anything unreadable is null, never an Invalid Date.
  function utc(s) {
    if (!s) return null;
    s = String(s).trim();
    const d = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? new Date(s.replace(' ', 'T') + 'Z') : new Date(s);
    return Number.isNaN(+d) ? null : d;
  }

  // One row per readable response. t is first_saved_at, falling back to saved_at for rows saved before that column existed.
  function load(records) {
    return (records || []).map((r, i) => {
      const first = utc(r.first_saved_at), saved = utc(r.saved_at);
      return {
        i, year: String(r.class_of ?? '').trim(), levels: String(r.levels ?? '').split(',').map(s => s.trim()).filter(Boolean),
        u: parseFloat(r.gpa), w: parseFloat(r.weighted_gpa),
        first, saved, t: first || saved, src: String(r.source ?? '').trim(), basis: String(r.grade_basis ?? '').trim(),
      };
    }).filter(r => Number.isFinite(r.u) && r.u >= 0 && r.u <= HI + 0.005);
  }

  // ---------- Descriptive statistics (TPS chapter 1) ----------

  const nums = a => (a || []).filter(Number.isFinite);
  const mean = a => { a = nums(a); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN; };
  // Sample standard deviation s, dividing by n - 1.
  const sd = a => { a = nums(a); if (a.length < 2) return NaN; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
  function median(a) { a = nums(a); if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

  // Quartiles are medians of the lower and upper halves, leaving out the median when n is odd (the TPS method).
  function fiveNum(a) {
    a = nums(a); if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
    const lower = s.slice(0, m), upper = s.slice(s.length % 2 ? m + 1 : m);
    return { min: s[0], q1: median(lower.length ? lower : s), med: median(s), q3: median(upper.length ? upper : s), max: s[s.length - 1] };
  }

  function shapeOf(n, m, med, s) {
    if (n < 5) return null;
    const gap = m - med, tol = 0.1 * (Number.isFinite(s) ? s : 0) + EPS;
    return gap < -tol ? 'skewed left' : gap > tol ? 'skewed right' : 'roughly symmetric';
  }

  // Everything TPS chapter 1 asks for: center, spread, five-number summary, 1.5 x IQR outliers, and a shape word (SHAPE_RULE).
  function summary(values) {
    const v = nums(values).sort((a, b) => a - b), n = v.length;
    if (!n) return { n: 0, mean: NaN, median: NaN, sd: NaN, min: NaN, q1: NaN, q3: NaN, max: NaN, iqr: NaN, lowFence: NaN, highFence: NaN, outliers: [], shape: null };
    const f = fiveNum(v), m = mean(v), s = sd(v), iqr = f.q3 - f.q1;
    const lowFence = f.q1 - 1.5 * iqr, highFence = f.q3 + 1.5 * iqr;
    return {
      n, mean: m, median: f.med, sd: s, min: f.min, q1: f.q1, q3: f.q3, max: f.max, iqr, lowFence, highFence,
      outliers: v.filter(x => x < lowFence - EPS || x > highFence + EPS), shape: shapeOf(n, m, f.med, s),
    };
  }

  // The bottom of the distribution: lowest GPA and how many are under a B average (3.00) and under a B+ (3.33).
  function floor(values) {
    const v = nums(values), n = v.length;
    const below300 = v.filter(x => x < 3).length, below333 = v.filter(x => x < 3.33 - EPS).length;
    return { n, lowest: n ? Math.min(...v) : NaN, below300, share300: n ? below300 / n : NaN, below333, share333: n ? below333 / n : NaN };
  }

  // ---------- Data quality flags ----------

  // Bursts of new responses and identical records close together. Returns flags per row in a Map, so rows are never changed.
  function findFlags(rows) {
    const byTime = (rows || []).filter(r => r.t).sort((a, b) => a.t - b.t || a.i - b.i);
    const byRow = new Map(), mark = (r, f) => { const l = byRow.get(r) || []; if (!l.includes(f)) l.push(f); byRow.set(r, l); };
    const bursts = [];
    for (let a = 0, b = 0; b < byTime.length; b++) {
      while (byTime[b].t - byTime[a].t > BURST_S * 1000) a++;
      if (b - a + 1 >= BURST_N) {
        const last = bursts[bursts.length - 1];
        if (last && last.end >= a) last.end = b; else bursts.push({ start: a, end: b });
      }
    }
    bursts.forEach(x => { for (let k = x.start; k <= x.end; k++) mark(byTime[k], 'burst'); });
    const twins = [];
    for (let a = 0; a < byTime.length; a++) for (let b = a + 1; b < byTime.length; b++) {
      const x = byTime[a], y = byTime[b];
      if (y.t - x.t > TWIN_S * 1000) break;
      if (x.year === y.year && x.u === y.u && x.w === y.w && x.levels.join() === y.levels.join()) { twins.push([x, y]); mark(x, 'identical'); mark(y, 'identical'); }
    }
    const edited = (rows || []).filter(r => r.first && r.saved && r.saved - r.first > 1000);
    return { bursts: bursts.map(x => ({ n: x.end - x.start + 1, from: byTime[x.start].t, to: byTime[x.end].t })), twins, edited, byRow };
  }

  // The summary with flagged rows (bursts, identical records) removed, beside the full summary.
  function sensitivity(rows) {
    rows = rows || [];
    const { byRow } = findFlags(rows);
    const kept = rows.filter(r => !byRow.has(r));
    const all = summary(rows.map(r => r.u)), k = summary(kept.map(r => r.u));
    return { all, kept: k, removed: rows.length - kept.length, diffMean: k.mean - all.mean };
  }

  // ---------- Checks for bias ----------

  const group = (label, rs) => { const u = rs.map(r => r.u); return { label, n: u.length, mean: mean(u), median: median(u) }; };

  // Early against late responders. With at least 5 reminder responses (?s=2) we compare the waves; otherwise we
  // compare responses first saved within 3 hours of the email with later ones. Random-sample follow-ups (?s=r) are left out.
  // All times are compared as UTC instants, so the viewer's time zone never changes the groups.
  function earlyLate(rows) {
    const pool = (rows || []).filter(r => r.src !== 'r');
    const tag2 = pool.filter(r => r.src === '2');
    let mode, early, late, undated = 0;
    const cutoff = EMAIL_AT + EARLY_HOURS * 3600 * 1000;
    if (tag2.length >= MIN_GROUP) {
      mode = 'wave';
      early = group('First email (?s=1)', pool.filter(r => r.src === '1'));
      late = group('Reminder (?s=2)', tag2);
    } else {
      mode = 'time';
      const dated = pool.filter(r => r.t);
      undated = pool.length - dated.length;
      early = group(`Within ${EARLY_HOURS} hours of the email`, dated.filter(r => +r.t <= cutoff));
      late = group(`More than ${EARLY_HOURS} hours after`, dated.filter(r => +r.t > cutoff));
    }
    const both = early.n && late.n;
    return {
      mode, cutoff: new Date(cutoff), early, late, undated,
      diff: both ? late.mean - early.mean : NaN, diffMedian: both ? late.median - early.median : NaN,
      readable: early.n >= MIN_GROUP && late.n >= MIN_GROUP,
    };
  }

  // Sample share by class year against the school share, in percentage points. Class sizes count only when all four
  // are positive numbers; otherwise we assume four equal classes and say so (assumed: true).
  function classMix(rows, classSizes) {
    rows = rows || [];
    const sizes = YEARS.map(y => {
      const raw = classSizes ? classSizes[y] : undefined;
      return raw === '' || raw == null ? NaN : Number(raw);
    });
    const known = rows.filter(r => YEARS.includes(r.year));
    // Class sizes count only when all four are whole positive numbers, each at least that class's number of responses.
    const whole = sizes.every(x => Number.isInteger(x) && x > 0);
    const smaller = whole && sizes.some((x, i) => x < known.filter(r => r.year === YEARS[i]).length);
    const assumed = !whole || smaller;
    const reason = !sizes.some(Number.isFinite) ? 'missing' : !whole ? 'invalid' : smaller ? 'smaller' : null;
    const total = assumed ? 4 : sizes.reduce((s, x) => s + x, 0);
    const years = YEARS.map((y, i) => {
      const n = known.filter(r => r.year === y).length;
      const sampleShare = known.length ? n / known.length : NaN, schoolShare = assumed ? 0.25 : sizes[i] / total;
      return { year: y, n, sampleShare, schoolShare, diffPts: 100 * (sampleShare - schoolShare), size: assumed ? NaN : sizes[i] };
    });
    const pick = ys => years.filter(x => ys.includes(x.year));
    const a = pick(AUTHOR_YEARS);
    const authors = {
      n: a.reduce((s, x) => s + x.n, 0),
      sampleShare: known.length ? a.reduce((s, x) => s + x.n, 0) / known.length : NaN,
      schoolShare: a.reduce((s, x) => s + x.schoolShare, 0),
    };
    authors.diffPts = 100 * (authors.sampleShare - authors.schoolShare);
    return { assumed, reason, years, n: known.length, unknown: rows.length - known.length, schoolTotal: assumed ? NaN : total, authors };
  }

  // Our mean minus a reference mean (the true school mean, or another group's estimate), when one is entered.
  function reference(rows, refMean) {
    if (refMean == null || (typeof refMean === 'string' && refMean.trim() === '')) return { entered: false, valid: false };
    const ref = Number(refMean);
    if (!Number.isFinite(ref) || ref < 0 || ref > HI) return { entered: true, valid: false, ref };
    const m = mean((rows || []).map(r => r.u));
    return { entered: true, valid: true, ref, mean: m, diff: m - ref };
  }

  // Response rate against the school size. A size that is blank, 0, not a whole number, or smaller than n is not used.
  function responseRate(n, schoolSize) {
    const size = schoolSize === '' || schoolSize == null ? NaN : Number(schoolSize);
    if (!Number.isInteger(size) || size <= 0) return { valid: false, reason: 'missing', size: NaN, rate: NaN };
    if (size < n) return { valid: false, reason: 'smaller', size, rate: NaN };
    return { valid: true, size, rate: n / size };
  }

  // Reading each check. 'supports' means the check points to a mean that is too high; 'against' points the other way;
  // 'none' means no clear sign; 'unclear' means too little data to read. Thresholds are stated on the page.
  const GAP = 0.05;          // a difference in means smaller than 0.05 GPA points we treat as no clear difference
  const FLOOR_SHARE = 0.05;  // under 5% of responses below 3.00 counts as a missing bottom
  const MIX_PTS = 10;        // the authors' classes over-represented by 10+ points counts as uneven
  function verdicts(rows, opts) {
    rows = rows || []; opts = opts || {};
    const n = rows.length, u = rows.map(r => r.u);
    const fl = floor(u), el = earlyLate(rows), mix = classMix(rows, opts.classSizes), ref = reference(rows, opts.refMean);
    const v = {
      floor: n < 10 ? 'unclear' : fl.share300 < FLOOR_SHARE ? 'supports' : 'none',
      earlyLate: !el.readable ? 'unclear' : el.diff <= -GAP ? 'supports' : el.diff >= GAP ? 'against' : 'none',
      classMix: n < 10 ? 'unclear' : mix.authors.diffPts >= MIX_PTS ? 'uneven' : 'even',
      reference: !ref.valid || !n ? 'unclear' : ref.diff >= GAP ? 'supports' : ref.diff <= -GAP ? 'against' : 'none',
    };
    const order = ['reference', 'earlyLate', 'floor']; // strongest first
    const strongest = order.find(k => v[k] === 'supports') || null;
    const against = order.find(k => v[k] === 'against') || null;
    const direction = strongest && against ? 'mixed' : strongest ? 'supports' : against ? 'against' : 'none';
    return { ...v, strongest, against, direction, floorStats: fl, earlyLateStats: el, mixStats: mix, refStats: ref };
  }

  const api = {
    HI, YEARS, AUTHOR_YEARS, EMAIL_AT, EARLY_HOURS, MIN_GROUP, BURST_N, BURST_S, TWIN_S, SHAPE_RULE, GAP, FLOOR_SHARE, MIX_PTS,
    readCSV, parseCSV, utc, load, mean, sd, median, fiveNum, summary, floor, findFlags, sensitivity,
    earlyLate, classMix, reference, responseRate, verdicts,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GPAStats = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
