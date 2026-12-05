// The kernel assembly: builds every service in dependency order, registers the routes, and owns start and shutdown.
// Nothing here names a plugin. The plugin loader is created through a factory so the loader work can replace the default.
import fs from 'node:fs/promises';
import path from 'node:path';
import { ACTOR_TYPES, createAudit } from '../audit/audit.mjs';
import { routes as authRoutes } from '../auth/auth.routes.mjs';
import { chainAuthenticators } from '../auth/authenticate.mjs';
import { createRateLimiter } from '../auth/rate-limit.mjs';
import { createAuthService } from '../auth/service.mjs';
import { derivePaths, loadConfig } from '../config/index.mjs';
import { createActiveStore } from '../database/active.mjs';
import { createWriteGate } from '../gate/gate.mjs';
import { createMaintenance } from '../gate/maintenance.mjs';
import { createMaintenanceRoutes } from '../gate/maintenance.routes.mjs';
import { routes as coreRoutes } from '../http/core.routes.mjs';
import { createRouteLayer } from '../http/layer.mjs';
import { createLifecycle } from '../http/lifecycle.mjs';
import { startServer } from '../http/server.mjs';
import { createAppSwap } from '../http/swap.mjs';
import { createLogger } from '../log/index.mjs';
import { createMetrics } from '../obs/metrics.mjs';
import { createReadiness } from '../obs/readiness.mjs';
import { createActivation } from '../plugin-admin/activation.mjs';
import { createActivationRoutes } from '../plugin-admin/activation.routes.mjs';
import { createRbac } from '../rbac/index.mjs';
import { isFirstInstall, resolveKeyring } from '../secrets/keyring.mjs';
import { createVault } from '../secrets/vault.mjs';
import { createSettings } from '../settings/settings.mjs';
import { createSetup } from '../setup/setup.mjs';
import { routes as setupRoutes } from '../setup/setup.routes.mjs';
import { createStageState } from '../setup/stage.mjs';
import { prepareSystemStore, readBootRecord } from '../store/index.mjs';
import { checkBootRecord, tokenMatcher } from './boot-checks.mjs';
import { defaultImagePinsFile, readImagePins } from './image-pins.mjs';
import { createKernelLoader } from './loader-adapter.mjs';
import { assertLoader } from './plugin-seam.mjs';
import { registerRoutes } from './stage-routes.mjs';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const SYSTEM = Object.freeze({ type: 'system' });
const KERNEL_POLICIES = Object.freeze(['plugin:install']);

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
  } = options;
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

    const {
      store: sqliteStore,
      applied,
      bootRecord,
    } = await prepareSystemStore({
      dataDir: config.paths.dataDir,
      onHookError: (error) => logger.warn('after_commit_hook_failed', { error }),
    });
    // Modules hold the active store. The cutover retargets it by generation; the SQLite store stays the boot anchor.
    const active = createActiveStore(sqliteStore, { generation: bootRecord.generation });
    const store = active.store;
    lifecycle.addShutdownHook('store', () => store.close());
    checkBootRecord(bootRecord);
    logger.info('boot_record', {
      provider: bootRecord.provider,
      generation: bootRecord.generation,
      state: bootRecord.state,
      migrations_applied: applied.length,
    });

    const vault = createVault({ keyring });
    await vault.assertReadable(store);
    const audit = createAudit({ store, retentionDays: config.auditRetentionDays });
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

    const auth = createAuthService({
      store,
      audit,
      clock,
      publicUrl: config.publicUrl,
      sessionAbsoluteMs: config.sessionAbsoluteDays * DAY,
      sessionIdleMs: config.sessionIdleHours * HOUR,
      beforeDisable: rbac.assertIdentityNotLastSuperuser,
      afterCreate: (tx, identity) =>
        rbac.actors.create(tx, { type: identity.actorType, id: identity.id, displayName: identity.displayName }),
    });
    const stage = createStageState({ store, clock });
    await stage.refresh();
    const setup = createSetup({ store, audit, auth, rbac, stage, logger, clock });

    const metrics = createMetrics();
    const readiness = createReadiness({ logger });
    readiness.add('store', async () => {
      await store.get('SELECT 1 AS ok');
      return { ok: true };
    });
    readiness.add('boot-record', async () => {
      const current = await readBootRecord(sqliteStore);
      return { ok: current?.state === 'active' && current.generation === active.control.current().generation };
    });
    readiness.add('write-gate', async () => ({ ok: true, detail: gate.status() }));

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

    /** @type {ReturnType<typeof assertLoader> | null} */
    let loader = null;
    /** @type {ReturnType<typeof createActivation> | null} */
    let activation = null;
    /** @type {ReturnType<typeof createMaintenance> | null} */
    let maintenance = null;
    const activationRoutes = createActivationRoutes(() => ({ activation }));
    const maintenanceRoutes = createMaintenanceRoutes(() => ({ maintenance }));

    async function buildApp(state = {}) {
      const layer = createRouteLayer({
        getStage: stage.current,
        authorize: rbac.authorize,
        authenticate: rbac.withPermissions(chainAuthenticators(auth.authenticate, rbac.authenticateApiKey)),
        logger,
        metrics,
        lifecycle,
        onDenied,
        gate,
        services: { auth, setup, readiness, metricsToken: tokenMatcher(config.metricsToken) },
      });
      registerRoutes(layer, [...coreRoutes, ...authRoutes, ...setupRoutes, ...activationRoutes, ...maintenanceRoutes]);
      registerRoutes(layer, loader?.appRoutes?.(state) ?? []);
      return { layer, routeCount: layer.routes().length };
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
        allowRun: () => !gate.isHeld(),
      }),
    );
    readiness.add('plugins', async () => ({
      ok: true,
      detail: { plugins: loader.states(), restart_recommended: loader.restartRecommended() },
    }));

    const settings = createSettings({ audit, vault });
    maintenance = createMaintenance({ gate, settings, store, logger });
    await maintenance.load();

    activation = createActivation({
      loader,
      swap,
      stage,
      mode: config.activation,
    });
    if (typeof loader.host?.jobs?.settled === 'function') gate.addDrainable('jobs', () => loader.host.jobs.settled());
    await swap.install();

    // Expired sessions and old audit rows are removed on a timer that never keeps the process alive.
    const housekeeping = setInterval(() => {
      for (const job of [() => auth.purge(), () => audit.prune()])
        Promise.resolve()
          .then(job)
          .catch((error) => logger.warn('maintenance_failed', { error }));
    }, maintenanceMs);
    housekeeping.unref();
    // Hooks run in reverse order of registration: housekeeping, buffers, plugins, final flush, store.
    lifecycle.addShutdownHook('plugins', () => loader.stop(), { timeoutMs: 120_000 });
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

    return Object.freeze({
      config,
      logger,
      store,
      storeControl: active.control,
      sqliteStore,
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
  } catch (error) {
    await lifecycle.shutdown('boot_failed').catch(() => {});
    throw error;
  }
}
