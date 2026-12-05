import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { adminSession, boot, tempDir, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';

const cycles = Number(process.env.SWAP_LOAD_CYCLES ?? 6);

test('short load run across activate and deactivate cycles loses no acknowledged writes', async (t) => {
  delete globalThis.__notes;
  const dir = tempDir(t);
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  writePlugin(imageDir, 'probe', {
    manifest: {
      type: 'example',
      capabilities: [],
      policies: [{ resource: 'probe', operations: ['read', 'write'] }],
      routes: [
        { method: 'GET', path: '/note/:id', handler: 'read', policy: 'probe:read' },
        { method: 'POST', path: '/note', handler: 'write', policy: 'probe:write' },
      ],
    },
    source: [
      'export const handlers = {',
      '  read: async (request) => {',
      '    const row = globalThis.__notes?.[request.params.id];',
      '    return { status: row ? 200 : 404, body: row ? { id: request.params.id, body: row } : { missing: true } };',
      '  },',
      '  write: async (request) => {',
      '    globalThis.__notes ??= {};',
      '    globalThis.__notes[request.body.id] = request.body.body;',
      '    return { status: 201, body: { id: request.body.id } };',
      '  },',
      '};',
      'export default { async activate() {}, async dispose() {} };',
      '',
    ].join('\n'),
  });
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify([{ name: 'probe', dir: path.join(imageDir, 'probe'), enabled: false, trust: 'official' }]),
  );
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  const h = await boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey), ...variable('GATE_DRAIN_MS', '2000') },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true } }),
  });
  const admin = await adminSession(h);
  const acknowledged = [];
  let failedReads = 0;
  let refused = 0;
  let longestDrain = 0;

  for (let cycle = 0; cycle < cycles; cycle += 1) {
    const started = Date.now();
    const activated = await h.call('POST', '/api/plugins/probe/activate', { token: admin.token });
    longestDrain = Math.max(longestDrain, Date.now() - started);
    assert.equal(activated.status, 200, await activated.text());

    for (let i = 0; i < 10; i += 1) {
      if (i % 3 === 0) {
        const id = `n-${cycle}-${i}`;
        const key = randomBytes(8).toString('hex');
        let response = await h.call('POST', '/plugins/probe/note', {
          token: admin.token,
          body: { id, body: `c${cycle}` },
          headers: { 'idempotency-key': key },
        });
        if (response.status === 503) {
          refused += 1;
          const wait = Number(response.headers.get('retry-after') ?? 1) * 1000;
          await new Promise((resolve) => setTimeout(resolve, wait));
          response = await h.call('POST', '/plugins/probe/note', {
            token: admin.token,
            body: { id, body: `c${cycle}` },
            headers: { 'idempotency-key': key },
          });
        }
        if (response.status === 201) acknowledged.push(id);
      } else {
        const id = acknowledged[acknowledged.length - 1];
        if (!id) continue;
        const response = await h.call('GET', `/plugins/probe/note/${id}`, { token: admin.token });
        if (response.status !== 200) failedReads += 1;
      }
    }

    const deactivated = await h.call('POST', '/api/plugins/probe/deactivate', { token: admin.token });
    assert.equal(deactivated.status, 200, await deactivated.text());
  }

  await h.call('POST', '/api/plugins/probe/activate', { token: admin.token });
  let missing = 0;
  for (const id of acknowledged) {
    const response = await h.call('GET', `/plugins/probe/note/${id}`, { token: admin.token });
    if (response.status !== 200) missing += 1;
  }
  const status = h.kernel.loader.core.status();
  const leaked = status.reasons.some((reason) => reason.includes('timers') || reason.includes('handles'));
  console.log(
    JSON.stringify({
      failedReads,
      missing,
      refused,
      longestDrain,
      acknowledged: acknowledged.length,
      liveHandles: leaked ? 1 : 0,
    }),
  );
  assert.equal(failedReads, 0);
  assert.equal(missing, 0);
  assert.equal(leaked, false);
});
