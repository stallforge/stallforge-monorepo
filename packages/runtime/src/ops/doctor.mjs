// Diagnostics for an installation. It reads the configuration, the data folder, the system store, the plugin folders and the
// clock; it never starts the server, never applies a migration and never prints a secret. A failed check makes the command exit non-zero.
import fs from 'node:fs';
import path from 'node:path';
import { SDK_VERSION } from '#sdk';
import { cookieModeFor } from '../auth/cookies.mjs';
import { ConfigError, loadConfig } from '../config/index.mjs';
import { defaultImageDir } from '../kernel/image-dir.mjs';
import { checkSdkRange, readBundle, readManifest, scanBundle } from '../loader/bundle.mjs';
import { readPluginList } from '../loader/list.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';
import { assessNode } from '../runtime/node-policy.mjs';
import { resolveKeyring } from '../secrets/keyring.mjs';
import { createVault } from '../secrets/vault.mjs';
import { openConnection, readConnection } from '../store/boot-connection.mjs';
import { checksumOf, loadCoreMigrations, openSystemStore, readBootRecord } from '../store/index.mjs';

export const CHILD_PROCESS_FEATURE = 'child-process plugin path';
export const CHILD_PROCESS_REASON =
  'unavailable in this version: the process transport is not built, so unreviewed plugins are refused (a later version also needs Node 25 or later)';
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
      if (entry.trust === 'unreviewed')
        throw new Error(`plugin ${entry.name}: trust unreviewed is refused in this version`);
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
} = {}) {
  const checks = [];
  const disabled = [...node.disabled];
  if (!disabled.some((item) => item.feature.includes('child-process')))
    disabled.push({ feature: CHILD_PROCESS_FEATURE, reason: CHILD_PROCESS_REASON });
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
  if (config.allowUnreviewedPlugins)
    checks.push(
      line(
        'allow-unreviewed-plugins',
        'fail',
        'the setting is true but the child-process path does not exist in this version; unreviewed plugins are refused whatever the value',
      ),
    );
  checks.push(checkDataDir(config.paths));
  let store = /** @type {any} */ (null);
  if (!fs.existsSync(config.paths.systemDb)) {
    checks.push(
      line('store', 'ok', 'there is no system store yet; the first start creates it'),
      line('migrations', 'ok', 'nothing applied yet'),
    );
  } else {
    try {
      store = await openSystemStore({ dataDir: config.paths.dataDir });
      checks.push(line('store', 'ok', `${store.info.engine} ${store.info.version} at ${config.paths.systemDb}`));
      await checkMigrations(store, checks);
    } catch (error) {
      checks.push(line('store', 'fail', `the system store cannot be opened: ${reasonOf(error)}`));
      store = null;
    }
  }
  try {
    await checkKey(config, store, checks);
    await checkDatabaseTls(config, store, checks);
    await checkPlugins(config, store, imageDir, checks);
  } finally {
    if (store !== null) await store.close();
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
