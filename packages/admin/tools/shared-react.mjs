// Scenario "shared-react" for the CSP smoke tool. Two local origins, the strict policy, a Chromium command line and no driver.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FIXTURES = new URL('../test/browser/shared-react/', import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, FIXTURES), 'utf8');

const EVAL_MODULE = `
export let evalBlocked = false;
export let inlineBlocked = false;
try { (0, eval)('1 + 1'); } catch { evalBlocked = true; }
const s = document.createElement('script');
s.textContent = 'window.__inline_ran = true';
document.head.append(s);
inlineBlocked = window.__inline_ran !== true;
export default {};
`;

/** The vendor bundle's library when the build produced it, else a stand-in that only carries an instance marker. */
function sharedSource(vendorFile) {
  if (vendorFile !== null && fs.existsSync(vendorFile)) {
    return { text: fs.readFileSync(vendorFile, 'utf8'), standIn: false };
  }
  return {
    text: `export const instanceId = ${JSON.stringify(randomBytes(6).toString('hex'))};\nexport function useState(v) { return [v, () => {}]; }\n`,
    standIn: true,
  };
}

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/** Policy under test: script from self, nonce and the plugin origin; no unsafe-eval. */
export const policyFor = (nonce, pluginOrigin) =>
  `default-src 'none'; script-src 'self' 'nonce-${nonce}' ${pluginOrigin}; connect-src 'self'; style-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'`;

export function findBrowser(env = process.env, exists = fs.existsSync) {
  const names = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'chrome'];
  if (env.PLAYWRIGHT_CHROMIUM_PATH && exists(env.PLAYWRIGHT_CHROMIUM_PATH)) return env.PLAYWRIGHT_CHROMIUM_PATH;
  if (env.CHROME_PATH && exists(env.CHROME_PATH)) return env.CHROME_PATH;
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    for (const name of names) {
      if (exists(path.join(dir, name))) return path.join(dir, name);
    }
  }
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const entry of fs.readdirSync(cache).filter((e) => /^chromium-\d+$/.test(e))) {
      const candidate = path.join(cache, entry, 'chrome-linux64', 'chrome');
      if (exists(candidate)) return candidate;
    }
  } catch {
    /* no cache */
  }
  return null;
}

export async function runSharedReact({ browser = findBrowser(), vendorFile = null, print = console.log } = {}) {
  const labels = [
    '(a) a module from a second origin loads under the strict policy',
    '(b) the module and the page share one library instance',
    '(c) a module served without the cross-origin header is refused',
    '(d) eval and an inline script are blocked',
  ];
  const finish = (results) => {
    for (const [i, r] of results.entries()) {
      print(`shared-react ${labels[i]}: ${r.status}${r.note ? ` (${r.note})` : ''}`);
    }
    const count = (s) => results.filter((r) => r.status === s).length;
    print(
      `shared-react summary: ${results.length} checks, ${count('PASS')} PASS, ${count('FAIL')} FAIL, ${count('NOT RUN')} NOT RUN`,
    );
    return count('FAIL') > 0 ? 1 : 0;
  };
  if (browser === null) {
    return finish(labels.map(() => ({ status: 'NOT RUN', note: 'no Chromium found on this machine' })));
  }

  const nonce = randomBytes(12).toString('base64url');
  const shared = sharedSource(vendorFile);
  const plugin = await listen((req, res) => {
    const common = {
      'content-type': 'text/javascript; charset=utf-8',
      'x-content-type-options': 'nosniff',
    };
    if (req.url === '/ok.mjs') {
      res.writeHead(200, { ...common, 'access-control-allow-origin': '*' }).end(read('plugin-module.mjs'));
    } else if (req.url === '/nocors.mjs') {
      res.writeHead(200, common).end(read('plugin-module.mjs'));
    } else if (req.url === '/eval.mjs') {
      res.writeHead(200, { ...common, 'access-control-allow-origin': '*' }).end(EVAL_MODULE);
    } else {
      res.writeHead(404).end();
    }
  });
  const pluginOrigin = `http://127.0.0.1:${plugin.port}`;
  const admin = await listen((req, res) => {
    const js = { 'content-type': 'text/javascript; charset=utf-8' };
    if (req.url?.startsWith('/index.html') || req.url === '/') {
      res
        .writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': policyFor(nonce, pluginOrigin),
        })
        .end(read('index.html').replaceAll('{{nonce}}', nonce));
    } else if (req.url === '/probe.mjs') {
      res.writeHead(200, js).end(read('probe.mjs'));
    } else if (req.url === '/vendor/react.mjs') {
      res.writeHead(200, js).end(shared.text);
    } else {
      res.writeHead(404).end();
    }
  });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-react-'));
  try {
    const url = `http://127.0.0.1:${admin.port}/index.html?plugin=${encodeURIComponent(pluginOrigin)}`;
    const dom = await new Promise((resolve, reject) => {
      const child = spawn(
        browser,
        [
          '--headless=new',
          '--no-sandbox',
          '--disable-gpu',
          `--user-data-dir=${profile}`,
          '--virtual-time-budget=8000',
          '--dump-dom',
          url,
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      let text = '';
      child.stdout.on('data', (chunk) => {
        text += chunk;
      });
      child.on('error', reject);
      child.on('close', () => resolve(text));
      setTimeout(() => child.kill('SIGKILL'), 30000).unref();
    });
    const match = /<pre id="out">([\s\S]*?)<\/pre>/.exec(dom);
    if (match === null || match[1].trim() === '') {
      return finish(labels.map(() => ({ status: 'FAIL', note: 'the page reported nothing' })));
    }
    const out = JSON.parse(match[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
    const loaded = out.import?.ok === true && out.import.violations.length === 0;
    const same = out.import?.sameInstance === true;
    const refused = out.nocors?.ok === false;
    const blocked =
      out.eval?.ok === true &&
      out.eval.evalBlocked === true &&
      out.eval.inlineBlocked === true &&
      out.allViolations.length > 0;
    return finish([
      { status: loaded ? 'PASS' : 'FAIL', note: loaded ? undefined : JSON.stringify(out.import) },
      {
        status: same ? 'PASS' : 'FAIL',
        note: shared.standIn
          ? 'stand-in library: the vendor bundle was not built, so a hook call from the module is not proven'
          : undefined,
      },
      {
        status: refused ? 'PASS' : 'FAIL',
        note: refused ? String(out.nocors.error).slice(0, 80) : 'the module loaded',
      },
      {
        status: blocked ? 'PASS' : 'FAIL',
        note: blocked ? `${out.allViolations.length} violation events` : JSON.stringify(out.eval),
      },
    ]);
  } finally {
    admin.server.close();
    plugin.server.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await runSharedReact();
}
