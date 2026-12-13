<?php
// PHP test: php tests/save.test.php  (needs pdo_sqlite)
// Runs save.php from a temp copy with an empty database under PHP's built-in server.
$dir = sys_get_temp_dir() . '/gpa-' . bin2hex(random_bytes(4));
mkdir("$dir/data", 0777, true);
copy(__DIR__ . '/../save.php', "$dir/save.php");
copy(__DIR__ . '/../export.php', "$dir/export.php");
$port = random_int(9000, 9900);
$base = "http://127.0.0.1:$port/save.php";
$server = proc_open(['php', '-S', "127.0.0.1:$port", '-t', $dir], [['file', '/dev/null', 'r'], ['file', '/dev/null', 'w'], ['file', '/dev/null', 'w']], $pipes);
for ($i = 0; $i < 50 && @file_get_contents($base) === false; $i++) usleep(100000);

$failed = 0;
function check($ok, $msg) { global $failed; echo ($ok ? 'PASS ' : 'FAIL ') . "$msg\n"; if (!$ok) $failed++; }
function req($method, $url, $body = null) {
  $ctx = stream_context_create(['http' => ['method' => $method, 'header' => 'Content-Type: application/json', 'content' => $body === null ? '' : json_encode($body), 'ignore_errors' => true]]);
  return json_decode(file_get_contents($url, false, $ctx), true);
}
// Same request, returning the HTTP status code instead of the body.
function status($method, $url, $body = null) {
  $ctx = stream_context_create(['http' => ['method' => $method, 'header' => 'Content-Type: application/json', 'content' => $body === null ? '' : json_encode($body), 'ignore_errors' => true]]);
  file_get_contents($url, false, $ctx);
  return (int)explode(' ', $http_response_header[0])[1];
}
// GET returning [status, body, headers].
function get($url) {
  $body = file_get_contents($url, false, stream_context_create(['http' => ['ignore_errors' => true]]));
  return [(int)explode(' ', $http_response_header[0])[1], $body, implode("\n", $http_response_header)];
}
$uuid = fn($i) => sprintf('%08x-0000-4000-8000-%012x', $i, $i);
$row = fn($i, $gpa, $extra = []) => $extra + ['id' => $uuid($i), 'year' => '2027', 'levels' => ['CP', 'CP', 'HON', 'HON', 'ADV', 'ADV'], 'gpa' => $gpa, 'weighted' => $gpa + 0.15, 'basis' => 'term'];
$db = fn() => new PDO("sqlite:$dir/data/gpa.sqlite");
// Sends every request before reading any reply, so a server with several workers handles them at once.
// Returns the HTTP status of each reply, in order.
function burst($port, $reqs) {
  $socks = [];
  foreach ($reqs as $r) { $s = stream_socket_client("tcp://127.0.0.1:$port", $en, $es, 5); fwrite($s, $r); $socks[] = $s; }
  return array_map(function ($s) { $resp = stream_get_contents($s); fclose($s); return (int)substr($resp, 9, 3); }, $socks);
}
$rawPost = fn($body) => "POST /save.php HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: "
  . strlen(json_encode($body)) . "\r\n\r\n" . json_encode($body);
$rawGet = "GET /save.php HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
// A second server with 16 workers (PHP_CLI_SERVER_WORKERS; ignored on Windows) on its own temp copy, for the concurrency checks.
$cdir = sys_get_temp_dir() . '/gpa-c-' . bin2hex(random_bytes(4));
mkdir("$cdir/data", 0777, true);
copy(__DIR__ . '/../save.php', "$cdir/save.php");
$cport = $port + 50;
$cserver = proc_open(['php', '-S', "127.0.0.1:$cport", '-t', $cdir], [['file', '/dev/null', 'r'], ['file', '/dev/null', 'w'], ['file', '/dev/null', 'w']], $cpipes, null, getenv() + ['PHP_CLI_SERVER_WORKERS' => '16']);
for ($i = 0; $i < 50 && @file_get_contents("http://127.0.0.1:$cport/save.php") === false; $i++) usleep(100000);
$cdb = fn() => new PDO("sqlite:$cdir/data/gpa.sqlite");

try {
  // Rank: 25 seeded rows with distinct GPAs, the top one is 4.18.
  for ($i = 0; $i < 25; $i++) check(req('POST', $base, $row($i, round(2.5 + 0.07 * $i, 2)))['ok'] ?? false, "seed row $i");
  $top = req('GET', "$base?gpa=4.18");
  check($top['n'] === 25, "n is 25 (got {$top['n']})");
  check($top['below'] === 24, "below is 24 for the top GPA (got {$top['below']})");
  check(round(100 * $top['below'] / $top['n']) == 96, 'P rounds to 96');
  check(count($top['bins']) === 18 && array_sum($top['bins']) === 25, 'bins: 18 of them, summing to n');
  check($top['bins'] === array_merge(array_fill(0, 10, 0), [4, 4, 3, 4, 3, 4, 3, 0]), 'bins match the seeded GPAs (2.50-2.74 holds 4, ..., 4.00-4.24 holds 3)');
  $low = req('GET', "$base?gpa=2.5");
  check($low['below'] === 0, 'below is 0 for the lowest GPA');
  check(!isset(req('GET', $base)['below']), 'no below without ?gpa');

  // Same id twice: first_saved_at stays, saved_at moves, the rest is updated.
  check(req('POST', $base, $row(100, 3.5))['ok'] ?? false, 'first post');
  $first = $db()->query("SELECT * FROM results WHERE id = '{$uuid(100)}'")->fetch(PDO::FETCH_ASSOC);
  sleep(2); // saved_at has one-second resolution
  check(req('POST', $base, $row(100, 3.6, ['basis' => 'final']))['ok'] ?? false, 'second post, same id');
  $second = $db()->query("SELECT * FROM results WHERE id = '{$uuid(100)}'")->fetch(PDO::FETCH_ASSOC);
  check($first['first_saved_at'] !== null && $second['first_saved_at'] === $first['first_saved_at'], "first_saved_at unchanged ({$first['first_saved_at']} -> {$second['first_saved_at']})");
  check($second['saved_at'] > $first['saved_at'], "saved_at moved ({$first['saved_at']} -> {$second['saved_at']})");
  check($first['grade_basis'] === 'term' && $second['grade_basis'] === 'final' && $second['gpa'] == 3.6, 'grade_basis and gpa updated');
  check($db()->query("SELECT count(*) FROM results WHERE id = '{$uuid(100)}'")->fetchColumn() == 1, 'still one row for that id');
  check((req('POST', $base, array_diff_key($row(101, 3.5), ['basis' => 0]))['ok'] ?? null) === false, 'post without grade basis is refused');
  check((req('POST', $base, $row(101, 3.5, ['basis' => 'midterm']))['ok'] ?? null) === false, 'post with another grade basis is refused');

  // The id must be a lowercase UUID as crypto.randomUUID makes it: nothing after it, no other shape.
  check((req('POST', $base, $row(0, 3.5, ['id' => $uuid(102) . "\n"]))['ok'] ?? null) === false, 'id with a trailing newline is refused');
  check((req('POST', $base, $row(0, 3.5, ['id' => str_repeat('-', 36)]))['ok'] ?? null) === false, 'id of 36 dashes is refused');
  check((req('POST', $base, $row(0, 3.5, ['id' => '-a1b2c3d-' . substr($uuid(103), 9)]))['ok'] ?? null) === false, 'id starting with a dash is refused');
  check((req('POST', $base, $row(0, 3.5, ['id' => 'ABCDEF01-0000-4000-8000-0000000000AB']))['ok'] ?? null) === false, 'uppercase id is refused');

  // The top student: six A+ in ADV classes. The page adds in floating point, so weighted comes out as 4.630000000000001.
  $u = $w = 0;
  for ($i = 0; $i < 6; $i++) { $u = $u + 4.33; $w = $w + 4.33 + 0.30; }
  $u /= 6; $w /= 6;
  check($w > 4.63, "page arithmetic gives weighted just above 4.63 (" . json_encode($w) . ')');
  check(req('POST', $base, $row(105, 4.33, ['levels' => array_fill(0, 6, 'ADV'), 'gpa' => $u, 'weighted' => $w]))['ok'] ?? false, 'six A+ in ADV classes, as the page sends them, saves');
  check((req('POST', $base, $row(106, 4.33, ['levels' => array_fill(0, 6, 'ADV'), 'weighted' => 4.64]))['ok'] ?? null) === false, 'weighted 4.64 is still refused');
  check((req('POST', $base, $row(107, 4.34, ['weighted' => 4.34]))['ok'] ?? null) === false, 'gpa 4.34 is still refused');

  // Consistency: weighted - gpa must lie in [0, largest bonus among the levels sent], with 0.005 slack.
  $cp = ['CP', 'CP', 'CP', 'CP', 'CP', 'CP'];
  check((req('POST', $base, $row(110, 3.0, ['levels' => $cp, 'weighted' => 3.1]))['ok'] ?? null) === false, 'all CP with weighted above gpa is refused');
  check(req('POST', $base, $row(111, 3.0, ['levels' => $cp, 'weighted' => 3.004]))['ok'] ?? false, 'all CP within the 0.005 slack saves');
  check((req('POST', $base, $row(112, 2.0, ['weighted' => 4.6]))['ok'] ?? null) === false, 'gpa 2.0 with weighted 4.6 is refused');
  check((req('POST', $base, $row(113, 3.0, ['weighted' => 2.9]))['ok'] ?? null) === false, 'weighted below gpa is refused');
  check(req('POST', $base, $row(114, 3.94, ['levels' => ['CP', 'ADV', 'CP', 'ADV', 'HON', 'CP'], 'weighted' => 4.07]))['ok'] ?? false, 'the 3.94 / 4.07 sample saves');
  check(req('POST', $base, $row(115, 3.94, ['levels' => ['CP', 'ADV', 'CP', 'ADV', 'HON', 'CP'], 'gpa' => 23.66 / 6, 'weighted' => 24.41 / 6]))['ok'] ?? false, 'the same sample unrounded, as the page sends it, saves');
  $adv = ['ADV', 'ADV', 'ADV', 'ADV', 'ADV', 'ADV'];
  check(req('POST', $base, $row(116, 3.0, ['levels' => $adv, 'weighted' => 3.3]))['ok'] ?? false, 'all ADV with the full 0.30 bonus saves');
  check((req('POST', $base, $row(117, 3.0, ['levels' => $adv, 'weighted' => 3.31]))['ok'] ?? null) === false, 'all ADV above the 0.30 bonus is refused');
  check((req('POST', $base, $row(118, 3.0, ['levels' => ['HON', 'HON', 'HON', 'HON', 'HON', 'CP'], 'weighted' => 3.2]))['ok'] ?? null) === false, 'HON at most with a bonus above 0.15 is refused');

  // Source tag: set on insert, never changed on update; anything but 1, 2 or r is stored as NULL.
  $src = fn($i) => $db()->query("SELECT source FROM results WHERE id = '{$uuid($i)}'")->fetchColumn();
  check(req('POST', $base, $row(120, 3.5, ['s' => '1']))['ok'] ?? false, 'insert with s=1');
  check(req('POST', $base, $row(120, 3.6, ['s' => '2']))['ok'] ?? false, 'update same id with s=2');
  check($src(120) === '1', 'row keeps source 1 after the s=2 update (got ' . var_export($src(120), true) . ')');
  check(req('POST', $base, $row(121, 3.5, ['s' => 'x']))['ok'] ?? false, 'invalid s still saves');
  check($src(121) === null, 'invalid s is stored as NULL');
  check(req('POST', $base, $row(122, 3.5, ['s' => 1]))['ok'] ?? false, 'numeric s still saves');
  check($src(122) === null, 'numeric 1 (not the string) is stored as NULL');
  check(req('POST', $base, $row(123, 3.5, ['s' => ['r']]))['ok'] ?? false, 'array s still saves');
  check($src(123) === null, 'array s is stored as NULL');
  check(req('POST', $base, $row(124, 3.5))['ok'] ?? false, 'no s saves');
  check($src(124) === null, 'no s is stored as NULL');
  check(req('POST', $base, $row(124, 3.5, ['s' => 'r']))['ok'] ?? false, 'update with s=r');
  check($src(124) === null, 'a later s=r does not fill in a NULL source');
  check(req('POST', $base, $row(125, 3.5, ['s' => 'r']))['ok'] ?? false, 'insert with s=r');
  check($src(125) === 'r', 'source r is stored');

  // Migration: a table in the old layout gets the two columns and keeps its rows.
  unlink("$dir/data/gpa.sqlite");
  $old = $db();
  $old->exec('CREATE TABLE results (id TEXT PRIMARY KEY, class_of TEXT, levels TEXT, gpa REAL, weighted_gpa REAL, saved_at TEXT)');
  $old->exec("INSERT INTO results VALUES ('{$uuid(200)}', '2029', 'CP,CP,CP,CP,CP,CP', 3.1, 3.1, '2026-11-01 10:00:00')");
  $old = null;
  check(req('GET', $base)['n'] === 1, 'old table still readable');
  $cols = array_column($db()->query('PRAGMA table_info(results)')->fetchAll(PDO::FETCH_ASSOC), 'name');
  check(in_array('first_saved_at', $cols) && in_array('grade_basis', $cols) && in_array('source', $cols), 'columns added: ' . implode(',', $cols));
  check(req('POST', $base, $row(200, 3.2))['ok'] ?? false, 'old row can be updated');
  $r = $db()->query("SELECT * FROM results WHERE id = '{$uuid(200)}'")->fetch(PDO::FETCH_ASSOC);
  check($r['first_saved_at'] === null && $r['source'] === null && $r['saved_at'] > '2026-11-01 10:00:00' && $r['gpa'] == 3.2, 'old row: first save time stays unknown, saved_at moves');
  check(req('POST', $base, $row(201, 3.3))['ok'] ?? false, 'new row after migration');
  check($db()->query("SELECT first_saved_at IS NOT NULL FROM results WHERE id = '{$uuid(201)}'")->fetchColumn() == 1, 'new row after migration gets first_saved_at');

  // Flood cap: 60 new ids within a minute fill it, the 61st new id gets 429, updates still work.
  unlink("$dir/data/gpa.sqlite");
  $codes = [];
  for ($i = 0; $i < 60; $i++) $codes[] = status('POST', $base, $row(300 + $i, 3.0));
  check(count(array_filter($codes, fn($c) => $c === 200)) === 60, '60 new ids in a minute all save');
  check(status('POST', $base, $row(400, 3.0)) === 429, '61st new id gets 429');
  check((req('POST', $base, $row(401, 3.0))['ok'] ?? null) === false, '429 body is {"ok":false}');
  check($db()->query('SELECT count(*) FROM results')->fetchColumn() == 60, 'refused ids were not stored');
  check(status('POST', $base, $row(310, 3.4)) === 200, 'update to an existing id still works while capped');
  check($db()->query("SELECT gpa FROM results WHERE id = '{$uuid(310)}'")->fetchColumn() == 3.4, 'the update was stored');
  // Rows first saved more than 60 seconds ago don't count.
  $db()->exec("UPDATE results SET first_saved_at = datetime('now', '-61 seconds')");
  check(status('POST', $base, $row(402, 3.0)) === 200, 'new id saves again once the minute has passed');

  // Concurrency: 100 new ids at once still stop at 60, with no errors.
  $codes = burst($cport, array_map(fn($i) => $rawPost($row(500 + $i, 3.0)), range(1, 100)));
  check(count(array_filter($codes, fn($c) => $c === 200)) === 60 && count(array_filter($codes, fn($c) => $c === 429)) === 40,
    '100 new ids at once: 60 save, 40 get 429 (' . json_encode(array_count_values($codes)) . ')');
  check($cdb()->query('SELECT count(*) FROM results')->fetchColumn() == 60, 'and exactly 60 rows are stored');
  // Migration under load: the first requests after deploying onto an older table all add the missing column at once.
  $errs = [];
  for ($round = 0; $round < 20; $round++) {
    @unlink("$cdir/data/gpa.sqlite");
    $cdb()->exec('CREATE TABLE results (id TEXT PRIMARY KEY, class_of TEXT, levels TEXT, gpa REAL, weighted_gpa REAL, saved_at TEXT, first_saved_at TEXT, grade_basis TEXT)');
    $errs = array_merge($errs, array_filter(burst($cport, array_fill(0, 40, $rawGet)), fn($c) => $c !== 200));
  }
  check(!$errs, '20 rounds of 40 requests at once on an older table: all 200 (' . count($errs) . ' failed)');

  // Export: CSV only with the right key from data/export_key.txt; missing file or wrong key is 403.
  $exp = "http://127.0.0.1:$port/export.php";
  $n = (int)$db()->query('SELECT count(*) FROM results')->fetchColumn();
  [$c, $b] = get("$exp?key=anything");
  check($c === 403 && !str_contains($b, $uuid(300)), "no key file: 403 and no data (got $c)");
  check(get("$exp?key=")[0] === 403 && get($exp)[0] === 403, 'no key file, empty or no key: 403');
  file_put_contents("$dir/data/export_key.txt", '');
  check(get("$exp?key=")[0] === 403, 'empty key file and empty key: 403');
  file_put_contents("$dir/data/export_key.txt", "stats\n");
  [$c, $b] = get("$exp?key=stats");
  check($c === 403 && !str_contains($b, $uuid(300)), "key file shorter than 16 characters: 403 even with that key (got $c)");
  $secret = bin2hex(random_bytes(16));
  file_put_contents("$dir/data/export_key.txt", "$secret\n"); // trailing newline, as echo writes it
  [$c, $b] = get("$exp?key=wrong");
  check($c === 403 && !str_contains($b, $uuid(300)), "wrong key: 403 and no data (got $c)");
  check(get("$exp?key=" . substr($secret, 0, 31))[0] === 403, 'key one character short: 403');
  check(get("$exp?key=$secret" . 'x')[0] === 403, 'key with an extra character: 403');
  check(get("$exp?key[]=$secret")[0] === 403, 'key sent as an array: 403');
  [$c, $b, $h] = get("$exp?key=$secret");
  check($c === 200, "right key: 200 (got $c)");
  check(str_contains($h, 'Content-Type: text/csv') && str_contains($h, 'no-store'), 'right key: served as CSV, not cached');
  $lines = array_map(fn($l) => str_getcsv($l, ',', '"', ''), explode("\n", trim($b)));
  // The id is left out: it is what lets a browser overwrite its own row, so a shared CSV must not carry it.
  check($lines[0] === ['class_of', 'levels', 'gpa', 'weighted_gpa', 'saved_at', 'first_saved_at', 'grade_basis', 'source'], 'CSV header has no id: ' . implode(',', $lines[0]));
  check(!str_contains($b, $uuid(310)) && !preg_match('/[0-9a-f]{8}-[0-9a-f]{4}-/', $b), 'no id appears anywhere in the CSV');
  check(count($lines) === $n + 1, "CSV has every row ($n rows, got " . (count($lines) - 1) . ')');
  $r310 = array_values(array_filter($lines, fn($l) => ($l[2] ?? '') == 3.4))[0] ?? []; // the only row at 3.4
  check(($r310[1] ?? '') === 'CP,CP,HON,HON,ADV,ADV', 'levels with commas survive as one CSV field');
  check($db()->query('SELECT count(*) FROM results')->fetchColumn() == $n, 'export changed nothing');
  unlink("$dir/data/gpa.sqlite");
  [$c, $b] = get("$exp?key=$secret");
  check($c === 200 && $b === '' && !file_exists("$dir/data/gpa.sqlite"), 'right key with no database yet: empty CSV, no database created');

  // Deploy config: export.php stays off Vercel and is rewritten to the server.
  check(in_array('export.php', file(__DIR__ . '/../.vercelignore', FILE_IGNORE_NEW_LINES), true), '.vercelignore lists export.php');
  $rw = json_decode(file_get_contents(__DIR__ . '/../vercel.json'), true)['rewrites'] ?? [];
  check(in_array(['source' => '/export.php', 'destination' => 'https://christophortenburg.de/gpa/export.php'], $rw, true), 'vercel.json rewrites /export.php to the server');
  check(str_contains(file_get_contents(__DIR__ . '/../.gitignore'), 'data/export_key.txt'), '.gitignore keeps the key file out of git');
} finally {
  proc_terminate($server);
  proc_terminate($cserver);
  array_map('unlink', glob("$cdir/data/*")); @unlink("$cdir/save.php"); @rmdir("$cdir/data"); @rmdir($cdir);
  array_map('unlink', glob("$dir/data/*"));
  @unlink("$dir/save.php"); @unlink("$dir/export.php"); @rmdir("$dir/data"); @rmdir($dir);
}
exit($failed ? 1 : 0);
