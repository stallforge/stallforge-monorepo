// The kernel assembly: builds every service in dependency order, registers the routes, and owns start and shutdown.
// Nothing here names a plugin. The plugin loader is created through a factory so the loader work can replace the default.
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODULE_BYTES } from '#contracts/admin/limits';
import { SDK_VERSION } from '#sdk';
import { createModuleIndex } from '../admin/module-index.mjs';
import { createEdgeChain } from '../admin-api/edge.mjs';
import { createAdminApiRoutes } from '../admin-api/index.mjs';
import { DEFAULT_ADMIN_FOLDER } from '../admin-api/static-dir.mjs';
import { ACTOR_TYPES, createAudit } from '../audit/audit.mjs';
import { routes as authRoutes } from '../auth/auth.routes.mjs';
import { chainAuthenticators } from '../auth/authenticate.mjs';
import { createIdentityLinks } from '../auth/identity-links.mjs';
import { createAllowlistReader, createIpAllowed } from '../auth/ip-allow.mjs';
import { createLoginProviders } from '../auth/login-provider.mjs';
import { createProviderSwitch } from '../auth/provider-switch.mjs';
import { createRateLimiter } from '../auth/rate-limit.mjs';
import { createAuthService } from '../auth/service.mjs';
import { derivePaths, loadConfig } from '../config/index.mjs';
import { createCutover } from '../cutover/engine.mjs';
import { recoverCutover } from '../cutover/recovery.mjs';
import { makeOpenTarget } from '../cutover/target.mjs';
import { createActiveBackend } from '../data/active-backend.mjs';
import { createPostgresDataBackend } from '../data/postgres-backend.mjs';
import { createSqliteDataBackend } from '../data/sqlite-backend.mjs';
import { createActiveStore } from '../database/active.mjs';
import { createBootCall, createLateBoundCall } from '../database/boot-call.mjs';
import { decideBoot } from '../database/boot-decision.mjs';
import { createProviderStore } from '../database/provider.mjs';
import { createFeatureRegistry } from '../features/index.mjs';
import { createWriteGate } from '../gate/gate.mjs';
import { createGatedStore } from '../gate/gated-store.mjs';
import { createMaintenance } from '../gate/maintenance.mjs';
import { createMaintenanceRoutes } from '../gate/maintenance.routes.mjs';
import { createJobRuns } from '../host/job-runs.mjs';
import { createCoreRoutes } from '../http/core.routes.mjs';
import { createRouteLayer } from '../http/layer.mjs';
import { createLifecycle } from '../http/lifecycle.mjs';
import { createPublishableGate } from '../http/publishable.mjs';
import { startServer } from '../http/server.mjs';
import { createAppSwap } from '../http/swap.mjs';
import { createLogger } from '../log/index.mjs';
import { createMfa } from '../mfa/service.mjs';
import { createOutboundProxy, PROXY_SETTING_KEY } from '../net/outbound-proxy.mjs';
import { createMetrics } from '../obs/metrics.mjs';
import { createReadiness } from '../obs/readiness.mjs';
import { createActivation } from '../plugin-admin/activation.mjs';
import { createActivationRoutes } from '../plugin-admin/activation.routes.mjs';
import { createRbac } from '../rbac/index.mjs';
import { createDetachManager } from '../registry/detach.mjs';
import { createGuardedFetch } from '../registry/guarded-fetch.mjs';
import { createRegistryHousekeeping } from '../registry/housekeeping.mjs';
import { createInstaller } from '../registry/install.mjs';
import { createInstalledList } from '../registry/installed.mjs';
import { createInstalls } from '../registry/installs.mjs';
import { createNotices } from '../registry/notices.mjs';
import { createRemoveData } from '../registry/remove-data.mjs';
import { loadRootKeys } from '../registry/root.mjs';
import { createRegistryService } from '../registry/service.mjs';
import { createSweeps } from '../registry/sweeps.mjs';
import { createUpgradeManager } from '../registry/upgrade.mjs';
import { createUploadService } from '../registry/upload.mjs';
import { isFirstInstall, resolveKeyring } from '../secrets/keyring.mjs';
import { createVault } from '../secrets/vault.mjs';
import { createSettings } from '../settings/settings.mjs';
import { createDatabaseRoutes } from '../setup/database.routes.mjs';
import { createSetup } from '../setup/setup.mjs';
import { routes as setupRoutes } from '../setup/setup.routes.mjs';
import { createStageState } from '../setup/stage.mjs';
import { openConnection, readConnection } from '../store/boot-connection.mjs';
import { prepareSystemStore, readBootRecord } from '../store/index.mjs';
import { createAnchorStore } from '../store/retired-store.mjs';
import { ensureDefaultScope } from '../tenancy/default-scope.mjs';
import { createTenancy } from '../tenancy/mode.mjs';
import { createStoreScopeResolver } from '../tenancy/request-scope.mjs';
import { createConsumers } from '../worker/consumers.mjs';
import { createBackground } from './background.mjs';
import { checkBootRecord, tokenMatcher } from './boot-checks.mjs';
import { createDegradedKernel, wipedVolumeError } from './degraded.mjs';
import { KernelError } from './errors.mjs';
import { defaultImagePinsFile, readImagePins } from './image-pins.mjs';
import { createKernelLoader } from './loader-adapter.mjs';
import { assertLoader } from './plugin-seam.mjs';
import { createServices } from './services.mjs';
import { registerRoutes } from './stage-routes.mjs';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const SYSTEM = Object.freeze({ type: 'system' });
const KERNEL_POLICIES = Object.freeze(['plugin:install', 'system:migrate']);

function defaultAdminDir() {
  return fileURLToPath(new URL(`../../${DEFAULT_ADMIN_FOLDER}`, import.meta.url));
}

function pluginsForModuleIndex(loader) {
  const api = loader?.core ?? loader;
  if (!api || typeof api.list !== 'function') return [];
  const out = [];
  for (const view of api.list()) {
    const manifest = api.manifestOf?.(view.name) ?? null;
    const bundle = api.bundleOf?.(view.name) ?? null;
    if (manifest == null || bundle?.dir == null) continue;
    out.push({
      name: view.name,
      trust: view.trust,
      enabled: view.state === 'active',
      dir: bundle.dir,
      manifest,
    });
  }
  return out;
}

function createLiveModuleIndex(getLoader) {
  const index = createModuleIndex({
    getPlugins: () => pluginsForModuleIndex(getLoader()),
    // An unreviewed plugin that is active already passed the instance gate when it loaded.
    getAllowUnreviewed: () => true,
    maxBytes: MODULE_BYTES,
  });
  return {
    rebuild: () => index.rebuild(),
    problems: () => index.problems(),
    find(plugin, hash) {
      index.rebuild();
      return index.find(plugin, hash);
    },
    describe(plugin, id) {
      index.rebuild();
      return index.describe(plugin, id);
    },
  };
}

export async function createKernel(options = {}) {
  const {
    env = process.env,
    port,
    host,
    dormancy = 'on',
    write,
    clock = () => new Date(),
    maintenanceMs = HOUR,
    imageDir = null,
    createLoader = (context) => createKernelLoader(context),
    registryFetch: providedRegistryFetch = undefined,
    registryRootKeys = loadRootKeys(),
  } = options;
  /** @type {ReturnType<typeof createGuardedFetch> | undefined} */
  let registryFetch = providedRegistryFetch;
  if (dormancy !== 'on' && dormancy !== 'off') throw new TypeError('dormancy must be "on" or "off"');
  let config = options.config ?? loadConfig(env);
  if (options.dataDir !== undefined) {
    const dataDir = path.resolve(options.dataDir);
    config = Object.freeze({ ...config, dataDir, paths: derivePaths(dataDir) });
  }
  const logger = options.logger ?? createLogger({ level: config.logLevel, write });
  const lifecycle = createLifecycle({ logger, drainMs: config.drainMs });
  const gate = createWriteGate({ logger, drainMs: config.gateDrainMs });
  try {
    // The key comes first: opening the store creates the database file, and "first install" means the folder was empty before that.
    await fs.mkdir(config.paths.dataDir, { recursive: true, mode: 0o700 });
    const firstInstall = await isFirstInstall(config.paths.dataDir);
    const keyring = await resolveKeyring({
      masterKey: config.masterKey,
      masterKeyPrevious: config.masterKeyPrevious,
      dataDir: config.paths.dataDir,
      firstInstall,
    });
    logger.info('keyring_ready', {
      active_key_id: keyring.activeId ?? null,
      keys: keyring.size,
      generated: firstInstall && config.masterKey === null,
    });

    const pinsFile = options.imagePinsFile ?? defaultImagePinsFile();
    const pinsRead = options.imagePins !== undefined ? null : readImagePins(pinsFile);
    let imagePins = options.imagePins !== undefined ? options.imagePins : null;
    if (options.imagePins === undefined && pinsRead !== null) {
      if (pinsRead.problems.length > 0) logger.warn('image_pins_invalid', { problems: pinsRead.problems });
      imagePins = pinsRead.pins;
    }

    if (firstInstall && config.databaseConnectionPath) {
      const filePath = path.resolve(config.databaseConnectionPath);
      if (fsSync.existsSync(filePath) && imageDir) {
        const descriptor = JSON.parse(fsSync.readFileSync(filePath, 'utf8'));
        const boot = await createBootCall({ imageDir, pins: null });
        try {
          const row = await boot
            .call('query', {
              connection: descriptor,
              role: 'owner',
              sql: 'SELECT generation FROM system_generation WHERE id = 1',
              params: [],
              mode: 'one',
            })
            .catch(() => null);
          if (row?.generation !== undefined && row?.generation !== null) throw wipedVolumeError();
        } finally {
          await boot.close();
        }
      }
    }

    const {
      store: rawSqlite,
      applied,
      bootRecord: preparedBoot,
    } = await prepareSystemStore({
      dataDir: config.paths.dataDir,
      onHookError: (error) => logger.warn('after_commit_hook_failed', { error }),
    });
    let bootRecord = preparedBoot;
    const candidate = await readConnection(rawSqlite, 'candidate');
    const decision = decideBoot({
      firstInstall,
      connectionFile: Boolean(config.databaseConnectionPath),
      fileTargetGeneration: null,
      record: bootRecord,
      candidate: candidate !== null,
      activeReachable: true,
    });
    if (decision.action === 'refuse_wiped_volume') throw wipedVolumeError();
    if (decision.action === 'refuse') {
      throw new KernelError('boot_refused', decision.reason ?? 'boot refused', 2);
    }

    const anchor = createAnchorStore(rawSqlite);
    checkBootRecord(bootRecord);

    /** @type {ReturnType<typeof createLateBoundCall> | null} */
    let lateBound = null;
    /** @type {string[]} */
    let instanceWarnings = [];
    /** @type {any} */
    let initialStore = anchor;
    /** @type {object | null} sealed connection used to retarget the data backend after commerce boot */
    let postgresConnection = null;
    /** @type {string | null} */
    let postgresPluginName = null;

    if (bootRecord.provider === 'postgres' && bootRecord.state === 'active') {
      const row = await readConnection(anchor, 'active');
      if (row === null) {
        throw new KernelError('boot_connection_missing', 'the active PostgreSQL connection is missing', 2);
      }
      const connection = openConnection({ keyring, sealed: row.sealed });
      postgresConnection = connection;
      postgresPluginName = row.plugin;
      if (connection?.tls_mode === 'encrypted-unverified') {
        instanceWarnings = ['database-tls-unverified'];
        logger.warn('database_tls_unverified', { tls_mode: connection.tls_mode });
      }
      const bootCall = await createBootCall({
        imageDir: imageDir ?? path.join(config.paths.dataDir, 'image'),
        pins: imagePins,
        plugin: row.plugin,
      });
      lateBound = createLateBoundCall(bootCall);
      try {
        await lateBound.call('ping', { connection, role: 'owner' });
      } catch (error) {
        logger.warn('database_unreachable', { error });
        return createDegradedKernel({
          host: host ?? config.host,
          port: port ?? config.port,
          logger,
          anchor,
          keyring,
          imageDir,
          imagePins,
          plugin: row.plugin,
        });
      }
      const generationRow = await lateBound
        .call('query', {
          connection,
          role: 'owner',
          sql: 'SELECT generation FROM system_generation WHERE id = 1',
          params: [],
          mode: 'one',
        })
        .catch(() => null);
      if (generationRow?.generation !== undefined && Number(generationRow.generation) < Number(bootRecord.generation)) {
        throw new KernelError('generation_stale', 'the database generation is older than this volume', 2);
      }
      const bound = lateBound;
      const openTarget = makeOpenTarget({
        callFor: (_plugin, handler, input, callOptions) => bound.call(handler, input, callOptions),
        keyring,
      });
      await recoverCutover({ anchor, keyring, openTarget, logger });
      initialStore = await createProviderStore({
        call: (handler, input) => bound.call(handler, { ...input, connection }),
        connection,
        role: 'runtime',
        onHookError: (error) => logger.warn('after_commit_hook_failed', { error }),
      });
      anchor.retire();
      bootRecord = (await readBootRecord(anchor)) ?? bootRecord;
    } else if (decision.action === 'recover_cutover') {
      const openTargetEarly = makeOpenTarget({
        callFor: async (plugin, handler, input, callOptions) => {
          const boot = await createBootCall({
            imageDir: imageDir ?? path.join(config.paths.dataDir, 'image'),
            pins: imagePins,
            plugin,
          });
          try {
            return await boot.call(handler, input, callOptions);
          } finally {
            await boot.close();
          }
        },
        keyring,
      });
      await recoverCutover({ anchor, keyring, openTarget: openTargetEarly, logger });
      bootRecord = (await readBootRecord(anchor)) ?? bootRecord;
    }

    // Modules hold the active store. The cutover retargets it by generation; the SQLite store stays the boot anchor.
    const active = createActiveStore(initialStore, { generation: bootRecord.generation });
    const store = createGatedStore(active.store, { gate });
    // Shutdown hooks run last-registered first. Register the late-bound call before the
    // store so store.close() still has a bound call (it goes through lateBound after start).
    if (lateBound !== null) {
      lifecycle.addShutdownHook('database-boot-call', () => lateBound.close());
    }
    lifecycle.addShutdownHook('store', () => store.close());

    logger.info('boot_record', {
      provider: bootRecord.provider,
      generation: bootRecord.generation,
      state: bootRecord.state,
      migrations_applied: applied.length,
    });

    const vault = createVault({ keyring });
    await vault.assertReadable(store);
    const audit = createAudit({ store, retentionDays: config.auditRetentionDays });
    const settings = createSettings({ audit, vault });
    const outboundProxy = createOutboundProxy({
      read: async () => {
        const value = await settings.get(store, { owner: 'core', key: PROXY_SETTING_KEY, scope: null });
        return value ?? '';
      },
    });
    if (registryFetch === undefined) {
      registryFetch = createGuardedFetch({ outboundProxy });
    }
    const ipAllowlist = createAllowlistReader({ store, settings });
    const rbac = createRbac({ store, audit, clock });
    lifecycle.addShutdownHook('final-flush', async () => {
      await rbac.close();
      await audit.close();
    });
    await rbac.tx(async (tx) => {
      await rbac.seedCore(tx);
      await rbac.policies.register(tx, { owner: 'core', policies: [...KERNEL_POLICIES], actor: SYSTEM });
    });
    await rbac.syncGeneration();

    const mfaIssuer = async () => {
      const row = await store.get(
        `SELECT name FROM stores WHERE status = 'active' ORDER BY default_marker IS NULL, created_at, id LIMIT 1`,
      );
      return row?.name ?? 'store';
    };
    const mfa = createMfa({
      store,
      vault,
      audit,
      clock,
      issuer: mfaIssuer,
    });
    const identityLinks = createIdentityLinks({ clock });
    // Slot area is filled when the app is built; active() still reads the setting before then.
    const loginProviderSlots = { current: null };
    const loginProviders = createLoginProviders({
      settings,
      store,
      slots: () => loginProviderSlots.current,
      logger,
    });
    const auth = createAuthService({
      store,
      audit,
      clock,
      publicUrl: config.publicUrl,
      sessionAbsoluteMs: config.sessionAbsoluteDays * DAY,
      sessionIdleMs: config.sessionIdleHours * HOUR,
      sessionKeepMs: config.housekeepingSessionDays * DAY,
      beforeDisable: rbac.assertIdentityNotLastSuperuser,
      afterCreate: (tx, identity) =>
        rbac.actors.create(tx, { type: identity.actorType, id: identity.id, displayName: identity.displayName }),
      mfa,
      ipAllowed: createIpAllowed(ipAllowlist),
      loginProviders,
      identityLinks,
      settings,
    });
    const listEligibleLoginProviders = async () => {
      const fromHost = loader?.host?.claimants?.('login-provider');
      if (Array.isArray(fromHost)) return [...fromHost];
      if (!loader?.core?.list) return [];
      return loader.core
        .list()
        .filter(
          (plugin) =>
            plugin.state === 'active' &&
            (loader.core.manifestOf(plugin.name)?.slots ?? []).some((claim) => claim.slot === 'login-provider'),
        )
        .map((plugin) => plugin.name);
    };
    const providerSwitch = createProviderSwitch({
      store,
      settings,
      audit,
      identityLinks,
      clock,
      authorize: rbac.authorize,
      listEligible: listEligibleLoginProviders,
    });
    const stage = createStageState({ store, clock });
    await stage.refresh();
    const setup = createSetup({ store, audit, auth, rbac, stage, logger, clock });

    const metrics = createMetrics();
    const readiness = createReadiness({ logger });
    readiness.add('store', async () => {
      await store.get('SELECT 1 AS ok', []);
      return { ok: true };
    });
    readiness.add('boot-record', async () => {
      const current = await readBootRecord(anchor);
      return { ok: current?.state === 'active' && current.generation === active.control.current().generation };
    });

    // Refused requests of signed-in actors are audited, bounded per actor; anonymous probing writes nothing.
    const denialLimiter = createRateLimiter({ max: 30, windowMs: 60_000, clock: () => clock().getTime() });
    const onDenied = async ({ requestId, route, actorId, actorType, reason }) => {
      if (reason === 'unauthenticated' || actorId === null || !denialLimiter.hit(actorId).allowed) return;
      const type = ACTOR_TYPES.includes(actorType) ? actorType : 'anonymous';
      await audit.recordNow({
        actor: type === 'anonymous' ? { type } : { type, id: actorId },
        action: 'access.denied',
        target: route,
        outcome: 'denied',
        details: { reason },
        requestId,
      });
    };

    const backendControl = createActiveBackend(createSqliteDataBackend({ store, clock }));
    const services = createServices({
      store,
      backendControl: backendControl.control,
      config,
      gate,
      clock,
      logger,
      audit,
    });
    const jobRuns = createJobRuns({
      store,
      clock,
      log: logger,
      scope: () => services.scopeResolver.current(),
    });
    services.jobRuns = jobRuns;
    services.hostOptions.onRun = (run) => jobRuns.record(run);
    const background = createBackground({ services, store, config, gate, logger });
    // Jobs and background ticks share one gate: worker mode stays off until force:true.
    services.hostOptions.allowRun = () => background.allowRun();
    background.setConsumers(
      createConsumers({
        queue: services.queue,
        store,
        log: logger,
        pollMs: config.consumerPollMs ?? 500,
      }),
    );

    /** @type {ReturnType<typeof assertLoader> | null} */
    let loader = null;
    const registry = createRegistryService({
      store,
      audit,
      settings,
      clock,
      fetchBytes: registryFetch,
      rootKeys: registryRootKeys,
      getLoader: () => loader,
    });
    /** @type {ReturnType<typeof createActivation> | null} */
    let activation = null;
    /** @type {ReturnType<typeof createInstaller> | null} */
    let installer = null;
    /** @type {ReturnType<typeof createUploadService> | null} */
    let upload = null;
    /** @type {ReturnType<typeof createUpgradeManager> | null} */
    let upgrade = null;
    /** @type {ReturnType<typeof createDetachManager> | null} */
    let detach = null;
    /** @type {ReturnType<typeof createRemoveData> | null} */
    let removeData = null;
    /** @type {ReturnType<typeof createInstalledList> | null} */
    let installed = null;
    const installs = createInstalls({ store, clock });
    const notices = createNotices({ store, clock });
    /** @type {ReturnType<typeof createMaintenance> | null} */
    let maintenance = null;
    const activationRoutes = createActivationRoutes(() => ({ activation }));
    const maintenanceRoutes = createMaintenanceRoutes(() => ({ maintenance }));
    /** @type {any} */
    let kernelRef = null;
    const databaseRoutes = createDatabaseRoutes(() => kernelRef);

    async function buildApp(state = {}) {
      const layer = createRouteLayer({
        getStage: stage.current,
        authorize: rbac.authorize,
        authenticate: rbac.withPermissions(chainAuthenticators(auth.authenticate, rbac.authenticateApiKey)),
        authenticateCustomer: services.customerSessions.authenticate,
        logger,
        metrics,
        lifecycle,
        onDenied,
        gate,
        idempotency: services.idempotency,
        publicLimit: services.publicLimiter,
        clientIp: services.clientIp,
        requestScope: services.requestScope,
        bindScope: (scope, fn) => services.scopeResolver.run(scope, fn),
        resolveStoreScope: createStoreScopeResolver({ store, rbac, requestScope: services.requestScope }),
        warnings: () => instanceWarnings,
        services: { auth, setup, readiness, audit, metricsToken: tokenMatcher(config.metricsToken) },
      });
      const mediaGate = createPublishableGate({
        store,
        limiter: services.publicLimiter,
        bindScope: (scope, fn) => services.scopeResolver.run(scope, fn),
      });
      /** @type {(request: Request, env: unknown) => Promise<Response>} */
      let dispatchFetch = (request, env) => layer.fetch(request, env);
      const adminDir = config.adminDir ?? defaultAdminDir();
      loginProviderSlots.current = loader?.host?.slots ?? null;
      const adminServices = {
        store,
        audit,
        auth,
        rbac,
        settings,
        ipAllowlist,
        identityLinks,
        loginProviders,
        providerSwitch,
        listEligibleLoginProviders,
        vault,
        mfa,
        mfaStatus: async (identityId, ctx) => {
          const status = await mfa.status(identityId);
          return {
            enrolled: status.enrolled,
            required: status.required,
            limited: ctx?.actor?.limited === true,
          };
        },
        config,
        clock,
        loader,
        registry,
        installs,
        get activation() {
          return activation;
        },
        get installer() {
          return installer;
        },
        get upload() {
          return upload;
        },
        get upgrade() {
          return upgrade;
        },
        get detach() {
          return detach;
        },
        get removeData() {
          return removeData;
        },
        get installed() {
          return installed;
        },
        notices,
        manifestOf: (name) => loader?.manifestOf?.(name) ?? loader?.core?.manifestOf?.(name) ?? null,
        slots: loader?.host?.slots ?? null,
        jobs: loader?.host?.jobs ?? null,
        jobRuns,
        get features() {
          return loader ? createFeatureRegistry({ loader }) : { list: () => ({ features: [] }), has: () => false };
        },
        dispatch: (request, env) => dispatchFetch(request, env),
        imageDir,
        clientIp: services.clientIp,
        logger,
        outbox: services.outbox,
        scope: () => services.scopeSupplier('core'),
        tenancy,
        adminDir,
        adminApiBase: '',
        moduleIndex: createLiveModuleIndex(() => loader),
        outboundProxy,
      };
      const { wrapFetch } = await createEdgeChain(() => adminServices);
      dispatchFetch = wrapFetch((request, env) => layer.fetch(request, env));
      const edgedLayer = {
        register: layer.register.bind(layer),
        routes: layer.routes.bind(layer),
        build: layer.build.bind(layer),
        fetch: dispatchFetch,
      };
      registerRoutes(layer, [
        ...createCoreRoutes(() => ({
          store,
          apiKeys: rbac.apiKeys,
          actors: rbac.actors,
          settings,
          host: loader?.host ?? null,
          manifestOf: (name) => loader?.manifestOf?.(name) ?? loader?.core?.manifestOf?.(name) ?? null,
          vault,
          tenancy,
          numbers: services.numbers,
          audit,
          slots: loader?.host?.slots ?? null,
          gate: mediaGate,
          activeManifests: () => {
            const api = loader?.core ?? loader;
            if (!api || typeof api.list !== 'function') return [];
            return api
              .list()
              .filter((item) => item.state === 'active')
              .map((item) => ({
                name: item.name,
                manifest: api.manifestOf?.(item.name) ?? loader?.manifestOf?.(item.name) ?? null,
              }));
          },
          scope: () => services.scopeSupplier('core'),
          clock,
          dispatch: (request, env) => dispatchFetch(request, env),
        })),
        ...authRoutes,
        ...setupRoutes,
        ...activationRoutes,
        ...maintenanceRoutes,
        ...databaseRoutes,
        ...createAdminApiRoutes(() => adminServices),
      ]);
      registerRoutes(layer, loader?.appRoutes?.(state) ?? []);
      return { layer: edgedLayer, routeCount: layer.routes().length };
    }

    const swap = createAppSwap({
      buildApp,
      gate,
      logger,
      drainMs: config.gateDrainMs,
    });

    loader = assertLoader(
      createLoader({
        config,
        logger,
        store,
        audit,
        rbac,
        vault,
        keyring,
        registerRoutes: () => undefined,
        readiness,
        dormancy,
        clock,
        stage: { current: stage.current },
        env,
        imageDir,
        imagePins,
        allowRun: () => background.allowRun(),
        backend: backendControl.backend,
        hostOptions: services.hostOptions,
        scope: services.scopeSupplier,
        publicLimiter: services.publicLimiter,
        bindScope: (scope, fn) => services.scopeResolver.run(scope, fn),
        responseCache: services.responseCache,
        outboundProxy,
      }),
    );
    if (loader.host?.events) services.bindEvents(loader.host.events);
    readiness.add('plugins', async () => ({
      ok: true,
      detail: { plugins: loader.states(), restart_recommended: loader.restartRecommended() },
    }));
    readiness.add('write-gate', async () => ({ ok: true, detail: gate.status() }));

    const tenancy = createTenancy({ store, settings, audit, env });
    maintenance = createMaintenance({ gate, settings, store, logger });
    await maintenance.load();

    const activationCore = createActivation({
      loader,
      swap,
      stage,
      mode: config.activation,
    });
    // When the active login provider is disabled through activation, clear the setting and end sessions.
    // loader.core is frozen, so the hook wraps activation rather than mutating requestDisable.
    activation = Object.freeze({
      activate: (...args) => activationCore.activate(...args),
      deactivate: async (name, opts = {}) => {
        const result = await activationCore.deactivate(name, opts);
        await providerSwitch.onProviderDisabled(name, {
          actor: opts.actor,
          requestId: opts.requestId,
        });
        return result;
      },
      replace: (...args) => activationCore.replace(...args),
    });
    installer = createInstaller({
      registry,
      installs,
      activation,
      loader,
      store,
      audit,
      settings,
      paths: config.paths,
      clock,
      unreviewedGate: loader.core?.unreviewedGate ?? null,
      sdkVersion: SDK_VERSION,
      fetchBytes: registryFetch,
      imageDir,
    });
    upgrade = createUpgradeManager({
      registry,
      installs,
      activation,
      loader,
      store,
      audit,
      paths: config.paths,
      clock,
      unreviewedGate: loader.core?.unreviewedGate ?? null,
      sdkVersion: SDK_VERSION,
      fetchBytes: registryFetch,
      imageDir,
      runLocked: installer.runLocked,
    });
    detach = createDetachManager({
      installs,
      activation,
      loader,
      store,
      audit,
      paths: config.paths,
      unreviewedGate: loader.core?.unreviewedGate ?? null,
      imageDir,
      clock,
    });
    removeData = createRemoveData({
      installs,
      store,
      audit,
      settings,
      vault,
      paths: config.paths,
      imageDir,
      loader,
    });
    installed = createInstalledList({
      installs,
      loader,
      registry,
      paths: config.paths,
      sdkVersion: SDK_VERSION,
      imageDir,
    });
    upload = createUploadService({
      installer,
      unreviewedGate: loader.core?.unreviewedGate ?? null,
      audit,
      sdkVersion: SDK_VERSION,
      pluginsDir: config.paths.plugins,
      listNames: async () => {
        const { readPluginList } = await import('../loader/list.mjs');
        const listed = readPluginList(config.paths.pluginList, {
          pluginsDir: config.paths.plugins,
          imageDir,
        });
        const installedNames = new Set(listed.entries.map((item) => item.name));
        const officialNames = new Set(
          listed.entries
            .filter((item) => item.trust === 'official' || item.source === 'image')
            .map((item) => item.name),
        );
        const api = loader?.core ?? loader;
        if (api?.list) {
          for (const item of api.list()) {
            installedNames.add(item.name);
            if (item.trust === 'official' || item.source === 'image' || item.source === 'builtin') {
              officialNames.add(item.name);
            }
          }
        }
        return { installedNames, officialNames };
      },
      installedMap: () => {
        /** @type {Map<string, { version: string }>} */
        const map = new Map();
        const api = loader?.core ?? loader;
        if (api?.list) {
          for (const item of api.list()) {
            const manifest = api.manifestOf?.(item.name);
            const version = manifest?.version ?? item.version;
            if (version) map.set(item.name, { version });
          }
        }
        return map;
      },
    });
    const registryHousekeeping = createRegistryHousekeeping({
      registry,
      sweeps: createSweeps(() => ({
        store,
        audit,
        loader,
        activation,
        installs,
        installer,
        notices,
        registry,
        settings,
        clock,
        logger,
      })),
      clock,
      logger,
    });
    services.housekeeping.registryRefresh = registryHousekeeping.registryRefresh;
    if (typeof loader.host?.jobs?.settled === 'function') gate.addDrainable('jobs', () => loader.host.jobs.settled());
    await swap.install();

    const databasePlugin = () => {
      if (!loader.core?.list) throw new Error('no active database plugin');
      const names = loader.core
        .list()
        .filter(
          (plugin) =>
            plugin.state === 'active' &&
            (loader.core.manifestOf(plugin.name)?.slots ?? []).some((claim) => claim.slot === 'database'),
        )
        .map((plugin) => plugin.name);
      if (names.length === 0) throw new Error('no active database plugin');
      return names[0];
    };

    const openTarget = makeOpenTarget({
      callFor: (plugin, handler, input, callOptions) => loader.core.callHandler(plugin, handler, input, callOptions),
      keyring,
    });

    /** @type {null | (() => Promise<void> | void)} */
    let cutoverPrepareHook = null;
    const cutover = createCutover({
      anchor,
      gate,
      keyring,
      audit,
      openTarget,
      logger,
      activate: async ({ target, generation, connection }) => {
        const plugin = target.plugin ?? databasePlugin();
        const runtimeStore = await target.openRuntimeStore();
        active.control.retarget(runtimeStore, { generation });
        const call = (handler, input) =>
          loader.core.callHandler(plugin, handler, { ...input, connection, role: input?.role ?? 'runtime' });
        const ownerCall = (handler, input) =>
          loader.core.callHandler(plugin, handler, { ...input, connection, role: input?.role ?? 'owner' });
        let rowLevelSecurity = true;
        try {
          const value = await settings.get(runtimeStore, {
            owner: 'core',
            key: 'tenancy.row_level_security',
            scope: null,
          });
          if (value === false) rowLevelSecurity = false;
        } catch {
          rowLevelSecurity = true;
        }
        await backendControl.control.retarget(createPostgresDataBackend({ call, ownerCall, rowLevelSecurity }), {
          redeclare: true,
        });
        try {
          await swap.replace({
            prepare: async () => {
              if (cutoverPrepareHook) await cutoverPrepareHook();
              await ensureDefaultScope(runtimeStore, { settings, actor: SYSTEM });
              await runtimeStore.transaction(async (tx) => {
                await stage.moveTo(tx, 'commerce');
              });
              await services.scopeResolver.refresh();
              loader.host.setScope(services.scopeSupplier);
              loader.host.setOutbox(services.outbox);
              background.start();
            },
            compensate: () => {
              logger.warn('cutover_swap_compensate', { note: 'no way back after the boot flip' });
            },
            afterSwap: async () => undefined,
          });
          return { activated: true, restart_required: false };
        } catch (error) {
          logger.error('cutover_activation_failed', { error });
          return { activated: false, restart_required: true };
        }
      },
    });
    cutover.setPrepareHook = (fn) => {
      cutoverPrepareHook = fn;
    };

    // Expired sessions and old audit rows are removed on a timer that never keeps the process alive.
    const housekeeping = setInterval(() => {
      for (const job of [() => auth.purge(), () => audit.prune()])
        Promise.resolve()
          .then(job)
          .catch((error) => logger.warn('maintenance_failed', { error }));
    }, maintenanceMs);
    housekeeping.unref();
    // Hooks run in reverse order of registration: housekeeping, buffers, plugins, final flush, store.
    // Background stop is registered after plugins so it runs first (relay stops before plugins and the store).
    lifecycle.addShutdownHook('plugins', () => loader.stop(), { timeoutMs: 120_000 });
    lifecycle.addShutdownHook('background', () => background.stop());
    lifecycle.addShutdownHook('flush-buffers', async () => {
      await audit.flush();
      await rbac.buffer.flush();
    });
    lifecycle.addShutdownHook('housekeeping', () => clearInterval(housekeeping));

    /** @type {{ host: string, port: number } | null} */
    let address = null;
    let started = false;
    async function start({ listen = true } = {}) {
      if (started) throw new Error('the kernel is already started');
      started = true;
      try {
        await setup.applyHeadless({ email: config.adminEmail, password: config.adminPassword });
        const pending = await setup.prepare();
        await loader.start({ stage: stage.current() });
        if (lateBound !== null) {
          const plugin = postgresPluginName ?? databasePlugin();
          const digest = lateBound.sha256;
          lateBound.bind({
            call: (handler, input, callOptions) => loader.core.callHandler(plugin, handler, input, callOptions),
            close: async () => undefined,
            ...(digest ? { sha256: digest } : {}),
          });
          // After a commerce restart the system store is already Postgres, but the data backend
          // still starts as SQLite; retarget it now so plugin tables land on the active engine.
          if (postgresConnection !== null) {
            let rowLevelSecurity = true;
            try {
              const value = await settings.get(store, {
                owner: 'core',
                key: 'tenancy.row_level_security',
                scope: null,
              });
              if (value === false) rowLevelSecurity = false;
            } catch {
              rowLevelSecurity = true;
            }
            const connection = postgresConnection;
            const call = (handler, input) =>
              loader.core.callHandler(plugin, handler, {
                ...input,
                connection,
                role: input?.role ?? 'runtime',
              });
            const ownerCall = (handler, input) =>
              loader.core.callHandler(plugin, handler, {
                ...input,
                connection,
                role: input?.role ?? 'owner',
              });
            await backendControl.control.retarget(createPostgresDataBackend({ call, ownerCall, rowLevelSecurity }), {
              redeclare: true,
            });
          }
        }
        if (stage.current() === 'commerce') {
          await services.scopeResolver.refresh();
          loader.host.setScope(services.scopeSupplier);
          loader.host.setOutbox(services.outbox);
        }
        background.start();
        await swap.install();
        if (listen) {
          const bound = await startServer({
            layer: swap,
            host: host ?? config.host,
            port: port ?? config.port,
            lifecycle,
            logger,
          });
          address = Object.freeze({ host: bound.host, port: bound.port });
          pending.announce(`${config.publicUrl ?? `http://localhost:${bound.port}`}/setup`);
        }
        lifecycle.markReady();
        logger.info('kernel_started', { stage: stage.current(), listening: listen, ...(address ?? {}) });
      } catch (error) {
        await lifecycle.shutdown('start_failed').catch(() => {});
        throw error;
      }
    }

    const kernel = Object.freeze({
      config,
      logger,
      store,
      storeControl: active.control,
      sqliteStore: anchor,
      anchor,
      audit,
      rbac,
      auth,
      vault,
      keyring,
      stage,
      setup,
      gate,
      swap,
      activation,
      maintenance,
      services,
      background,
      backendControl: backendControl.control,
      cutover,
      get layer() {
        return swap.current().layer;
      },
      lifecycle,
      loader,
      bootRecord,
      applied,
      start,
      shutdown: (reason = 'requested') => lifecycle.shutdown(reason),
      get address() {
        return address;
      },
    });
    kernelRef = kernel;
    return kernel;
  } catch (error) {
    await lifecycle.shutdown('boot_failed').catch(() => {});
    throw error;
  }
}
