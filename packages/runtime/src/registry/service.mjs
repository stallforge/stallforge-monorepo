// Registry client: list and refresh signed indexes, never install. Addresses come from rows and the brand constant.
import crypto from 'node:crypto';
import { brand } from '#contracts/brand';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { verifyChain } from '#contracts/src/registry/chain.mjs';
import { LIMITS, parseIndex } from '#contracts/src/registry/index-format.mjs';
import { fingerprint } from '#contracts/src/registry/keys.mjs';
import { SDK_VERSION } from '#sdk';
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';
import { buildDirectory, publicState } from './directory.mjs';
import { RegistryFetchError } from './guarded-fetch.mjs';

const OFFICIAL_ID = 'official';
const MAX_REGISTRIES = 20;
const NAME_MAX = 60;
const URL_MAX = 300;
const HASH = /^[0-9a-f]{64}$/;
const FILES = Object.freeze(['index.json', 'index.json.sig', 'signing-key.json', 'signing-key.json.sig']);

export class RegistryError extends Error {
  /** @param {string} code @param {string} message @param {object | null} [details] */
  constructor(code, message, details = null) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
    this.details = details;
  }
}

/**
 * @param {{
 *   store: any,
 *   audit?: any,
 *   settings?: any,
 *   clock?: () => Date,
 *   newId?: () => string,
 *   fetchBytes: (args: { url: string, maxBytes: number, timeoutMs: number }) => Promise<{ status: number, bytes: Buffer }>,
 *   rootKeys?: ReadonlyArray<{ id: string, public_key: string, valid_from: string | null, valid_until: string | null }>,
 *   sdkVersion?: string,
 *   getLoader?: () => any,
 *   outboundProxy?: any,
 * }} options
 */
export function createRegistryService(options) {
  const store = options.store;
  const audit = options.audit ?? null;
  const clock = options.clock ?? (() => new Date());
  const newId = options.newId ?? defaultNewId;
  const fetchBytes = options.fetchBytes;
  const rootKeys = options.rootKeys ?? [];
  const sdkVersion = options.sdkVersion ?? SDK_VERSION;
  const getLoader = options.getLoader ?? (() => null);

  async function ensureOfficial() {
    const existing = await store.get(`SELECT id FROM registries WHERE kind = 'official'`, []);
    if (existing) return existing.id;
    const at = nowIso(clock());
    await store.transaction(async (tx) => {
      await tx.run(
        `INSERT INTO registries (id, kind, name, url, root_key_id, root_public_key, root_fingerprint, enabled, created_by, created_at, updated_at)
         VALUES (?, 'official', ?, ?, NULL, NULL, NULL, 1, NULL, ?, ?)`,
        [OFFICIAL_ID, `${brand.displayName} registry`, DEFAULT_REGISTRY_URL, at, at],
      );
      await tx.run(
        `INSERT INTO registry_state (registry_id, status, reason, highest_version, index_sha256, index_json, issued_at, expires_at, fetched_at, last_error)
         VALUES (?, 'never', NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL)`,
        [OFFICIAL_ID],
      );
    });
    return OFFICIAL_ID;
  }

  async function getRow(id) {
    return store.get(
      `SELECT id, kind, name, url, root_key_id, root_public_key, root_fingerprint, enabled, created_by, created_at, updated_at
       FROM registries WHERE id = ?`,
      [id],
    );
  }

  async function getState(id) {
    return store.get(
      `SELECT registry_id, status, reason, highest_version, index_sha256, index_json, issued_at, expires_at, fetched_at, last_error
       FROM registry_state WHERE registry_id = ?`,
      [id],
    );
  }

  function shapeRegistry(row, state) {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      url: row.url,
      enabled: row.enabled === 1,
      root_fingerprint: row.root_fingerprint ?? null,
      state: publicState(
        {
          status: state?.status ?? 'never',
          reason: state?.reason ?? null,
          highest_version: Number(state?.highest_version ?? 0),
          index_version: state?.status === 'ok' ? Number(state.highest_version) : null,
          fetched_at: state?.fetched_at ?? null,
          expires_at: state?.expires_at ?? null,
        },
        clock(),
      ),
    };
  }

  async function list() {
    await ensureOfficial();
    const rows = await store.all(
      `SELECT id, kind, name, url, root_key_id, root_public_key, root_fingerprint, enabled, created_by, created_at, updated_at
       FROM registries ORDER BY kind DESC, name ASC`,
      [],
    );
    const out = [];
    for (const row of rows) {
      out.push(shapeRegistry(row, await getState(row.id)));
    }
    return { registries: out };
  }

  async function state(id) {
    await ensureOfficial();
    const row = await getRow(id);
    if (!row) throw new RegistryError('not_found', 'that registry was not found', { reason: 'registry_not_found' });
    return shapeRegistry(row, await getState(id)).state;
  }

  function normalizeUrl(raw) {
    if (typeof raw !== 'string' || raw.trim().length === 0 || raw.length > URL_MAX) {
      throw new RegistryError('bad_input', 'the registry address is not valid', { reason: 'registry_invalid' });
    }
    let parsed;
    try {
      parsed = new URL(raw.trim());
    } catch {
      throw new RegistryError('bad_input', 'the registry address is not valid', { reason: 'registry_invalid' });
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new RegistryError('bad_input', 'the registry address must be https without credentials', {
        reason: 'registry_invalid',
      });
    }
    if (parsed.search || parsed.hash) {
      throw new RegistryError('bad_input', 'the registry address must not carry a query or fragment', {
        reason: 'registry_invalid',
      });
    }
    let href = parsed.href;
    if (!href.endsWith('/')) href += '/';
    if (href.length > URL_MAX) {
      throw new RegistryError('bad_input', 'the registry address is too long', { reason: 'registry_invalid' });
    }
    return href;
  }

  function normalizeName(raw) {
    if (typeof raw !== 'string') {
      throw new RegistryError('bad_input', 'the registry name is not valid', { reason: 'registry_invalid' });
    }
    const name = raw.trim();
    if (name.length < 1 || name.length > NAME_MAX) {
      throw new RegistryError('bad_input', 'the registry name must be 1 to 60 characters', {
        reason: 'registry_invalid',
      });
    }
    return name;
  }

  function normalizeFingerprint(value) {
    return String(value ?? '')
      .replace(/\s+/g, '')
      .toLowerCase();
  }

  async function fetchFour(base) {
    const answers = await Promise.all(
      FILES.map((file) =>
        fetchBytes({
          url: `${base}${file}`,
          maxBytes: file === 'index.json' ? LIMITS.indexBytes : 65_536,
          timeoutMs: 10_000,
        }),
      ),
    );
    return {
      indexBytes: answers[0].bytes,
      indexStatus: answers[0].status,
      indexSig: answers[1].bytes,
      indexSigStatus: answers[1].status,
      certBytes: answers[2].bytes,
      certStatus: answers[2].status,
      certSig: answers[3].bytes,
      certSigStatus: answers[3].status,
    };
  }

  function textOf(bytes) {
    return Buffer.isBuffer(bytes) ? bytes.toString('utf8').trim() : String(bytes).trim();
  }

  async function writeState(tx, id, patch, actor, previousStatus) {
    const columns = [];
    const values = [];
    for (const [key, value] of Object.entries(patch)) {
      columns.push(`${key} = ?`);
      values.push(value);
    }
    values.push(id);
    await tx.run(`UPDATE registry_state SET ${columns.join(', ')} WHERE registry_id = ?`, values);
    if (actor && audit && patch.status !== undefined && patch.status !== previousStatus) {
      await audit.record(tx, {
        actor,
        action: 'registry.refresh',
        target: `registry:${id}`,
        outcome: patch.status === 'ok' ? 'success' : 'failure',
        details: { registry_id: id, status: patch.status, reason: patch.reason ?? null },
      });
    }
  }

  async function refreshOne(id, { actor = null } = {}) {
    await ensureOfficial();
    const registry = await getRow(id);
    if (!registry)
      throw new RegistryError('not_found', 'that registry was not found', { reason: 'registry_not_found' });
    if (registry.enabled !== 1) {
      const current = await getState(id);
      return shapeRegistry(registry, current).state;
    }
    const previous = await getState(id);
    const previousStatus = previous?.status ?? 'never';
    const keysFor =
      registry.kind === 'official'
        ? rootKeys
        : [
            {
              id: registry.root_key_id,
              public_key: registry.root_public_key,
              valid_from: null,
              valid_until: null,
            },
          ];

    let fetched;
    try {
      fetched = await fetchFour(registry.url);
    } catch (error) {
      const code = error instanceof RegistryFetchError ? error.code : 'failed';
      await store.transaction(async (tx) => {
        await writeState(
          tx,
          id,
          {
            status: 'unreachable',
            reason: code,
            last_error: code,
          },
          actor,
          previousStatus,
        );
      });
      return shapeRegistry(registry, await getState(id)).state;
    }

    if (
      fetched.indexStatus !== 200 ||
      fetched.indexSigStatus !== 200 ||
      fetched.certStatus !== 200 ||
      fetched.certSigStatus !== 200
    ) {
      await store.transaction(async (tx) => {
        await writeState(
          tx,
          id,
          {
            status: 'unreachable',
            reason: 'failed',
            last_error: 'non_200',
          },
          actor,
          previousStatus,
        );
      });
      return shapeRegistry(registry, await getState(id)).state;
    }

    const verdict = verifyChain({
      indexBytes: fetched.indexBytes,
      indexSig: textOf(fetched.indexSig),
      certBytes: fetched.certBytes,
      certSig: textOf(fetched.certSig),
      rootKeys: keysFor,
      now: clock(),
      lastVersion: Number(previous?.highest_version ?? 0),
    });

    if (!verdict.ok) {
      await store.transaction(async (tx) => {
        await writeState(
          tx,
          id,
          {
            status: 'refused',
            reason: verdict.reason,
            last_error: verdict.reason,
          },
          actor,
          previousStatus,
        );
      });
      return shapeRegistry(registry, await getState(id)).state;
    }

    const parsed = parseIndex(fetched.indexBytes);
    if (!parsed.ok) {
      await store.transaction(async (tx) => {
        await writeState(
          tx,
          id,
          {
            status: 'refused',
            reason: 'bad_format',
            last_error: 'bad_format',
          },
          actor,
          previousStatus,
        );
      });
      return shapeRegistry(registry, await getState(id)).state;
    }

    const at = nowIso(clock());
    const sha = crypto.createHash('sha256').update(fetched.indexBytes).digest('hex');
    const indexText = fetched.indexBytes.toString('utf8');
    await store.transaction(async (tx) => {
      await writeState(
        tx,
        id,
        {
          status: 'ok',
          reason: null,
          highest_version: verdict.index.version,
          index_sha256: sha,
          index_json: indexText,
          issued_at: verdict.index.issued_at,
          expires_at: verdict.index.expires_at,
          fetched_at: at,
          last_error: null,
        },
        actor,
        previousStatus,
      );
    });
    return shapeRegistry(registry, await getState(id)).state;
  }

  async function refresh(id, opts) {
    return refreshOne(id, opts);
  }

  async function refreshAll({ actor = null } = {}) {
    await ensureOfficial();
    const rows = await store.all(`SELECT id FROM registries WHERE enabled = 1`, []);
    const states = [];
    for (const row of rows) states.push(await refreshOne(row.id, { actor }));
    return { states };
  }

  async function preview({ url, root_public_key, root_key_id }) {
    const base = normalizeUrl(url);
    if (typeof root_public_key !== 'string' || typeof root_key_id !== 'string' || root_key_id.length < 1) {
      throw new RegistryError('bad_input', 'a root key id and public key are required', { reason: 'registry_invalid' });
    }
    let print;
    try {
      print = fingerprint(root_public_key);
    } catch {
      throw new RegistryError('bad_input', 'the root public key is not valid', { reason: 'registry_invalid' });
    }
    let fetched;
    try {
      fetched = await fetchFour(base);
    } catch (error) {
      const code = error instanceof RegistryFetchError ? error.code : 'failed';
      return { ok: false, reason: code, fingerprint: print };
    }
    if (
      fetched.indexStatus !== 200 ||
      fetched.indexSigStatus !== 200 ||
      fetched.certStatus !== 200 ||
      fetched.certSigStatus !== 200
    ) {
      return { ok: false, reason: 'failed', fingerprint: print };
    }
    const verdict = verifyChain({
      indexBytes: fetched.indexBytes,
      indexSig: textOf(fetched.indexSig),
      certBytes: fetched.certBytes,
      certSig: textOf(fetched.certSig),
      rootKeys: [{ id: root_key_id, public_key: root_public_key, valid_from: null, valid_until: null }],
      now: clock(),
      lastVersion: 0,
    });
    if (!verdict.ok) return { ok: false, reason: verdict.reason, fingerprint: print };
    const parsed = parseIndex(fetched.indexBytes);
    if (!parsed.ok) return { ok: false, reason: 'bad_format', fingerprint: print };
    return {
      ok: true,
      fingerprint: print,
      index_version: verdict.index.version,
      plugin_count: verdict.index.plugins.length,
    };
  }

  async function add({ name, url, root_public_key, root_key_id, confirm_fingerprint }, { actor = null } = {}) {
    await ensureOfficial();
    const countRow = await store.get(`SELECT COUNT(*) AS n FROM registries`, []);
    if (Number(countRow?.n ?? 0) >= MAX_REGISTRIES) {
      throw new RegistryError('bad_input', 'at most 20 registries are allowed', { reason: 'registry_invalid' });
    }
    const trimmedName = normalizeName(name);
    const base = normalizeUrl(url);
    const same = await store.get(`SELECT id FROM registries WHERE url = ?`, [base]);
    if (same)
      throw new RegistryError('conflict', 'a registry with that address already exists', { reason: 'registry_exists' });
    let print;
    try {
      print = fingerprint(root_public_key);
    } catch {
      throw new RegistryError('bad_input', 'the root public key is not valid', { reason: 'registry_invalid' });
    }
    if (normalizeFingerprint(confirm_fingerprint) !== normalizeFingerprint(print)) {
      throw new RegistryError('bad_input', 'the fingerprint does not match the entered key', {
        reason: 'fingerprint_mismatch',
      });
    }
    const previewed = await preview({ url: base, root_public_key, root_key_id });
    if (!previewed.ok) {
      throw new RegistryError('bad_input', 'the registry index could not be verified with that key', {
        reason: previewed.reason,
      });
    }
    const id = newId();
    const at = nowIso(clock());
    const createdBy = actor?.id ?? null;
    await store.transaction(async (tx) => {
      await tx.run(
        `INSERT INTO registries (id, kind, name, url, root_key_id, root_public_key, root_fingerprint, enabled, created_by, created_at, updated_at)
         VALUES (?, 'added', ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        [id, trimmedName, base, root_key_id, root_public_key, print, createdBy, at, at],
      );
      await tx.run(
        `INSERT INTO registry_state (registry_id, status, reason, highest_version, index_sha256, index_json, issued_at, expires_at, fetched_at, last_error)
         VALUES (?, 'never', NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL)`,
        [id],
      );
      if (actor && audit) {
        await audit.record(tx, {
          actor,
          action: 'registry.add',
          target: `registry:${id}`,
          outcome: 'success',
          details: { registry_id: id },
        });
      }
    });
    await refreshOne(id, { actor });
    return shapeRegistry(await getRow(id), await getState(id));
  }

  async function update(id, patch, { actor = null } = {}) {
    await ensureOfficial();
    const row = await getRow(id);
    if (!row) throw new RegistryError('not_found', 'that registry was not found', { reason: 'registry_not_found' });
    const next = { ...row };
    if (row.kind === 'official') {
      if (patch.name !== undefined || patch.root_public_key !== undefined || patch.root_key_id !== undefined) {
        throw new RegistryError('bad_input', 'the official registry only accepts enabled and url changes', {
          reason: 'registry_invalid',
        });
      }
      if (patch.url !== undefined) next.url = normalizeUrl(patch.url);
      if (patch.enabled !== undefined) next.enabled = patch.enabled ? 1 : 0;
    } else {
      if (patch.name !== undefined) next.name = normalizeName(patch.name);
      if (patch.url !== undefined) next.url = normalizeUrl(patch.url);
      if (patch.enabled !== undefined) next.enabled = patch.enabled ? 1 : 0;
    }
    const at = nowIso(clock());
    await store.transaction(async (tx) => {
      await tx.run(`UPDATE registries SET name = ?, url = ?, enabled = ?, updated_at = ? WHERE id = ?`, [
        next.name,
        next.url,
        next.enabled,
        at,
        id,
      ]);
      if (actor && audit) {
        await audit.record(tx, {
          actor,
          action: 'registry.update',
          target: `registry:${id}`,
          outcome: 'success',
          details: { registry_id: id },
        });
      }
    });
    return shapeRegistry(await getRow(id), await getState(id));
  }

  async function remove(id, { actor = null } = {}) {
    await ensureOfficial();
    const row = await getRow(id);
    if (!row) throw new RegistryError('not_found', 'that registry was not found', { reason: 'registry_not_found' });
    if (row.kind === 'official') {
      throw new RegistryError('conflict', 'the official registry cannot be removed', { reason: 'official_registry' });
    }
    await store.transaction(async (tx) => {
      await tx.run(`DELETE FROM registry_state WHERE registry_id = ?`, [id]);
      await tx.run(`DELETE FROM registries WHERE id = ?`, [id]);
      if (actor && audit) {
        await audit.record(tx, {
          actor,
          action: 'registry.remove',
          target: `registry:${id}`,
          outcome: 'success',
          details: { registry_id: id },
        });
      }
    });
    return { ok: true };
  }

  function blobUrl(registry, sha256) {
    if (!HASH.test(String(sha256 ?? ''))) {
      throw new RegistryError('bad_input', 'a blob hash must be 64 lowercase hex characters', {
        reason: 'registry_invalid',
      });
    }
    const base = typeof registry === 'string' ? registry : registry?.url;
    if (typeof base !== 'string' || !base.startsWith('https://')) {
      throw new RegistryError('bad_input', 'the registry address is not valid', { reason: 'registry_invalid' });
    }
    return `${base.endsWith('/') ? base : `${base}/`}blobs/${sha256}`;
  }

  /**
   * Parsed last verified index, or null.
   * By default only a fresh `ok` index is returned. Pass `{ allowStale: true }` to read the
   * last good bytes even when the registry is unreachable, refused, or the index has expired
   * (revocation sweeps keep applying the last verified list).
   */
  async function indexFor(id, { allowStale = false } = {}) {
    await ensureOfficial();
    const stateRow = await getState(id);
    if (!stateRow?.index_json) return null;
    if (!allowStale) {
      if (stateRow.status !== 'ok') return null;
      if (stateRow.expires_at && Date.parse(stateRow.expires_at) <= clock().getTime()) return null;
    }
    try {
      return JSON.parse(stateRow.index_json);
    } catch {
      return null;
    }
  }

  function installedMap() {
    const loader = getLoader();
    const api = loader?.core ?? loader;
    /** @type {Map<string, { version: string, replaceable: boolean }>} */
    const map = new Map();
    if (!api || typeof api.list !== 'function') return map;
    for (const item of api.list()) {
      const manifest = api.manifestOf?.(item.name) ?? null;
      const version = manifest?.version ?? item.version ?? null;
      if (!version) continue;
      // Built-in official image plugins must not look replaceable from the directory.
      if (item.trust === 'official' && (item.source === 'image' || item.source === 'builtin')) continue;
      map.set(item.name, { version, replaceable: true });
    }
    return map;
  }

  async function directory(query = {}) {
    await ensureOfficial();
    const listed = await list();
    /** @type {Map<string, any>} */
    const indexes = new Map();
    for (const registry of listed.registries) {
      const index = await indexFor(registry.id);
      if (index) indexes.set(registry.id, index);
    }
    return buildDirectory({
      registries: listed.registries.map((registry) => ({
        id: registry.id,
        kind: registry.kind,
        enabled: registry.enabled,
        state: registry.state,
      })),
      indexes,
      sdkVersion,
      installed: installedMap(),
      now: clock(),
      search: query.search,
      type: query.type,
      limit: query.limit,
    });
  }

  return {
    list,
    ensureOfficial,
    add,
    preview,
    update,
    remove,
    refresh,
    refreshAll,
    directory,
    indexFor,
    blobUrl,
    state,
  };
}
