import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkBoundaries } from '../../tools/check-boundaries.mjs';
import { checkRoutes } from '../../tools/check-routes.mjs';

const runtimeRoot = fileURLToPath(new URL('../..', import.meta.url));
const routeModule = new URL('../../src/http/route.mjs', import.meta.url).href;
const exitCode = (name, root) =>
  spawnSync(process.execPath, [fileURLToPath(new URL(`../../tools/${name}.mjs`, import.meta.url)), '--root', root])
    .status;

function tree(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'tool-check-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}
const good = `import { defineRoute } from '${routeModule}';\nexport const routes = [defineRoute({ method: 'GET', path: '/x/ok', stages: ['system'], policy: { authenticated: true }, handler: async () => undefined })];\n`;
const noPolicy = good.replace('policy: { authenticated: true }, ', '');
const boundary = (files) => checkBoundaries(tree(files)).violations.join('\n');

test('route check: the real tree passes; a missing policy, hidden declaration, bad export, duplicate and empty tree fail', async () => {
  const real = await checkRoutes(runtimeRoot);
  assert.deepEqual([real.violations, real.routeCount >= 3], [[], true]);
  const text = (
    await checkRoutes(
      tree({
        'src/a.routes.mjs': noPolicy,
        'src/hidden.mjs': `import { defineRoute } from '${routeModule}';\ndefineRoute({});\n`,
        'src/bad.routes.mjs': 'export const routes = 5;\n',
        'src/one.routes.mjs': good,
        'src/two.routes.mjs': good,
      }),
    )
  ).violations.join('\n');
  for (const part of [
    /a\.routes\.mjs: .* declares no access policy/,
    /hidden\.mjs: declares a route outside/,
    /bad\.routes\.mjs: must export a routes array/,
    /is also declared in/,
  ])
    assert.match(text, part);
  assert.ok(
    (await checkRoutes(tree({ 'src/note.mjs': '// defineRoute( in a comment\n' }))).violations.some((v) =>
      v.includes('scanned nothing'),
    ),
  );
  assert.deepEqual(
    [
      exitCode('check-routes', tree({ 'src/a.routes.mjs': noPolicy })),
      exitCode('check-routes', tree({ 'src/a.routes.mjs': good })),
    ],
    [1, 0],
  );
});

test('a static reason in another file fails the route check', async () => {
  const staticElsewhere = `import { defineRoute } from '${routeModule}';\nexport const routes = [defineRoute({ method: 'GET', path: '/x/static', stages: ['system'], policy: { public: true, reason: 'static: content-addressed thing elsewhere' }, handler: async () => undefined })];\n`;
  const result = await checkRoutes(tree({ 'src/admin-api/other.routes.mjs': staticElsewhere }));
  assert.ok(result.violations.some((v) => /static: public reason outside/.test(v)));
});

test('boundary check: the real tree passes; router, adapter, subpaths, direct calls and helpers are refused; comments are ignored', () => {
  assert.deepEqual(checkBoundaries(runtimeRoot).violations, []);
  assert.equal(
    boundary({
      'src/http/layer.mjs': "import { Hono } from 'hono';\nconst hono = new Hono();\nhono.on('GET', '/x', h);\n",
      'src/http/server.mjs': "import { serve } from '@hono/node-server';\n",
      'src/note.mjs': "// import from 'hono' and app.get( here\n",
    }),
    '',
  );
  const refused = [
    ['src/other.mjs', "import { Hono } from 'hono';", /router and its Node adapter/],
    ['src/http/layer.mjs', "import { validator } from 'hono/validator';", /router and its Node adapter/],
    ['src/http/layer.mjs', "app.get('/x', h);", /direct routing call/],
    ['src/other.mjs', "app.on('GET', '/x', h);", /direct routing call/],
    ['src/x.mjs', 'bodyLimit({ maxSize: 1 });', /router helper/],
  ];
  for (const [file, code, rule] of refused) assert.match(boundary({ [file]: `${code}\n` }), rule, code);
  assert.deepEqual(
    [
      exitCode('check-boundaries', tree({ 'src/x.mjs': 'bodyLimit({});\n' })),
      exitCode('check-boundaries', tree({ 'src/x.mjs': 'export const x = 1;\n' })),
    ],
    [1, 0],
  );
});
