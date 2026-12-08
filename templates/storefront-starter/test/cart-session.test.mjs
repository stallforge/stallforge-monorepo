import assert from 'node:assert/strict';
import test from 'node:test';
import { copy as cartCopy } from '../src/copy/cart.ts';
import { cookieOptions, readCartCookies } from '../src/lib/cart-session.ts';
import { describeError } from '../src/lib/errors.ts';
import { imageUrl } from '../src/lib/images.ts';

const storeOf = (entries) => ({
  get: (name) => (name in entries ? { value: entries[name] } : undefined),
});
const ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const TOKEN = 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c=';

test('a valid pair is read and anything else is null', () => {
  assert.deepEqual(readCartCookies(storeOf({ cart_id: ID, cart_token: TOKEN })), {
    id: ID,
    token: TOKEN,
  });
  assert.equal(readCartCookies(storeOf({ cart_id: ID })), null);
  assert.equal(readCartCookies(storeOf({ cart_id: ID, cart_token: '' })), null);
  assert.equal(readCartCookies(storeOf({ cart_id: 'short', cart_token: TOKEN })), null);
  assert.equal(readCartCookies(storeOf({ cart_id: ID, cart_token: 'a;b'.padEnd(20, 'x') })), null);
});

test('options are httpOnly lax, thirty days, secure only on https', () => {
  assert.deepEqual(cookieOptions('https://shop.example.test'), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 2592000,
    secure: true,
  });
  assert.equal(cookieOptions('http://127.0.0.1:3100').secure, false);
});

test('imageUrl builds the core file route and refuses unsafe ids', () => {
  assert.equal(imageUrl('https://shop-api.example.test', 'file_1'), 'https://shop-api.example.test/media/files/file_1');
  for (const bad of ['a/b', '..', '.', 'a%2Fb', 'a b', '']) {
    assert.equal(imageUrl('https://shop-api.example.test', bad), null);
  }
});

test('describeError never returns the server message', () => {
  const answer = describeError({
    ok: false,
    status: 429,
    error: { code: 'rate_limited', message: 'secret detail', request_id: 'req_1' },
  });
  assert.deepEqual(answer, { key: 'rate_limited', requestId: 'req_1' });
  assert.equal(JSON.stringify(answer).includes('secret'), false);
});

test('cart notices cover the merged marker and refuse server text', () => {
  assert.equal(cartCopy.notices('merged'), 'Your guest cart was merged with your account cart.');
  assert.equal(cartCopy.notices(''), '');
  assert.ok(!cartCopy.notices('code_refused', 'expired').includes('server'));
});
