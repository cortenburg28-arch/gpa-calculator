# GPA Calculator

A minimal GPA calculator for Pomfret School students, live at [christophortenburg.de/gpa](https://christophortenburg.de/gpa/).

Pick your class year, enter six classes with level (CP, HON, ADV) and grade, then press Calculate. You get your weighted and unweighted GPA and a bell curve showing where you stand.

## How it calculates

- Grade points follow the Pomfret School Profile 2026–27: A+ 4.33, A 4.00, A- 3.67, B+ 3.33, B 3.00, B- 2.67, C+ 2.33, C 2.00, C- 1.67, D+ 1.33, D 1.00, D- 0.67, F 0.
- Weighted GPA adds +0.15 for Honors and +0.30 for Advanced courses, per the Griffin Guide.
- Pass (P) does not count toward the GPA.
- The bell curve uses the unweighted GPA. With fewer than 10 saved results it uses an estimate (mean 3.72, spread 0.35); after that it uses the saved results.

## Files

- `index.html`: the whole page (HTML, CSS, JavaScript, no dependencies). Inputs are kept in the browser's localStorage.
- `save.php`: POST stores one anonymous result per random browser id in `data/gpa.sqlite` (class year, levels, GPA, weighted GPA, time). GET returns count, mean and standard deviation. No names, grades or IP addresses are stored.
- `.htaccess`, `data/.htaccess`: only `index.html` and `save.php` are reachable; the database folder is blocked.

Runs on any Apache host with PHP 8 and the `pdo_sqlite` extension.
