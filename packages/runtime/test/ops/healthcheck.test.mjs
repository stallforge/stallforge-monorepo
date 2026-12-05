import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { envName } from '../../src/config/index.mjs';
import { liveness } from '../../src/ops/healthcheck.mjs';

const listen = (status) =>
  new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      response.statusCode = request.url === '/health/live' ? status : 404;
      response.end('{}');
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
const envFor = (server) => ({ [envName('HOST')]: '127.0.0.1', [envName('PORT')]: String(server.address().port) });

test('liveness is true on 200, false on any other status, and an unreachable port rejects', async (t) => {
  const up = await listen(200);
  const down = await listen(503);
  t.after(() => {
    up.close();
    down.close();
  });
  assert.equal(await liveness({ env: envFor(up) }), true);
  assert.equal(await liveness({ env: envFor(down) }), false);
  const closed = await listen(200);
  const env = envFor(closed);
  await new Promise((resolve) => closed.close(resolve));
  await assert.rejects(liveness({ env, timeoutMs: 500 }));
});
