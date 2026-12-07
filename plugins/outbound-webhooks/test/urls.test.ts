import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isBlockedAddress } from '#contracts/src/net/blocked-address.mjs';
import { isPrivateAddress, validateEndpointUrl } from '../src/urls.ts';

const PRIVATE_IPS = [
  '127.0.0.1',
  '10.0.0.1',
  '172.16.0.1',
  '172.31.255.255',
  '192.168.1.1',
  '169.254.169.254',
  '100.64.0.1',
  '0.0.0.0',
  '224.0.0.1',
  '192.0.2.1',
  '198.18.0.1',
  '198.51.100.1',
  '203.0.113.1',
  '::',
  '::1',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::ffff:0a00:0001',
  'fe80::1',
  'fec0::1',
  'fd00::1',
  'ff02::1',
  '64:ff9b::7f00:1',
  '2002:7f00:1::1',
  '2001:db8::1',
];

const PUBLIC_IPS = ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111'];

describe('validateEndpointUrl', () => {
  test('accepts https endpoints on default or 8443 port', () => {
    assert.deepEqual(validateEndpointUrl('https://hooks.example.com/stripe'), {
      ok: true,
      url: 'https://hooks.example.com/stripe',
      host: 'hooks.example.com',
    });
    assert.deepEqual(validateEndpointUrl('https://hooks.example.com:8443/a'), {
      ok: true,
      url: 'https://hooks.example.com:8443/a',
      host: 'hooks.example.com',
    });
  });

  test('rejects non-https, userinfo, disallowed ports, local names, long URLs, and IP literals with distinct reasons', () => {
    const cases: [unknown, string][] = [
      ['http://x.example.com', 'https_only'],
      ['https://user:pw@x.example.com', 'userinfo'],
      ['https://localhost/a', 'local_name'],
      ['https://a.localhost/a', 'local_name'],
      ['https://printer.local/a', 'local_name'],
      ['https://db.internal/a', 'local_name'],
      ['https://x.localdomain/a', 'local_name'],
      ['https://x.home.arpa/a', 'local_name'],
      ['https://nodots/a', 'host_shape'],
      [`https://hooks.example.com/${'a'.repeat(2040)}`, 'url_length'],
      ['https://hooks.example.com:8080/a', 'port'],
      ['https://127.0.0.1/a', 'private_address'],
      ['https://2130706433/a', 'private_address'],
      ['https://[::1]/a', 'private_address'],
      ['https://[::ffff:7f00:1]/a', 'private_address'],
      ['https://[::ffff:127.0.0.1]/a', 'private_address'],
      ['https://10.0.0.1/a', 'private_address'],
      ['https://8.8.8.8/a', 'ip_literal'],
      [12345, 'url_length'],
      ['https://[not-valid', 'url_invalid'],
    ];

    for (const [input, expectedReason] of cases) {
      assert.deepEqual(validateEndpointUrl(input), { ok: false, reason: expectedReason }, String(input));
    }
  });
});

describe('isPrivateAddress', () => {
  test('matches contract isBlockedAddress across all private and public test addresses', () => {
    for (const addr of PRIVATE_IPS) {
      assert.equal(isPrivateAddress(addr), true, `expected private for ${addr}`);
      assert.equal(isPrivateAddress(addr), isBlockedAddress(addr), `parity mismatch for ${addr}`);
    }
    for (const addr of PUBLIC_IPS) {
      assert.equal(isPrivateAddress(addr), false, `expected public for ${addr}`);
      assert.equal(isPrivateAddress(addr), isBlockedAddress(addr), `parity mismatch for ${addr}`);
    }
  });

  test('fails closed on unparseable inputs', () => {
    for (const bad of ['', 'not-an-ip', '999.0.0.1', '127.0.0', '1:2:3', '1:2:3:4:5:6:7::8', '::gggg']) {
      assert.equal(isPrivateAddress(bad), true, `expected fail-closed true for ${bad}`);
    }
  });
});
