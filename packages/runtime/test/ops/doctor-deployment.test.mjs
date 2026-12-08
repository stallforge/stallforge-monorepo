import assert from 'node:assert/strict';
import test from 'node:test';
import { envName } from '../../src/config/index.mjs';
import { formatReport, runDoctor } from '../../src/ops/doctor.mjs';
import { boot, tempDir } from '../kernel/helpers.mjs';

const envFor = (dir, extra = {}) => ({ [envName('DATA_DIR')]: dir, ...extra });
const status = (report, id) => report.checks.find((item) => item.id === id)?.status;
const message = (report, id) => report.checks.find((item) => item.id === id)?.message ?? '';

test('doctor command reports deployment rows as warnings or skips and never fails on them', async (t) => {
  const h = await boot(t);
  const report = await runDoctor({
    env: envFor(h.dir, {
      [envName('HOST')]: '0.0.0.0',
      [envName('PUBLIC_URL')]: 'https://shop.example.test',
      NODE_USE_ENV_PROXY: '1',
    }),
    imageDir: null,
    deployment: {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      interfaces: () => ({ eth0: [{ address: '8.8.8.8', internal: false }] }),
      connect: async () => true,
      fetchHeaders: async () => ({ server: 'nginx/1.25.3' }),
    },
  });
  assert.equal(report.exitCode, 0, formatReport(report));
  assert.equal(status(report, 'deployment_bind_address'), 'warn');
  assert.equal(status(report, 'deployment_direct_traffic'), 'warn');
  assert.equal(status(report, 'deployment_server_header'), 'warn');
  assert.equal(status(report, 'deployment_outbound_proxy'), 'skip');
  assert.equal(status(report, 'deployment_env_proxy'), 'warn');
  assert.match(formatReport(report), /^skip /m);
  assert.match(message(report, 'deployment_server_header'), /server/);
  assert.doesNotMatch(message(report, 'deployment_server_header'), /nginx\/1\.25\.3/);
});

test('doctor command skips probes when no public URL is set', async (t) => {
  const dir = tempDir(t);
  const report = await runDoctor({
    env: envFor(dir),
    imageDir: null,
    deployment: {
      resolve: async () => {
        throw new Error('should not resolve');
      },
    },
  });
  assert.equal(status(report, 'deployment_direct_traffic'), 'skip');
  assert.equal(status(report, 'deployment_server_header'), 'skip');
  assert.equal(report.exitCode, 0);
});
