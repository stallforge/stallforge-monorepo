// The route layer's authorize hook. Deny by default: only an explicit grant that covers the request's scope allows.
import { grantsAllow } from '../http/access.mjs';
import { policyMatches } from './policy.mjs';

function covers(entry, tenant, store) {
  if (entry.t === null && entry.s === null) return true;
  if (entry.s !== null) return store === entry.s && (entry.t === null || tenant === null || tenant === entry.t);
  return tenant === entry.t;
}

export function createAuthorizer({ resolver }) {
  // Matches the layer's hook: authorize(actor, permission, { route, scope, requestId }); only `true` allows.
  async function authorize(actor, permission, { scope } = {}) {
    if (grantsAllow(actor, permission)) return true;
    const tenant = scope?.tenant_id ?? null;
    const store = scope?.store_id ?? null;
    const limit = actor?.scope;
    if (limit?.store_id && limit.store_id !== store) return false;
    if (limit?.tenant_id && limit.tenant_id !== tenant) return false;
    const resolved = await resolver.resolve(actor);
    return resolved.entries.some((entry) => covers(entry, tenant, store) && policyMatches(entry.p, permission));
  }

  // The actor an authenticator returns gains `superuser`, which the layer reads for routes that declare no policy.
  const withPermissions = (authenticate) => async (input) => {
    const actor = await authenticate(input);
    if (actor === null || actor === undefined) return null;
    return { ...actor, superuser: (await resolver.resolve(actor)).superuser };
  };

  return { authorize, withPermissions };
}
