import assert from 'node:assert/strict';
import test from 'node:test';
import { createClientIpResolver } from '../../src/http/public-limit.mjs';

test('client ip uses socket unless trusted proxy forwards', () => {
  const plain = createClientIpResolver();
  assert.equal(
    plain({ headers: { get: () => '9.9.9.9' } }, { incoming: { socket: { remoteAddress: '1.2.3.4' } } }),
    '1.2.3.4',
  );

  const trusted = createClientIpResolver({ trustedProxies: ['10.0.0.0/8'] });
  const request = {
    headers: {
      get: (name) => (name === 'x-forwarded-for' ? '8.8.8.8, 10.1.2.3' : null),
    },
  };
  assert.equal(trusted(request, { incoming: { socket: { remoteAddress: '10.1.2.3' } } }), '8.8.8.8');
  assert.equal(trusted(request, { incoming: { socket: { remoteAddress: '1.2.3.4' } } }), '1.2.3.4');
  assert.equal(
    trusted({ headers: { get: () => '9.9.9.9, 8.8.8.8' } }, { incoming: { socket: { remoteAddress: '10.0.0.1' } } }),
    '8.8.8.8',
  );
  assert.equal(
    plain({ headers: { get: () => null } }, { incoming: { socket: { remoteAddress: '::ffff:1.2.3.4' } } }),
    '1.2.3.4',
  );
});
