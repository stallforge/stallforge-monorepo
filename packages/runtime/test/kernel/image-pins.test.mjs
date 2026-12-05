import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkImagePin, readImagePins } from '../../src/kernel/image-pins.mjs';
import { makeParts, pluginSource } from '../loader/helpers.mjs';

const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');

test('readImagePins returns null for an absent file and problems for bad entries', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(readImagePins(path.join(dir, 'missing.json')), null);

  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '{');
  assert.deepEqual(readImagePins(bad).problems, ['image-plugins.json is not valid JSON']);

  const wrong = path.join(dir, 'wrong.json');
  fs.writeFileSync(
    wrong,
    JSON.stringify({
      format: 2,
      plugins: [
        { name: 'ok', sha256: hash('a') },
        { name: 'bad', sha256: 'NOTHEX' },
        { name: 'ok', sha256: hash('b') },
      ],
    }),
  );
  const parsed = readImagePins(wrong);
  assert.ok(parsed.problems.some((item) => item.includes('format')));
  assert.ok(parsed.problems.some((item) => item.includes('bad sha256')));
  assert.ok(parsed.problems.some((item) => item.includes('duplicates')));
  assert.equal(parsed.pins.get('ok'), hash('a'));
});

test('checkImagePin enforces database pins and optional pins for other types', () => {
  const pins = new Map([
    ['db', hash('db')],
    ['cache', hash('cache')],
  ]);
  assert.match(checkImagePin(pins, { name: 'db', type: 'database', sha256: hash('other') }), /db/);
  assert.match(checkImagePin(pins, { name: 'missing-db', type: 'database', sha256: hash('x') }), /missing/);
  assert.equal(checkImagePin(pins, { name: 'db', type: 'database', sha256: hash('db') }), null);
  assert.equal(checkImagePin(pins, { name: 'other', type: 'payment', sha256: hash('x') }), null);
  assert.match(checkImagePin(pins, { name: 'cache', type: 'cache', sha256: hash('nope') }), /cache/);
  assert.equal(checkImagePin(null, { name: 'db', type: 'database', sha256: hash('x') }), null);
});

test('an image database plugin whose pin differs is refused and never imported', async (t) => {
  const parts = await makeParts({ image: true, dormancy: 'off' });
  t.after(() => parts.close());
  const source = `${pluginSource('db-pin')}\nglobalThis.__pin_side_effect = (globalThis.__pin_side_effect ?? 0) + 1;\n`;
  const written = await parts.install('db-pin', {
    root: parts.imageDir,
    manifest: { type: 'database', name: 'db-pin' },
    source,
    entryOver: { dir: path.join(parts.imageDir, 'db-pin'), trust: 'official' },
    approve: false,
  });
  globalThis.__pin_side_effect = 0;
  const loader = await parts.makeLoader({ imagePins: new Map([['db-pin', hash('tampered-other-bytes')]]) });
  const summary = await loader.loadAll();
  const state = summary.plugins.find((plugin) => plugin.name === 'db-pin');
  assert.equal(state?.state, 'refused');
  assert.equal(state?.reason, 'bundle_hash_mismatch');
  assert.equal(globalThis.__pin_side_effect, 0);
  assert.equal(globalThis['probe:db-pin'], undefined);
  assert.ok(written.sha);
});

test('matching image pins load; absent pins leave behavior unchanged and log once', async (t) => {
  const parts = await makeParts({ image: true, dormancy: 'off' });
  t.after(() => parts.close());
  const written = await parts.install('db-ok', {
    root: parts.imageDir,
    manifest: { type: 'database', name: 'db-ok' },
    source: pluginSource('db-ok'),
    entryOver: { dir: path.join(parts.imageDir, 'db-ok'), trust: 'official' },
    approve: false,
  });
  const loader = await parts.makeLoader({ imagePins: new Map([['db-ok', written.sha]]) });
  const summary = await loader.loadAll();
  assert.equal(summary.plugins.find((plugin) => plugin.name === 'db-ok')?.state, 'active');

  const logs = [];
  const parts2 = await makeParts({
    image: true,
    dormancy: 'off',
    loaderOptions: {
      log: { info: (code) => logs.push(code), warn: () => {}, error: () => {} },
    },
  });
  t.after(() => parts2.close());
  await parts2.install('db-free', {
    root: parts2.imageDir,
    manifest: { type: 'database', name: 'db-free' },
    source: pluginSource('db-free'),
    entryOver: { dir: path.join(parts2.imageDir, 'db-free'), trust: 'official' },
    approve: false,
  });
  const loader2 = await parts2.makeLoader({ imagePins: null });
  await loader2.loadAll();
  assert.equal(logs.filter((code) => code === 'image_pins_absent').length, 1);
});
