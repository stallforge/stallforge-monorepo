import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeScope, PLATFORM_SCOPE, TenancyError, toSlotScope } from '../../src/tenancy/scope.mjs';

test('normalizeScope reserves the platform tenant id for callers', () => {
  assert.equal(normalizeScope({ tenant: null, store: null }), PLATFORM_SCOPE);
  assert.deepEqual(normalizeScope(PLATFORM_SCOPE), {
    tenant: PLATFORM_SCOPE.tenant,
    store: PLATFORM_SCOPE.store,
  });
  assert.deepEqual(toSlotScope(PLATFORM_SCOPE), {
    tenant_id: PLATFORM_SCOPE.tenant,
    store_id: PLATFORM_SCOPE.store,
  });
  // Same sentinel values from another object (for example a worker bundle copy) stay platform.
  assert.equal(normalizeScope({ tenant: 'platform', store: 'platform' }), PLATFORM_SCOPE);

  assert.throws(
    () => normalizeScope({ tenant: 'platform', store: 'a' }),
    (error) => error instanceof TenancyError && error.code === 'bad_scope',
  );
  assert.throws(
    () => normalizeScope({ tenant: 'platform', store: null }),
    (error) => error instanceof TenancyError && error.code === 'bad_scope',
  );
});
