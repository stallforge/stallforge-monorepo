#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
// Schema compatibility check: migration linter, timeout caps, previous-release read path.
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MIGRATION_TIMEOUTS } from '#contracts/manifest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GIT_ROOT = resolve(ROOT, '../..');
const MIG_PREFIX = 'packages/runtime/migrations';
const MARKER = /^--\s*contract-step:\s*(\S+)\s*$/m;

function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

export function statementsOf(text) {
  const bare = text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''");
  return bare
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter(Boolean);
}

/**
 * @param {string} text
 * @param {{ markerOk?: (id: string) => boolean }} [options]
 * @returns {{ rule: string, statement: string }[]}
 */
export function lintSql(text, { markerOk = (_id) => false } = {}) {
  const found = [];
  const marker = MARKER.exec(text);
  if (marker && !markerOk(marker[1])) found.push({ rule: 'bad_contract_marker', statement: marker[1] });
  const contract = marker !== null && markerOk(marker[1]);
  for (const s of statementsOf(text)) {
    const clauses = /\badd column\b/.test(s) ? s.split(/,\s*(?=add\b)/) : [s];
    /** @type {string | null} */
    let rule = null;
    if (/^drop (table|index|type|view|schema|sequence|function)\b/.test(s) || /\bdrop (column|constraint)\b/.test(s))
      rule = 'drop';
    else if (/^alter\b.*\brename\b/.test(s)) rule = 'rename';
    else if (/\bset not null\b/.test(s)) rule = 'not_null_no_default';
    else if (clauses.some((c) => /\badd column\b/.test(c) && /\bnot null\b/.test(c) && !/\bdefault\b/.test(c)))
      rule = 'not_null_no_default';
    if (rule && !(contract && (rule === 'drop' || rule === 'rename'))) found.push({ rule, statement: s.slice(0, 120) });
  }
  return found;
}

function gitRootOf(root) {
  return root === ROOT ? GIT_ROOT : root;
}

export function previousTag(root = GIT_ROOT) {
  const gitRoot = gitRootOf(root);
  const list = git(gitRoot, ['tag', '--list', 'v[0-9]*', '--merged', 'HEAD', '--sort=-v:refname']);
  if (!list.ok || !list.out) return null;
  const here = git(gitRoot, ['describe', '--exact-match', '--tags', 'HEAD']);
  return list.out.split('\n').find((t) => t !== here.out) ?? null;
}

export function addedMigrations(root, tag) {
  if (!tag) return [];
  const migPath = root === GIT_ROOT || root === ROOT ? MIG_PREFIX : 'migrations';
  const gitRoot = root === ROOT ? GIT_ROOT : root;
  const a = git(gitRoot, ['diff', '--name-only', '--diff-filter=A', tag, '--', migPath]).out;
  const u = git(gitRoot, ['ls-files', '--others', '--exclude-standard', '--', migPath]).out;
  const strip = root === ROOT || root === GIT_ROOT ? 'packages/runtime/' : '';
  return [...new Set([...a.split('\n'), ...u.split('\n')])]
    .filter((f) => f.endsWith('.sql'))
    .map((f) => (strip && f.startsWith(strip) ? f.slice(strip.length) : f));
}

function allMigrations(root) {
  const out = [];
  const walk = (d) =>
    readdirSync(d).forEach((n) => {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n.endsWith('.sql')) out.push(p.slice(root.length + 1).replaceAll('\\', '/'));
    });
  if (existsSync(join(root, 'migrations'))) walk(join(root, 'migrations'));
  return out;
}

export function lintTree({ root = ROOT, all = false, tag = previousTag(root) } = {}) {
  const files = all ? allMigrations(root) : addedMigrations(root, tag);
  const gitRoot = gitRootOf(root);
  const markerPrefix = root === ROOT || root === GIT_ROOT ? 'packages/runtime/' : '';
  const markerOk = (p) => tag !== null && git(gitRoot, ['cat-file', '-e', `${tag}:${markerPrefix}${p}`]).ok;
  const findings = [];
  for (const f of files)
    for (const x of lintSql(readFileSync(join(root, f), 'utf8'), { markerOk })) findings.push({ file: f, ...x });
  return { tag, files, findings };
}

/** Plugin manifests: lock and statement timeouts inside the allowed range. */
export function checkCaps(manifestPaths, limits = MIGRATION_TIMEOUTS) {
  const rows = [];
  for (const file of manifestPaths) {
    if (!existsSync(file)) {
      rows.push({ file, field: '*', value: null, ok: false, not_found: true });
      continue;
    }
    const m = JSON.parse(readFileSync(file, 'utf8'));
    for (const [field, key] of [
      ['lock_timeout_ms', 'lock'],
      ['statement_timeout_ms', 'statement'],
    ]) {
      if (m[field] === undefined) continue;
      const { min, max } = limits[key];
      rows.push({ file, field, value: m[field], ok: Number.isInteger(m[field]) && m[field] >= min && m[field] <= max });
    }
  }
  return rows;
}

function parseEnvFile(file) {
  const env = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

export function runN1({ root = ROOT, tag = previousTag(root), env = process.env } = {}) {
  if (!tag) return { status: 'pass', previous_tag: null, skipped_reason: 'no previous tag: nothing to compare' };
  const repoRoot = root === ROOT ? GIT_ROOT : root;
  const prev = resolve(repoRoot, '..', `.n1-prev-${process.pid}`);
  const run = (cmd, args, cwd, e = env) => spawnSync(cmd, args, { cwd, env: e, encoding: 'utf8' });
  let envFile = null;
  try {
    if (git(repoRoot, ['worktree', 'add', '--detach', prev, tag]).ok !== true)
      return { status: 'not_run', previous_tag: tag, skipped_reason: 'worktree failed' };
    const prevRuntime = existsSync(join(prev, 'packages', 'runtime', 'tools', 'n1-prepare.mjs'))
      ? join(prev, 'packages', 'runtime')
      : join(prev, 'tools', 'n1-prepare.mjs').endsWith('n1-prepare.mjs') &&
          existsSync(join(prev, 'tools', 'n1-prepare.mjs'))
        ? prev
        : null;
    if (prevRuntime === null)
      return { status: 'pass', previous_tag: tag, skipped_reason: 'previous tag predates the check' };
    if (!env.PG_TEST_URL || !env.PG_PLUGIN_BUNDLE)
      return { status: 'not_run', previous_tag: tag, skipped_reason: 'PG_TEST_URL or PG_PLUGIN_BUNDLE missing' };
    const bundlePath = env.PG_PLUGIN_BUNDLE;
    if (existsSync(bundlePath)) {
      const sha256 = createHash('sha256').update(readFileSync(bundlePath)).digest('hex');
      const pinFile = existsSync(join(prevRuntime, 'image-plugins.json'))
        ? join(prevRuntime, 'image-plugins.json')
        : join(prev, 'image-plugins.json');
      writeFileSync(
        pinFile,
        `${JSON.stringify({ format: 1, plugins: [{ name: 'database-postgres', sha256 }] }, null, 2)}\n`,
      );
    }
    const installCwd = existsSync(join(prev, 'package-lock.json')) ? prev : prevRuntime;
    const ci = run('npm', ['ci', '--ignore-scripts'], installCwd);
    if (ci.status !== 0)
      return { status: 'fail', previous_tag: tag, skipped_reason: 'previous release install failed' };
    const out = mkdtempSync(join(tmpdir(), 'n1-'));
    const prep = run('node', ['tools/n1-prepare.mjs', '--out', out], prevRuntime, env);
    if (prep.status !== 0)
      return { status: 'fail', previous_tag: tag, skipped_reason: 'previous release could not make its database' };
    const lastLine = prep.stdout.trim().split('\n').at(-1);
    if (lastLine === undefined)
      return { status: 'fail', previous_tag: tag, skipped_reason: 'previous release prepare produced no output' };
    envFile = JSON.parse(lastLine).env_file;
    const cfg = { ...env, ...parseEnvFile(envFile) };
    const mig = run('node', ['src/main.mjs', 'migrate'], ROOT, cfg);
    if (mig.status !== 0)
      return { status: 'fail', previous_tag: tag, skipped_reason: 'new migrations failed on the previous schema' };
    const readpathSrc = join(ROOT, 'test', 'readpath', 'read-path.test.mjs');
    const readpathDst = join(prevRuntime, 'test', 'readpath', 'read-path.test.mjs');
    if (existsSync(readpathSrc) && existsSync(readpathDst)) copyFileSync(readpathSrc, readpathDst);
    const rp = run('npm', ['run', 'test:readpath'], prevRuntime, cfg);
    return { status: rp.status === 0 ? 'pass' : 'fail', previous_tag: tag, readpath: { ok: rp.status === 0 } };
  } finally {
    if (envFile) {
      const dropRoot = existsSync(join(prev, 'packages', 'runtime', 'tools', 'n1-prepare.mjs'))
        ? join(prev, 'packages', 'runtime')
        : prev;
      run('node', ['tools/n1-prepare.mjs', '--drop', envFile], dropRoot);
    }
    git(repoRoot, ['worktree', 'remove', '--force', prev]);
    rmSync(prev, { recursive: true, force: true });
  }
}

function collectManifestPaths(root = ROOT) {
  const candidates = [
    join(root, 'image'),
    join(root, '..', '..', 'plugins', 'database-postgres'),
    join(root, '..', '..', 'templates', 'plugin-template'),
  ];
  const found = [];
  const missing = [];
  for (const dir of candidates) {
    if (!existsSync(dir)) {
      missing.push(dir);
      continue;
    }
    const walk = (d) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name === 'plugin.json') found.push(p);
      }
    };
    walk(dir);
  }
  return { found, missing };
}

function printJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function main(argv = process.argv.slice(2)) {
  const json = argv.includes('--json');
  const all = argv.includes('--all');
  const tagFlag = argv.indexOf('--tag');
  const tag = tagFlag >= 0 ? argv[tagFlag + 1] : undefined;
  const cmd = argv.find((a) => !a.startsWith('-') && a !== tag) ?? 'lint';

  if (cmd === 'lint') {
    const tree = lintTree({ all, ...(tag ? { tag } : {}) });
    if (!tree.tag && !all) {
      const payload = {
        status: 'pass',
        previous_tag: null,
        skipped_reason: 'no previous tag',
        findings: [],
        files: tree.files,
      };
      if (json) printJson(payload);
      else process.stdout.write('check-n1 lint: no previous tag; nothing to compare\n');
      return 0;
    }
    const status = tree.findings.length === 0 ? 'pass' : 'fail';
    const payload = { status, previous_tag: tree.tag, findings: tree.findings, files: tree.files };
    if (json) printJson(payload);
    else if (tree.findings.length === 0) process.stdout.write(`check-n1 lint: pass (${tree.files.length} files)\n`);
    else {
      for (const f of tree.findings) process.stdout.write(`${f.file}: ${f.rule}: ${f.statement}\n`);
      process.stdout.write(`check-n1 lint: ${tree.findings.length} finding(s)\n`);
    }
    return status === 'pass' ? 0 : 1;
  }

  if (cmd === 'caps') {
    const { found, missing } = collectManifestPaths();
    const caps = checkCaps(found);
    const bad = caps.filter((c) => c.ok === false && !c.not_found);
    const payload = { status: bad.length === 0 ? 'pass' : 'fail', caps, missing };
    if (json) printJson(payload);
    else {
      for (const m of missing) process.stdout.write(`caps: not found ${m}\n`);
      for (const c of caps.filter((row) => row.ok === false && !row.not_found))
        process.stdout.write(`caps: ${c.file} ${c.field}=${c.value} out of range\n`);
      process.stdout.write(`check-n1 caps: ${payload.status}\n`);
    }
    return payload.status === 'pass' ? 0 : 1;
  }

  if (cmd === 'run') {
    if (!process.env.PG_TEST_URL || !process.env.PG_PLUGIN_BUNDLE) {
      const payload = { status: 'not_run', skipped_reason: 'PG_TEST_URL or PG_PLUGIN_BUNDLE missing' };
      if (json) printJson(payload);
      else process.stdout.write('check-n1 run: not run (PG_TEST_URL or PG_PLUGIN_BUNDLE missing)\n');
      return 2;
    }
    const result = runN1({ tag: tag ?? previousTag() });
    if (json) printJson(result);
    else
      process.stdout.write(
        `check-n1 run: ${result.status}${result.skipped_reason ? ` (${result.skipped_reason})` : ''}\n`,
      );
    if (result.status === 'not_run') return 2;
    return result.status === 'pass' ? 0 : 1;
  }

  process.stderr.write('usage: node tools/check-n1.mjs lint|caps|run [--tag T] [--all] [--json]\n');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
