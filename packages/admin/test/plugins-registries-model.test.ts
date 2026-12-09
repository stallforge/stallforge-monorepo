import assert from 'node:assert/strict';
import test from 'node:test';
import {
  actionsFor,
  canAdd,
  fingerprintGroups,
  fingerprintMatches,
  hostOf,
  isRegistryAddress,
  stripKeyWhitespace,
} from '../src/pages/plugins-registries/model.ts';

const HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

test('fingerprintGroups returns 16 groups of 4 for a 64 hex string', () => {
  const groups = fingerprintGroups(HEX);
  assert.equal(groups.length, 16);
  assert.equal(groups[0], '0123');
  assert.equal(groups.join(''), HEX);
});

test('fingerprintGroups returns empty for a shorter or non-hex string', () => {
  assert.deepEqual(fingerprintGroups('abcd'), []);
  assert.deepEqual(fingerprintGroups('g'.repeat(64)), []);
  assert.deepEqual(fingerprintGroups(''), []);
});

test('fingerprintGroups accepts upper case and spaces in the input', () => {
  const spaced = HEX.toUpperCase()
    .match(/.{1,4}/g)
    ?.join(' ');
  assert.equal(fingerprintGroups(spaced ?? '').length, 16);
});

test('fingerprintMatches ignores spaces and case', () => {
  assert.equal(fingerprintMatches(HEX.toUpperCase(), HEX), true);
  assert.equal(fingerprintMatches(` ${HEX.slice(0, 32)} ${HEX.slice(32)} `, HEX), true);
});

test('fingerprintMatches refuses a shorter typed value', () => {
  assert.equal(fingerprintMatches(HEX.slice(0, 63), HEX), false);
});

test('fingerprintMatches refuses a different fingerprint', () => {
  assert.equal(fingerprintMatches(`${HEX.slice(0, 63)}0`, HEX), false);
});

test('isRegistryAddress requires https with a trailing slash and no credentials', () => {
  assert.equal(isRegistryAddress('https://registry.example.test/'), true);
  assert.equal(isRegistryAddress('https://registry.example.test/reg/'), true);
});

test('isRegistryAddress refuses http', () => {
  assert.equal(isRegistryAddress('http://registry.example.test/'), false);
});

test('isRegistryAddress refuses credentials in the address', () => {
  assert.equal(isRegistryAddress('https://user:pass@registry.example.test/'), false);
});

test('isRegistryAddress refuses a query string or hash', () => {
  assert.equal(isRegistryAddress('https://registry.example.test/?x=1'), false);
  assert.equal(isRegistryAddress('https://registry.example.test/#x'), false);
});

test('isRegistryAddress refuses a missing trailing slash', () => {
  assert.equal(isRegistryAddress('https://registry.example.test'), false);
});

test('actionsFor is empty without plugin:install', () => {
  assert.deepEqual(actionsFor({ kind: 'official', enabled: true }, ['system:read']), []);
});

test('actionsFor on the official row never includes remove', () => {
  assert.deepEqual(actionsFor({ kind: 'official', enabled: true }, ['plugin:install']), [
    'refresh',
    'disable',
    'change_address',
  ]);
  assert.deepEqual(actionsFor({ kind: 'official', enabled: false }, ['plugin:install']), [
    'refresh',
    'enable',
    'change_address',
  ]);
});

test('actionsFor on an added row includes remove', () => {
  assert.deepEqual(actionsFor({ kind: 'added', enabled: true }, ['plugin:install']), [
    'refresh',
    'disable',
    'change_address',
    'remove',
  ]);
});

test('canAdd requires a checked fingerprint typed back', () => {
  assert.equal(
    canAdd({
      name: 'Private',
      url: 'https://private.example.test/reg/',
      rootKeyId: 'root-a',
      rootPublicKey: 'YQ==',
      typedFingerprint: '',
      shownFingerprint: HEX,
    }),
    false,
  );
  assert.equal(
    canAdd({
      name: 'Private',
      url: 'https://private.example.test/reg/',
      rootKeyId: 'root-a',
      rootPublicKey: 'YQ==',
      typedFingerprint: HEX,
      shownFingerprint: HEX,
    }),
    true,
  );
});

test('canAdd refuses a missing name or bad address', () => {
  assert.equal(
    canAdd({
      name: '  ',
      url: 'https://private.example.test/reg/',
      rootKeyId: 'root-a',
      rootPublicKey: 'YQ==',
      typedFingerprint: HEX,
      shownFingerprint: HEX,
    }),
    false,
  );
  assert.equal(
    canAdd({
      name: 'Private',
      url: 'http://private.example.test/reg/',
      rootKeyId: 'root-a',
      rootPublicKey: 'YQ==',
      typedFingerprint: HEX,
      shownFingerprint: HEX,
    }),
    false,
  );
});

test('canAdd refuses when the fingerprint was not checked', () => {
  assert.equal(
    canAdd({
      name: 'Private',
      url: 'https://private.example.test/reg/',
      rootKeyId: 'root-a',
      rootPublicKey: 'YQ==',
      typedFingerprint: HEX,
      shownFingerprint: null,
    }),
    false,
  );
});

test('hostOf returns only the host', () => {
  assert.equal(hostOf('https://private.example.test/reg/'), 'private.example.test');
});

test('stripKeyWhitespace removes every space and newline', () => {
  assert.equal(stripKeyWhitespace('ab\ncd ef'), 'abcdef');
});
