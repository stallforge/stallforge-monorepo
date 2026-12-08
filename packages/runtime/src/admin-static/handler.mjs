// Serves the built admin folder: HTML shell with a per-response nonce, hashed assets, and config.json.

import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { buildAdminCsp } from './csp.mjs';

const HASHED = /\.[0-9a-f]{6,}(?=\.[^.]+$)/i;
const TEXT_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.map']);
const TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
});

const within = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

function looksLikeAsset(decoded) {
  return /\.(?:js|mjs|css|json|svg|png|webp|woff2|map|ico)$/i.test(decoded);
}

function safeDecode(raw) {
  if (typeof raw !== 'string') return null;
  if (raw.length > 2048) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  try {
    if (decodeURIComponent(decoded) !== decoded) return null;
  } catch {
    return null;
  }
  if (decoded.length > 512) return null;
  if (decoded.startsWith('/') || path.isAbsolute(decoded)) return null;
  if (decoded.includes('\\')) return null;
  for (const segment of decoded.split('/')) {
    if (segment === '.' || segment === '..') return null;
  }
  return decoded;
}

function notFound() {
  return { status: 404, body: { error: { code: 'not_found', message: 'No such route.' } } };
}

function contentType(filePath) {
  return TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function cacheControl(decoded) {
  return HASHED.test(path.basename(decoded)) ? 'public, max-age=31536000, immutable' : 'no-cache';
}

export function createAdminStatic({
  dir,
  apiBase = '',
  readFile = readFileSync,
  random = randomBytes,
  createStream = createReadStream,
  exists = existsSync,
  stat = statSync,
  realpath = realpathSync,
} = {}) {
  if (typeof dir !== 'string' || dir.length === 0) throw new TypeError('admin directory is required');
  const root = path.resolve(dir);
  let shell = readFile(path.join(root, 'index.html'), 'utf8');
  let importMap = readFile(path.join(root, 'importmap.json'), 'utf8');
  let shellMtime = stat(path.join(root, 'index.html')).mtimeMs;
  let mapMtime = stat(path.join(root, 'importmap.json')).mtimeMs;

  function refreshShell() {
    const indexPath = path.join(root, 'index.html');
    const mapPath = path.join(root, 'importmap.json');
    const nextShell = stat(indexPath).mtimeMs;
    const nextMap = stat(mapPath).mtimeMs;
    if (nextShell !== shellMtime) {
      shell = readFile(indexPath, 'utf8');
      shellMtime = nextShell;
    }
    if (nextMap !== mapMtime) {
      importMap = readFile(mapPath, 'utf8');
      mapMtime = nextMap;
    }
  }

  function json(body) {
    return {
      status: 200,
      text: JSON.stringify(body),
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    };
  }

  function page() {
    refreshShell();
    const nonce = random(16).toString('base64url');
    const text = shell.replaceAll('__CSP_NONCE__', nonce).replaceAll('__IMPORT_MAP__', importMap);
    return {
      status: 200,
      text,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': buildAdminCsp({ nonce }),
        'cache-control': 'no-store',
      },
    };
  }

  function asset(file, decoded) {
    const type = contentType(file);
    const headers = {
      'content-type': type,
      'cache-control': cacheControl(decoded),
    };
    if (TEXT_EXT.has(path.extname(file).toLowerCase())) {
      return { status: 200, text: readFile(file, 'utf8'), headers };
    }
    return { status: 200, stream: createStream(file), headers };
  }

  function resolveFile(candidate) {
    if (!within(root, candidate) || !exists(candidate)) return null;
    let real;
    try {
      real = realpath(candidate);
    } catch {
      return null;
    }
    if (!within(root, real) && real !== root) return null;
    const info = stat(real);
    if (!info.isFile()) return null;
    return real;
  }

  return function handle({ pathname }) {
    const stripped = String(pathname ?? '').replace(/^\/admin\/?/, '');
    const decoded = safeDecode(stripped);
    if (decoded === null) return notFound();
    if (decoded === 'config.json') {
      return json({ api_base: apiBase, same_origin: apiBase === '' });
    }
    const file = decoded === '' ? null : path.join(root, decoded);
    if (file !== null) {
      const real = resolveFile(file);
      if (real !== null) return asset(real, decoded);
      // Exists but refused (symlink escape, non-file) or a missing asset path: never fall through to the shell.
      if (exists(file) || looksLikeAsset(decoded)) return notFound();
    }
    return page();
  };
}
