// Compares the node:sqlite surface of the running Node with the snapshot recorded for its major version. The module
// is a release candidate, so any added or removed name must stop the build until someone has read the release notes.
// Usage: node tools/check-sqlite-api.mjs [--write] [--print]
import fs from 'node:fs';
import path from 'node:path';
import * as sqlite from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SNAPSHOT_FILE = path.join(here, 'sqlite-api.snapshot.json');
export const USED_FILE = path.join(here, '..', 'src', 'store', 'sqlite-used.mjs');
const GROUPS = ['exports', 'DatabaseSync', 'StatementSync', 'constants'];

export function collectApi() {
  const db = new sqlite.DatabaseSync(':memory:');
  try {
    const statement = db.prepare('SELECT 1');
    const names = (target) =>
      Object.getOwnPropertyNames(target)
        .filter((name) => name !== 'constructor')
        .sort();
    return {
      node: process.versions.node,
      exports: Object.keys(sqlite).sort(),
      DatabaseSync: names(sqlite.DatabaseSync.prototype),
      StatementSync: names(Object.getPrototypeOf(statement)),
      constants: Object.keys(sqlite.constants ?? {}).sort(),
    };
  } finally {
    db.close();
  }
}

export function diffApi(recorded, current) {
  const problems = [];
  for (const group of GROUPS) {
    const before = new Set(recorded[group] ?? []);
    const after = new Set(current[group] ?? []);
    const removed = [...before].filter((name) => !after.has(name));
    const added = [...after].filter((name) => !before.has(name));
    if (removed.length > 0) problems.push(`${group}: removed ${removed.join(', ')}`);
    if (added.length > 0) problems.push(`${group}: added ${added.join(', ')}`);
  }
  return problems;
}

// Entries look like module.DatabaseSync, DatabaseSync.exec or StatementSync.run.
export function missingUsed(used, current) {
  return used
    .filter((item) => {
      const [group, name] = item.split('.');
      const list = group === 'module' ? current.exports : current[group];
      return !Array.isArray(list) || !list.includes(name);
    })
    .map((item) => `the store uses ${item}, which this Node does not provide`);
}

export function checkSnapshot(snapshot, current, used = []) {
  const major = String(current.node.split('.')[0]);
  const recorded = snapshot?.byMajor?.[major];
  if (!recorded)
    return [
      `no node:sqlite snapshot is recorded for Node ${major}; run with --write on that Node and review the result`,
    ];
  return [...diffApi(recorded, current), ...missingUsed(used, current)];
}

async function loadUsed() {
  if (!fs.existsSync(USED_FILE)) return null;
  return (await import(pathToFileURL(USED_FILE).href)).SQLITE_API_USED;
}

async function main(argv) {
  const current = collectApi();
  if (argv.includes('--print')) {
    console.log(JSON.stringify(current, null, 2));
    return 0;
  }
  const snapshot = fs.existsSync(SNAPSHOT_FILE)
    ? JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'))
    : { format: 1, byMajor: {} };
  const major = String(current.node.split('.')[0]);
  if (argv.includes('--write')) {
    snapshot.byMajor[major] = current;
    snapshot.byMajor = Object.fromEntries(Object.entries(snapshot.byMajor).sort(([a], [b]) => Number(a) - Number(b)));
    fs.writeFileSync(SNAPSHOT_FILE, `${JSON.stringify(snapshot, null, 2)}\n`);
    console.log(`recorded node:sqlite for Node ${major} (${current.node})`);
    return 0;
  }
  const used = await loadUsed();
  if (used === null) console.log('note: src/store/sqlite-used.mjs does not exist yet, so used names were not checked');
  const problems = checkSnapshot(snapshot, current, used ?? []);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) return 1;
  console.log(`node:sqlite matches the snapshot for Node ${major} (${current.node})`);
  return 0;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));
