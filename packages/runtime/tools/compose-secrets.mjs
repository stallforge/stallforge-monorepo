#!/usr/bin/env node
// Creates compose secret files when absent. Never prints their values. Never overwrites.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const NAMES = ['pg_super_password', 'pg_owner_password', 'pg_runtime_password'];

export function composeSecretsDir(env = process.env) {
  return path.resolve(env.COMPOSE_SECRETS_DIR || path.join(process.cwd(), '.secrets'));
}

/** @returns {{ dir: string, created: string[], skipped: string[] }} */
export function ensureComposeSecrets({ dir = composeSecretsDir(), force = false } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const created = [];
  const skipped = [];
  for (const name of NAMES) {
    const file = path.join(dir, name);
    if (!force && fs.existsSync(file)) {
      skipped.push(name);
      continue;
    }
    const value = randomBytes(32).toString('hex');
    fs.writeFileSync(file, `${value}\n`, { mode: 0o600 });
    created.push(name);
  }
  return { dir, created, skipped };
}

function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write('usage: node tools/compose-secrets.mjs\n');
    process.stdout.write('Creates pg_*_password files under COMPOSE_SECRETS_DIR (default ./.secrets).\n');
    return 0;
  }
  const result = ensureComposeSecrets();
  process.stdout.write(`compose-secrets: dir ready; created ${result.created.length}; kept ${result.skipped.length}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
