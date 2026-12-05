// Build once per slot, restore by cloning the template database and copying the data directory.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropDatabase, openSlot } from '../database/pg-slot.mjs';
import { makeCommerceInstance } from '../worker/helpers.mjs';
import { assertSlotName, templateNameFor } from './pg-slots.mjs';

const adminUrl = () => process.env.PG_TEST_URL ?? '';
const withDatabase = (url, name) => {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
};
const adminConnection = () => ({
  runtime_url: adminUrl(),
  owner_url: adminUrl(),
  pooled: false,
  tls_mode: 'plain-local',
  local: true,
});

/** @type {Map<string, Set<number>>} */
const ownedPids = new Map();

function notePid(slot, pid) {
  if (!ownedPids.has(slot)) ownedPids.set(slot, new Set());
  ownedPids.get(slot).add(Number(pid));
}

export function pidsFor(slot) {
  return [...(ownedPids.get(slot) ?? [])];
}

export function clearOwned(slot) {
  ownedPids.delete(slot);
}

async function adminQuery(slotHandle, sql, params = [], mode = 'run') {
  return slotHandle.call('query', {
    connection: adminConnection(),
    role: 'owner',
    sql,
    params,
    mode,
  });
}

async function trackBackend(slotHandle, slot) {
  const found = await adminQuery(slotHandle, 'SELECT pg_backend_pid() AS pid', [], 'one');
  const pid = found.rows?.[0]?.pid;
  if (pid !== undefined) notePid(slot, pid);
}

function walkFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  walk(root);
  return out.sort();
}

export function checksumDirectory(dir) {
  const hash = crypto.createHash('sha256');
  for (const file of walkFiles(dir)) {
    const rel = path.relative(dir, file).split(path.sep).join('/');
    hash.update(rel);
    hash.update('\0');
    hash.update(fs.readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function verifySnapshot(snapshotDir) {
  const metaPath = path.join(snapshotDir, '..', `${path.basename(snapshotDir)}.sha256`);
  const alt = path.join(path.dirname(snapshotDir), 'snapshot.sha256');
  const file = fs.existsSync(metaPath) ? metaPath : alt;
  if (!fs.existsSync(file)) throw new Error('snapshot checksum file is missing');
  const expected = fs.readFileSync(file, 'utf8').trim();
  const actual = checksumDirectory(snapshotDir);
  if (actual !== expected) throw new Error(`snapshot checksum mismatch (corrupt or tampered): ${actual}`);
  return actual;
}

function writeChecksum(snapshotDir) {
  const sum = checksumDirectory(snapshotDir);
  fs.writeFileSync(path.join(path.dirname(snapshotDir), 'snapshot.sha256'), `${sum}\n`);
  return sum;
}

function shareImage(source, target) {
  fs.rmSync(target, { recursive: true, force: true });
  try {
    fs.symlinkSync(source, target, 'dir');
    return 'symlink';
  } catch {
    try {
      fs.cpSync(source, target, { recursive: true });
      return 'copy';
    } catch (error) {
      throw new Error(`could not share image folder: ${error?.message ?? error}`);
    }
  }
}

export function slotConnection(slot) {
  assertSlotName(slot);
  const url = withDatabase(adminUrl(), slot);
  return {
    runtime_url: url,
    owner_url: url,
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };
}

/** @type {Map<string, Promise<{ template: string, snapshotDir: string, imageDir: string, dataDir: string, connection: object, admin: object, masterKey: string }>>} */
const built = new Map();

export async function buildSnapshot({ slot, root, t, force = false, asFreshCompare = false }) {
  assertSlotName(slot);
  const template = asFreshCompare ? templateNameFor(slot) : templateNameFor(slot);
  const key = `${slot}:${template}:${root}`;
  if (!force && built.has(key)) return built.get(key);

  const work = (async () => {
    const hooks = [];
    const fakeT = t ?? {
      after(fn) {
        hooks.push(fn);
      },
    };
    // Cutover into the fixed slot name so the sealed boot URL matches restores.
    const instance = await makeCommerceInstance(fakeT, { databaseName: slot, keepDatabase: true });
    const closer = await openSlot();
    try {
      await trackBackend(closer, slot);
      await adminQuery(
        closer,
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ? AND pid <> pg_backend_pid()`,
        [slot],
        'all',
      ).catch(() => undefined);
      await dropDatabase(closer, template);
      await adminQuery(closer, `CREATE DATABASE "${template}" TEMPLATE "${slot}"`);
    } finally {
      await closer.close().catch(() => {});
    }

    const snapshotDir = path.join(root, 'snapshot-data');
    fs.rmSync(snapshotDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(snapshotDir), { recursive: true });
    fs.cpSync(instance.dataDir, snapshotDir, { recursive: true });
    const imageDir = path.join(root, 'shared-image');
    fs.rmSync(imageDir, { recursive: true, force: true });
    fs.cpSync(instance.imageDir, imageDir, { recursive: true });
    writeChecksum(snapshotDir);

    if (t && hooks.length) {
      for (const fn of hooks) t.after?.(fn);
    }

    return {
      template,
      snapshotDir,
      imageDir,
      dataDir: instance.dataDir,
      connection: instance.connection,
      admin: instance.admin,
      masterKey: instance.masterKey,
      env: instance.env,
    };
  })();

  if (!force) built.set(key, work);
  else built.set(key, work);
  return work;
}

export async function restoreSlot({ slot, template, snapshotDir, dataDir, imageDir, owned }) {
  assertSlotName(slot);
  verifySnapshot(snapshotDir);
  const handle = await openSlot();
  try {
    await trackBackend(handle, slot);
    const pids = owned?.pidsFor?.(slot) ?? pidsFor(slot);
    for (const pid of pids) {
      await adminQuery(handle, 'SELECT pg_terminate_backend(?)', [pid], 'run').catch(() => undefined);
    }
    // Also end any other backends on this slot (kernel pools are not in the owned set).
    await adminQuery(
      handle,
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ? AND pid <> pg_backend_pid()`,
      [slot],
      'all',
    ).catch(() => undefined);
    // Drop plain first; forced only as fallback.
    const soft = await adminQuery(handle, `DROP DATABASE IF EXISTS "${slot}"`)
      .then(() => true)
      .catch(() => false);
    if (!soft) {
      await adminQuery(handle, `DROP DATABASE IF EXISTS "${slot}" WITH (FORCE)`).catch(() => undefined);
    }
    await adminQuery(handle, `CREATE DATABASE "${slot}" TEMPLATE "${template}"`);
    clearOwned(slot);
  } finally {
    await handle.close().catch(() => {});
  }

  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  fs.cpSync(snapshotDir, dataDir, { recursive: true });
  // Point plugins at a shared image folder.
  const localImage = path.join(dataDir, 'image');
  if (imageDir) shareImage(imageDir, localImage);
  const listPath = path.join(dataDir, 'plugins.json');
  if (fs.existsSync(listPath)) {
    const list = JSON.parse(fs.readFileSync(listPath, 'utf8')).map((entry) => ({
      ...entry,
      dir: path.join(localImage, path.basename(entry.dir)),
    }));
    fs.writeFileSync(listPath, `${JSON.stringify(list, null, 2)}\n`);
  }
  // Rewrite sealed boot connection is already bound to the template name; for a slot clone the
  // sealed URL must target the slot database. The cutover boot record seals the URL at migrate
  // time; re-pointing owner/runtime env is done by the adapter via slotConnection(slot).
  return { connection: slotConnection(slot), dataDir };
}

export async function dumpInstance({ dataDir, connection }) {
  const bootPath = path.join(dataDir, 'system.db');
  const plugins = fs.existsSync(path.join(dataDir, 'plugins.json'))
    ? JSON.parse(fs.readFileSync(path.join(dataDir, 'plugins.json'), 'utf8'))
    : [];
  const handle = await openSlot();
  let epoch = [];
  let leases = [];
  try {
    const conn = connection ?? adminConnection();
    epoch = (
      await handle
        .call('query', {
          connection: conn,
          role: 'owner',
          sql: `SELECT name, value FROM kv_meta WHERE name LIKE 'epoch%' OR name LIKE '%epoch%' ORDER BY name`,
          params: [],
          mode: 'all',
        })
        .catch(() => ({ rows: [] }))
    ).rows;
    leases = (
      await handle
        .call('query', {
          connection: conn,
          role: 'owner',
          sql: `SELECT name, owner FROM lock_leases ORDER BY name, owner`,
          params: [],
          mode: 'all',
        })
        .catch(() => ({ rows: [] }))
    ).rows;
  } finally {
    await handle.close().catch(() => {});
  }
  return {
    hasSystemDb: fs.existsSync(bootPath),
    plugins: plugins.map((p) => ({ name: p.name, enabled: p.enabled, trust: p.trust })),
    epoch,
    leases,
  };
}

export function normalizeDump(dump) {
  return {
    hasSystemDb: dump.hasSystemDb,
    plugins: [...(dump.plugins ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1)),
    epoch: dump.epoch ?? [],
    leases: (dump.leases ?? []).map((row) => ({ name: row.name, owner: row.owner })),
  };
}

export function tempSnapshotRoot(prefix = 'conf-snap-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
