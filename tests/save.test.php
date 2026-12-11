<?php
// PHP test: php tests/save.test.php  (needs pdo_sqlite)
// Runs save.php from a temp copy with an empty database under PHP's built-in server.
$dir = sys_get_temp_dir() . '/gpa-' . bin2hex(random_bytes(4));
mkdir("$dir/data", 0777, true);
copy(__DIR__ . '/../save.php', "$dir/save.php");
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
$uuid = fn($i) => sprintf('%08x-0000-4000-8000-%012x', $i, $i);
$row = fn($i, $gpa, $extra = []) => ['id' => $uuid($i), 'year' => '2027', 'levels' => ['CP', 'CP', 'HON', 'HON', 'ADV', 'ADV'], 'gpa' => $gpa, 'weighted' => $gpa + 0.15] + $extra;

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
} finally {
  proc_terminate($server);
  array_map('unlink', glob("$dir/data/*"));
  @unlink("$dir/save.php"); @rmdir("$dir/data"); @rmdir($dir);
}
exit($failed ? 1 : 0);
