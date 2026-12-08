// Instance branding for the admin: one public read for the sign-in screen, one staff read, one write and a check.
// The three values are core settings at platform scope. The accent is checked on the colors the stylesheet derives from it.
import { checkAccent, nearestPassing } from '#contracts/src/admin/contrast.mjs';
import { actorOf, guarded } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { BrandingInvalid, validateAccent, validateLogoUrl, validateProductName } from '../settings/branding-rules.mjs';

const OWNER = 'core';
export const KEYS = Object.freeze({
  product_name: 'branding.product_name',
  accent: 'branding.accent',
  logo_url: 'branding.logo_url',
});
export const DEFAULTS = Object.freeze({ product_name: 'Store admin', accent: '#245B8A', logo_url: null });
const PLATFORM = Object.freeze({});
const PUBLIC_MAX_AGE = 60;

const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const ACCENT_SCHEMA = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$', minLength: 7, maxLength: 7 };
const BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'product_name', 'accent', 'logo_url'],
  properties: {
    version: text(40),
    product_name: text(60),
    accent: ACCENT_SCHEMA,
    logo_url: { anyOf: [text(500), { type: 'null' }] },
  },
};

/** Turns a field refusal into the closed-list error with the field name, so the page can mark the control. */
function refuse(fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof BrandingInvalid)
      throw new HttpError('bad_input', error.message, { details: { field: error.field } });
    throw error;
  }
}

/** Reads the three rows with their versions. The page sees one string: the three versions joined with dots. */
async function readAll(settings, reader) {
  const rows = {};
  const versions = [];
  for (const [field, key] of Object.entries(KEYS)) {
    const row = await settings.getVersioned(reader, { owner: OWNER, key, scope: PLATFORM }); // VERIFY: added in the settings module, see the notes
    rows[field] = row === undefined || row.value === '' ? DEFAULTS[field] : row.value;
    versions.push(row === undefined ? 0 : row.version);
  }
  return { ...rows, version: versions.join('.') };
}

const publicView = ({ product_name, accent, logo_url }) => ({ product_name, accent, logo_url });

export function createRoutes(get) {
  // One memo for the public answer. A write clears it, so a changed accent shows on the next read in this process.
  let memo = null;
  const common = { stages: STAGES };

  return [
    defineRoute({
      ...common,
      method: 'GET',
      path: '/api/admin/branding/public',
      policy: {
        public: true,
        reason: 'sign-in: the sign-in screen shows the product name, accent and logo before any session exists',
      },
      handler: guarded(async () => {
        const { store, settings } = get();
        memo ??= publicView(await readAll(settings, store));
        return { headers: { 'cache-control': `public, max-age=${PUBLIC_MAX_AGE}` }, body: memo };
      }),
    }),
    defineRoute({
      ...common,
      method: 'GET',
      path: '/api/admin/branding',
      policy: { permission: 'setting:read' },
      handler: guarded(async () => {
        const { store, settings } = get();
        return { body: await readAll(settings, store) };
      }),
    }),
    defineRoute({
      ...common,
      method: 'PUT',
      path: '/api/admin/branding',
      policy: { permission: 'setting:write' },
      idempotency: 'required',
      schema: { body: BODY },
      handler: guarded(async (ctx) => {
        const { store, settings } = get();
        const next = refuse(() => ({
          product_name: validateProductName(ctx.body.product_name),
          accent: validateAccent(ctx.body.accent),
          logo_url: validateLogoUrl(ctx.body.logo_url),
        }));
        const verdict = checkAccent(next.accent);
        if (!verdict.ok) {
          throw new HttpError('bad_input', 'The accent does not meet the contrast minimum.', {
            details: { field: 'accent', checks: verdict.checks },
          });
        }
        const actor = actorOf(ctx);
        const saved = await store.transaction(async (tx) => {
          const current = await readAll(settings, tx);
          if (current.version !== ctx.body.version) {
            throw new HttpError(
              'version_conflict',
              'Branding changed since you opened it. Reload and apply your change again.',
              {
                details: { current_version: current.version },
              },
            );
          }
          for (const [field, key] of Object.entries(KEYS)) {
            const value = next[field] ?? ''; // a null logo is stored as an empty string; settings hold strings, numbers and booleans
            await settings.set(tx, { owner: OWNER, key, value, scope: PLATFORM, actor, requestId: ctx.requestId });
          }
          return readAll(settings, tx);
        });
        memo = null;
        return { body: saved };
      }),
    }),
    defineRoute({
      ...common,
      method: 'POST',
      path: '/api/admin/branding/check',
      policy: { permission: 'setting:read' }, // VERIFY: the plan names no permission for the check; it stores nothing
      idempotency: 'none',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['accent'],
          properties: { accent: ACCENT_SCHEMA },
        },
      },
      handler: guarded(async (ctx) => {
        const accent = refuse(() => validateAccent(ctx.body.accent));
        const verdict = checkAccent(accent);
        return {
          body: {
            ok: verdict.ok,
            checks: verdict.checks,
            nearest_passing: verdict.ok ? accent : nearestPassing(accent),
          },
        };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the branding routes are not bound to the kernel');
});
