import assert from 'node:assert/strict';
import test from 'node:test';
import { isBlockedAddress, isBlockedHostName } from '../src/net/blocked-address.mjs';

const BLOCKED_V4 = [
  '0.0.0.0',
  '10.1.2.3',
  '100.64.0.1',
  '127.0.0.1',
  '169.254.169.254',
  '172.16.0.1',
  '172.31.255.255',
  '192.0.0.1',
  '192.0.2.1',
  '192.88.99.1',
  '192.168.1.1',
  '198.18.0.1',
  '198.19.255.255',
  '198.51.100.1',
  '203.0.113.1',
  '224.0.0.1',
  '240.0.0.1',
  '255.255.255.255',
];
const ALLOWED_V4 = ['8.8.8.8', '93.184.216.34', '172.15.255.255', '172.32.0.1', '198.20.0.1'];
const BLOCKED_V6 = [
  '::',
  '::1',
  '::7f00:1',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::ffff:a00:1',
  '::ffff:c0a8:101',
  '64:ff9b::7f00:1',
  '64:ff9b:1::1',
  '2002:7f00:1::1',
  '2001:0:4136:e378:8000:63bf:3fff:fdd2',
  '2001:db8::1',
  '100::1',
  'fc00::1',
  'fd12::1',
  'fe80::1',
  'fe80::1%eth0',
  'fec0::1',
  'febf::1',
  'ff02::1',
];
const ALLOWED_V6 = ['2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808', '2a00:1450:4001::200e'];

test('reserved and private IPv4 ranges are blocked', () => {
  for (const address of BLOCKED_V4) assert.equal(isBlockedAddress(address), true, address);
});

test('public IPv4 addresses next to the blocked ranges are allowed', () => {
  for (const address of ALLOWED_V4) assert.equal(isBlockedAddress(address), false, address);
});

test('loopback, mapped, compatible, NAT64, 6to4, Teredo, local and multicast IPv6 are blocked', () => {
  for (const address of BLOCKED_V6) assert.equal(isBlockedAddress(address), true, address);
});

test('public IPv6 and mapped public IPv4 are allowed', () => {
  for (const address of ALLOWED_V6) assert.equal(isBlockedAddress(address), false, address);
});

test('upper-case hex reaches the same check', () => {
  assert.equal(isBlockedAddress('::FFFF:7F00:1'), true);
  assert.equal(isBlockedAddress('FE80::1'), true);
});

test('text that is not an IP literal is not an address', () => {
  for (const text of ['example.test', 'localhost', '', '[::1]', '1.2.3', '999.1.1.1'])
    assert.equal(isBlockedAddress(text), false, text);
});

test('local host names are blocked and public names are not', () => {
  for (const host of ['localhost', 'a.localhost', 'printer.local', 'db.internal'])
    assert.equal(isBlockedHostName(host), true, host);
  for (const host of ['example.test', 'internal.example.test', 'localhost.example.test'])
    assert.equal(isBlockedHostName(host), false, host);
});
