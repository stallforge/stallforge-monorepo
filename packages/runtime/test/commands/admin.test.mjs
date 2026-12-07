import assert from 'node:assert/strict';
import test from 'node:test';
import { admin } from '../../src/commands/admin.mjs';
import { envName } from '../../src/config/index.mjs';
import { EXIT } from '../../src/runtime/exit-codes.mjs';

const publicEnv = { [envName('PUBLIC_URL')]: 'http://example.test' };

const TOKEN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.abcdefghijklmnopqrstuvwxyz0123456789ABC';

function buffers() {
  const out = { stdout: '', stderr: '' };
  return {
    out,
    stdout: {
      write: (chunk) => {
        out.stdout += chunk;
      },
    },
    stderr: {
      write: (chunk) => {
        out.stderr += chunk;
      },
    },
  };
}

function stubFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    calls.push({ url: String(url), method: init.method ?? 'GET', headers, body });
    return handler(calls[calls.length - 1]);
  };
  return { calls, fetchImpl };
}

const ok = (json, status = 200) =>
  new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });

test('each admin verb builds the expected request', async () => {
  const { calls, fetchImpl } = stubFetch(() => ok({ ok: true }));
  const io = buffers();
  const readFile = (path) => {
    assert.equal(path, '/tmp/token');
    return `${TOKEN}\n`;
  };
  const base = {
    env: publicEnv,
    stdout: io.stdout,
    stderr: io.stderr,
    fetchImpl,
    readFile,
  };

  assert.equal(
    await admin({
      ...base,
      argv: ['settings', 'list', 'pay', '--token-file', '/tmp/token', '--tenant-id', 't1', '--store-id', 's1'],
    }),
    EXIT.ok,
  );
  assert.equal(calls.at(-1).method, 'GET');
  assert.equal(calls.at(-1).url, 'http://example.test/api/settings/pay?tenant_id=t1&store_id=s1');
  assert.equal(calls.at(-1).headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(calls.at(-1).headers['idempotency-key'], undefined);

  assert.equal(
    await admin({
      ...base,
      argv: ['settings', 'set', 'pay', 'mode', 'live', '--token-file', '/tmp/token'],
    }),
    EXIT.ok,
  );
  assert.equal(calls.at(-1).method, 'PUT');
  assert.equal(calls.at(-1).url, 'http://example.test/api/settings/pay/mode');
  assert.deepEqual(calls.at(-1).body, { value: 'live' });
  assert.ok(calls.at(-1).headers['idempotency-key']);

  assert.equal(
    await admin({
      ...base,
      argv: ['series', 'list', '--token-file', '/tmp/token'],
    }),
    EXIT.ok,
  );
  assert.equal(calls.at(-1).url, 'http://example.test/api/numbers/series');

  assert.equal(
    await admin({
      ...base,
      argv: [
        'series',
        'define',
        'invoice',
        '--prefix',
        'INV-',
        '--pad',
        '6',
        '--start',
        '1',
        '--token-file',
        '/tmp/token',
      ],
    }),
    EXIT.ok,
  );
  assert.equal(calls.at(-1).method, 'POST');
  assert.deepEqual(calls.at(-1).body, {
    name: 'invoice',
    prefix: 'INV-',
    include_year: false,
    pad_width: 6,
    start: 1,
    scope_level: 'store',
  });

  assert.equal(await admin({ ...base, argv: ['tenant', 'list', '--token-file', '/tmp/token'] }), EXIT.ok);
  assert.equal(calls.at(-1).url, 'http://example.test/api/tenants');

  assert.equal(
    await admin({
      ...base,
      argv: ['tenant', 'create', 'Acme', '--store-name', 'Main', '--time-zone', 'UTC', '--token-file', '/tmp/token'],
    }),
    EXIT.ok,
  );
  assert.deepEqual(calls.at(-1).body, { name: 'Acme', store_name: 'Main', time_zone: 'UTC' });

  assert.equal(
    await admin({
      ...base,
      argv: ['store', 'create', 't9', 'Shop', '--time-zone', 'UTC', '--token-file', '/tmp/token'],
    }),
    EXIT.ok,
  );
  assert.equal(calls.at(-1).url, 'http://example.test/api/tenants/t9/stores');
  assert.deepEqual(calls.at(-1).body, { name: 'Shop', time_zone: 'UTC' });
});

test('token and secret flags stay out of argv and output', async () => {
  const SECRET = 'super-secret-value-never-echo';
  const { calls, fetchImpl } = stubFetch(() => ok({ owner: 'pay', key: 'api_secret', has_value: true }));
  const io = buffers();
  const argv = [
    'settings',
    'set-secret',
    'pay',
    'api_secret',
    '--from-file',
    '/tmp/secret',
    '--token-file',
    '/tmp/token',
    '--url',
    'http://override.test',
  ];
  const code = await admin({
    argv,
    env: {},
    stdout: io.stdout,
    stderr: io.stderr,
    fetchImpl,
    readFile: (path) => (path === '/tmp/token' ? TOKEN : `${SECRET}\n`),
  });
  assert.equal(code, EXIT.ok);
  assert.equal(calls[0].url, 'http://override.test/api/settings/pay/api_secret');
  assert.equal(calls[0].body.value, SECRET);
  assert.ok(!io.out.stdout.includes(SECRET));
  assert.ok(!io.out.stderr.includes(SECRET));
  assert.ok(!io.out.stdout.includes(TOKEN));
  assert.ok(!argv.includes(SECRET));
  assert.ok(!argv.includes(TOKEN));
});

test('--token is refused and failures print the error code', async () => {
  const io = buffers();
  assert.equal(
    await admin({
      argv: ['settings', 'list', 'pay', '--token', 'abc'],
      env: {},
      stdout: io.stdout,
      stderr: io.stderr,
      fetchImpl: async () => ok({}),
      readFile: () => TOKEN,
    }),
    EXIT.config,
  );
  assert.match(io.out.stderr, /token-file/);

  const bad = buffers();
  assert.equal(
    await admin({
      argv: ['tenant', 'list', '--token-file', '/tmp/token'],
      env: publicEnv,
      stdout: bad.stdout,
      stderr: bad.stderr,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { code: 'forbidden', message: 'no' } }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
      readFile: () => TOKEN,
    }),
    EXIT.failure,
  );
  assert.match(bad.out.stderr, /^forbidden: no\n/);

  const invalid = buffers();
  assert.equal(
    await admin({
      argv: ['tenant', 'list', '--token-file', '/tmp/token'],
      env: publicEnv,
      stdout: invalid.stdout,
      stderr: invalid.stderr,
      fetchImpl: async () => ok({}),
      readFile: () => 'bad',
    }),
    EXIT.config,
  );
});
