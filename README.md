# GPA Calculator

A minimal GPA calculator for Pomfret School students, live at [christophortenburg.de/gpa](https://christophortenburg.de/gpa/).

Pick your class year, enter six classes with level (CP, HON, ADV) and grade, then press Calculate. You get your unweighted and weighted GPA side by side. Calculate runs only in the browser and sends nothing.

The page doubles as a voluntary response survey. Under the result, pick whether these are term or final grades and press "Add my GPA to the study (anonymous)". Only that button sends anything. After adding, you see how your unweighted GPA ranks among saved responses ("Higher than P% of N responses") over a histogram in 0.25-wide bins with your bin marked. Until there are 20 responses it shows only the count.

Links can carry a source tag, `?s=1`, `?s=2` or `?s=r`, so responses can be split by where the link was shared. The page sends it with the POST; any other value is stored as NULL. It is set on the first save and never changed by later ones.

## How it calculates

- Grade points follow the Pomfret School Profile 2026–27: A+ 4.33, A 4.00, A- 3.67, B+ 3.33, B 3.00, B- 2.67, C+ 2.33, C 2.00, C- 1.67, D+ 1.33, D 1.00, D- 0.67, E 0 (the failing grade, labelled E).
- Weighted GPA adds +0.15 for Honors and +0.30 for Advanced courses, per the Griffin Guide.
- Pass (P) does not count toward the GPA.
- The rank uses the unweighted GPA: P = 100 × (saved GPAs strictly below yours) / (all saved GPAs, yours included), rounded.

## Files

- `index.html`: the whole page (HTML, CSS, JavaScript, no dependencies). Inputs are kept in the browser's localStorage.
- `save.php`: POST stores one anonymous result per random browser id in `data/gpa.sqlite` (class year, levels, GPA, weighted GPA, grade basis term or final, source tag, time of the latest save and of the first save). Adding again from the same browser updates the row and keeps the first save time and the source tag. GET returns `n` and `bins` (counts in 0.25-wide bins of unweighted GPA); GET `?gpa=X` also returns `below`, the count strictly below X. A record is refused with 400 unless the id is a lowercase UUID, the unweighted GPA is between 0 and 4.33, and weighted minus unweighted GPA is between 0 and the largest bonus among the levels sent (CP 0, HON 0.15, ADV 0.30), each with 0.005 slack for rounding. A new id is refused with 429 while 60 or more rows were first saved in the last 60 seconds (a flood cap); updates to an existing id always go through. No names, grades or IP addresses are stored. Rows saved before `first_saved_at`, `grade_basis` and `source` existed have NULL there.
- `export.php`: optional. GET `?key=SECRET` returns every saved row as CSV (all columns except the browser id, which would let anyone holding the file overwrite rows), where SECRET is the text in `data/export_key.txt` on the server. That file is never committed (it's in `.gitignore`) or deployed. A missing key file, a key shorter than 16 characters, or a missing or wrong key gets 403. To turn the export on, create the file on the server with a long random key, for example `php -r 'echo bin2hex(random_bytes(16));' > data/export_key.txt`; to turn it off, delete the file. The key travels in the URL, so it lands in the server's access log (and Vercel's, if fetched through the Vercel address): fetch it from christophortenburg.de directly, and delete or replace the key file when you're done.
- `dashboard.html`: private team dashboard, served from Vercel at `/dashboard.html`. It asks for the export key (kept in that browser tab only), reads `export.php` and shows the count, response rate, mean, median, SD and five-number summary, responses over time, a histogram, breakdowns by wave (`?s=` tag), class year and course level, every response, and flags for bursts (5+ new responses inside 60 seconds) and identical records within 10 minutes. It refreshes every minute and can download the CSV. Without the key it shows nothing.
- `.htaccess`, `data/.htaccess`: only `index.html`, `save.php` and `export.php` are reachable; the database folder (which holds the key file) is blocked.

- `vercel.json`, `.vercelignore`: for serving the page from Vercel. `/save.php` and `/export.php` are rewritten to the Apache copies at christophortenburg.de, and the PHP source and data folder are not deployed.
- `tests/`: `php tests/save.test.php` checks save.php and export.php against a temporary database; `node tests/page.test.js` (needs the `playwright` package) checks the page in a browser. `node tests/dashboard.test.js` checks the dashboard against a seeded database. Neither touches `data/`.

Runs on any Apache host with PHP 8 and the `pdo_sqlite` extension.
