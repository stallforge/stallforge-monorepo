// Assembles the access-control pieces into the one object the kernel assembly and the admin routes use.
import { createMemoryCache } from '../cache/memory-cache.mjs';
import { createWriteBuffer } from '../cache/write-buffer.mjs';
import { createActors } from './actors.mjs';
import { createApiKeys } from './api-keys.mjs';
import { createAuthorizer } from './authorize.mjs';
import { CUSTOMER_ACTOR_TYPE, createCustomerSessions } from './customer-session.mjs';
import { createPolicies } from './policies.mjs';
import { createResolver } from './resolver.mjs';
import { createRoles } from './roles.mjs';

export { findPlatformOnlyViolations, PLATFORM_ONLY, platformOnlyIn } from './platform-only.mjs';
export { CUSTOMER_ACTOR_TYPE, createCustomerSessions };

export function createRbac({ store, audit, cache, clock = () => new Date(), ttlSeconds = 300, bufferOptions = {} }) {
  const memory = cache ?? createMemoryCache();
  const resolver = createResolver({ store, cache: memory, ttlSeconds });
  const buffer = createWriteBuffer({
    kinds: {
      'api-key.last-used': {
        lowValue: true,
        flush: (items) =>
          store.transaction(async (tx) => {
            for (const [id, at] of items) await tx.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', [at, id]);
          }),
      },
    },
    ...bufferOptions,
  });
  const roles = createRoles({ audit, bump: resolver.bump, clock });
  const actors = createActors({ audit, bump: resolver.bump, clock });
  const policies = createPolicies({ audit, clock });
  const apiKeys = createApiKeys({ store, audit, actors, buffer, clock });
  const { authorize, withPermissions } = createAuthorizer({ resolver });
  return {
    store,
    roles,
    actors,
    apiKeys,
    policies,
    resolver,
    cache: memory,
    buffer,
    authorize,
    withPermissions,
    tx: (fn) => store.transaction(fn),
    authenticateApiKey: apiKeys.authenticate,
    seedCore: policies.seedCore,
    assertNotLastSuperuser: actors.assertNotLastSuperuser,
    assertIdentityNotLastSuperuser: (tx, identityId) => actors.assertNotLastSuperuser(tx, { actorId: identityId }),
    syncGeneration: resolver.syncGeneration,
    close: () => buffer.close(),
  };
}
