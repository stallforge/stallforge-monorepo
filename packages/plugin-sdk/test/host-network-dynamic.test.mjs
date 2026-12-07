import assert from 'node:assert/strict';
import test from 'node:test';
import { isBlockedAddress } from '#contracts/src/net/blocked-address.mjs';
import { loadPlugin } from '../src/loader.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';

async function open(manifestExtra) {
  const calls = [];
  const fixture = createFixture({
    fetchImpl: async (target) => {
      calls.push(target.href);
      return new Response('fine');
    },
  });
  const dir = makePluginDir({ manifest: baseManifest({ name: 'probe', ...manifestExtra }) });
  const loaded = await loadPlugin({ dir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  return { sdk: loaded.plugin.sdk, calls };
}
const code = (expected) => (error) => error.code === expected;
const dynamic = { capabilities: ['network:fetch', 'network:fetch_dynamic'] };

test('a dynamic plugin reaches any public https host in the test kit', async () => {
  const { sdk, calls } = await open(dynamic);
  assert.equal((await sdk.network.fetch('https://hooks.example.test/in')).body_text, 'fine');
  assert.equal((await sdk.network.fetch('https://other.example.test:8443/x')).body_text, 'fine');
  assert.deepEqual(calls, ['https://hooks.example.test/in', 'https://other.example.test:8443/x']);
});

test('a plugin without the dynamic capability still gets network_domain_denied', async () => {
  const { sdk, calls } = await open({ capabilities: ['network:fetch'], network: { domains: ['api.example.test'] } });
  await assert.rejects(() => sdk.network.fetch('https://hooks.example.test/'), code('network_domain_denied'));
  assert.equal(calls.length, 0);
});

test('a dynamic plugin is refused literal IPs, local names, credentials and http, as on the host', async () => {
  const { sdk, calls } = await open(dynamic);
  const cases = [
    ['https://127.0.0.1/', 'network_address_denied'],
    ['https://93.184.216.34/', 'network_address_denied'],
    ['https://[::1]/', 'network_address_denied'],
    ['https://[::ffff:7f00:1]/', 'network_address_denied'],
    ['https://[fec0::1]/', 'network_address_denied'],
    ['https://localhost/', 'network_address_denied'],
    ['https://x.internal/', 'network_address_denied'],
    ['https://printer.local/', 'network_address_denied'],
    ['https://u:p@host.example/', 'bad_input'],
    ['http://host.example/', 'bad_input'],
  ];
  for (const [url, wanted] of cases) await assert.rejects(() => sdk.network.fetch(url), code(wanted), url);
  assert.equal(calls.length, 0);
});

test('the test kit blocks the same declared IPv4 literals as the shared guard', async () => {
  const literals = ['198.18.0.1', '169.254.169.254', '100.64.0.1', '192.0.2.1', '240.0.0.1', '172.31.255.255'];
  const { sdk, calls } = await open({ capabilities: ['network:fetch'], network: { domains: literals } });
  for (const literal of literals) {
    assert.equal(isBlockedAddress(literal), true, literal);
    await assert.rejects(() => sdk.network.fetch(`https://${literal}/`), code('network_address_denied'), literal);
  }
  assert.equal(calls.length, 0);
});
