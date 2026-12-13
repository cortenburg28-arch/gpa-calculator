<?php
// Stores one GPA result per random browser id in data/gpa.sqlite. No IP, no names.
// Saving again with the same id updates the row (saved_at moves) but keeps first_saved_at and source.
// source is the page's ?s= tag (1, 2 or r; anything else is stored as NULL), set on the first save only.
// GET returns {n, bins} for the unweighted GPAs: bins[i] counts GPAs from i/4 up to (i+1)/4.
// GET ?gpa=X also returns below, the count of saved unweighted GPAs strictly below X.
header('Content-Type: application/json');
$db = new PDO('sqlite:' . __DIR__ . '/data/gpa.sqlite');
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$db->exec('CREATE TABLE IF NOT EXISTS results (id TEXT PRIMARY KEY, class_of TEXT, levels TEXT, gpa REAL, weighted_gpa REAL, saved_at TEXT,
  first_saved_at TEXT, grade_basis TEXT, source TEXT)');
// Tables made before first_saved_at, grade_basis and source existed get the columns added; their old rows keep NULL there
// (the first save time of those rows was overwritten and is unknown).
$cols = array_column($db->query('PRAGMA table_info(results)')->fetchAll(PDO::FETCH_ASSOC), 'name');
// Two requests can both see a column missing; the one that loses the race gets "duplicate column", which is fine.
foreach (['first_saved_at', 'grade_basis', 'source'] as $c) {
  if (!in_array($c, $cols, true)) {
    try { $db->exec("ALTER TABLE results ADD COLUMN $c TEXT"); }
    catch (PDOException $e) { if (!str_contains($e->getMessage(), 'duplicate column')) throw $e; }
  }
}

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
  && is_string($d['id'] ?? null) && preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/', $d['id'])
  && in_array($d['year'] ?? null, ['2027', '2028', '2029', '2030'], true)
  && is_array($levels) && count($levels) === 6
  && !array_filter($levels, fn($l) => !in_array($l, ['CP', 'HON', 'ADV'], true))
  // The page sends unrounded sums (six A+ in ADV is 4.630000000000001), so the upper bounds get the same 0.005 slack.
  && is_numeric($d['gpa'] ?? null) && $d['gpa'] >= 0 && $d['gpa'] <= 4.335
  && is_numeric($d['weighted'] ?? null) && $d['weighted'] <= 4.635
  && in_array($d['basis'] ?? null, ['term', 'final'], true);
// Consistency: weighted minus unweighted is the average bonus, so it lies between 0 and the largest bonus
// among the levels sent (CP 0, HON 0.15, ADV 0.30). 0.005 slack covers rounding.
if ($valid) {
  $bonus = ['CP' => 0, 'HON' => 0.15, 'ADV' => 0.30];
  $diff = $d['weighted'] - $d['gpa'];
  $valid = $diff >= -0.005 && $diff <= max(array_map(fn($l) => $bonus[$l], $levels)) + 0.005;
}
if (!$valid) { http_response_code(400); exit('{"ok":false}'); }

// Flood cap: a new id is refused while 60 or more rows were first saved in the last 60 seconds.
// Updates to an existing id always go through. BEGIN IMMEDIATE takes the write lock first,
// so two requests can't both read 59 and both insert.
$db->exec('BEGIN IMMEDIATE');
$exists = $db->prepare('SELECT 1 FROM results WHERE id = ?');
$exists->execute([$d['id']]);
if (!$exists->fetchColumn()
    && $db->query("SELECT count(*) FROM results WHERE first_saved_at > datetime('now', '-60 seconds')")->fetchColumn() >= 60) {
  $db->exec('ROLLBACK');
  http_response_code(429);
  exit('{"ok":false}');
}
$source = in_array($d['s'] ?? null, ['1', '2', 'r'], true) ? $d['s'] : null;
$db->prepare("INSERT INTO results (id, class_of, levels, gpa, weighted_gpa, grade_basis, source, saved_at, first_saved_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
  ON CONFLICT(id) DO UPDATE SET class_of = excluded.class_of, levels = excluded.levels, gpa = excluded.gpa,
    weighted_gpa = excluded.weighted_gpa, grade_basis = excluded.grade_basis, saved_at = excluded.saved_at")
   ->execute([$d['id'], $d['year'], implode(',', $levels), round($d['gpa'], 2), round($d['weighted'], 2), $d['basis'], $source]);
$db->exec('COMMIT');
echo '{"ok":true}';
