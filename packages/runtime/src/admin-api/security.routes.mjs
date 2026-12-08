// Admin IP allow-list: read and save. The save path refuses a list that would lock the caller out.
import { ADMIN_IP_ALLOWLIST_SETTING, isAllowed, MAX_ENTRIES, parseAllowlist, parseEntries } from '../auth/ip-allow.mjs';
import { actorOf, guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';

const body = {
  type: 'object',
  additionalProperties: false,
  required: ['entries'],
  properties: {
    entries: { type: 'array', maxItems: MAX_ENTRIES, items: { type: 'string', minLength: 1, maxLength: 64 } },
  },
};
const view = (entries, ip) => ({ entries: [...entries], your_address: ip ?? null, enforced: entries.length > 0 });

export function createRoutes(get) {
  const policy = { permission: 'security:write' };
  const stages = STAGES.filter((stage) => stage !== 'setup');
  return [
    defineRoute({
      method: 'GET',
      path: '/api/security/ip-allowlist',
      stages,
      policy,
      handler: guarded(async (ctx) => ({ body: view(await get().ipAllowlist.entries(), ctx.ip) })),
    }),
    defineRoute({
      method: 'PUT',
      path: '/api/security/ip-allowlist',
      stages,
      policy,
      idempotency: 'required',
      schema: { body },
      handler: guarded(async (ctx) => {
        const { store, settings, audit, ipAllowlist } = get();
        const entries = parseEntries(ctx.body.entries);
        if (!isAllowed(entries, ctx.ip))
          throw new HttpError(
            'precondition_failed',
            `The list does not include your current address (${ctx.ip ?? 'unknown'}). Add it first so you do not lock yourself out.`,
          );
        const actor = actorOf(ctx);
        await store.transaction(async (tx) => {
          const before = parseAllowlist(await settings.get(tx, { ...ADMIN_IP_ALLOWLIST_SETTING }));
          await settings.set(tx, {
            ...ADMIN_IP_ALLOWLIST_SETTING,
            value: entries.join(','),
            actor,
            requestId: ctx.requestId,
          });
          await audit.record(tx, {
            actor,
            action: 'security.ip_allowlist_changed',
            target: 'core/security.admin_ip_allowlist',
            details: { old_count: before.length, new_count: entries.length },
            requestId: ctx.requestId,
          });
        });
        ipAllowlist.clear();
        return { body: view(entries, ctx.ip) };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the security routes are not bound to the kernel');
});
