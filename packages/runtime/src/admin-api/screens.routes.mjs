// Editable screen drafts, publish, restore and validate for the admin Screens page.
import { actorOf, guarded, resolveScope } from '../http/admin-support.mjs';
import { HttpError } from '../http/errors.mjs';
import { defineRoute, STAGES } from '../http/route.mjs';
import { readPluginScreen } from './screens/plugin-file.mjs';
import { createScreenStore, ScreenError } from './screens/store.mjs';
import { validateScreenText } from './screens/validate.mjs';

const afterSetup = STAGES.filter((stage) => stage !== 'setup');
const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const KEY = { type: 'string', pattern: '^[a-z][a-z0-9-]{2,60}$', minLength: 3, maxLength: 61 };
const SCOPE = { type: 'string', minLength: 1, maxLength: 64 };

const wrap = (fn) =>
  guarded(async (ctx) => {
    try {
      return await fn(ctx);
    } catch (error) {
      if (error instanceof ScreenError) {
        throw new HttpError(error.code === 'bad_scope' ? 'bad_input' : error.code, error.message, {
          details: error.details && Object.keys(error.details).length > 0 ? error.details : null,
        });
      }
      throw error;
    }
  });

function screensOf(get) {
  const { audit } = get();
  return createScreenStore({ audit });
}

function activePlugin(get, name) {
  const { loader, manifestOf } = get();
  const api = loader?.core ?? loader;
  const view = api?.get?.(name) ?? null;
  if (view === null || view.state !== 'active') return null;
  const manifest = manifestOf?.(name) ?? api?.manifestOf?.(name) ?? null;
  const bundle = api?.bundleOf?.(name) ?? null;
  if (manifest === null || bundle?.dir == null) return null;
  return { name, dir: bundle.dir, manifest };
}

function parseCopyFrom(value) {
  if (typeof value !== 'string') return null;
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) return null;
  return { plugin: value.slice(0, slash), id: value.slice(slash + 1) };
}

async function viewScreen(screens, reader, scope, key) {
  const row = await screens.get(reader, scope, key);
  if (row === null) throw new ScreenError('not_found', 'No such screen.');
  const draft = JSON.parse(row.draft_json);
  let published = null;
  if (Number(row.published_version) > 0) {
    const version = await screens.publishedTree(reader, scope, key);
    published = version?.tree ?? null;
  }
  return {
    screen: screens.viewRow(row),
    draft,
    draft_revision: Number(row.draft_revision),
    published,
  };
}

export function createRoutes(get) {
  const read = { permission: 'screen:read' };
  const write = { permission: 'screen:write' };

  return [
    defineRoute({
      method: 'GET',
      path: '/api/screens',
      stages: afterSetup,
      policy: read,
      schema: {
        query: {
          type: 'object',
          additionalProperties: false,
          properties: { tenant_id: SCOPE, store_id: SCOPE },
        },
      },
      handler: wrap(async (ctx) => {
        const { store } = get();
        const screens = screensOf(get);
        const scope = await resolveScope(store, ctx.query);
        return { body: { screens: await screens.list(store, scope) } };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/screens',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['key', 'title'],
          properties: {
            key: KEY,
            title: text(200, 1),
            tree: { type: 'object' },
            copy_from: text(120, 3),
            tenant_id: SCOPE,
            store_id: SCOPE,
          },
        },
      },
      handler: wrap(async (ctx) => {
        const { store } = get();
        const screens = screensOf(get);
        const scope = await resolveScope(store, ctx.body);
        let tree = ctx.body.tree;
        if (ctx.body.copy_from !== undefined) {
          const parsed = parseCopyFrom(ctx.body.copy_from);
          if (parsed === null) throw new HttpError('bad_input', 'copy_from must be "<plugin>/<screen id>".');
          const plugin = activePlugin(get, parsed.plugin);
          if (plugin === null) throw new HttpError('not_found', 'No such plugin screen.');
          const file = readPluginScreen(plugin, parsed.id);
          if (!file.ok) {
            if (file.code === 'manifest_invalid') {
              throw new HttpError('manifest_invalid', file.message, { details: { problems: file.problems } });
            }
            throw new HttpError('not_found', 'No such plugin screen.');
          }
          tree = file.tree;
        }
        if (tree === undefined || tree === null || typeof tree !== 'object' || Array.isArray(tree)) {
          throw new HttpError('bad_input', 'a screen needs a tree or a copy_from source.');
        }
        const checked = validateScreenText(JSON.stringify(tree));
        if (!checked.valid) {
          throw new HttpError('bad_input', 'the screen tree is not valid.', {
            details: { problems: checked.problems },
          });
        }
        const screen = await store.transaction((tx) =>
          screens.create(tx, {
            scope,
            key: ctx.body.key,
            title: ctx.body.title,
            tree: checked.tree,
            actor: actorOf(ctx),
            requestId: ctx.requestId,
          }),
        );
        return { status: 201, body: { screen } };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/screens/:key',
      stages: afterSetup,
      policy: read,
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['key'],
          properties: { key: KEY },
        },
        query: {
          type: 'object',
          additionalProperties: false,
          properties: { tenant_id: SCOPE, store_id: SCOPE },
        },
      },
      handler: wrap(async (ctx) => {
        const { store } = get();
        const screens = screensOf(get);
        const scope = await resolveScope(store, ctx.query);
        return { body: await viewScreen(screens, store, scope, ctx.params.key) };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/screens/validate',
      stages: afterSetup,
      policy: write,
      idempotency: 'none',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['text'],
          properties: {
            text: text(300000, 1),
            locale: text(16, 2),
          },
        },
      },
      handler: wrap(async (ctx) => {
        const result = validateScreenText(ctx.body.text, { locale: ctx.body.locale });
        return {
          body: {
            valid: result.valid,
            problems: result.problems,
            missing_text: result.missing_text,
            outline: result.outline,
          },
        };
      }),
    }),
    defineRoute({
      method: 'PUT',
      path: '/api/screens/:key/draft',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['key'],
          properties: { key: KEY },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['text', 'expected_revision'],
          properties: {
            text: text(300000, 1),
            expected_revision: { type: 'integer', minimum: 1, maximum: 1_000_000_000 },
            tenant_id: SCOPE,
            store_id: SCOPE,
          },
        },
      },
      handler: wrap(async (ctx) => {
        const { store } = get();
        const screens = screensOf(get);
        const scope = await resolveScope(store, ctx.body);
        const checked = validateScreenText(ctx.body.text);
        if (!checked.valid) {
          throw new HttpError('bad_input', 'the draft is not a valid screen tree.', {
            details: { problems: checked.problems, missing_text: checked.missing_text },
          });
        }
        const saved = await store.transaction((tx) =>
          screens.saveDraft(tx, {
            scope,
            key: ctx.params.key,
            text: checked.text,
            expectedRevision: ctx.body.expected_revision,
            actor: actorOf(ctx),
            requestId: ctx.requestId,
          }),
        );
        return { body: saved };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/screens/:key/publish',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['key'],
          properties: { key: KEY },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['expected_revision'],
          properties: {
            expected_revision: { type: 'integer', minimum: 1, maximum: 1_000_000_000 },
            note: text(500, 0),
            tenant_id: SCOPE,
            store_id: SCOPE,
          },
        },
      },
      handler: wrap(async (ctx) => {
        const { store, outbox } = get();
        const screens = screensOf(get);
        const scope = await resolveScope(store, ctx.body);
        const row = await screens.get(store, scope, ctx.params.key);
        if (row === null) throw new ScreenError('not_found', 'No such screen.');
        const checked = validateScreenText(row.draft_json);
        if (!checked.valid) {
          throw new HttpError('bad_input', 'the saved draft is not a valid screen tree.', {
            details: { problems: checked.problems },
          });
        }
        const published = await store.transaction(async (tx) => {
          const result = await screens.publish(tx, {
            scope,
            key: ctx.params.key,
            expectedRevision: ctx.body.expected_revision,
            note: ctx.body.note,
            actor: actorOf(ctx),
            requestId: ctx.requestId,
          });
          await outbox.append(tx, {
            name: 'cache.purge_requested',
            payload: {
              tags: ['screens', `screen:${ctx.params.key}`],
              source_event: 'screen.published',
            },
            source: 'core',
            scope: { tenant: scope.tenantId, store: scope.storeId },
            entity: { type: 'screen', id: ctx.params.key, version: result.version },
          });
          return result;
        });
        return { body: { version: published.version, purge_requested: true } };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/screens/:key/versions',
      stages: afterSetup,
      policy: read,
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['key'],
          properties: { key: KEY },
        },
        query: {
          type: 'object',
          additionalProperties: false,
          properties: { tenant_id: SCOPE, store_id: SCOPE },
        },
      },
      handler: wrap(async (ctx) => {
        const { store } = get();
        const screens = screensOf(get);
        const scope = await resolveScope(store, ctx.query);
        return { body: { versions: await screens.listVersions(store, scope, ctx.params.key) } };
      }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/screens/:key/restore',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['key'],
          properties: { key: KEY },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['version'],
          properties: {
            version: { type: 'integer', minimum: 1, maximum: 1_000_000_000 },
            tenant_id: SCOPE,
            store_id: SCOPE,
          },
        },
      },
      handler: wrap(async (ctx) => {
        const { store } = get();
        const screens = screensOf(get);
        const scope = await resolveScope(store, ctx.body);
        const before = await screens.get(store, scope, ctx.params.key);
        const publishedBefore = before === null ? null : Number(before.published_version);
        const restored = await store.transaction((tx) =>
          screens.restore(tx, {
            scope,
            key: ctx.params.key,
            version: ctx.body.version,
            actor: actorOf(ctx),
            requestId: ctx.requestId,
          }),
        );
        const after = await screens.get(store, scope, ctx.params.key);
        if (publishedBefore !== null && Number(after.published_version) !== publishedBefore) {
          throw new HttpError('internal_error', 'restore must not change the published version.');
        }
        return { body: { draft_revision: restored.draft_revision } };
      }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/screens/:key/published',
      stages: afterSetup,
      policy: read,
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['key'],
          properties: { key: KEY },
        },
        query: {
          type: 'object',
          additionalProperties: false,
          properties: { tenant_id: SCOPE, store_id: SCOPE },
        },
      },
      handler: wrap(async (ctx) => {
        const { store } = get();
        const screens = screensOf(get);
        const scope = await resolveScope(store, ctx.query);
        const found = await screens.publishedTree(store, scope, ctx.params.key);
        if (found === null) throw new HttpError('not_found', 'No published screen.');
        const checked = validateScreenText(JSON.stringify(found.tree));
        return {
          body: {
            version: found.version,
            tree: found.tree,
            ...(checked.valid ? {} : { stale: true }),
          },
        };
      }),
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/screens/:key',
      stages: afterSetup,
      policy: write,
      idempotency: 'required',
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['key'],
          properties: { key: KEY },
        },
        query: {
          type: 'object',
          additionalProperties: false,
          properties: { tenant_id: SCOPE, store_id: SCOPE },
        },
      },
      handler: wrap(async (ctx) => {
        const { store } = get();
        const screens = screensOf(get);
        const scope = await resolveScope(store, ctx.query);
        await store.transaction((tx) =>
          screens.remove(tx, {
            scope,
            key: ctx.params.key,
            actor: actorOf(ctx),
            requestId: ctx.requestId,
          }),
        );
        return { status: 204 };
      }),
    }),
  ];
}

export const routes = createRoutes(() => {
  throw new Error('the screen routes are not bound to the kernel');
});
