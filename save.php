<?php
// Stores one GPA result per random browser id (latest wins) in data/gpa.sqlite. No IP, no names.
// GET returns {n, mean, sd} of the unweighted GPAs for the bell curve.
header('Content-Type: application/json');
$db = new PDO('sqlite:' . __DIR__ . '/data/gpa.sqlite');
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$db->exec('CREATE TABLE IF NOT EXISTS results (id TEXT PRIMARY KEY, class_of TEXT, levels TEXT, gpa REAL, weighted_gpa REAL, saved_at TEXT)');

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
  [$n, $mean, $sq] = $db->query('SELECT count(*), avg(gpa), avg(gpa * gpa) FROM results')->fetch(PDO::FETCH_NUM);
  $sd = $n > 1 ? sqrt(max(0, $sq - $mean * $mean) * $n / ($n - 1)) : null;
  exit(json_encode(['n' => (int)$n, 'mean' => $mean === null ? null : round($mean, 3), 'sd' => $sd === null ? null : round($sd, 3)]));
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); exit('{"ok":false}'); }

$d = json_decode(file_get_contents('php://input', false, null, 0, 2000), true);
$levels = $d['levels'] ?? null;
$valid = is_array($d)
  && is_string($d['id'] ?? null) && preg_match('/^[0-9a-f-]{36}$/', $d['id'])
  && in_array($d['year'] ?? null, ['2027', '2028', '2029', '2030'], true)
  && is_array($levels) && count($levels) === 6
  && !array_filter($levels, fn($l) => !in_array($l, ['CP', 'HON', 'ADV'], true))
  && is_numeric($d['gpa'] ?? null) && $d['gpa'] >= 0 && $d['gpa'] <= 4.33
  && is_numeric($d['weighted'] ?? null) && $d['weighted'] >= $d['gpa'] && $d['weighted'] <= 4.63;
if (!$valid) { http_response_code(400); exit('{"ok":false}'); }

$db->prepare("INSERT OR REPLACE INTO results VALUES (?, ?, ?, ?, ?, datetime('now'))")
   ->execute([$d['id'], $d['year'], implode(',', $levels), round($d['gpa'], 2), round($d['weighted'], 2)]);
echo '{"ok":true}';
