// Per-group conformance result files under test-results/conformance/.
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve('test-results/conformance');

export function groupResultsDir() {
  return DIR;
}

export function writeGroupResults(group, report) {
  fs.mkdirSync(DIR, { recursive: true });
  const rows = (report?.results ?? []).map((item) => ({
    group: item.group,
    id: item.id,
    status: item.status,
    message: item.message ?? '',
    ms: item.ms ?? null,
  }));
  const file = path.join(DIR, `${group}.json`);
  fs.writeFileSync(file, `${JSON.stringify({ group, results: rows }, null, 2)}\n`);
  return file;
}

export function readGroupResults() {
  if (!fs.existsSync(DIR)) return [];
  const files = fs.readdirSync(DIR).filter((name) => name.endsWith('.json'));
  const out = [];
  for (const name of files.sort()) {
    const raw = JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
    out.push(raw);
  }
  return out;
}

export function clearGroupResults() {
  if (!fs.existsSync(DIR)) return;
  for (const name of fs.readdirSync(DIR)) {
    if (name.endsWith('.json')) fs.rmSync(path.join(DIR, name), { force: true });
  }
}

export function mergeGroupResults(files = readGroupResults()) {
  const results = [];
  for (const file of files) {
    for (const item of file.results ?? []) results.push(item);
  }
  return results;
}

export function compareHostLists(postgres, sqlite) {
  const key = (item) => `${item.group}/${item.id}`;
  const pgMap = new Map(postgres.map((item) => [key(item), item]));
  const sqMap = new Map(sqlite.map((item) => [key(item), item]));
  const problems = [];
  for (const id of sqMap.keys()) {
    if (!pgMap.has(id)) problems.push(`postgres missing ${id}`);
  }
  for (const id of pgMap.keys()) {
    if (!sqMap.has(id)) problems.push(`sqlite missing ${id}`);
  }
  for (const id of sqMap.keys()) {
    if (!pgMap.has(id)) continue;
    const a = pgMap.get(id);
    const b = sqMap.get(id);
    if (a.status !== b.status) problems.push(`${id}: postgres=${a.status} sqlite=${b.status}`);
    if (a.status === 'skipped' && String(a.message ?? '').trim().length < 5)
      problems.push(`${id}: skipped without a reason`);
  }
  return problems;
}
