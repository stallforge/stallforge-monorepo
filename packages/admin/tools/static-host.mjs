import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAdminCsp } from '../../runtime/src/admin-static/csp.mjs';

/**
 * @param {{ distDir: string, outDir: string, apiOrigin?: string | null }} options
 */
export function writeStaticHostVariant({ distDir, outDir, apiOrigin = null }) {
  const shell = readFileSync(path.join(distDir, 'index.html'), 'utf8');
  const importMap = readFileSync(path.join(distDir, 'importmap.json'), 'utf8').trim();
  const html = shell.replaceAll('__CSP_NONCE__', '').replaceAll('__IMPORT_MAP__', importMap);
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
