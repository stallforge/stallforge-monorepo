import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CANDIDATES = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];

export function findChromium() {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH && existsSync(process.env.PLAYWRIGHT_CHROMIUM_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  }
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  for (const name of CANDIDATES) {
    const found = spawnSync('which', [name], { encoding: 'utf8' });
    if (found.status === 0) {
      const line = found.stdout.trim().split('\n')[0];
      if (line) return line;
    }
  }
  return null;
}

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return null;
  return process.argv[index + 1] ?? null;
}

function scenarioName() {
  const index = process.argv.indexOf('--scenario');
  if (index === -1) return null;
  return process.argv[index + 1] ?? null;
}

async function main() {
  const scenario = scenarioName();
  if (scenario === 'shared-react') {
    const { runSharedReact } = await import('./shared-react.mjs');
    process.exitCode = await runSharedReact({ vendorFile: argValue('--vendor') });
    return;
  }

  const browser = findChromium();
  if (browser === null) {
    process.stdout.write('NOT RUN: no Chromium found\n');
    return;
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const distDir = path.resolve(here, '../dist');
  if (!existsSync(path.join(distDir, 'index.html'))) {
    process.stderr.write('dist/index.html is missing; run the admin build first\n');
    process.exitCode = 1;
    return;
  }

  // Load the built shell as a file URL. Full kernel CSP smoke lands with the browser test plan.
  const target = pathToFileURL(path.join(distDir, 'index.html')).href;
  const result = spawnSync(browser, ['--headless=new', '--disable-gpu', '--dump-dom', target], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || 'chromium failed\n');
    process.exitCode = 1;
    return;
  }
  if (/securitypolicyviolation/i.test(result.stdout) || /securitypolicyviolation/i.test(result.stderr)) {
    process.stderr.write('CSP smoke failed: securitypolicyviolation observed\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write('csp-smoke: pass\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}
