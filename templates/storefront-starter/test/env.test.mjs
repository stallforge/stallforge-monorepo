import assert from 'node:assert/strict';
import test from 'node:test';
import { readEnv } from '../src/lib/env.ts';

const good = {
  STORE_API_URL: 'https://shop-api.example.test',
  STORE_PUBLISHABLE_KEY: 'pk_example',
  STORE_SITE_URL: 'https://shop.example.test',
  STORE_NAME: 'Example',
  STORE_TAGLINE: 'Things',
  STORE_CURRENCY: 'INR',
  STORE_PAYMENT_PROVIDER: 'manual',
};

test('a full environment reads, and each broken value names its variable', () => {
  assert.deepEqual(readEnv(good), {
    apiUrl: 'https://shop-api.example.test',
    publishableKey: 'pk_example',
    siteUrl: 'https://shop.example.test',
    name: 'Example',
    tagline: 'Things',
    currency: 'INR',
    paymentProvider: 'manual',
  });
  const cases = [
    ['STORE_API_URL', undefined],
    ['STORE_PUBLISHABLE_KEY', ''],
    ['STORE_SITE_URL', undefined],
    ['STORE_API_URL', 'http://shop-api.example.test'],
    ['STORE_API_URL', 'https://user:pw@shop-api.example.test'],
    ['STORE_SITE_URL', 'https://shop.example.test/path'],
    ['STORE_SITE_URL', 'https://shop.example.test/?q=1'],
    ['STORE_CURRENCY', 'inr'],
    ['STORE_CURRENCY', 'INRX'],
    ['STORE_NAME', '  '],
    ['STORE_PAYMENT_PROVIDER', undefined],
    ['STORE_PAYMENT_PROVIDER', 'Manual'],
  ];
  for (const [name, value] of cases) {
    assert.throws(
      () => readEnv({ ...good, [name]: value }),
      (error) => error.message.includes(name),
      `${name}=${value}`,
    );
  }
});

test('http is accepted for local hosts only and there is no default for the key or URLs', () => {
  assert.equal(readEnv({ ...good, STORE_API_URL: 'http://localhost:9000' }).apiUrl, 'http://localhost:9000');
  assert.equal(readEnv({ ...good, STORE_API_URL: 'http://[::1]:9000' }).apiUrl, 'http://[::1]:9000');
  assert.throws(() => readEnv({}), /STORE_/);
});
