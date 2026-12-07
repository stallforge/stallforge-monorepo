// @ts-nocheck
// Boots a kernel on PostgreSQL with every required core plugin installed from verified bundles.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCorePlugin, installCorePlugins, listCorePlugins } from '../../../../scripts/lib/core-plugins.mjs';
import { createRun } from '../../../../scripts/lib/test-resources.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { boot } from '../kernel/helpers.mjs';
import {
  adminSession,
  freshTarget,
  installDatabasePlugin,
  registerTestCleanup,
  skipPg,
  tempDir,
  variable,
} from './helpers.mjs';

export { skipPg };

const monorepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** @type {Promise<Array<{ name: string, bundleDir: string }>> | null} */
let coreBundlesPromise = null;

async function ensureCoreBundles(run) {
  if (coreBundlesPromise === null) {
    coreBundlesPromise = (async () => {
      const names = listCorePlugins(monorepoRoot);
      const built = [];
      for (const name of names) {
        const dir = path.join(monorepoRoot, 'plugins', name);
        const bundleDir = await buildCorePlugin(dir, { run });
        built.push({ name, bundleDir });
      }
      return built;
    })().catch((error) => {
      coreBundlesPromise = null;
      throw error;
    });
  }
  return coreBundlesPromise;
}

function writePluginList(dataDir, imageDir, { includeCore, databaseEnabled }) {
  fs.mkdirSync(path.join(dataDir, 'plugins'), { recursive: true });
  const names = fs
    .readdirSync(imageDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .filter((name) => includeCore || name === 'database-postgres');
  const list = names.map((name) => ({
    name,
    dir: path.join(imageDir, name),
    enabled: name === 'database-postgres' ? databaseEnabled : true,
    trust: 'official',
  }));
  fs.writeFileSync(path.join(dataDir, 'plugins.json'), `${JSON.stringify(list, null, 2)}\n`);
  return list;
}

async function waitForMigrateDone(call, token) {
  let final = null;
  for (let i = 0; i < 400; i += 1) {
    final = await (await call('GET', '/api/setup/database/status', { token })).json();
    if (final.state === 'done' || final.state === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (final?.state !== 'done') throw new Error(`cutover failed: ${JSON.stringify(final)}`);
  return final;
}

function bootOptions({ dataDir, imageDir, masterKey, clock, fetchImpl, network }) {
  return {
    dir: dataDir,
    env: {
      ...variable('MASTER_KEY', masterKey),
      ...variable('GATE_DRAIN_MS', '2000'),
      ...variable('DRAIN_MS', '1000'),
    },
    imageDir,
    // Tests install from PG_PLUGIN_BUNDLE; that file is not always the image pin.
    imagePins: null,
    ...(typeof clock === 'function' ? { clock } : {}),
    createLoader: (context) =>
      createKernelLoader(context, {
        // A test may answer plugin outbound calls with its own fake provider or custom egress seams.
        network: {
          allowLoopback: true,
          ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
          ...(network && typeof network === 'object' ? network : {}),
        },
        backend: context.backend,
        hostOptions: context.hostOptions,
        scope: context.scope,
      }),
  };
}

/**
 * Boots a commerce-stage kernel on a fresh PostgreSQL database with core plugin bundles installed.
 * @param {import('node:test').TestContext} t
 * @param {{ dataDir?: string, database?: object, imageDir?: string, masterKey?: string, admin?: { email: string, password: string, token?: string }, extraPlugins?: string[], clock?: () => Date, fetchImpl?: (url: URL, init: RequestInit) => Promise<Response> }} [options]
 */
export async function bootCommerce(t, options = {}) {
  if (skipPg) throw new Error(typeof skipPg === 'string' ? skipPg : 'PostgreSQL is not available');

  const run = createRun({ name: 'commerce-boot' });
  const removeSignals = run.installSignalHandlers();
  t.after(async () => {
    await run.cleanupAll();
    run.summary();
    run.leakCheck();
    removeSignals();
  });

  const reuse = typeof options.dataDir === 'string' && options.dataDir !== '';
  const dataDir = reuse ? options.dataDir : tempDir(t);
  const imageDir = options.imageDir ?? tempDir(t);
  const masterKey = options.masterKey ?? `ktest:${randomBytes(32).toString('base64')}`;
  const extraPluginDirs = Array.isArray(options.extraPlugins) ? options.extraPlugins : [];

  /** @type {{ stop: () => Promise<void>, kernel: any, call: Function, dir: string } | null} */
  let live = null;
  /** @type {{ email: string, password: string, token?: string }} */
  let admin = options.admin ?? { email: '', password: '' };

  if (!reuse) {
    run.register({
      kind: 'tempdir',
      id: `commerce-data-${path.basename(dataDir)}`,
      name: dataDir,
      cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }),
    });
    run.register({
      kind: 'tempdir',
      id: `commerce-image-${path.basename(imageDir)}`,
      name: imageDir,
      cleanup: () => fs.rmSync(imageDir, { recursive: true, force: true }),
    });

    installDatabasePlugin(imageDir);
    const core = await ensureCoreBundles(run);
    installCorePlugins(imageDir, core);
    /** @type {Array<{ name: string, bundleDir: string }>} */
    const extras = [];
    for (const dir of extraPluginDirs) {
      const name = path.basename(dir);
      const bundleDir = await buildCorePlugin(dir, { run });
      extras.push({ name, bundleDir });
    }
    if (extras.length > 0) installCorePlugins(imageDir, extras);
    // First boot lists only the database plugin (disabled). Core plugins stay in the image
    // folder and join the list after cutover so setup is not carrying them yet.
    writePluginList(dataDir, imageDir, { includeCore: false, databaseEnabled: false });
  }

  run.register({
    kind: 'kernel',
    id: 'commerce-kernel',
    name: `${run.namePrefix}kernel`,
    cleanup: () => live?.stop?.(),
  });

  const startKernel = async () => {
    const started = await boot(
      t,
      bootOptions({
        dataDir,
        imageDir,
        masterKey,
        clock: options.clock,
        fetchImpl: options.fetchImpl,
        network: options.network,
      }),
    );
    live = started;
    return started;
  };

  const signIn = async (session) => {
    const signedIn = await session.call('POST', '/api/auth/sign-in', {
      body: { email: admin.email, password: admin.password, mode: 'bearer' },
    });
    if (signedIn.status !== 200) throw new Error(`sign-in failed: ${signedIn.status}`);
    admin = { ...admin, token: (await signedIn.json()).token };
  };

  if (!reuse) {
    const first = await startKernel();
    admin = await adminSession(first);
    const activate = await first.call('POST', '/api/plugins/database-postgres/activate', { token: admin.token });
    if (activate.status !== 200) {
      throw new Error(`activate failed: ${activate.status} ${await activate.text()}`);
    }
    const target = options.database ?? (await freshTarget(t));
    const body = {
      owner_url: target.connection.owner_url,
      runtime_url: target.connection.runtime_url,
      tls_mode: 'plain-local',
    };
    const migrate = await first.call('POST', '/api/setup/database/migrate', { token: admin.token, body });
    if (migrate.status !== 202) throw new Error(`migrate refused: ${migrate.status}`);
    await waitForMigrateDone(first.call, admin.token);
    writePluginList(dataDir, imageDir, { includeCore: true, databaseEnabled: true });
    await first.stop();
    live = null;
  } else if (!admin.email || !admin.password) {
    throw new Error('reusing a data directory needs admin email and password');
  }

  await startKernel();
  await signIn(live);

  const currentScope = () => {
    const scope = live.kernel.services?.scopeSupplier?.('catalog') ?? { tenant: null, store: null };
    return { tenant: scope.tenant ?? null, store: scope.store ?? null };
  };

  const call = (method, routePath, { body, headers = {} } = {}) =>
    live.call(method, routePath, { body, token: admin.token, headers });

  async function setSetting(plugin, name, value, scope) {
    const hostScope =
      scope === undefined
        ? undefined
        : {
            tenantId: scope.tenantId ?? scope.tenant ?? null,
            storeId: scope.storeId ?? scope.store ?? null,
          };
    await live.kernel.loader.host.setSetting(plugin, name, value, { type: 'system' }, hostScope);
  }

  async function readRows(plugin, table, filter, scopeOverride) {
    const scope = scopeOverride ?? currentScope();
    const input = {
      table,
      limit: 200,
      ...(filter ? { where: filter } : {}),
    };
    return live.kernel.loader.backend.execute(scope, plugin, 'list', input);
  }

  async function callService(plugin, service, input = null) {
    const manifest = live.kernel.loader.core.manifestOf(plugin);
    if (manifest === null) throw new Error(`plugin ${plugin} is not attached`);
    const declared = (manifest.services ?? []).find((item) => item.name === service);
    if (!declared) throw new Error(`service ${service} is not declared by ${plugin}`);
    return live.kernel.loader.core.callHandler(plugin, declared.handler, input);
  }

  async function runJob(plugin, service, input = null) {
    const manifest = live.kernel.loader.core.manifestOf(plugin);
    if (manifest === null) throw new Error(`plugin ${plugin} is not attached`);
    if ((manifest.services ?? []).some((item) => item.name === service)) {
      return callService(plugin, service, input);
    }
    if ((manifest.jobs ?? []).some((item) => item.id === service)) {
      return live.kernel.loader.host.jobs.runJob(plugin, service);
    }
    throw new Error(`service or job ${service} is not declared by ${plugin}`);
  }

  async function restart() {
    await live.stop();
    live = null;
    await startKernel();
    await signIn(live);
    return {
      h: live,
      admin,
      call,
      setSetting,
      readRows,
      callService,
      runJob,
      restart,
      dataDir,
      imageDir,
      masterKey,
      run,
      scope: currentScope,
    };
  }

  registerTestCleanup(t, () => live?.stop?.());

  return {
    get h() {
      return live;
    },
    get admin() {
      return admin;
    },
    call,
    setSetting,
    readRows,
    callService,
    runJob,
    restart,
    dataDir,
    imageDir,
    masterKey,
    run,
    scope: currentScope,
  };
}

/**
 * Store validated cart addresses (and optional email) for checkout and snapshot.
 * @param {{ call: Function }} commerce
 * @param {string} cartId
 * @param {{ email?: string, country?: string, region?: string | null, postal_code?: string, city?: string, shipping_only?: boolean, billing_only?: boolean }} [opts]
 */
export async function putCartAddresses(commerce, cartId, opts = {}) {
  const country = opts.country ?? 'US';
  const region = opts.region === undefined ? (country === 'US' ? 'US-CA' : null) : opts.region;
  const address = {
    first_name: 'Ada',
    last_name: 'Lovelace',
    line1: '1 Main St',
    city: opts.city ?? (country === 'US' ? 'Sacramento' : 'City'),
    postal_code: opts.postal_code ?? (country === 'US' ? '95814' : '00000'),
    country,
    ...(region ? { region } : {}),
  };
  /** @type {Record<string, unknown>} */
  const body = { email: opts.email ?? 'buyer@example.com' };
  if (opts.billing_only) {
    body.billing_address = address;
  } else if (opts.shipping_only) {
    body.shipping_address = address;
  } else {
    body.shipping_address = address;
    body.billing_address = address;
  }
  const answer = await commerce.call('PUT', `/plugins/cart/carts/${cartId}/addresses`, { body });
  if (answer.status !== 200) {
    throw new Error(`put cart addresses failed: ${await answer.clone().text()}`);
  }
  return answer;
}

/**
 * Create a country zone and a flat shipping option. Returns `{ zoneId, optionId }`.
 * @param {{ call: Function }} commerce
 * @param {{ countries?: string[], regions?: string[], amount?: string, currency?: string, label?: string, estimated_days?: number | null, type?: string, threshold?: string, location_id?: string, sort?: number }} [opts]
 */
export async function seedManualShipping(commerce, opts = {}) {
  const countries = opts.countries ?? ['US'];
  const zoneRes = await commerce.call('PUT', '/plugins/shipping-manual/zones', {
    body: {
      name: opts.zoneName ?? `Zone ${countries.join('-')}`,
      countries,
      ...(opts.regions ? { regions: opts.regions } : {}),
    },
  });
  if (zoneRes.status !== 201 && zoneRes.status !== 200) {
    throw new Error(`seed zone failed: ${await zoneRes.clone().text()}`);
  }
  const zoneId = (await zoneRes.json()).id;
  const type = opts.type ?? 'flat';
  const body = {
    zone_id: zoneId,
    type,
    label: opts.label ?? 'Flat',
    currency: opts.currency ?? 'USD',
    estimated_days: opts.estimated_days === undefined ? 3 : opts.estimated_days,
    ...(opts.sort !== undefined ? { sort: opts.sort } : {}),
  };
  if (type === 'pickup') {
    body.location_id = opts.location_id ?? 'main';
  } else {
    body.amount = opts.amount ?? '500';
  }
  if (type === 'free_over') body.threshold = opts.threshold ?? '5000';
  const optionRes = await commerce.call('PUT', '/plugins/shipping-manual/options', { body });
  if (optionRes.status !== 201 && optionRes.status !== 200) {
    throw new Error(`seed option failed: ${await optionRes.clone().text()}`);
  }
  return { zoneId, optionId: (await optionRes.json()).id };
}
