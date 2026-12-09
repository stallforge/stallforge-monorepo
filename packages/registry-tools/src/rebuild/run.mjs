// Rebuilds one plugin version from its tagged source in a permission-limited child and compares the bundle hash
// with the hash the registry is about to sign. The permission flags are a seat belt that makes a silent network use
// visible and blocked. They are a guardrail, not a boundary against hostile code.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, verifyBundle } from '#cli/bundle';
import { defaultRunners } from '../runners.mjs';

export const CHILD_FILE = fileURLToPath(new URL('./child.mjs', import.meta.url));

/** Every control the child must report as denied. A missing name counts as not denied. */
export const CONTROLS = Object.freeze([
  'net_connect',
  'dns_lookup',
  'fetch',
  'spawn',
  'worker',
  'read_outside',
  'write_outside',
]);

const CHILD_TIMEOUT_MS = 5 * 60_000;
const CHILD_MAX_BUFFER = 1024 * 1024;
const NOISE = /SecurityWarning|--trace-warnings/;

/**
 * The whole argument list of the isolated child. A test pins it: a grant added here fails that test until the
 * test is changed too.
 * @param {{ sourceDir: string, outDir: string, toolsRoot: string, childFile: string }} paths
 */
export function permissionArgs({ sourceDir, outDir, toolsRoot, childFile }) {
  return [
    '--permission',
    `--allow-fs-read=${sourceDir}`,
    `--allow-fs-read=${toolsRoot}`,
    `--allow-fs-read=${childFile}`,
    `--allow-fs-write=${outDir}`,
    '--allow-addons',
    childFile,
    sourceDir,
    outDir,
  ];
}

/**
 * Folder the child may read: the installed tool packages. It is the folder that holds the pinned bundler, or its
 * parent when the author tooling is linked from a workspace folder outside it.
 */
export function defaultToolsRoot() {
  let dir = path.dirname(fileURLToPath(import.meta.resolve('#cli')));
  const cliRoot = fs.realpathSync(dir);
  for (;;) {
    const modules = path.join(dir, 'node_modules');
    if (fs.existsSync(path.join(modules, 'rolldown'))) {
      const real = fs.realpathSync(modules);
      return cliRoot.startsWith(real + path.sep) ? real : path.dirname(real);
    }
    const up = path.dirname(dir);
    if (up === dir) throw new Error('cannot find the folder that holds the bundler');
    dir = up;
  }
}

/** @param {string} text */
function jsonLines(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // a line that is not JSON is ignored; the parent only trusts the files it re-reads
    }
  }
  return rows;
}

/** @param {string} text */
function firstErrorLine(text) {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '' && !NOISE.test(line)) ?? 'the build process failed with no message'
  );
}

/**
 * @typedef {{ name: string, version: string, sourceDir: string, expected_sha256: string }} RebuildItem
 * @typedef {{
 *   ok: boolean, code?: 'isolation_failed' | 'rebuild_failed', detail?: string, failing?: string[],
 *   sha256: string | null, probes: Record<string, string> | null, env_keys: number | null, folder?: string,
 * }} IsolatedResult
 */

/**
 * Starts the isolated child only through `runners.node` and returns what the parent verified itself.
 * @param {{ runners?: any, item: RebuildItem, outDir: string, toolsRoot?: string, childFile?: string, timeoutMs?: number }} input
 * @returns {Promise<IsolatedResult>}
 */
export async function buildIsolated({
  runners = defaultRunners,
  item,
  outDir,
  toolsRoot = defaultToolsRoot(),
  childFile = CHILD_FILE,
  timeoutMs = CHILD_TIMEOUT_MS,
}) {
  const sourceDir = fs.realpathSync(item.sourceDir);
  // The build needs a scratch folder it can both write and read back. It is a child of the source folder, which is
  // readable, so the single write grant is the only one the child holds.
  const scratch = fs.mkdtempSync(path.join(sourceDir, '.rebuild-'));
  const folder = `${item.name}-${item.version}`;
  const fail = (code, detail, extra = {}) => ({
    ok: false,
    code,
    detail,
    sha256: null,
    probes: null,
    env_keys: null,
    ...extra,
  });
  try {
    const result = await runners.node(
      permissionArgs({
        sourceDir,
        outDir: scratch,
        toolsRoot: fs.realpathSync(toolsRoot),
        childFile: fs.realpathSync(childFile),
      }),
      { env: {}, cwd: sourceDir, timeoutMs, maxBuffer: CHILD_MAX_BUFFER },
    );
    const rows = jsonLines(result.stdout);
    const report = rows.find((row) => row.probes !== undefined);
    const probes = report?.probes && typeof report.probes === 'object' ? report.probes : null;
    const envKeys = typeof report?.env_keys === 'number' ? report.env_keys : null;
    const failing = CONTROLS.filter((name) => probes?.[name] !== 'denied');
    if (envKeys !== 0) failing.push('env_keys');
    const evidence = { probes, env_keys: envKeys };
    if (report === undefined && result.code !== 0) {
      return fail('rebuild_failed', firstErrorLine(`${result.stderr}\n${result.stdout}`), evidence);
    }
    if (failing.length > 0) {
      return fail('isolation_failed', `control not denied: ${failing.join(', ')}`, { ...evidence, failing });
    }
    const outcome = rows.find((row) => row.folder !== undefined || row.error !== undefined);
    if (result.code !== 0 || outcome?.error !== undefined || outcome?.folder === undefined) {
      const detail =
        typeof outcome?.error === 'string' ? outcome.error : firstErrorLine(`${result.stderr}\n${result.stdout}`);
      return fail('rebuild_failed', detail, evidence);
    }
    const built = path.join(scratch, folder);
    if (!fs.existsSync(path.join(built, 'index.mjs'))) {
      return fail('rebuild_failed', `the build wrote no ${folder}/index.mjs`, evidence);
    }
    // The hash is computed here from the files; the number the child printed is never used.
    const checked = verifyBundle(built);
    if (!checked.ok) return fail('rebuild_failed', checked.problems[0], evidence);
    const hash = sha256(fs.readFileSync(path.join(built, 'index.mjs')));
    fs.mkdirSync(outDir, { recursive: true });
    const target = path.join(outDir, folder);
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(built, target, { recursive: true });
    return { ok: true, sha256: hash, probes, env_keys: envKeys, folder };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * One item: the isolated build, then the comparison with the hash in the prepared entry.
 * @param {{ runners?: any, item: RebuildItem, outDir: string, toolsRoot?: string, childFile?: string, timeoutMs?: number }} input
 * @returns {Promise<{ ok: boolean, code?: string, detail?: string, sha256: string | null, result: IsolatedResult }>}
 */
export async function rebuildItem(input) {
  const result = await buildIsolated(input);
  if (!result.ok) {
    return { ok: false, code: result.code, detail: result.detail, sha256: null, result };
  }
  const { item, outDir } = input;
  if (result.sha256 !== item.expected_sha256) {
    fs.rmSync(path.join(outDir, `${item.name}-${item.version}`), { recursive: true, force: true });
    return {
      ok: false,
      code: 'rebuild_mismatch',
      detail: `rebuilt ${result.sha256} but the entry says ${item.expected_sha256}`,
      sha256: result.sha256,
      result,
    };
  }
  return { ok: true, sha256: result.sha256, result };
}
