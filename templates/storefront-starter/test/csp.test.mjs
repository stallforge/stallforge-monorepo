import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCsp } from '../src/lib/csp.ts';

const nonce = 'AAAAAAAAAAAAAAAAAAAAAA==';

test('the policy carries the nonce and no unsafe keyword', () => {
  const policy = buildCsp({ nonce });
  assert.match(policy, new RegExp(`script-src 'nonce-${nonce}' 'strict-dynamic'`));
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /object-src 'none'/);
  assert.match(policy, /base-uri 'none'/);
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
  assert.equal(policy.split('; ').filter((part) => part.startsWith('script-src')).length, 1);
});

test('extra origins are exact https origins on six directives only', () => {
  const policy = buildCsp({
    nonce,
    extra: { 'frame-src': ['https://pay.example.test'], 'connect-src': ['https://api.pay.example.test:8443'] },
  });
  assert.match(policy, /frame-src https:\/\/pay\.example\.test/);
  assert.match(policy, /connect-src 'self' https:\/\/api\.pay\.example\.test:8443/);
  for (const bad of [
    '*',
    'https://*.example.test',
    'http://pay.example.test',
    'https://a.test; script-src *',
    "https://a.test'",
    'https://a.test/path',
    'https://a.test b.test',
  ]) {
    assert.throws(() => buildCsp({ nonce, extra: { 'script-src': [bad] } }), /exact https origin/, bad);
  }
  assert.throws(() => buildCsp({ nonce, extra: { 'default-src': ['https://a.test'] } }), /cannot take extra origins/);
  assert.throws(() => buildCsp({ nonce: 'short' }), /nonce/);
});
