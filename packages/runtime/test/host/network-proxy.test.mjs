import assert from 'node:assert/strict';
import test from 'node:test';
import { createSecrets } from '../../src/host/areas.mjs';
import { createNetworkArea } from '../../src/host/network.mjs';
import { createOutboundProxy } from '../../src/net/outbound-proxy.mjs';
import { hostParts } from './helpers.mjs';

const manifests = {
  far: { name: 'far', network: { domains: ['ok.example.test'] }, settings: [] },
  dyn: {
    name: 'dyn',
    capabilities: ['network:fetch', 'network:fetch_dynamic'],
    settings: [],
  },
};

async function area(t, options = {}) {
  const { parts, manifestOf } = await hostParts(t, manifests);
  const secrets = createSecrets({ vault: parts.vault, store: parts.store, manifestOf });
  return createNetworkArea({
    manifestOf,
    secrets,
    allowLoopback: false,
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    ...options,
  });
}

test('with an outbound proxy, declared and dynamic calls go through pinned with an agent', async (t) => {
  const calls = [];
  const outboundProxy = createOutboundProxy({
    read: async () => 'http://10.0.0.5:3128',
    makeAgent: ({ proxy, target }) => ({ proxy, target, kind: 'agent' }),
  });
  let fetchCalls = 0;
  const net = await area(t, {
    outboundProxy,
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('direct fetch must not run');
    },
    pinned: async (args) => {
      calls.push(args);
      return { status: 200, headers: {}, bytes: Buffer.from('ok') };
    },
  });
  await net.call('far', 'fetch', ['https://ok.example.test/x', {}]);
  await net.call('dyn', 'fetch', ['https://other.example.test/y', {}]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].address, '8.8.8.8');
  assert.equal(calls[0].agent.kind, 'agent');
  assert.equal(calls[1].agent.kind, 'agent');
  assert.equal(fetchCalls, 0);
});

test('a private resolution is refused before the tunnel opens', async (t) => {
  let agentCalls = 0;
  const outboundProxy = createOutboundProxy({
    read: async () => 'http://10.0.0.5:3128',
    makeAgent: () => {
      agentCalls += 1;
      return { kind: 'agent' };
    },
  });
  const net = await area(t, {
    outboundProxy,
    resolve: async () => [{ address: '10.0.0.5', family: 4 }],
    pinned: async () => {
      throw new Error('pinned must not run');
    },
  });
  await assert.rejects(
    () => net.call('far', 'fetch', ['https://ok.example.test/x', {}]),
    (error) => error.code === 'network_address_denied',
  );
  assert.equal(agentCalls, 0);
});

test('a refusing proxy fails the call with network_failed and never calls fetchImpl', async (t) => {
  let fetchCalls = 0;
  const outboundProxy = createOutboundProxy({
    read: async () => 'http://10.0.0.5:3128',
    makeAgent: () => ({ kind: 'agent' }),
  });
  const net = await area(t, {
    outboundProxy,
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response('nope');
    },
    pinned: async () => {
      const error = new Error('proxy down');
      error.code = 'proxy_refused';
      throw error;
    },
  });
  await assert.rejects(
    () => net.call('far', 'fetch', ['https://ok.example.test/x', {}]),
    (error) => error.code === 'network_failed',
  );
  assert.equal(fetchCalls, 0);
});
