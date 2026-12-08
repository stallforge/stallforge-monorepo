import assert from 'node:assert/strict';
import test from 'node:test';
import { ConfigError, envName, loadConfig } from '../src/config/index.mjs';
import { createClientIpResolver } from '../src/http/public-limit.mjs';

const problemsOf = (env) => {
  try {
    loadConfig(env);
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.problems;
  }
  return [];
};

test('trusted proxies load as a frozen list; unset is empty', () => {
  const config = loadConfig({
    [envName('TRUSTED_PROXIES')]: '203.0.113.0/24,2001:db8::1',
  });
  assert.deepEqual(config.trustedProxies, ['203.0.113.0/24', '2001:db8::1']);
  assert.ok(Object.isFrozen(config.trustedProxies));
  assert.deepEqual(loadConfig({}).trustedProxies, []);
});

test('trusted proxies refuse every-address ranges and broken entries', () => {
  const name = envName('TRUSTED_PROXIES');
  for (const [raw, match] of [
    ['0.0.0.0/0', /trusts every address/],
    ['::/0', /trusts every address/],
    ['10.0.0.0/33', /prefix length/],
    ['abc', /not an address or a range/],
    ['1.2.3.4/8/9', /not an address or a range/],
    ['   ', /1 to 32/],
    [Array.from({ length: 33 }, (_, i) => `203.0.113.${i}`).join(','), /1 to 32/],
  ]) {
    const problems = problemsOf({ [name]: raw });
    assert.equal(problems.length, 1, raw);
    assert.equal(problems[0].variable, name);
    assert.match(problems[0].rule, match);
  }
});

test('client address reads forwarded hop only from a trusted socket', () => {
  const config = loadConfig({ [envName('TRUSTED_PROXIES')]: '203.0.113.0/24' });
  const resolve = createClientIpResolver({ trustedProxies: config.trustedProxies });
  const request = {
    headers: { get: (header) => (header === 'x-forwarded-for' ? '198.51.100.7' : null) },
  };
  assert.equal(resolve(request, { incoming: { socket: { remoteAddress: '203.0.113.10' } } }), '198.51.100.7');
  assert.equal(resolve(request, { incoming: { socket: { remoteAddress: '198.51.100.1' } } }), '198.51.100.1');
});
