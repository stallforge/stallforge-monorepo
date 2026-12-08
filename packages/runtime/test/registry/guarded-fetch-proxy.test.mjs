import assert from 'node:assert/strict';
import test from 'node:test';
import { createOutboundProxy } from '../../src/net/outbound-proxy.mjs';
import { createGuardedFetch } from '../../src/registry/guarded-fetch.mjs';

test('with a proxy set the request receives an agent; with it off there is no agent', async () => {
  const seen = [];
  const outboundProxy = createOutboundProxy({
    read: async () => 'http://10.0.0.5:3128',
    makeAgent: () => ({ kind: 'agent' }),
  });
  const withProxy = createGuardedFetch({
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    outboundProxy,
    request: async (args) => {
      seen.push(args.agent);
      return { status: 200, bytes: Buffer.from('ok') };
    },
  });
  await withProxy({ url: 'https://registry.example.test/file', maxBytes: 100, timeoutMs: 1000 });
  assert.equal(seen[0].kind, 'agent');

  const off = createGuardedFetch({
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    outboundProxy: createOutboundProxy({ read: async () => '' }),
    request: async (args) => {
      seen.push(args.agent);
      return { status: 200, bytes: Buffer.from('ok') };
    },
  });
  await off({ url: 'https://registry.example.test/file', maxBytes: 100, timeoutMs: 1000 });
  assert.equal(seen[1], null);
});

test('http, loopback and private resolution are refused before the proxy is asked', async () => {
  let agentCalls = 0;
  const outboundProxy = createOutboundProxy({
    read: async () => 'http://10.0.0.5:3128',
    makeAgent: () => {
      agentCalls += 1;
      return { kind: 'agent' };
    },
  });
  const fetchBytes = createGuardedFetch({
    outboundProxy,
    resolve: async () => [{ address: '10.0.0.5', family: 4 }],
    request: async () => {
      throw new Error('request must not run');
    },
  });
  await assert.rejects(
    () => fetchBytes({ url: 'http://registry.example.test/', maxBytes: 100, timeoutMs: 1000 }),
    (error) => error.code === 'https_only',
  );
  await assert.rejects(
    () => fetchBytes({ url: 'https://localhost/', maxBytes: 100, timeoutMs: 1000 }),
    (error) => error.code === 'address_denied',
  );
  await assert.rejects(
    () => fetchBytes({ url: 'https://meta.example.test/', maxBytes: 100, timeoutMs: 1000 }),
    (error) => error.code === 'address_denied',
  );
  assert.equal(agentCalls, 0);
});
