import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAdminCsp } from '../../runtime/src/admin-static/csp.mjs';

/**
 * @param {{ distDir: string, outDir: string, apiOrigin?: string | null }} options
 */
export function writeStaticHostVariant({ distDir, outDir, apiOrigin = null }) {
  const shell = readFileSync(path.join(distDir, 'index.html'), 'utf8');
  const importMap = readFileSync(path.join(distDir, 'importmap.json'), 'utf8').trim();
  // Hash-based CSP (no per-response nonce): strip nonce attrs so browsers do not
  // treat empty nonce="" as a failed nonce check and block every script.
  const html = shell
    .replaceAll(' nonce="__CSP_NONCE__"', '')
    .replaceAll('__CSP_NONCE__', '')
    .replaceAll('__IMPORT_MAP__', importMap);
  const importMapHash = createHash('sha256').update(importMap).digest('base64');
  const csp = buildAdminCsp({ importMapHash, apiOrigin });

  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'index.html'), html);
  writeFileSync(
    path.join(outDir, '_headers'),
    `/*\n  Content-Security-Policy: ${csp}\n  X-Content-Type-Options: nosniff\n`,
  );
  writeFileSync(path.join(outDir, 'importmap.sha256'), `${importMapHash}\n`);
  process.stdout.write(`import map sha256 (base64): ${importMapHash}\n`);
  return { importMapHash, csp };
}

const TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
});

/**
 * Serves the built admin on its own origin under `/admin`, with a config.json that names the API.
 * The build's asset paths stay under `/admin/`, matching the same-origin layout.
 * @param {{ distDir: string, apiBase: string, port?: number }} options
 * @returns {Promise<{ origin: string, stop: () => Promise<void> }>}
 */
export async function startStaticHost({ distDir, apiBase, port = 0 }) {
  if (typeof apiBase !== 'string' || apiBase.length === 0) {
    throw new TypeError('apiBase is required for the cross-origin host');
  }
  const outDir = mkdtempSync(path.join(tmpdir(), 'admin-static-host-'));
  const { csp } = writeStaticHostVariant({ distDir, outDir, apiOrigin: apiBase });
  const configBody = JSON.stringify({ api_base: apiBase, same_origin: false });

  const send = (response, status, headers, body) => {
    response.writeHead(status, headers);
    response.end(body);
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') {
      response.writeHead(302, { location: '/admin' });
      response.end();
      return;
    }
    if (pathname === '/admin' || pathname === '/admin/') {
      const html = readFileSync(path.join(outDir, 'index.html'), 'utf8');
      send(
        response,
        200,
        {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': csp,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
        html,
      );
      return;
    }
    if (pathname === '/admin/config.json') {
      send(
        response,
        200,
        {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'access-control-allow-origin': '*',
        },
        configBody,
      );
      return;
    }
    if (!pathname.startsWith('/admin/')) {
      send(response, 404, { 'content-type': 'text/plain' }, 'not found');
      return;
    }
    const rel = pathname.slice('/admin/'.length);
    if (rel.includes('..')) {
      send(response, 404, { 'content-type': 'text/plain' }, 'not found');
      return;
    }
    // Prefer the hashed variant folder (rewritten import map) then the original dist.
    const candidates = [path.join(outDir, rel), path.join(distDir, rel)];
    for (const file of candidates) {
      if (!existsSync(file) || !statSync(file).isFile()) continue;
      const ext = path.extname(file).toLowerCase();
      /** @type {Record<string, string>} */
      const headers = {
        'content-type': TYPES[ext] ?? 'application/octet-stream',
        'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      };
      // Node rejects header values that are undefined; only HTML needs the policy.
      if (ext === '.html') headers['content-security-policy'] = csp;
      response.writeHead(200, headers);
      createReadStream(file).pipe(response);
      return;
    }
    // SPA fallback under /admin for client routes.
    const html = readFileSync(path.join(outDir, 'index.html'), 'utf8');
    send(
      response,
      200,
      {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': csp,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
      html,
    );
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    origin: `http://127.0.0.1:${address.port}`,
    stop: () =>
      new Promise((done) => {
        server.close(() => done());
      }),
  };
}

function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(here, '..');
  writeStaticHostVariant({
    distDir: path.join(root, 'dist'),
    outDir: path.join(root, 'dist-static'),
    apiOrigin: process.env.ADMIN_API_ORIGIN ?? null,
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
