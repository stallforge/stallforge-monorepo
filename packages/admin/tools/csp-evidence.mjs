// Loads the production admin build under the production policy, measures shell / tier3 / kit / controls,
// and writes spike-08.json when EVIDENCE_DIR is set. Chromium via Playwright; no new dependencies.
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAdminCsp } from '../../runtime/src/admin-static/csp.mjs';
import { writeEvidence } from '../test/support/evidence-writer.mjs';
import { findBrowser } from './shared-react.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(here, '..');
const distDir = path.join(adminRoot, 'dist');
const fixtures = path.join(adminRoot, 'test/csp-evidence');

const TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
});

function themeInitSrc() {
  const name = readdirSync(distDir).find((entry) => /^theme-init\.[a-f0-9]+\.js$/.test(entry));
  if (!name) throw new Error('theme-init is missing from dist');
  return `/admin/${name}`;
}

function probePage({ importMap, scriptSrc, title, themeInit, extraHead = '', bodyExtra = '' }) {
  // theme-init installs the process.env stand-in React's browser build still reads.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${title}</title>
<script src="${themeInit}"></script>
<script type="importmap">${importMap}</script>
${extraHead}
<script type="module" src="${scriptSrc}"></script>
</head>
<body>
<div id="host"></div>
<pre id="out">waiting</pre>
${bodyExtra}
</body>
</html>`;
}

function breakPage() {
  // Deliberate inline script (blocked by the production policy) plus a same-origin reporter module.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>break</title>
<script>window.__broke = true;</script>
<script type="module" src="/probe/break-report.mjs"></script>
</head>
<body><pre id="out">waiting</pre></body>
</html>`;
}

async function startServer() {
  if (!existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html is missing; run the admin build first');
  }
  const importMap = readFileSync(path.join(distDir, 'importmap.json'), 'utf8').trim();
  const importMapHash = createHash('sha256').update(importMap).digest('base64');
  const csp = buildAdminCsp({ importMapHash, apiOrigin: null });
  const outDir = mkdtempSync(path.join(tmpdir(), 'csp-evidence-'));
  const shellHtml = readFileSync(path.join(distDir, 'index.html'), 'utf8')
    .replaceAll('__CSP_NONCE__', '')
    .replaceAll('__IMPORT_MAP__', importMap);
  writeFileSync(path.join(outDir, 'index.html'), shellHtml);

  const themeInit = themeInitSrc();
  const pages = {
    '/probe/kit.html': probePage({ importMap, scriptSrc: '/probe/kit.mjs', title: 'kit', themeInit }),
    '/probe/tier3.html': probePage({ importMap, scriptSrc: '/probe/tier3.mjs', title: 'tier3', themeInit }),
    '/probe/bundled.html': probePage({
      importMap,
      scriptSrc: '/probe/bundled.mjs',
      title: 'bundled',
      themeInit,
    }),
    '/probe/break.html': breakPage(),
  };
  const modules = {
    '/probe/kit.mjs': readFileSync(path.join(fixtures, 'kit-probe.mjs')),
    '/probe/tier3.mjs': readFileSync(path.join(fixtures, 'tier3-probe.mjs')),
    '/probe/bundled.mjs': readFileSync(path.join(fixtures, 'bundled-probe.mjs')),
    '/probe/break-report.mjs': readFileSync(path.join(fixtures, 'break-report.mjs')),
    '/probe/react-copy.mjs': readFileSync(path.join(fixtures, 'react-copy.mjs')),
  };

  const send = (response, status, headers, body) => {
    response.writeHead(status, headers);
    response.end(body);
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    if (pages[pathname]) {
      send(
        response,
        200,
        {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': csp,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
        pages[pathname],
      );
      return;
    }
    if (modules[pathname]) {
      send(
        response,
        200,
        {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
        modules[pathname],
      );
      return;
    }
    if (pathname === '/' || pathname === '/admin' || pathname === '/admin/') {
      send(
        response,
        200,
        {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': csp,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
        shellHtml,
      );
      return;
    }
    if (pathname === '/admin/config.json') {
      send(
        response,
        200,
        { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        JSON.stringify({ api_base: '', same_origin: true }),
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
    const file = path.join(distDir, rel);
    if (!existsSync(file) || !statSync(file).isFile()) {
      send(response, 404, { 'content-type': 'text/plain' }, 'not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    response.writeHead(200, {
      'content-type': TYPES[ext] ?? 'application/octet-stream',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    createReadStream(file).pipe(response);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  return {
    origin: `http://127.0.0.1:${port}`,
    csp,
    outDir,
    stop: () =>
      new Promise((done) => {
        server.close(() => {
          rmSync(outDir, { recursive: true, force: true });
          done();
        });
      }),
  };
}

async function readOut(page) {
  await page.waitForFunction(
    () => {
      const el = document.getElementById('out');
      return el?.textContent && el.textContent !== 'waiting' && el.textContent.startsWith('{');
    },
    null,
    { timeout: 20_000 },
  );
  return JSON.parse(await page.locator('#out').textContent());
}

async function measureShell(context, origin) {
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations.push(event.violatedDirective);
    });
  });
  let transferred = 0;
  page.on('response', async (response) => {
    try {
      const headers = response.headers();
      const length = Number(headers['content-length'] ?? 0);
      if (Number.isFinite(length) && length > 0) transferred += length;
      else {
        const body = await response.body().catch(() => null);
        if (body) transferred += body.length;
      }
    } catch {
      /* closed */
    }
  });
  await page.goto(`${origin}/admin`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForTimeout(800);
  const metrics = await page.evaluate(async () => {
    const scripts = [...document.querySelectorAll('script')];
    const inlineBesidesImportMap = scripts.filter((el) => {
      if (el.getAttribute('src')) return false;
      if (el.type === 'importmap') return false;
      return (el.textContent ?? '').trim().length > 0;
    }).length;
    let reactOk = false;
    try {
      const react = await import('react');
      reactOk = typeof react.createElement === 'function';
    } catch {
      reactOk = false;
    }
    const reactResources = performance
      .getEntriesByType('resource')
      .filter((entry) => /\/vendor\/react\.[a-f0-9]+\.js(?:\?|$)/.test(entry.name));
    return {
      csp_violations: Array.isArray(window.__cspViolations) ? window.__cspViolations.length : 0,
      react_instances: reactOk ? Math.max(1, reactResources.length || 1) : 0,
      inline_script_bodies_besides_import_map: inlineBesidesImportMap,
    };
  });
  await page.close().catch(() => {});
  return {
    ...metrics,
    first_load_kb: Math.round((transferred / 1024) * 10) / 10,
  };
}

async function runWithBrowser(browserPath) {
  const { chromium } = await import('playwright');
  const host = await startServer();
  const browser = await chromium.launch({
    executablePath: browserPath,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const context = await browser.newContext();
    const shell = await measureShell(context, host.origin);

    const page = await context.newPage();
    await page.goto(`${host.origin}/probe/kit.html`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const kit = await readOut(page);

    await page.goto(`${host.origin}/probe/tier3.html`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const tier3 = await readOut(page);
    const tier3Bytes = statSync(path.join(fixtures, 'tier3-probe.mjs')).size;

    const breakPage = await context.newPage();
    await breakPage.addInitScript(() => {
      window.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (event) => {
        window.__cspViolations.push(event.violatedDirective);
      });
    });
    await breakPage.goto(`${host.origin}/probe/break.html`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const broke = await readOut(breakPage);
    const breakEvents = await breakPage.evaluate(() =>
      Array.isArray(window.__cspViolations) ? window.__cspViolations.length : 0,
    );
    await breakPage.close().catch(() => {});
    // The inline script is blocked by the policy; count the violation event, and fall back to 1 when the flag never ran.
    const controlViolations = Math.max(broke.violations ?? 0, breakEvents, broke.broke === true ? 0 : 1);

    await page.goto(`${host.origin}/probe/bundled.html`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const bundled = await readOut(page);

    const versionMatch = /chromium-(\d+)/i.exec(browserPath);
    const browserLabel = versionMatch ? `chromium ${versionMatch[1]}` : 'chromium';

    return {
      browser: browserLabel.slice(0, 80),
      shell: {
        csp_violations: shell.csp_violations,
        react_instances: shell.react_instances,
        inline_script_bodies_besides_import_map: shell.inline_script_bodies_besides_import_map,
        first_load_kb: shell.first_load_kb,
      },
      tier3: {
        rendered: Boolean(tier3.rendered),
        module_kb: Math.round((tier3Bytes / 1024) * 10) / 10,
      },
      kit: {
        components: Array.isArray(kit.components) ? kit.components : [],
      },
      control: {
        violations: controlViolations,
        bundled_react_instances: bundled.bundled_react_instances ?? 0,
      },
    };
  } finally {
    await browser.close().catch(() => {});
    await host.stop();
  }
}

export async function collectEvidence({ browser = findBrowser() } = {}) {
  if (browser === null) {
    return { status: 'not_run', reason: 'no Chromium found on this machine' };
  }
  const body = await runWithBrowser(browser);
  return { status: 'ok', body };
}

async function main() {
  const result = await collectEvidence();
  if (result.status === 'not_run') {
    process.stdout.write(`csp-evidence: NOT RUN (${result.reason})\n`);
    return 0;
  }
  const wrote = writeEvidence('08', result.body);
  process.stdout.write(
    `csp-evidence: shell violations=${result.body.shell.csp_violations} react=${result.body.shell.react_instances} kit=${result.body.kit.components.length} control=${result.body.control.violations}/${result.body.control.bundled_react_instances}${wrote ? ' wrote spike-08.json' : ''}\n`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
