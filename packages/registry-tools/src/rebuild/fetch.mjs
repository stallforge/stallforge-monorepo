// Fetch step of the rebuild. Runs with network, before any isolation: clones each prepared version at its pinned
// commit, checks the commit, installs the locked dependencies with scripts off, and writes the plan the isolated
// step reads. The dependencies are the ones the gate's audit already checked.
import fs from 'node:fs';
import path from 'node:path';
import { parsePointer } from '../entries/pointer.mjs';
import { listJsonFiles, readBoundedFile } from '../fs-safe.mjs';
import { defaultRunners } from '../runners.mjs';

export const PLAN_FILE = 'rebuild-plan.json';
const INSTALL_ARGS = Object.freeze(['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json'];

export function installArgs() {
  return [...INSTALL_ARGS];
}

/** @param {string} file */
function isPlainFile(file) {
  try {
    const st = fs.lstatSync(file);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** @param {string} root @param {string} candidate */
export function insideFolder(root, candidate) {
  const base = path.resolve(root);
  const target = path.resolve(candidate);
  return target === base || target.startsWith(base + path.sep);
}

async function checkout({ repository, commit, dest, runners }) {
  fs.mkdirSync(dest, { recursive: true });
  for (const [label, args] of [
    ['init', ['init']],
    ['fetch', ['fetch', '--depth', '1', repository, commit]],
    ['checkout', ['checkout', 'FETCH_HEAD']],
  ]) {
    const result = await runners.git(args, { cwd: dest });
    if (result.code !== 0) return `git ${label} failed: ${(result.stderr || result.stdout).trim().split('\n')[0]}`;
  }
  const head = await runners.git(['rev-parse', 'HEAD'], { cwd: dest, timeoutMs: 30_000 });
  const found = head.stdout.trim().toLowerCase();
  if (head.code !== 0 || found !== commit) {
    return `checked-out HEAD ${found || 'missing'} differs from the pinned commit ${commit}`;
  }
  return null;
}

/** @param {string} dir */
function preparedEntryFiles(dir) {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.entry.json'))
    .sort()
    .map((name) => path.join(dir, name));
}

/**
 * @param {{ entriesDir: string, preparedDir: string, outDir: string, runners?: any }} input
 * @returns {Promise<{ code: number, out: string, planFile: string | null, failed: number }>}
 */
export async function fetchSources({ entriesDir, preparedDir, outDir, runners = defaultRunners }) {
  const pointers = new Map();
  for (const file of listJsonFiles(entriesDir, { label: 'entries folder' })) {
    const parsed = parsePointer(readBoundedFile(file, { label: 'pointer' }));
    if (parsed.ok && parsed.pointer) pointers.set(parsed.pointer.name, parsed.pointer);
  }
  const lines = [];
  const items = [];
  let failed = 0;
  const refuse = (entry, detail) => {
    failed += 1;
    lines.push(`fail fetch_failed ${entry?.name ?? 'unknown'} ${entry?.version ?? 'unknown'} ${detail}`);
  };
  fs.mkdirSync(outDir, { recursive: true });
  for (const file of preparedEntryFiles(preparedDir)) {
    let entry;
    try {
      entry = JSON.parse(readBoundedFile(file, { label: 'prepared entry' }).toString('utf8'));
    } catch {
      refuse(null, `${path.basename(file)} is not a readable prepared entry`);
      continue;
    }
    const pointer = pointers.get(entry.name);
    const row = pointer?.versions.find((candidate) => candidate.version === entry.version);
    if (!pointer || !row) {
      refuse(entry, 'no pointer lists this version');
      continue;
    }
    if (row.commit !== entry.source?.commit || typeof entry.bundle?.sha256 !== 'string') {
      refuse(entry, 'the prepared entry does not match the pointer commit');
      continue;
    }
    const folder = path.join(outDir, `${entry.name}-${entry.version}`);
    const cloneRoot = path.join(folder, 'source');
    fs.rmSync(folder, { recursive: true, force: true });
    const problem = await checkout({
      repository: pointer.repository,
      commit: row.commit,
      dest: cloneRoot,
      runners,
    });
    if (problem) {
      refuse(entry, problem);
      continue;
    }
    const sourceDir = row.path ? path.resolve(cloneRoot, row.path) : cloneRoot;
    if (!insideFolder(cloneRoot, sourceDir) || !fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
      refuse(entry, `path ${row.path} is not a folder inside the repository`);
      continue;
    }
    if (isPlainFile(path.join(sourceDir, 'package.json'))) {
      if (!LOCKFILES.some((name) => isPlainFile(path.join(sourceDir, name)))) {
        refuse(entry, 'commit your lockfile');
        continue;
      }
      const installed = await runners.npm(installArgs(), { cwd: sourceDir, timeoutMs: 5 * 60_000 });
      if (installed.code !== 0) {
        refuse(entry, `install failed: ${(installed.stderr || installed.stdout).trim().split('\n')[0]}`);
        continue;
      }
    }
    items.push({
      name: entry.name,
      version: entry.version,
      sourceDir: path.relative(outDir, sourceDir),
      expected_sha256: entry.bundle.sha256,
    });
    lines.push(`ok ${entry.name} ${entry.version} fetched`);
  }
  if (failed > 0) {
    lines.push(`fetched ${items.length}, failed ${failed}`);
    return { code: 1, out: lines.join('\n'), planFile: null, failed };
  }
  const planFile = path.join(outDir, PLAN_FILE);
  fs.writeFileSync(planFile, `${JSON.stringify({ format: 1, items }, null, 2)}\n`);
  lines.push(`fetched ${items.length}, failed 0`);
  return { code: 0, out: lines.join('\n'), planFile, failed: 0 };
}
