import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPack, PACK_MAX_BYTES, RESERVED_CORE_NAMESPACES } from '../../src/admin-api/i18n/pack.mjs';
import { routes } from '../../src/admin-api/translations.routes.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { adminSession, boot, tempDir, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';

const fixtureRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/i18n-plugin');
const dirs = [];
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-pack-'));
  dirs.push(dir);
  return dir;
}

function writePack(dir, file, data) {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, typeof data === 'string' ? data : `${JSON.stringify(data)}\n`);
  return full;
}

async function bootI18nPlugin(t, { afterWrite, name = 'i18n-demo', extraManifest = {} } = {}) {
  const dir = tempDir(t);
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  const base = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'plugin.json'), 'utf8'));
  const source = fs.readFileSync(path.join(fixtureRoot, 'index.mjs'), 'utf8');
  const written = writePlugin(imageDir, name, {
    manifest: { ...base, ...extraManifest, name },
    source,
  });
  fs.cpSync(path.join(fixtureRoot, 'locales'), path.join(written.dir, 'locales'), { recursive: true });
  if (afterWrite) afterWrite(written.dir);
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify([
      {
        name,
        dir: path.join(imageDir, name),
        enabled: true,
        trust: 'official',
      },
    ]),
  );
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  return boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey) },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true } }),
  });
}

test('translation routes declare authenticated policies', () => {
  assert.deepEqual(
    routes.map((route) => [`${route.method} ${route.path}`, route.policy]),
    [
      ['GET /api/admin/locales', { authenticated: true }],
      ['GET /api/admin/translations/:plugin/:locale', { authenticated: true }],
    ],
  );
});

test('locales list and hindi pack serve through the route', async (t) => {
  const h = await bootI18nPlugin(t);
  const admin = await adminSession(h);
  assert.equal((await h.call('GET', '/api/admin/locales')).status, 401);

  const locales = await (await h.call('GET', '/api/admin/locales', { token: admin.token })).json();
  assert.equal(locales.default, 'en');
  assert.deepEqual(locales.plugins, [{ plugin: 'i18n-demo', locales: ['en', 'hi'] }]);

  const pack = await (await h.call('GET', '/api/admin/translations/i18n-demo/hi', { token: admin.token })).json();
  assert.equal(pack.plugin, 'i18n-demo');
  assert.equal(pack.locale, 'hi');
  assert.equal(pack.strings['i18n-demo.greeting'], 'नमस्ते, {name}');
});

test('pack refuses a key outside the plugin prefix', () => {
  const dir = scratch();
  writePack(dir, 'locales/en.json', { 'auth.sign_in': 'Nope' });
  const result = loadPack({
    manifest: { name: 'i18n-demo', translations: { en: 'locales/en.json' } },
    pluginDir: dir,
    locale: 'en',
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /must start with/i);
});

test('pack refuses a value with markup', () => {
  const dir = scratch();
  writePack(dir, 'locales/en.json', { 'i18n-demo.bad': 'Hello <b>world</b>' });
  const result = loadPack({
    manifest: { name: 'i18n-demo', translations: { en: 'locales/en.json' } },
    pluginDir: dir,
    locale: 'en',
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /markup/i);
});

test('pack refuses a path outside the plugin folder', () => {
  const parent = scratch();
  const dir = path.join(parent, 'plugin');
  fs.mkdirSync(dir, { recursive: true });
  writePack(parent, 'escape.json', { 'i18n-demo.ok': 'ok' });
  const result = loadPack({
    manifest: { name: 'i18n-demo', translations: { en: '../escape.json' } },
    pluginDir: dir,
    locale: 'en',
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /leaves the plugin folder/i);
});

test('pack refuses an oversized file', () => {
  const dir = scratch();
  const body = `{"i18n-demo.pad":"${'x'.repeat(PACK_MAX_BYTES)}"}\n`;
  assert.ok(Buffer.byteLength(body) > PACK_MAX_BYTES);
  writePack(dir, 'locales/en.json', body);
  const result = loadPack({
    manifest: { name: 'i18n-demo', translations: { en: 'locales/en.json' } },
    pluginDir: dir,
    locale: 'en',
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'payload_too_large');
});

test('pack refuses an invalid key pattern', () => {
  const dir = scratch();
  writePack(dir, 'locales/en.json', { 'I18N-DEMO.Bad': 'nope' });
  const result = loadPack({
    manifest: { name: 'i18n-demo', translations: { en: 'locales/en.json' } },
    pluginDir: dir,
    locale: 'en',
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /key pattern/i);
});

test('pack refuses a reserved core plugin name', () => {
  assert.ok(RESERVED_CORE_NAMESPACES.includes('auth'));
  const dir = scratch();
  writePack(dir, 'locales/en.json', { 'auth.sign_in': 'nope' });
  const result = loadPack({
    manifest: { name: 'auth', translations: { en: 'locales/en.json' } },
    pluginDir: dir,
    locale: 'en',
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /reserved/i);
});

test('pack refuses more than two thousand keys', () => {
  const dir = scratch();
  /** @type {Record<string, string>} */
  const strings = {};
  for (let i = 0; i < 2001; i += 1) strings[`i18n-demo.k${i}`] = 'x';
  writePack(dir, 'locales/en.json', strings);
  const result = loadPack({
    manifest: { name: 'i18n-demo', translations: { en: 'locales/en.json' } },
    pluginDir: dir,
    locale: 'en',
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /too many keys/i);
});

test('pack refuses a non-string value', () => {
  const dir = scratch();
  writePack(dir, 'locales/en.json', { 'i18n-demo.num': 12 });
  const result = loadPack({
    manifest: { name: 'i18n-demo', translations: { en: 'locales/en.json' } },
    pluginDir: dir,
    locale: 'en',
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /must be a string/i);
});

test('route refuses an unsafe pack served from a plugin folder', async (t) => {
  const h = await bootI18nPlugin(t, {
    afterWrite: (pluginDir) => {
      fs.writeFileSync(path.join(pluginDir, 'locales/en.json'), JSON.stringify({ 'auth.override': 'Nope' }));
    },
  });
  const admin = await adminSession(h);
  const response = await h.call('GET', '/api/admin/translations/i18n-demo/en', { token: admin.token });
  assert.equal(response.status, 400);
});
