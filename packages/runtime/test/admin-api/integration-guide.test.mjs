// Replays every tagged example of the integration guide against a real server, using only `fetch`, in document order.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseGuide, replay } from '../support/guide-blocks.mjs';
import { bootGuideStack } from './guide-stack.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const GUIDE = join(here, '../../docs/admin-integration.md');
const text = readFileSync(GUIDE, 'utf8');

test('the guide has at least 12 tagged examples [HEAD=absent; EXPECT>=12]', () => {
  assert.ok(parseGuide(text).length >= 12);
});

test('every tagged example gives the documented answer, and the count run equals the count tagged', async (t) => {
  const blocks = parseGuide(text);
  const stack = await bootGuideStack(t);
  const ran = await replay(blocks, {
    base: stack.base,
    vars: { owner_email: stack.owner.email, owner_password: stack.owner.password },
  });
  assert.equal(ran.length, blocks.length);
  assert.deepEqual(
    ran,
    blocks.map((b) => b.id),
  );
});

test('the minimal client in the guide runs unchanged and prints ok', async (t) => {
  const match = /<!-- walkthrough: run -->\s*\n```js\n([\s\S]*?)\n```/.exec(text);
  assert.ok(match, 'the guide has a walkthrough block');
  assert.ok(match[1].split('\n').length <= 70, 'the walkthrough stays short');
  const stack = await bootGuideStack(t);
  const dir = mkdtempSync(join(tmpdir(), 'guide-client-'));
  const file = join(dir, 'minimal-client.mjs');
  writeFileSync(file, match[1]);
  const child = spawn(process.execPath, [file, stack.base, stack.owner.email, stack.owner.password], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const code = await new Promise((done) => child.on('exit', done));
  assert.equal(code, 0, err);
  assert.match(out, /\nok\n$/);
});
