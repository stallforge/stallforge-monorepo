import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { adminSession, boot, variable } from '../kernel/helpers.mjs';

async function doctorRow(h, token, id) {
  const answer = await h.call('GET', '/api/system/doctor?fresh=true', { token });
  assert.equal(answer.status, 200);
  const body = await answer.json();
  const deployment = body.groups.find((group) => group.id === 'deployment');
  assert.ok(deployment, 'deployment group missing');
  const row = deployment.checks.find((check) => check.id === id);
  assert.ok(row, `${id} missing from deployment group`);
  return { body, row };
}

function listenPort(t) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      t.after(
        () =>
          new Promise((done) => {
            server.close(done);
          }),
      );
      resolve({ port, server });
    });
  });
}

test('doctor HTTP puts trusted proxies in the deployment group', async (t) => {
  const broad = await boot(t, { env: { ...variable('TRUSTED_PROXIES', '10.0.0.0/8') } });
  const { token: broadToken } = await adminSession(broad);
  const broadRow = await doctorRow(broad, broadToken, 'deployment_trusted_proxies');
  assert.equal(broadRow.row.status, 'warning');
  assert.match(broadRow.row.detail, /10\.0\.0\.0\/8/);

  const narrow = await boot(t, { env: { ...variable('TRUSTED_PROXIES', '203.0.113.0/24') } });
  const { token: narrowToken } = await adminSession(narrow);
  const narrowRow = await doctorRow(narrow, narrowToken, 'deployment_trusted_proxies');
  assert.equal(narrowRow.row.status, 'passed');
});

test('doctor HTTP reports the live outbound proxy setting', async (t) => {
  const unsetBoot = await boot(t);
  const { token: unsetToken } = await adminSession(unsetBoot);
  const unset = await doctorRow(unsetBoot, unsetToken, 'deployment_outbound_proxy');
  assert.equal(unset.row.status, 'passed');
  assert.match(unset.row.detail, /not set/i);
  assert.equal(JSON.stringify(unset.body).includes('http://'), false);

  const closed = await listenPort(t);
  const closedPort = closed.port;
  closed.server.close();
  await new Promise((resolve) => closed.server.once('close', resolve));
  const closedBoot = await boot(t);
  const { token: closedToken } = await adminSession(closedBoot);
  const putClosed = await closedBoot.call('PUT', '/api/settings/core/network.outbound_proxy', {
    token: closedToken,
    body: { value: `http://127.0.0.1:${closedPort}` },
    headers: { 'idempotency-key': 'proxy-closed-1' },
  });
  assert.equal(putClosed.status, 200);
  const closedRow = await doctorRow(closedBoot, closedToken, 'deployment_outbound_proxy');
  assert.equal(closedRow.row.status, 'warning');
  assert.match(closedRow.row.detail, new RegExp(`127\\.0\\.0\\.1:${closedPort}`));
  assert.doesNotMatch(closedRow.row.detail, /http:\/\//);

  const open = await new Promise((resolve) => {
    const server = http.createServer((_req, res) => res.end('ok'));
    server.listen(0, '127.0.0.1', () => {
      t.after(
        () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(done);
          }),
      );
      resolve({ port: server.address().port });
    });
  });
  const openBoot = await boot(t);
  const { token: openToken } = await adminSession(openBoot);
  const putOpen = await openBoot.call('PUT', '/api/settings/core/network.outbound_proxy', {
    token: openToken,
    body: { value: `http://127.0.0.1:${open.port}` },
    headers: { 'idempotency-key': 'proxy-open-1' },
  });
  assert.equal(putOpen.status, 200);
  const openRow = await doctorRow(openBoot, openToken, 'deployment_outbound_proxy');
  assert.equal(openRow.row.status, 'passed');
  assert.match(openRow.row.detail, new RegExp(`127\\.0\\.0\\.1:${open.port}`));
  assert.doesNotMatch(JSON.stringify(openRow.body), /http:\/\/127\.0\.0\.1/);
});
