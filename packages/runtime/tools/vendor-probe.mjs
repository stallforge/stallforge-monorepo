#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
// Second-vendor probe: connect, TLS, roles, pooler, extensions, data suite, dry-run cutover.
import { pathToFileURL } from 'node:url';
import { tlsFindings, validateConnectionInput } from '../src/database/tls-policy.mjs';
import { runCutoverDryRun, runDataSuite } from './lib/probe-suite.mjs';

const REQUIRED = ['PROBE_LABEL', 'PROBE_OWNER_URL', 'PROBE_RUNTIME_URL'];

function parseArgs(argv) {
  const out = { envFile: null, bundle: process.env.PG_PLUGIN_BUNDLE ?? null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') out.json = true;
    else if (arg === '--env-file') out.envFile = argv[++i];
    else if (arg === '--bundle') out.bundle = argv[++i];
  }
  return out;
}

function readEnvFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  /** @type {Record<string, string>} */
  const env = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

function insideGitTree(filePath) {
  try {
    execFileSync('git', ['-C', path.dirname(path.resolve(filePath)), 'rev-parse', '--is-inside-work-tree'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

function redact(text, secrets) {
  let out = String(text ?? '');
  const sorted = [...secrets].filter((s) => typeof s === 'string' && s.length >= 4).sort((a, b) => b.length - a.length);
  for (const secret of sorted) out = out.split(secret).join('[redacted]');
  return out;
}

async function loadHandlers(bundle) {
  const mod = await import(pathToFileURL(path.resolve(bundle)).href);
  return mod.handlers ?? mod.default?.handlers;
}

async function withTimeout(ms, work, label) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.envFile) {
    console.error('usage: node tools/vendor-probe.mjs --env-file <path> [--bundle <path>] [--json]');
    process.exit(2);
  }
  const envPath = path.resolve(args.envFile);
  if (!fs.existsSync(envPath)) {
    console.error(`env file not found`);
    process.exit(2);
  }
  if (insideGitTree(envPath)) {
    console.error('env file path is inside a git working tree; keep vendor credentials outside every repository');
    process.exit(2);
  }
  const fileEnv = readEnvFile(envPath);
  const env = { ...process.env, ...fileEnv };
  const missing = REQUIRED.filter((key) => !env[key]);
  if (missing.length) {
    console.error(`missing variables: ${missing.join(', ')}`);
    process.exit(2);
  }
  if (!args.bundle || !fs.existsSync(args.bundle)) {
    console.error('missing variables: PG_PLUGIN_BUNDLE (or pass --bundle)');
    process.exit(2);
  }

  const secrets = new Set();
  const sensitiveKeys = new Set([
    'PROBE_OWNER_URL',
    'PROBE_RUNTIME_URL',
    'PROBE_POOLED_URL',
    'PROBE_ACKNOWLEDGEMENT',
    'PROBE_FAKE_SECRET',
  ]);
  for (const key of Object.keys(fileEnv)) {
    const value = fileEnv[key];
    if (!value) continue;
    if (sensitiveKeys.has(key) || /PASSWORD|SECRET|TOKEN|URL/i.test(key)) secrets.add(value);
    try {
      const parsed = new URL(value);
      if (parsed.hostname) secrets.add(parsed.hostname);
      const user = decodeURIComponent(parsed.username);
      if (user) secrets.add(user);
      const password = decodeURIComponent(parsed.password);
      if (password) secrets.add(password);
    } catch {
      /* not a URL */
    }
  }
  if (env.PROBE_CA_FILE && fs.existsSync(env.PROBE_CA_FILE)) {
    secrets.add(fs.readFileSync(env.PROBE_CA_FILE, 'utf8'));
  }

  const say = (line) => {
    const clean = redact(line, secrets);
    if (args.json) return;
    console.log(clean);
  };

  const steps = [];
  const record = (id, status, message) => {
    steps.push({ id, status, message: redact(message, secrets) });
    say(`${id}: ${status}${message ? ` — ${message}` : ''}`);
  };

  try {
    const caPem = env.PROBE_CA_FILE ? fs.readFileSync(env.PROBE_CA_FILE, 'utf8') : undefined;
    const { descriptor, warnings, summary } = validateConnectionInput({
      owner_url: env.PROBE_OWNER_URL,
      runtime_url: env.PROBE_RUNTIME_URL,
      pooled: Boolean(env.PROBE_POOLED_URL),
      tls_mode: env.PROBE_TLS_MODE ?? 'verify-full',
      ca_pem: caPem,
      acknowledge_unverified: env.PROBE_TLS_MODE === 'encrypted-unverified',
      acknowledgement: env.PROBE_ACKNOWLEDGEMENT,
      local: (env.PROBE_TLS_MODE ?? 'verify-full') === 'plain-local',
    });
    if (env.PROBE_POOLED_URL) {
      // pooled URL is checked via test_connection facts when declared pooled
      descriptor.pooled = true;
    }

    const handlers = await loadHandlers(args.bundle);
    if (!handlers?.ping || !handlers?.test_connection) throw new Error('bundle is missing handlers');

    await withTimeout(60_000, handlers.ping({ connection: descriptor, role: 'owner' }), 'connect');
    record('connect', 'ok', 'ping succeeded');

    const tested = await withTimeout(
      60_000,
      handlers.test_connection({ connection: descriptor, role: 'owner' }),
      'test_connection',
    );
    const facts = tested?.facts ?? tested ?? {};
    const findings = tlsFindings(facts);
    const tlsCheck = (tested?.checks ?? []).find((c) => c.id === 'tls');
    if (tlsCheck?.ok === false) {
      record(
        'tls',
        'fail',
        `${facts.tls_error_code ?? 'tls_failed'}; choices: ${(findings?.choices ?? []).map((c) => c.id).join(',')}`,
      );
    } else {
      record(
        'tls',
        'ok',
        `mode ${summary.tls_mode}; encrypted=${facts.tls_encrypted !== false}; verified=${facts.tls_verified !== false}`,
      );
    }
    if (warnings.length) say(`warnings: ${warnings.join(',')}`);

    const roleCheck = (tested?.checks ?? []).find((c) => c.id === 'runtime_role' || c.id === 'owner_role');
    const runtimeOk = (tested?.checks ?? []).find((c) => c.id === 'runtime_role')?.ok !== false;
    const ownerOk = (tested?.checks ?? []).find((c) => c.id === 'owner_role')?.ok !== false;
    record('roles', runtimeOk && ownerOk ? 'ok' : 'fail', roleCheck?.message ?? 'role checks');

    const pooler = (tested?.checks ?? []).find((c) => c.id === 'pooler' || c.id === 'pooled_lock');
    if (!descriptor.pooled && !env.PROBE_POOLED_URL) record('pooler', 'skip', 'no pooled URL declared');
    else record('pooler', pooler?.ok === false ? 'fail' : 'ok', pooler?.message ?? 'pooler check');

    const extensions = (tested?.checks ?? []).find((c) => c.id === 'extensions');
    record('extensions', extensions?.ok === false ? 'fail' : 'ok', extensions?.message ?? 'extensions');

    if (tested?.ready_for_migration !== true) {
      const failed = (tested?.checks ?? []).filter((c) => c.ok === false).map((c) => c.id);
      record('suite', 'skip', `target not ready (${failed.join(',') || 'unknown'})`);
      record('cutover_dry_run', 'fail', 'target not empty or not ready');
    } else {
      const suite = await withTimeout(60_000, runDataSuite({ handlers, connection: descriptor }), 'suite');
      record(
        'suite',
        suite.failed.length === 0 ? 'ok' : 'fail',
        `passed ${suite.passed}/${suite.total}${suite.failed.length ? `; failed ${suite.failed.join(',')}` : ''}`,
      );
      await withTimeout(
        60_000,
        runCutoverDryRun({ handlers, connection: descriptor, plugin: 'database-postgres' }),
        'cutover_dry_run',
      );
      record('cutover_dry_run', 'ok', 'dry run finished; target empty again');
    }

    const failed = steps.some((s) => s.status === 'fail');
    const result = failed ? 'FAIL' : 'PASS';
    say(`vendor: ${env.PROBE_LABEL}`);
    say(`result: ${result}`);
    if (args.json) {
      console.log(redact(JSON.stringify({ vendor: env.PROBE_LABEL, steps, result }, null, 2), secrets));
    }
    process.exit(failed ? 1 : 0);
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    const message = redact(err?.message ?? String(error), secrets);
    if (args.json) console.log(JSON.stringify({ result: 'FAIL', error: message, steps }, null, 2));
    else {
      console.error(message);
      say(`result: FAIL`);
    }
    process.exit(1);
  }
}

const entry = process.argv[1] && pathToFileURL(process.argv[1]).href;
if (import.meta.url === entry) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exit(1);
  });
}
