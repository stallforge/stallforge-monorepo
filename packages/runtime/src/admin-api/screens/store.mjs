// Draft and published screen trees for one tenant/store scope.
import { newId, nowIso } from '../../store/normalize.mjs';

const KEY = /^[a-z][a-z0-9-]{2,60}$/;
const MAX_SCREENS = 200;
const MAX_VERSIONS = 100;

export class ScreenError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ScreenError';
    this.code = code;
    this.details = details;
  }
}

const who = (actor) => actor?.id ?? actor?.type ?? 'system';

function requireScope(scope) {
  if (!scope?.tenantId || !scope?.storeId) throw new ScreenError('bad_scope', 'screens need a tenant and a store');
  return scope;
}

function viewRow(row) {
  return {
    id: row.id,
    key: row.screen_key,
    title: row.title,
    draft_revision: Number(row.draft_revision),
    draft_updated_at: row.draft_updated_at,
    draft_updated_by: row.draft_updated_by,
    published_version: Number(row.published_version),
    created_at: row.created_at,
    created_by: row.created_by,
  };
}

export function createScreenStore({ audit, clock = () => new Date() }) {
  const stamp = () => nowIso(clock());

  async function get(reader, scope, key) {
    const { tenantId, storeId } = requireScope(scope);
    return reader.get(
      `SELECT id, tenant_id, store_id, screen_key, title, draft_json, draft_revision, draft_updated_at, draft_updated_by,
              draft_restored_from, published_version, created_at, created_by
         FROM screens
        WHERE tenant_id = ? AND store_id = ? AND screen_key = ?`,
      [tenantId, storeId, key],
    );
  }

  async function list(reader, scope) {
    const { tenantId, storeId } = requireScope(scope);
    const rows = await reader.all(
      `SELECT id, screen_key, title, draft_json, draft_revision, draft_updated_at, draft_updated_by, published_version, created_at, created_by
         FROM screens
        WHERE tenant_id = ? AND store_id = ?
        ORDER BY screen_key`,
      [tenantId, storeId],
    );
    const out = [];
    for (const row of rows) {
      const published = Number(row.published_version);
      let draftChanges = published === 0;
      if (published > 0) {
        const latest = await latestVersion(reader, row.id);
        draftChanges = latest === null || latest.tree_json !== row.draft_json;
      }
      out.push({
        key: row.screen_key,
        title: row.title,
        published_version: published,
        draft_changes: draftChanges,
        draft_updated_at: row.draft_updated_at,
        draft_updated_by: row.draft_updated_by,
      });
    }
    return out;
  }

  async function create(tx, { scope, key, title, tree, actor, requestId }) {
    const { tenantId, storeId } = requireScope(scope);
    if (typeof key !== 'string' || !KEY.test(key))
      throw new ScreenError('bad_input', 'screen key must match ^[a-z][a-z0-9-]{2,60}$');
    if (typeof title !== 'string' || title.trim() === '' || title.length > 200)
      throw new ScreenError('bad_input', 'title must have 1 to 200 characters');
    const count = await tx.get('SELECT COUNT(*) AS n FROM screens WHERE tenant_id = ? AND store_id = ?', [
      tenantId,
      storeId,
    ]);
    if (Number(count.n) >= MAX_SCREENS)
      throw new ScreenError('precondition_failed', `a store may hold at most ${MAX_SCREENS} screens`);
    if ((await get(tx, scope, key)) !== null)
      throw new ScreenError('conflict', 'a screen with this key already exists');
    const id = newId();
    const at = stamp();
    const draft = JSON.stringify(tree);
    await tx.run(
      `INSERT INTO screens (
         id, tenant_id, store_id, screen_key, title, draft_json, draft_revision, draft_updated_at, draft_updated_by,
         draft_restored_from, published_version, created_at, created_by
       ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, NULL, 0, ?, ?)`,
      [id, tenantId, storeId, key, title.trim(), draft, at, who(actor), at, who(actor)],
    );
    await audit.record(tx, {
      actor,
      action: 'screen.create',
      target: `screen:${key}`,
      requestId,
      details: { key, title: title.trim() },
    });
    return get(tx, scope, key).then(viewRow);
  }

  async function saveDraft(tx, { scope, key, text, expectedRevision, actor, requestId }) {
    const row = await get(tx, scope, key);
    if (row === null) throw new ScreenError('not_found', 'No such screen.');
    if (Number(row.draft_revision) !== Number(expectedRevision)) {
      throw new ScreenError('conflict', 'the draft was changed by someone else', {
        server_draft_text: row.draft_json,
        draft_revision: Number(row.draft_revision),
      });
    }
    const next = Number(row.draft_revision) + 1;
    const at = stamp();
    await tx.run(
      `UPDATE screens
          SET draft_json = ?, draft_revision = ?, draft_updated_at = ?, draft_updated_by = ?, draft_restored_from = NULL
        WHERE id = ? AND draft_revision = ?`,
      [text, next, at, who(actor), row.id, expectedRevision],
    );
    await audit.record(tx, {
      actor,
      action: 'screen.draft',
      target: `screen:${key}`,
      requestId,
      details: { key, draft_revision: next },
    });
    return { draft_revision: next };
  }

  async function latestVersion(tx, screenId) {
    return tx.get(
      `SELECT version, tree_json, published_at, published_by, note, restored_from
         FROM screen_versions
        WHERE screen_id = ?
        ORDER BY version DESC
        LIMIT 1`,
      [screenId],
    );
  }

  async function publish(tx, { scope, key, expectedRevision, note, actor, requestId }) {
    const row = await get(tx, scope, key);
    if (row === null) throw new ScreenError('not_found', 'No such screen.');
    if (Number(row.draft_revision) !== Number(expectedRevision)) {
      throw new ScreenError('conflict', 'the draft was changed by someone else', {
        server_draft_text: row.draft_json,
        draft_revision: Number(row.draft_revision),
      });
    }
    const previous = await latestVersion(tx, row.id);
    if (previous !== null && previous.tree_json === row.draft_json) {
      throw new ScreenError('precondition_failed', 'the draft matches the latest published version');
    }
    const version = Number(row.published_version) + 1;
    const at = stamp();
    const restoredFrom = row.draft_restored_from === null ? null : Number(row.draft_restored_from);
    await tx.run(
      `INSERT INTO screen_versions (
         id, tenant_id, store_id, screen_id, version, tree_json, published_at, published_by, note, restored_from
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId(),
        row.tenant_id,
        row.store_id,
        row.id,
        version,
        row.draft_json,
        at,
        who(actor),
        note ?? null,
        restoredFrom,
      ],
    );
    await tx.run('UPDATE screens SET published_version = ?, draft_restored_from = NULL WHERE id = ?', [
      version,
      row.id,
    ]);
    const older = await tx.all('SELECT id, version FROM screen_versions WHERE screen_id = ? ORDER BY version DESC', [
      row.id,
    ]);
    for (const keep of older.slice(MAX_VERSIONS)) {
      await tx.run('DELETE FROM screen_versions WHERE id = ?', [keep.id]);
    }
    await audit.record(tx, {
      actor,
      action: 'screen.published',
      target: `screen:${key}`,
      requestId,
      details: { key, version, author: who(actor) },
    });
    return { version };
  }

  async function listVersions(reader, scope, key) {
    const row = await get(reader, scope, key);
    if (row === null) throw new ScreenError('not_found', 'No such screen.');
    const versions = await reader.all(
      `SELECT version, published_at, published_by, note, restored_from
         FROM screen_versions
        WHERE screen_id = ?
        ORDER BY version DESC`,
      [row.id],
    );
    return versions.map((item) => ({
      version: Number(item.version),
      published_at: item.published_at,
      published_by: item.published_by,
      note: item.note,
      restored_from: item.restored_from === null ? null : Number(item.restored_from),
    }));
  }

  async function restore(tx, { scope, key, version, actor, requestId }) {
    const row = await get(tx, scope, key);
    if (row === null) throw new ScreenError('not_found', 'No such screen.');
    const found = await tx.get('SELECT version, tree_json FROM screen_versions WHERE screen_id = ? AND version = ?', [
      row.id,
      version,
    ]);
    if (found === null) throw new ScreenError('not_found', 'No such version.');
    const next = Number(row.draft_revision) + 1;
    const at = stamp();
    await tx.run(
      `UPDATE screens
          SET draft_json = ?, draft_revision = ?, draft_updated_at = ?, draft_updated_by = ?, draft_restored_from = ?
        WHERE id = ?`,
      [found.tree_json, next, at, who(actor), Number(version), row.id],
    );
    await audit.record(tx, {
      actor,
      action: 'screen.restore',
      target: `screen:${key}`,
      requestId,
      details: { key, version: Number(version), draft_revision: next },
    });
    return { draft_revision: next, restored_from: Number(version) };
  }

  async function remove(tx, { scope, key, actor, requestId }) {
    const row = await get(tx, scope, key);
    if (row === null) throw new ScreenError('not_found', 'No such screen.');
    await tx.run('DELETE FROM screen_versions WHERE screen_id = ?', [row.id]);
    await tx.run('DELETE FROM screens WHERE id = ?', [row.id]);
    await audit.record(tx, {
      actor,
      action: 'screen.delete',
      target: `screen:${key}`,
      requestId,
      details: { key },
    });
  }

  async function publishedTree(reader, scope, key) {
    const row = await get(reader, scope, key);
    if (row === null || Number(row.published_version) === 0) return null;
    const version = await reader.get(
      'SELECT version, tree_json FROM screen_versions WHERE screen_id = ? AND version = ?',
      [row.id, row.published_version],
    );
    if (version === null) return null;
    return { version: Number(version.version), tree: JSON.parse(version.tree_json) };
  }

  return {
    get,
    list,
    create,
    saveDraft,
    publish,
    listVersions,
    restore,
    remove,
    publishedTree,
    latestVersion,
    viewRow,
  };
}
