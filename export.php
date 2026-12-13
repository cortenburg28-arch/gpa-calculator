<?php
// CSV export of every saved row, for the statistics project.
// Only answers when ?key= matches the secret in data/export_key.txt, a file that is never committed or deployed to Vercel.
// A missing key file, one shorter than 16 characters (too easy to guess), or a missing or wrong key, gets 403.
$file = __DIR__ . '/data/export_key.txt';
$secret = is_file($file) ? trim((string)file_get_contents($file)) : '';
$key = $_GET['key'] ?? null;
if (strlen($secret) < 16 || !is_string($key) || !hash_equals($secret, $key)) {
  http_response_code(403);
  header('Content-Type: text/plain');
  exit("Forbidden\n");
}

header('Content-Type: text/csv; charset=utf-8');
header('Content-Disposition: attachment; filename="gpa-responses.csv"');
header('Cache-Control: no-store');
$path = __DIR__ . '/data/gpa.sqlite';
if (!is_file($path)) exit; // nothing saved yet; opening it would create an empty database
// Read-only, so the export can never create or change the table.
$db = new PDO('sqlite:' . $path, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
  PDO::SQLITE_ATTR_OPEN_FLAGS => PDO::SQLITE_OPEN_READONLY]);
// Every column except id: the id is what lets a browser overwrite its own row through save.php,
// so a CSV that gets shared must not carry it. Column names come from the table itself, never from the request.
$cols = array_values(array_diff(array_column($db->query('PRAGMA table_info(results)')->fetchAll(PDO::FETCH_ASSOC), 'name'), ['id']));
if (!$cols) exit;
$out = fopen('php://output', 'w');
fputcsv($out, $cols, ',', '"', '');
$sql = 'SELECT ' . implode(', ', array_map(fn($c) => '"' . $c . '"', $cols)) . ' FROM results ORDER BY first_saved_at, saved_at, id';
foreach ($db->query($sql, PDO::FETCH_NUM) as $r) fputcsv($out, $r, ',', '"', '');
