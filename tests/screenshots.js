// Screenshots and the printed PDF for the pull request: node tests/screenshots.js [outdir]
// Uses the seeded "ours" dataset from tests/report-fixtures.js and a test key; never the real data or key.
// Writes top-<width>-<light|dark>.jpg and results-<width>-<light|dark>.jpg (one screen each), present-1280.jpg and report.pdf (US Letter, print stylesheet).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const F = require('./report-fixtures.js');

const out = process.argv[2] || path.join(__dirname, 'screenshots');
fs.mkdirSync(out, { recursive: true });

(async () => {
  const srv = await F.startServer(); srv.keyOn(); srv.seed(F.topHeavy());
  const browser = await chromium.launch();
  try {
    const shoot = async (width, scheme, fn) => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: scheme });
      await page.goto(srv.base + '/dashboard.html'); await page.fill('#key', F.KEY); await page.click('#keyform button');
      await page.waitForSelector('#app:not([hidden])'); await F.sleep(300);
      await fn(page); await page.close();
    };
    for (const width of [390, 820, 1280]) for (const scheme of ['light', 'dark']) {
      // Two views per size and theme: the top of the report, and the Results section with Figure 5.1.
      await shoot(width, scheme, async p => {
        await p.screenshot({ path: path.join(out, `top-${width}-${scheme}.jpg`), type: 'jpeg', quality: 75 });
        await p.evaluate(() => document.getElementById('s5').scrollIntoView()); await F.sleep(200);
        await p.screenshot({ path: path.join(out, `results-${width}-${scheme}.jpg`), type: 'jpeg', quality: 75 });
      });
    }
    await shoot(1280, 'light', async p => { await p.click('#present'); await F.sleep(200); await p.screenshot({ path: path.join(out, 'present-1280.jpg'), type: 'jpeg', quality: 80 }); });
    // The PDF is what the Print button gives: Chrome's print of the print stylesheet on US Letter.
    await shoot(1280, 'dark', p => p.pdf({ path: path.join(out, 'report.pdf'), format: 'Letter', printBackground: true, preferCSSPageSize: true,
      displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#666">GPA survey report · page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
      margin: { top: '0.6in', bottom: '0.7in', left: '0.6in', right: '0.6in' } }));
    console.log(`wrote ${fs.readdirSync(out).join(', ')} to ${out}`);
  } finally { await browser.close(); srv.stop(); }
})().catch(e => { console.error(e); process.exit(1); });
