import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAdminCsp } from '../../src/admin-static/csp.mjs';

const NONCE = 'abcdefghijklmnopqrstuv';
const HASH = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNopqr';

function assertNoUnsafe(header) {
  assert.doesNotMatch(header, /unsafe-eval/);
  assert.doesNotMatch(header, /unsafe-inline/);
}

test('buildAdminCsp with a nonce and no api origin matches the draft directives', () => {
  const header = buildAdminCsp({ nonce: NONCE });
  assert.match(header, /default-src 'none'/);
  assert.match(header, new RegExp(`script-src 'self' 'nonce-${NONCE}'`));
  assert.match(header, /style-src 'self'/);
  assert.match(header, /img-src 'self'/);
  assert.match(header, /connect-src 'self'/);
  assert.match(header, /frame-ancestors 'none'/);
  assert.doesNotMatch(header, /https:\/\//);
  assertNoUnsafe(header);
});

test('buildAdminCsp with apiOrigin adds that origin to script-src, img-src and connect-src only', () => {
  const origin = 'https://api.example.test';
  const header = buildAdminCsp({ nonce: NONCE, apiOrigin: origin });
  assert.match(header, new RegExp(`script-src 'self' 'nonce-${NONCE}' ${origin}`));
  assert.match(header, new RegExp(`img-src 'self' ${origin}`));
  assert.match(header, new RegExp(`connect-src 'self' ${origin}`));
  assert.doesNotMatch(header, new RegExp(`style-src 'self' ${origin}`));
  assertNoUnsafe(header);
});

test('buildAdminCsp with importMapHash and no nonce uses sha256', () => {
  const header = buildAdminCsp({ importMapHash: HASH });
  assert.match(header, new RegExp(`script-src 'self' 'sha256-${HASH}'`));
  assert.doesNotMatch(header, /nonce-/);
  assertNoUnsafe(header);
});

test('buildAdminCsp with neither nonce nor hash throws', () => {
  assert.throws(() => buildAdminCsp({}), /nonce or an import map hash/);
});

test('buildAdminCsp refuses separator characters in nonce, hash and origin', () => {
  assert.throws(() => buildAdminCsp({ nonce: `${NONCE};evil` }), /safe CSP token|separators/);
  assert.throws(() => buildAdminCsp({ nonce: `${NONCE}'x` }), /safe CSP token|separators/);
  assert.throws(() => buildAdminCsp({ nonce: `${NONCE} x` }), /safe CSP token|separators/);
  assert.throws(() => buildAdminCsp({ importMapHash: `${HASH};` }), /safe CSP token|separators/);
  assert.throws(() => buildAdminCsp({ nonce: NONCE, apiOrigin: 'https://evil.test/path' }), /safe CSP token/);
  assert.throws(
    () => buildAdminCsp({ nonce: NONCE, apiOrigin: 'https://evil.test;drop' }),
    /safe CSP token|separators/,
  );
  assertNoUnsafe(buildAdminCsp({ nonce: NONCE, importMapHash: HASH }));
});
