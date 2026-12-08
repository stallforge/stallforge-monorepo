// Diagnostics for an installation. It reads the configuration, the data folder, the system store, the plugin folders and the
// clock; it never starts the server, never applies a migration and never prints a secret. A failed check makes the command exit non-zero.
import fs from 'node:fs';
import path from 'node:path';
import { SDK_VERSION } from '#sdk';
import { cookieModeFor } from '../auth/cookies.mjs';
import { childPathStatus, createUnreviewedGate } from '../child/gate.mjs';
import { ConfigError, loadConfig } from '../config/index.mjs';
import { createBootCall } from '../database/boot-call.mjs';
import { peekBoot } from '../database/boot-decision.mjs';
import { defaultImageDir } from '../kernel/image-dir.mjs';
import { defaultImagePinsFile, readImagePins } from '../kernel/image-pins.mjs';
import { checkSdkRange, readBundle, readManifest, scanBundle } from '../loader/bundle.mjs';
import { readPluginList } from '../loader/list.mjs';
import { redact } from '../log/redact.mjs';
import { loadRootKeys } from '../registry/root.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';
import { assessNode } from '../runtime/node-policy.mjs';
import { resolveKeyring } from '../secrets/keyring.mjs';
import { createVault } from '../secrets/vault.mjs';
import { createSettings } from '../settings/settings.mjs';
import { openConnection, readConnection } from '../store/boot-connection.mjs';
import { checksumOf, loadCoreMigrations, openSystemStore, readBootRecord } from '../store/index.mjs';
import { checkDeployment } from './deployment-checks.mjs';

const line = (id, status, message) => ({ id, status, message });
/** @param {unknown} error */
const reasonOf = (error) => {
  const err = /** @type {{ message?: string }} */ (error);
  return err?.message ?? String(error);
};
const named = (name, text) => (text.includes(name) ? text : `plugin ${name}: ${text}`);

export async function checkClock({
  wall = () => Date.now(),
  mono = () => performance.now(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  sampleMs = 200,
} = {}) {
  const w0 = wall();
  const m0 = mono();
  await wait(sampleMs);
  const skew = Math.abs(wall() - w0 - (mono() - m0));
  const text = `the wall clock differs from the monotonic clock by ${Math.round(skew)} ms over a ${sampleMs} ms sample`;
  if (skew > 500) return line('clock', 'fail', text);
  return line(
    'clock',
    skew > 50 ? 'warn' : 'ok',
    skew > 50 ? text : `wall and monotonic clocks agree (${Math.round(skew)} ms difference)`,
  );
}

function checkDataDir(paths) {
  if (fs.existsSync(paths.dataDir)) {
    const probe = path.join(paths.dataDir, `.doctor-${process.pid}-${Date.now()}`);
    try {
      fs.writeFileSync(probe, 'x');
      fs.rmSync(probe);
      return line('data-dir', 'ok', `${paths.dataDir} is writable`);
    } catch (error) {
      const err = /** @type {{ code?: string }} */ (error);
      return line('data-dir', 'fail', `${paths.dataDir} is not writable (${err.code ?? 'error'})`);
    }
  }
  const parent = path.dirname(paths.dataDir);
  try {
    fs.accessSync(parent, fs.constants.W_OK);
    return line('data-dir', 'ok', `${paths.dataDir} does not exist yet; the first start creates it`);
  } catch {
    return line('data-dir', 'fail', `${paths.dataDir} does not exist and ${parent} is not writable`);
  }
}

export function checkRegistryRootKey(loadKeys = loadRootKeys) {
  try {
    const keys = loadKeys();
    if (!Array.isArray(keys) || keys.length === 0) {
      return line('registry_root_key', 'warn', 'no root key is embedded, so the official registry is refused');
    }
    return line(
      'registry_root_key',
      'ok',
      `${keys.length} root key${keys.length === 1 ? '' : 's'} embedded for the official registry`,
    );
  } catch {
    return line('registry_root_key', 'fail', 'root-keys.json is malformed');
  }
}

async function checkMigrations(store, out) {
  try {
    const applied = await store.all('SELECT id, checksum FROM schema_migrations WHERE namespace = ? ORDER BY id', [
      'core',
    ]);
    const files = new Map(loadCoreMigrations().steps.map((step) => [step.id, step]));
    const problems = [];
    for (const row of applied) {
      const step = files.get(row.id);
      if (step === undefined) problems.push(`applied step ${row.id} has no file in this version`);
      else if (checksumOf(step.sql) !== row.checksum) problems.push(`applied step ${row.id} was changed after it ran`);
    }
    if (problems.length > 0) {
      out.push(line('migrations', 'fail', problems.join('; ')));
      return;
    }
    const done = new Set(applied.map((row) => row.id));
    const pending = [...files.keys()].filter((id) => !done.has(id));
    out.push(
      pending.length === 0
        ? line('migrations', 'ok', `${applied.length} core steps applied, none pending`)
        : line(
            'migrations',
            'warn',
            `${pending.length} core steps are pending (${pending.join(', ')}); the next start or the migrate command applies them`,
          ),
    );
    const record = await readBootRecord(store);
    if (record === null) out.push(line('boot-record', 'fail', 'the system store has no boot record'));
    else if (record.provider !== 'sqlite' || record.state !== 'active')
      out.push(
        line(
          'boot-record',
          'fail',
          `the boot record says ${record.provider} in state ${record.state}; this build serves only sqlite in state active`,
        ),
      );
    else out.push(line('boot-record', 'ok', `provider sqlite, generation ${record.generation}, state active`));
  } catch (error) {
    out.push(line('migrations', 'fail', `the migration ledger cannot be read: ${reasonOf(error)}`));
  }
}

async function checkKey(config, store, out) {
  let keyring;
  try {
    keyring = await resolveKeyring({
      masterKey: config.masterKey,
      masterKeyPrevious: config.masterKeyPrevious,
      dataDir: config.paths.dataDir,
      firstInstall: false,
    });
  } catch (error) {
    out.push(line('master-key', 'fail', reasonOf(error)));
    return;
  }
  if (store !== null) {
    try {
      await createVault({ keyring }).assertReadable(store);
    } catch (error) {
      out.push(line('master-key', 'fail', `stored secrets cannot be read: ${reasonOf(error)}`));
      return;
    }
  }
  if (keyring.size === 0) {
    out.push(
      store === null
        ? line('master-key', 'ok', 'no key yet; the first start generates one')
        : line(
            'master-key',
            'warn',
            'no master key is available; nothing encrypted is stored yet, but the next secret needs one',
          ),
    );
    return;
  }
  out.push(
    line(
      'master-key',
      'ok',
      `${keyring.size} key${keyring.size === 1 ? '' : 's'} available, the active key id is ${keyring.activeId}`,
    ),
  );
}

const PG_CHECK_IDS = [
  'database-reachable',
  'database-version',
  'database-roles',
  'database-generation',
  'database-pin',
];

/** Safe doctor message: never include host, user, or URL fragments. */
function safeDbMessage(text) {
  const redacted = redact({ message: String(text ?? '') });
  return String(redacted.message ?? 'database check failed')
    .replace(/postgres(ql)?:\/\/\S+/gi, '[redacted]')
    .replace(/\b[\w.-]+:\d{2,5}\b/g, '[redacted]');
}

/**
 * Five postgres facts when the boot record says the active database is PostgreSQL.
 * On SQLite every id is reported not applicable. Never writes; short timeout.
 * @param {any} config
 * @param {any} store
 * @param {any[]} out
 * @param {{ imageDir?: string | null, timeoutMs?: number }} [options]
 */
export async function checkDatabasePostgres(config, store, out, { imageDir = null, timeoutMs = 5_000 } = {}) {
  const na = (id, why) => out.push(line(id, 'ok', `not applicable: ${why}`));
  if (store === null) {
    for (const id of PG_CHECK_IDS) na(id, 'no system store yet');
    return;
  }
  let record;
  try {
    record = (await peekBoot(store)) ?? (await readBootRecord(store));
  } catch (error) {
    for (const id of PG_CHECK_IDS) out.push(line(id, 'warn', safeDbMessage(reasonOf(error))));
    return;
  }
  if (record?.provider !== 'postgres' || record?.state !== 'active') {
    for (const id of PG_CHECK_IDS) na(id, 'active database is not PostgreSQL');
    return;
  }
  /** @type {any} */
  let boot = null;
  try {
    const row = await readConnection(store, 'active');
    if (row === null) {
      out.push(line('database-reachable', 'fail', 'the active PostgreSQL connection is missing'));
      for (const id of PG_CHECK_IDS.slice(1)) out.push(line(id, 'fail', 'no connection to check'));
      return;
    }
    const keyring = await resolveKeyring({
      masterKey: config.masterKey,
      masterKeyPrevious: config.masterKeyPrevious,
      dataDir: config.paths.dataDir,
      firstInstall: false,
    });
    const connection = openConnection({ keyring, sealed: row.sealed });
    const pinsRead = readImagePins(defaultImagePinsFile());
    const pins = pinsRead?.pins ?? null;
    const resolvedImageDir = imageDir ?? defaultImageDir();
    if (typeof resolvedImageDir !== 'string' || resolvedImageDir === '') {
      out.push(line('database-reachable', 'fail', 'the database plugin image directory is missing'));
      for (const id of PG_CHECK_IDS.slice(1)) out.push(line(id, 'fail', 'no image directory to check'));
      return;
    }
    boot = await createBootCall({
      imageDir: resolvedImageDir,
      pins: null,
      plugin: row.plugin ?? 'database-postgres',
    });
    const withTimeout = (promise) =>
      Promise.race([
        promise,
        new Promise((_, reject) => {
          const timer = setTimeout(
            () => reject(Object.assign(new Error('database check timed out'), { code: 'timeout' })),
            timeoutMs,
          );
          timer.unref?.();
        }),
      ]);
    try {
      await withTimeout(boot.call('ping', { connection, role: 'owner' }));
      out.push(line('database-reachable', 'ok', 'the database answered ping'));
    } catch (error) {
      out.push(line('database-reachable', 'fail', safeDbMessage(reasonOf(error))));
      for (const id of PG_CHECK_IDS.slice(1)) out.push(line(id, 'fail', 'unreachable'));
      return;
    }
    try {
      const version = await withTimeout(
        boot.call('query', {
          connection,
          role: 'owner',
          sql: 'SHOW server_version',
          params: [],
          mode: 'one',
        }),
      );
      const text = String(version?.rows?.[0]?.server_version ?? version?.server_version ?? '');
      const major = Number.parseInt(text, 10);
      out.push(
        line(
          'database-version',
          Number.isFinite(major) ? 'ok' : 'warn',
          Number.isFinite(major) ? `PostgreSQL major ${major}` : 'server version could not be read',
        ),
      );
    } catch (error) {
      out.push(line('database-version', 'fail', safeDbMessage(reasonOf(error))));
    }
    try {
      const roles = await withTimeout(
        boot.call('query', {
          connection,
          role: 'runtime',
          sql: `SELECT current_user AS name, rolsuper, rolbypassrls
                FROM pg_roles WHERE rolname = current_user`,
          params: [],
          mode: 'one',
        }),
      );
      const roleRow = roles?.rows?.[0] ?? roles;
      if (roleRow?.rolsuper === true || roleRow?.rolbypassrls === true) {
        out.push(line('database-roles', 'fail', 'the runtime role is too strong (superuser or bypass rls)'));
      } else {
        out.push(line('database-roles', 'ok', 'the runtime role is not a superuser and cannot bypass rls'));
      }
    } catch (error) {
      out.push(line('database-roles', 'fail', safeDbMessage(reasonOf(error))));
    }
    try {
      const generation = await withTimeout(
        boot.call('query', {
          connection,
          role: 'owner',
          sql: 'SELECT generation FROM system_generation WHERE id = 1',
          params: [],
          mode: 'one',
        }),
      );
      const dbGen = Number(generation?.rows?.[0]?.generation ?? generation?.generation);
      const volumeGen = Number(record.generation);
      if (!Number.isFinite(dbGen)) out.push(line('database-generation', 'fail', 'generation row is missing'));
      else if (dbGen < volumeGen)
        out.push(line('database-generation', 'fail', 'database generation is older than this volume'));
      else out.push(line('database-generation', 'ok', `generation ${dbGen} matches the volume`));
    } catch (error) {
      out.push(line('database-generation', 'fail', safeDbMessage(reasonOf(error))));
    }
    try {
      const pin = pins?.get?.(row.plugin ?? 'database-postgres') ?? pins?.get?.('database-postgres');
      if (!pin) {
        out.push(line('database-pin', 'ok', 'no image pin file; bundle hash was not compared'));
      } else if (boot.sha256 !== pin) {
        out.push(line('database-pin', 'fail', 'the database plugin bundle hash does not match the image pin'));
      } else {
        out.push(line('database-pin', 'ok', 'database plugin bundle matches the image pin'));
      }
    } catch (error) {
      out.push(line('database-pin', 'fail', safeDbMessage(reasonOf(error))));
    }
  } catch (error) {
    for (const id of PG_CHECK_IDS) {
      if (!out.some((item) => item.id === id)) out.push(line(id, 'fail', safeDbMessage(reasonOf(error))));
    }
  } finally {
    await boot?.close?.().catch(() => undefined);
  }
}

async function checkUnreviewedPlugins({ node, store, config, imageDir }) {
  let allowed = false;
  try {
    if (store !== null) {
      const gate = createUnreviewedGate({
        store,
        settings: createSettings({ audit: null, vault: null }),
        version: node.version,
      });
      allowed = (await gate.status()).setting_on;
    }
  } catch (error) {
    return line(
      'unreviewed-plugins',
      'warn',
      `the instance setting for unreviewed plugins could not be read: ${reasonOf(error)}`,
    );
  }
  const listed = readPluginList(config.paths.pluginList, { pluginsDir: config.paths.plugins, imageDir });
  const unreviewed = listed.entries
    .filter((entry) => entry.trust === 'unreviewed' && entry.enabled)
    .map((entry) => entry.name);
  const status = childPathStatus({ version: node.version, allowed });
  if (status.reason === 'node_too_old') {
    const why = `unreviewed plugins are refused on Node ${node.version}: the child process runs with network access denied by the Node permission model, which needs Node ${status.node_min} or later. Run the image on Node 26 to use them; official and reviewed plugins are not affected`;
    if (unreviewed.length > 0)
      return line('unreviewed-plugins', 'fail', `${why}. These listed plugins cannot load: ${unreviewed.join(', ')}`);
    return line(
      'unreviewed-plugins',
      allowed ? 'warn' : 'ok',
      allowed ? `${why}. The setting is on and has no effect` : why,
    );
  }
  if (!status.setting_on)
    return line(
      'unreviewed-plugins',
      unreviewed.length > 0 ? 'warn' : 'ok',
      unreviewed.length > 0
        ? `the setting is off, so these listed plugins are refused at start: ${unreviewed.join(', ')}`
        : 'unreviewed plugins are off (the instance setting is off)',
    );
  return line(
    'unreviewed-plugins',
    'ok',
    `unreviewed plugins are allowed on Node ${node.version}${unreviewed.length > 0 ? `; listed: ${unreviewed.join(', ')}` : ''}`,
  );
}

async function checkPlugins(config, store, imageDir, out) {
  const listed = readPluginList(config.paths.pluginList, { pluginsDir: config.paths.plugins, imageDir });
  if (listed.fatal) {
    out.push(line('plugin-list', 'fail', listed.problems.map((item) => item.message).join('; ')));
    return;
  }
  for (const problem of listed.problems) out.push(line('plugin-list', 'warn', problem.message));
  const enabled = listed.entries.filter((entry) => entry.enabled);
  if (enabled.length === 0) out.push(line('plugins', 'ok', 'no plugin is listed and enabled'));
  for (const entry of enabled) {
    try {
      // Unreviewed plugins are reported by checkUnreviewedPlugins; skip them here.
      if (entry.trust === 'unreviewed') continue;
      const { manifest, manifestBytes } = readManifest(entry);
      checkSdkRange(entry, manifest, SDK_VERSION);
      const { source } = readBundle(entry, manifest, manifestBytes);
      scanBundle(entry, manifest, source);
      out.push(
        line(
          `plugin:${entry.name}`,
          'ok',
          `plugin ${entry.name} ${manifest.version} is compatible with SDK ${SDK_VERSION}`,
        ),
      );
    } catch (error) {
      out.push(line(`plugin:${entry.name}`, 'fail', named(entry.name, reasonOf(error))));
    }
  }
  if (store === null) return;
  let rows = [];
  try {
    rows = await store.all('SELECT name, state, reason_code, reason FROM plugin_registry ORDER BY name');
  } catch {
    rows = [];
  }
  for (const row of rows) {
    const why = `${row.reason_code ?? 'no code'}${row.reason ? `: ${row.reason}` : ''}`;
    if (row.state === 'refused') out.push(line(`state:${row.name}`, 'fail', named(row.name, `is refused (${why})`)));
    else if (row.state === 'deactivated' || row.state === 'awaiting_approval') {
      const hint = row.reason_code === 'breaker' ? '; restart the server to try it again' : '';
      out.push(line(`state:${row.name}`, 'warn', named(row.name, `is ${row.state} (${why})${hint}`)));
    }
  }
}

async function checkDatabaseTls(config, store, out) {
  if (store === null) {
    out.push(line('database-tls', 'ok', 'no system store yet'));
    return;
  }
  try {
    const row = await readConnection(store, 'active');
    if (row === null) {
      out.push(line('database-tls', 'ok', 'no active database connection is stored'));
      return;
    }
    const keyring = await resolveKeyring({
      masterKey: config.masterKey,
      masterKeyPrevious: config.masterKeyPrevious,
      dataDir: config.paths.dataDir,
      firstInstall: false,
    });
    const descriptor = openConnection({ keyring, sealed: row.sealed });
    if (descriptor?.tls_mode === 'encrypted-unverified') {
      out.push(
        line(
          'database-tls',
          'warn',
          'the active database connection uses encrypted-unverified; certificate identity is not checked',
        ),
      );
      return;
    }
    out.push(line('database-tls', 'ok', `tls mode ${descriptor?.tls_mode ?? 'unknown'}`));
  } catch (error) {
    out.push(line('database-tls', 'warn', `database TLS could not be checked: ${reasonOf(error)}`));
  }
}

export async function runDoctor({
  env = process.env,
  node = assessNode(),
  imageDir = defaultImageDir(),
  clock = {},
  config: providedConfig = undefined,
  store: providedStore = undefined,
  loader: _loader = undefined,
  deployment = {},
} = {}) {
  const checks = [];
  const disabled = [...node.disabled];
  checks.push(
    line(
      'node',
      node.supported ? 'ok' : 'fail',
      `${node.runtime} ${node.version}${node.supported ? '' : ' is not supported'}${node.notes?.length ? ` (${node.notes.join('; ')})` : ''}`,
    ),
  );
  const finish = () => {
    const failed = checks.filter((item) => item.status === 'fail');
    const exitCode =
      failed.length === 0 ? EXIT.ok : failed.some((item) => item.id === 'config') ? EXIT.config : EXIT.failure;
    return {
      node: { runtime: node.runtime, version: node.version, supported: node.supported },
      disabled,
      checks,
      exitCode,
    };
  };
  let config;
  if (providedConfig !== undefined && providedConfig !== null) {
    config = providedConfig;
    checks.push(line('config', 'ok', 'every setting is valid'));
  } else {
    try {
      config = loadConfig(env);
      checks.push(line('config', 'ok', 'every setting is valid'));
    } catch (error) {
      checks.push(
        line(
          'config',
          'fail',
          error instanceof ConfigError
            ? error.problems.map((item) => `${item.variable}: ${item.rule}`).join('; ')
            : reasonOf(error),
        ),
      );
      return finish();
    }
  }
  checks.push(checkDataDir(config.paths));
  checks.push(checkRegistryRootKey());
  let store = /** @type {any} */ (null);
  let openedStore = false;
  if (providedStore !== undefined && providedStore !== null) {
    store = providedStore;
    checks.push(line('store', 'ok', `${store.info?.engine ?? 'store'} already open`));
    try {
      await checkMigrations(store, checks);
    } catch (error) {
      checks.push(line('migrations', 'fail', reasonOf(error)));
    }
  } else if (!fs.existsSync(config.paths.systemDb)) {
    checks.push(
      line('store', 'ok', 'there is no system store yet; the first start creates it'),
      line('migrations', 'ok', 'nothing applied yet'),
    );
  } else {
    try {
      store = await openSystemStore({ dataDir: config.paths.dataDir });
      openedStore = true;
      checks.push(line('store', 'ok', `${store.info.engine} ${store.info.version} at ${config.paths.systemDb}`));
      await checkMigrations(store, checks);
    } catch (error) {
      checks.push(line('store', 'fail', `the system store cannot be opened: ${reasonOf(error)}`));
      store = null;
    }
  }
  checks.push(await checkUnreviewedPlugins({ node, store, config, imageDir }));
  try {
    await checkKey(config, store, checks);
    await checkDatabaseTls(config, store, checks);
    await checkDatabasePostgres(config, store, checks, { imageDir });
    await checkPlugins(config, store, imageDir, checks);
  } finally {
    if (openedStore && store !== null) await store.close();
  }
  checks.push(
    cookieModeFor(config.publicUrl)
      ? line('cookie-mode', 'ok', 'cookie sessions are available for the public URL')
      : line(
          'cookie-mode',
          'warn',
          'cookie sessions are off (no https or localhost public URL); sign-in answers with bearer tokens only',
        ),
  );
  checks.push(...(await checkDeployment(config, { env, ...deployment })));
  checks.push(await checkClock(clock));
  return finish();
}

export function formatReport(report) {
  const lines = [`runtime: ${report.node.runtime} ${report.node.version}`];
  for (const item of report.disabled) lines.push(`disabled: ${item.feature}: ${item.reason}`);
  for (const item of report.checks) lines.push(`${item.status.padEnd(4)} ${item.id}: ${item.message}`);
  const failed = report.checks.filter((item) => item.status === 'fail').length;
  lines.push(failed === 0 ? 'doctor: no failed check' : `doctor: ${failed} failed check${failed === 1 ? '' : 's'}`);
  return `${lines.join('\n')}\n`;
}
