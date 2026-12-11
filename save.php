<?php
// Stores one GPA result per random browser id (latest wins) in data/gpa.sqlite. No IP, no names.
// GET returns {n, bins} for the unweighted GPAs: bins[i] counts GPAs from i/4 up to (i+1)/4.
// GET ?gpa=X also returns below, the count of saved unweighted GPAs strictly below X.
header('Content-Type: application/json');
$db = new PDO('sqlite:' . __DIR__ . '/data/gpa.sqlite');
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$db->exec('CREATE TABLE IF NOT EXISTS results (id TEXT PRIMARY KEY, class_of TEXT, levels TEXT, gpa REAL, weighted_gpa REAL, saved_at TEXT)');

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
  $bins = array_fill(0, 18, 0); // 0.25 wide; the last one holds 4.25 to 4.33
  // Stored GPAs have two decimals, so the small epsilon only guards exact bin edges like 3.75 against float error.
  foreach ($db->query('SELECT CAST(gpa * 4 + 1e-9 AS INTEGER), count(*) FROM results GROUP BY 1')->fetchAll(PDO::FETCH_NUM) as [$b, $c]) {
    $bins[max(0, min(17, (int)$b))] += (int)$c;
  }
  $out = ['n' => array_sum($bins), 'bins' => $bins];
  if (isset($_GET['gpa'])) {
    if (!is_numeric($_GET['gpa'])) { http_response_code(400); exit('{"ok":false}'); }
    // Rounded like stored values, so your own saved GPA never counts as below you.
    $q = $db->prepare('SELECT count(*) FROM results WHERE gpa < ?');
    $q->execute([round((float)$_GET['gpa'], 2)]);
    $out['below'] = (int)$q->fetchColumn();
  }
  exit(json_encode($out));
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
