#!/usr/bin/env node
// Fails when a core or postgres CREATE TABLE is neither scoped (both tenant_id and store_id TEXT NOT NULL) nor listed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const listPath = path.join(root, 'tools/scope-tables.json');
const dirs = [path.join(root, 'migrations/core'), path.join(root, 'migrations/postgres')];

function tablesFrom(sql, file) {
  const found = [];
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*?)\)\s*;/gi;
  for (const match of sql.matchAll(re)) {
    const name = match[1];
    const body = match[2];
    const tenant = /^\s*tenant_id\s+TEXT\s+NOT\s+NULL\b/im.test(body);
    const store = /^\s*store_id\s+TEXT\s+NOT\s+NULL\b/im.test(body);
    found.push({ table: name, scoped: tenant && store, file });
  }
  return found;
}

const list = JSON.parse(fs.readFileSync(listPath, 'utf8'));
const instance = new Map((list.instance ?? []).map((entry) => [entry.table, entry]));
const problems = [];
const seen = new Set();

for (const dir of dirs) {
  if (!fs.existsSync(dir)) continue;
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.sql')) continue;
    const file = path.relative(root, path.join(dir, name));
    const sql = fs.readFileSync(path.join(dir, name), 'utf8');
    for (const table of tablesFrom(sql, file)) {
      seen.add(table.table);
      const listed = instance.get(table.table);
      if (table.scoped) {
        if (listed) problems.push(`${table.table} in ${table.file} is scoped but listed as instance-level`);
        continue;
      }
      if (!listed) {
        problems.push(
          `${table.table} in ${table.file} lacks both scope columns and is not listed in scope-tables.json`,
        );
        continue;
      }
      if (typeof listed.reason !== 'string' || listed.reason.length < 10)
        problems.push(`${table.table} in scope-tables.json needs a reason of 10 or more characters`);
    }
  }
}

for (const [table, entry] of instance) {
  if (!seen.has(table)) problems.push(`${table} is listed in scope-tables.json but no CREATE TABLE was found`);
  if (typeof entry.reason !== 'string' || entry.reason.length < 10)
    problems.push(`${table} in scope-tables.json needs a reason of 10 or more characters`);
}

if (problems.length > 0) {
  for (const line of problems) console.error(line);
  process.exit(1);
}
console.log('scope check passed');
