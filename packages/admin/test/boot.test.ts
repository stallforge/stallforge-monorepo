import assert from 'node:assert/strict';
import test from 'node:test';
import { brand } from '../src/brand/index.ts';
import { type BootDeps, boot, readProbe } from '../src/shell/boot.ts';

const PROBE = {
  product: brand.slug,
  api_version: '0',
  supported_versions: ['0'],
  origin_allowed: true,
  setup_complete: true,
};
const SESSION = {
  identity: { id: 'u1', email: 'a@b.test', display_name: 'A' },
  permissions: ['setting:read'],
  roles: ['Operator'],
  superuser: false,
  mfa: { enrolled: false, required: false, limited: false },
  store: { name: 'Main' },
};
const NAV = { version: 1, groups: [] };
const deps = (over: Partial<BootDeps> = {}): BootDeps => ({
  supported: ['0'],
  loadConfig: async () => ({ apiBase: 'https://api.example.test', sameOrigin: false }),
  probe: async () => PROBE,
  hasToken: () => true,
  session: async () => SESSION,
  navigation: async () => NAV,
  clearToken: () => {},
  timeoutMs: 50,
  ...over,
});
const reject = (status: number) => Object.assign(new Error('x'), { status });

test('config missing', async () =>
  assert.equal((await boot(deps({ loadConfig: async () => null }))).kind, 'config-missing'));
test('config load throws counts as missing', async () =>
  assert.equal(
    (
      await boot(
        deps({
          loadConfig: async () => {
            throw new Error('x');
          },
        }),
      )
    ).kind,
    'config-missing',
  ));
test('probe unreachable after one retry', async () => {
  let calls = 0;
  const r = await boot(
    deps({
      probe: async () => {
        calls += 1;
        throw new Error('down');
      },
    }),
  );
  assert.deepEqual([r.kind, calls], ['unreachable', 2]);
});
test('probe answering on the retry boots on', async () => {
  let calls = 0;
  const r = await boot(
    deps({
      probe: async () => {
        calls += 1;
        if (calls === 1) throw new Error('blip');
        return PROBE;
      },
    }),
  );
  assert.equal(r.kind, 'ready');
});
test('a probe that hangs is aborted', async () => {
  let aborted = 0;
  const r = await boot(
    deps({
      probe: (signal) =>
        new Promise((_, no) =>
          signal.addEventListener('abort', () => {
            aborted += 1;
            no(new Error('aborted'));
          }),
        ),
    }),
  );
  assert.deepEqual([r.kind, aborted], ['unreachable', 2]);
});
test('wrong server: another product, an extra key, a missing key, not an object', async () => {
  for (const bad of [{ ...PROBE, product: 'other' }, { ...PROBE, extra: 1 }, { product: brand.slug }, 'html', null, []])
    assert.equal((await boot(deps({ probe: async () => bad }))).kind, 'wrong-server');
});
test('origin not allowed only for a cross-origin admin', async () => {
  const probe = async () => ({ ...PROBE, origin_allowed: false });
  assert.equal((await boot(deps({ probe }))).kind, 'origin-not-allowed');
  assert.equal(
    (await boot(deps({ probe, loadConfig: async () => ({ apiBase: '', sameOrigin: true }) }))).kind,
    'ready',
  );
});
test('setup incomplete', async () =>
  assert.equal(
    (await boot(deps({ probe: async () => ({ ...PROBE, setup_complete: false }) }))).kind,
    'setup-incomplete',
  ));
test('version mismatch blocks; a newer supported list gives a notice', async () => {
  const blocked = await boot(deps({ probe: async () => ({ ...PROBE, api_version: '9', supported_versions: ['9'] }) }));
  assert.deepEqual(blocked, { kind: 'version-mismatch', supported: ['0'], reported: '9' });
  const notice = await boot(
    deps({
      probe: async () => ({ ...PROBE, api_version: '1', supported_versions: ['0', '1'] }),
      hasToken: () => false,
    }),
  );
  assert.deepEqual(notice, { kind: 'sign-in', versionNotice: true });
});
test('no token goes to sign-in and calls neither session nor navigation', async () => {
  let called = 0;
  const r = await boot(
    deps({
      hasToken: () => false,
      session: async () => {
        called += 1;
        return SESSION;
      },
      navigation: async () => {
        called += 1;
        return NAV;
      },
    }),
  );
  assert.deepEqual([r.kind, called], ['sign-in', 0]);
});
test('a rejected token is cleared and sends the member to sign-in', async () => {
  let cleared = 0;
  const r = await boot(
    deps({
      session: async () => {
        throw reject(401);
      },
      clearToken: () => {
        cleared += 1;
      },
    }),
  );
  assert.deepEqual([r.kind, cleared], ['sign-in', 1]);
});
test('a limited session goes to enrollment and never asks for navigation', async () => {
  let navCalls = 0;
  const r = await boot(
    deps({
      session: async () => ({ ...SESSION, mfa: { enrolled: false, required: true, limited: true } }),
      navigation: async () => {
        navCalls += 1;
        return NAV;
      },
    }),
  );
  assert.deepEqual([r.kind, navCalls], ['enroll', 0]);
});
test('ready carries the session and the navigation', async () => {
  const r = await boot(deps());
  assert.equal(r.kind, 'ready');
  if (r.kind === 'ready') assert.deepEqual(r.navigation, NAV);
});
test('a session failure that is not a 401 is unreachable during session', async () => {
  const r = await boot(
    deps({
      session: async () => {
        throw new Error('net');
      },
    }),
  );
  assert.deepEqual(r, { kind: 'unreachable', during: 'session' });
});
test('readProbe accepts the exact five keys only', () => {
  assert.ok(readProbe(PROBE));
  assert.equal(readProbe({ ...PROBE, supported_versions: [1] }), null);
});
