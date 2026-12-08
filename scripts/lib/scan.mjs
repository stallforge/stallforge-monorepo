// Shared helpers for the repository scan tools.
import fs from 'node:fs';
import path from 'node:path';

export const TEXT_EXTENSIONS = new Set([
  '.mjs',
  '.cjs',
  '.js',
  '.ts',
  '.mts',
  '.json',
  '.md',
  '.mdc',
  '.yml',
  '.yaml',
  '.txt',
  '.sh',
  '.py',
]);
export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.gsd',
  '.local',
  '_',
  '.test-logs',
  'dist',
  'coverage',
  'cache',
  '.next',
]);
export const MAX_BYTES = 1_000_000;

/**
 * Relative, forward-slash paths of the text files under root.
 * @param {string} root
 * @param {string} [dir]
 * @param {string[]} [out]
 */
export function listTextFiles(root, dir = root, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) listTextFiles(root, full, out);
    } else if (entry.isFile() && TEXT_EXTENSIONS.has(path.extname(entry.name))) {
      if (fs.statSync(full).size <= MAX_BYTES) out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  }
  return out.sort();
}

/**
 * A rule ending in a slash is a folder prefix; a rule with a slash is an exact path; otherwise a basename.
 * @param {string} file
 * @param {string[]} allowed
 */
export function isAllowed(file, allowed) {
  return allowed.some((rule) => {
    if (rule.endsWith('/')) return file.startsWith(rule);
    if (rule.includes('/')) return file === rule;
    return path.posix.basename(file) === rule;
  });
}

/**
 * test(text) returns a truthy value (the match) or a falsy value for each line.
 * @param {string} root
 * @param {string[]} files
 * @param {(text: string) => unknown} test
 */
export function scanLines(root, files, test) {
  /** @type {Array<{ file: string, line: number, found: unknown }>} */
  const hits = [];
  for (const file of files) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
    lines.forEach((text, index) => {
      const found = test(text);
      if (found) hits.push({ file, line: index + 1, found });
    });
  }
  return hits;
}

/** @param {string[]} argv */
export function parseRoot(argv) {
  const at = argv.indexOf('--root');
  return path.resolve(at >= 0 && argv[at + 1] ? argv[at + 1] : '.');
}
