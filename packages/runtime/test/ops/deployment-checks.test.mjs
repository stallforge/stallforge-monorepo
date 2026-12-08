import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDeployment, findHeaderLeaks } from '../../src/ops/deployment-checks.mjs';

const baseConfig = {
  host: '127.0.0.1',
  port: 3000,
  publicUrl: null,
  trustedProxies: [],
};

const status = (rows, id) => rows.find((row) => row.id === id)?.status;
const message = (rows, id) => rows.find((row) => row.id === id)?.message ?? '';

test('findHeaderLeaks flags versioned server tokens and interface values', () => {
  assert.deepEqual(findHeaderLeaks({ server: 'nginx/1.25.3' }), ['server']);
  assert.deepEqual(findHeaderLeaks({ 'x-powered-by': 'Express' }), ['x-powered-by']);
  assert.deepEqual(findHeaderLeaks({ 'x-debug': 'origin 203.0.113.10' }, { addresses: new Set(['203.0.113.10']) }), [
    'x-debug',
  ]);
  assert.deepEqual(findHeaderLeaks({ server: 'cloudflare', 'cf-ray': 'abc' }), []);
});

test('public URL unset skips direct traffic and server header probes', async () => {
  const rows = await checkDeployment(baseConfig, {
    resolve: async () => {
      throw new Error('should not resolve');
    },
    connect: async () => {
      throw new Error('should not connect');
    },
    fetchHeaders: async () => {
      throw new Error('should not fetch');
    },
  });
  assert.equal(status(rows, 'deployment_direct_traffic'), 'skip');
  assert.match(message(rows, 'deployment_direct_traffic'), /no public address/);
  assert.equal(status(rows, 'deployment_server_header'), 'skip');
});

test('direct traffic warns when the domain points at this machine', async () => {
  const rows = await checkDeployment(
    { ...baseConfig, publicUrl: 'https://shop.example.test' },
    {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      interfaces: () => ({ eth0: [{ address: '8.8.8.8', internal: false }] }),
      connect: async () => false,
      fetchHeaders: async () => ({}),
    },
  );
  assert.equal(status(rows, 'deployment_direct_traffic'), 'warn');
  assert.match(message(rows, 'deployment_direct_traffic'), /interface of this machine/);
  assert.match(message(rows, 'deployment_direct_traffic'), /Secure deployment guide/);
});

test('direct traffic warns on an open origin port and passes when closed', async () => {
  const closed = await checkDeployment(
    { ...baseConfig, publicUrl: 'https://shop.example.test' },
    {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      interfaces: () => ({ eth0: [{ address: '1.1.1.1', internal: false }] }),
      connect: async () => false,
      fetchHeaders: async () => ({}),
    },
  );
  assert.equal(status(closed, 'deployment_direct_traffic'), 'ok');

  const open = await checkDeployment(
    { ...baseConfig, publicUrl: 'https://shop.example.test' },
    {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      interfaces: () => ({ eth0: [{ address: '1.1.1.1', internal: false }] }),
      connect: async () => true,
      fetchHeaders: async () => ({}),
    },
  );
  assert.equal(status(open, 'deployment_direct_traffic'), 'warn');
  assert.match(message(open, 'deployment_direct_traffic'), /8\.8\.8\.8/);
  assert.match(message(open, 'deployment_direct_traffic'), /3000/);
});

test('private resolved addresses are skipped', async () => {
  const rows = await checkDeployment(
    { ...baseConfig, publicUrl: 'https://shop.example.test' },
    {
      resolve: async () => [{ address: '10.0.0.5', family: 4 }],
      connect: async () => {
        throw new Error('should not connect');
      },
      fetchHeaders: async () => {
        throw new Error('should not fetch');
      },
    },
  );
  assert.equal(status(rows, 'deployment_direct_traffic'), 'skip');
  assert.equal(status(rows, 'deployment_server_header'), 'skip');
});

test('server header warns on leaks and never prints values', async () => {
  const rows = await checkDeployment(
    { ...baseConfig, publicUrl: 'https://shop.example.test' },
    {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      interfaces: () => ({ eth0: [{ address: '1.1.1.1', internal: false }] }),
      connect: async () => false,
      fetchHeaders: async () => ({ server: 'nginx/1.25.3', 'x-powered-by': 'Express' }),
    },
  );
  assert.equal(status(rows, 'deployment_server_header'), 'warn');
  assert.match(message(rows, 'deployment_server_header'), /server/);
  assert.match(message(rows, 'deployment_server_header'), /x-powered-by/);
  assert.doesNotMatch(message(rows, 'deployment_server_header'), /nginx\/1\.25\.3/);
  assert.doesNotMatch(message(rows, 'deployment_server_header'), /Express/);
});

test('bind address warns for every-interface listen without trusted proxies', async () => {
  const warn = await checkDeployment(
    { ...baseConfig, host: '0.0.0.0', publicUrl: 'https://shop.example.test', trustedProxies: [] },
    {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      connect: async () => false,
      fetchHeaders: async () => ({}),
    },
  );
  assert.equal(status(warn, 'deployment_bind_address'), 'warn');

  const okHost = await checkDeployment(
    { ...baseConfig, host: '127.0.0.1', publicUrl: 'https://shop.example.test' },
    {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      connect: async () => false,
      fetchHeaders: async () => ({}),
    },
  );
  assert.equal(status(okHost, 'deployment_bind_address'), 'ok');

  const okProxy = await checkDeployment(
    {
      ...baseConfig,
      host: '0.0.0.0',
      publicUrl: 'https://shop.example.test',
      trustedProxies: ['203.0.113.0/24'],
    },
    {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      connect: async () => false,
      fetchHeaders: async () => ({}),
    },
  );
  assert.equal(status(okProxy, 'deployment_bind_address'), 'ok');
});

test('outbound proxy and env proxy rows', async () => {
  const skipped = await checkDeployment(baseConfig, { outboundProxy: null });
  assert.equal(status(skipped, 'deployment_outbound_proxy'), 'skip');
  assert.match(message(skipped, 'deployment_outbound_proxy'), /checked by the running server/);

  const unset = await checkDeployment(baseConfig, {
    outboundProxy: { describe: async () => ({ configured: false }) },
  });
  assert.equal(status(unset, 'deployment_outbound_proxy'), 'ok');
  assert.match(message(unset, 'deployment_outbound_proxy'), /not set/);

  const setOk = await checkDeployment(baseConfig, {
    outboundProxy: {
      describe: async () => ({ configured: true, host: '10.0.0.5', port: 3128, protocol: 'http:' }),
    },
    connect: async (host, port) => host === '10.0.0.5' && port === 3128,
  });
  assert.equal(status(setOk, 'deployment_outbound_proxy'), 'ok');
  assert.match(message(setOk, 'deployment_outbound_proxy'), /10\.0\.0\.5:3128/);

  const refused = await checkDeployment(baseConfig, {
    outboundProxy: {
      describe: async () => ({ configured: true, host: '10.0.0.5', port: 3128, protocol: 'http:' }),
    },
    connect: async () => false,
  });
  assert.equal(status(refused, 'deployment_outbound_proxy'), 'warn');

  const envWarn = await checkDeployment(baseConfig, { env: { NODE_USE_ENV_PROXY: '1' } });
  assert.equal(status(envWarn, 'deployment_env_proxy'), 'warn');

  const optionsWarn = await checkDeployment(baseConfig, {
    env: { NODE_OPTIONS: '--max-old-space-size=256 --use-env-proxy' },
  });
  assert.equal(status(optionsWarn, 'deployment_env_proxy'), 'warn');

  const envOk = await checkDeployment(baseConfig, { env: {} });
  assert.equal(status(envOk, 'deployment_env_proxy'), 'ok');
});
