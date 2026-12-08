// The boot pipeline. Phase one inspects every enabled entry on its own (trust, manifest, SDK range, bundle, scan). Phase two
// orders the survivors and qualifies them one by one (dormancy, dependencies, approval, slot, settings). Phase three
// starts them in order (tables, policies, import, activate). A bad plugin never stops the others, except a required plugin
// with missing settings, which aborts boot before anything starts.
import fs from 'node:fs';
import path from 'node:path';
import { sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { SDK_VERSION } from '#sdk';
import { resolveLimits } from '#sdk/host-contract';
import { pluginSecretEnvName } from '../config/index.mjs';
import { checkImagePin } from '../kernel/image-pins.mjs';
import { silentLogger } from '../obs/log.mjs';
import { CORE_POLICIES } from '../rbac/policies.mjs';
import { importSecretsFromEnv } from '../secrets/env-import.mjs';
import { validateAdminModules } from './admin-modules.mjs';
import { checkSdkRange, readBundle, readManifest, scanBundle } from './bundle.mjs';
import { createInstances, createTimeoutGuard } from './instance.mjs';
import { readPluginList } from './list.mjs';
import { topoSort } from './order.mjs';
import { capabilitiesHash, createPluginRegistry } from './registry.mjs';
import { BootAbortError, LoadRefusal, park } from './result.mjs';
import { buildRoutes, routeStagesFor } from './routes.mjs';
import { checkSettings } from './settings-check.mjs';
import { applyTables } from './tables.mjs';

const DORMANT_EXEMPT = new Set(['database', 'example']);
const policyList = (manifest) =>
  (manifest.policies ?? []).flatMap((item) => item.operations.map((operation) => `${item.resource}:${operation}`));

export function createPluginBoot(options) {
  const {
    store,
    audit,
    vault,
    settings,
    policies,
    paths,
    env = process.env,
    getStage,
    dormancy = 'on',
    imageDir = null,
    imagePins = null,
    sdkVersion = SDK_VERSION,
    publishableGate = null,
    responseCache = null,
    unreviewedGate = null,
    childRunner = null,
    log = silentLogger,
    clock = () => new Date(),
  } = options;
  if (typeof getStage !== 'function') throw new TypeError('createLoader needs getStage()');
  if (imagePins === null) log.info('image_pins_absent');
  const limits = resolveLimits(options.limits);
  const guard = options.guard ?? createTimeoutGuard({ limits });
  const instances = createInstances({
    audit,
    guard,
    limits,
    log,
    invoke: options.invoke,
    timerCount: options.timerCount,
    onDetached: options.onDetached,
    childRunner,
  });
  const registry = createPluginRegistry({ store, audit, clock });
  const known = new Map();
  const claims = new Map();
  const secretEnvOwners = new Map();
  const activeOrder = [];
  let listProblems = [];
  let bootLoads = 0;

  const makeRecord = (entry) => ({
    entry,
    name: entry.name,
    state: 'installed',
    manifest: null,
    manifestBytes: null,
    reg: null,
    bundle: null,
    caps: null,
    code: null,
    reason: null,
    message: null,
  });
  const view = (record) => ({
    name: record.name,
    version: record.manifest?.version ?? null,
    type: record.manifest?.type ?? null,
    trust: record.entry.trust,
    source: record.entry.source,
    required: record.manifest?.required === true,
    state: record.state,
    code: record.code,
    reason: record.reason,
    message: record.message,
  });
  const persist = (record, actor) =>
    registry.save({
      name: record.name,
      version: record.manifest?.version,
      type: record.manifest?.type,
      trust: record.entry.trust,
      source: record.entry.source,
      dir: record.entry.rawDir,
      required: record.manifest?.required === true,
      state: record.state,
      reasonCode: record.reason,
      reason: record.message,
      bundleSha256: record.bundle?.sha256,
      manifestSha256: record.reg?.manifest?.sha256,
      capabilitiesHash: record.caps,
      actor,
    });

  function releaseClaims(name) {
    for (const [slot, holder] of [...claims]) if (holder === name) claims.delete(slot);
  }

  async function settle(record, refusal, actor) {
    record.state = refusal.state;
    record.code = refusal.code;
    record.reason = refusal.reason;
    record.message = refusal.message;
    releaseClaims(record.name);

    await persist(record, actor);
    if (refusal.state === 'refused')
      log.warn('plugin_refused', {
        plugin: record.name,
        code: refusal.code,
        reason: refusal.reason,
        message: refusal.message,
      });
    else log.info(`plugin_${refusal.state}`, { plugin: record.name, reason: refusal.reason });
  }

  async function attempt(record, work) {
    try {
      await work();
      return true;
    } catch (error) {
      if (error instanceof LoadRefusal) {
        await settle(record, error);
        return false;
      }
      throw error;
    }
  }

  async function assertUnreviewedAllowed(name) {
    if (unreviewedGate === null)
      throw new LoadRefusal(
        name,
        'precondition_failed',
        'trust_unsupported',
        'trust unreviewed is not supported by this loader',
      );
    const status = await unreviewedGate.status();
    if (!status.node_ok)
      throw new LoadRefusal(
        name,
        'precondition_failed',
        'unreviewed_node_too_old',
        `an unreviewed plugin needs Node ${status.node_min} or later and this is Node ${status.node_version}; run the doctor command for details`,
        { node_version: status.node_version, node_min: status.node_min },
      );
    if (!status.setting_on)
      throw new LoadRefusal(
        name,
        'precondition_failed',
        'unreviewed_setting_off',
        'is unreviewed and the instance setting that allows unreviewed plugins is off',
      );
    if (childRunner === null)
      throw new LoadRefusal(
        name,
        'precondition_failed',
        'child_runner_missing',
        'the child-process runner is not attached to this loader',
      );
  }

  // Phase one: nothing here imports plugin code.
  async function inspect(record) {
    const { entry } = record;
    if (entry.trust === 'unreviewed') await assertUnreviewedAllowed(entry.name);
    const { manifest, manifestBytes } = readManifest(entry);
    if (manifest.type === 'database' && entry.trust !== 'official') {
      throw new LoadRefusal(
        entry.name,
        'precondition_failed',
        'trust_unsupported',
        'a database plugin must have trust official; the database provider is always official and in-process',
      );
    }
    if (entry.trust === 'unreviewed' && (manifest.capabilities ?? []).includes('network:fetch_dynamic')) {
      throw new LoadRefusal(
        entry.name,
        'precondition_failed',
        'unreviewed_capability_refused',
        'an unreviewed plugin may reach only the network domains its manifest declares; network:fetch_dynamic is refused',
      );
    }
    checkSdkRange(entry, manifest, sdkVersion);
    const { reg, source, file, sha256 } = readBundle(entry, manifest, manifestBytes);
    const profile =
      entry.source === 'image' && manifest.type === 'database'
        ? 'database-driver'
        : entry.source === 'image' && manifest.type === 'file-storage'
          ? 'storage'
          : undefined;
    const scanned = scanBundle(entry, manifest, source, { profile });
    for (const warning of scanned.warnings) log.warn('plugin_scan_warning', { plugin: entry.name, warning });
    const own = new Set(policyList(manifest));
    for (const route of manifest.routes ?? []) {
      // public, publishable and customer are route-only kinds; they are not declared in the plugin policy list.
      if (
        route.policy !== 'public' &&
        route.policy !== 'publishable' &&
        route.policy !== 'customer' &&
        !own.has(route.policy) &&
        !CORE_POLICIES.includes(route.policy)
      ) {
        throw new LoadRefusal(
          entry.name,
          'manifest_invalid',
          'policy_undeclared',
          `route ${route.method} ${route.path} names the policy ${route.policy}, which neither the manifest nor the core declares`,
        );
      }
    }
    // A bad module skips that entry only; it never refuses the whole plugin.
    if (entry.dir) {
      for (const problem of validateAdminModules({ manifest, dir: entry.dir })) {
        log.warn('plugin_admin_module', {
          plugin: entry.name,
          id: problem.id,
          code: problem.code,
          message: problem.message,
        });
      }
    }
    Object.assign(record, {
      manifest,
      manifestBytes,
      reg,
      bundle: file === null ? null : { file, sha256 },
      state: 'ready',
    });
  }

  // Phase two.
  async function qualify(record) {
    const { manifest, entry } = record;
    const name = entry.name;
    const stage = getStage();
    if (dormancy === 'on' && stage !== 'commerce' && !DORMANT_EXEMPT.has(manifest.type)) {
      throw park(
        name,
        'dormant',
        'dormant_stage',
        `stays dormant until a commerce database is active (stage ${stage}, type ${manifest.type})`,
      );
    }
    let dormantDependency = null;
    for (const dependency of manifest.dependencies ?? []) {
      const other = known.get(dependency.plugin);
      if (other === undefined)
        throw new LoadRefusal(
          name,
          'precondition_failed',
          'dependency_missing',
          `requires ${dependency.plugin} ${dependency.range}, which is not installed`,
        );
      if (other.manifest !== null && !sdkSatisfies(dependency.range, other.manifest.version)) {
        throw new LoadRefusal(
          name,
          'precondition_failed',
          'dependency_range',
          `requires ${dependency.plugin} ${dependency.range} but ${other.manifest.version} is installed`,
        );
      }
      if (other.state === 'dormant') {
        dormantDependency = other.name;
        continue;
      }
      if (other.state !== 'ready' && other.state !== 'active')
        throw new LoadRefusal(
          name,
          'precondition_failed',
          'dependency_inactive',
          `requires ${dependency.plugin}, which is ${other.state}`,
        );
    }
    if (dormantDependency !== null)
      throw park(name, 'dormant', 'dormant_dependency', `stays dormant because ${dormantDependency} is dormant`);

    record.caps = capabilitiesHash(manifest);
    if (imagePins !== null && entry.source === 'image' && entry.trust === 'official') {
      const pinMessage = checkImagePin(imagePins, {
        name,
        type: manifest.type,
        sha256: record.bundle?.sha256,
      });
      if (pinMessage !== null) {
        throw new LoadRefusal(name, 'precondition_failed', 'bundle_hash_mismatch', pinMessage);
      }
    }
    if ((await registry.approvalFor(name, manifest.version, record.caps)) === null) {
      if (entry.source === 'image' && entry.trust === 'official')
        await store.transaction((tx) => registry.recordApproval(tx, { manifest, approvedBy: 'system' }));
      else {
        throw park(
          name,
          'awaiting_approval',
          'awaiting_approval',
          `waits for an operator to approve the capabilities: ${manifest.capabilities.join(', ') || '(none)'}`,
          'precondition_failed',
        );
      }
    }

    const taken = [];
    for (const claim of (manifest.slots ?? []).filter((item) => item.mode === 'exclusive')) {
      const key = `${claim.slot}|${claim.scope_value ?? '*'}`;
      const holder = claims.get(key);
      if (holder !== undefined && holder !== name) {
        for (const earlier of taken) claims.delete(earlier);
        throw new LoadRefusal(
          name,
          'slot_conflict',
          'slot_conflict',
          `cannot take the exclusive slot ${claim.slot} because ${holder} already holds it`,
          { slot: claim.slot, active_plugin: holder },
        );
      }
      claims.set(key, name);
      taken.push(key);
    }

    const secrets = (manifest.settings ?? []).filter((item) => item.type === 'secret');
    for (const declaration of secrets) {
      const variable = pluginSecretEnvName(name, declaration.key);
      const owner = secretEnvOwners.get(variable);
      if (owner !== undefined && owner !== `${name}/${declaration.key}`) {
        throw new LoadRefusal(
          name,
          'conflict',
          'secret_env_collision',
          `the secret setting ${declaration.key} reads ${variable}, which ${owner} also uses`,
        );
      }
      secretEnvOwners.set(variable, `${name}/${declaration.key}`);
    }
    if (secrets.length > 0)
      await importSecretsFromEnv({
        store,
        vault,
        audit,
        env,
        declarations: secrets.map((item) => ({ owner: name, key: item.key })),
        actor: { type: 'system' },
      });
    // Bundled file-storage plugins need a disk root; default to the instance uploads folder when unset.
    if (manifest.type === 'file-storage' && (manifest.settings ?? []).some((item) => item.key === 'root')) {
      const current = await settings.get(store, { owner: name, key: 'root' });
      if (typeof current !== 'string' || current === '') {
        const root =
          typeof paths?.uploads === 'string' && paths.uploads !== ''
            ? paths.uploads
            : path.join(paths?.dataDir ?? process.cwd(), 'uploads');
        fs.mkdirSync(root, { recursive: true, mode: 0o700 });
        await store.transaction((tx) =>
          settings.set(tx, { owner: name, key: 'root', value: root, actor: { type: 'system' } }),
        );
      }
    }
    const checked = await checkSettings({ manifest, store, settings, vault });
    if (!checked.ok) {
      const text = [
        ...(checked.missing.length > 0 ? [`missing required settings: ${checked.missing.join(', ')}`] : []),
        ...checked.invalid.map((item) => `${item.key} ${item.rule}`),
      ].join('; ');
      if (manifest.required === true)
        throw new BootAbortError(name, `required plugin ${name} cannot start: ${text}`, [
          ...checked.missing.map((key) => ({ key, rule: 'missing' })),
          ...checked.invalid,
        ]);
      throw new LoadRefusal(
        name,
        checked.missing.length > 0 ? 'not_configured' : 'bad_input',
        checked.missing.length > 0 ? 'setting_missing' : 'setting_invalid',
        text,
      );
    }
    record.state = 'ready';
  }

  // Phase three.
  async function start(record, { prepared = null } = {}) {
    const { manifest, entry } = record;
    const name = entry.name;
    for (const dependency of manifest.dependencies ?? []) {
      const other = known.get(dependency.plugin);
      if (other?.state !== 'active')
        throw new LoadRefusal(
          name,
          'precondition_failed',
          'dependency_inactive',
          `requires ${dependency.plugin}, which is ${other?.state ?? 'absent'}`,
        );
    }
    await applyTables({ store, manifest, clock });
    const declared = policyList(manifest);
    if (declared.length > 0) {
      try {
        await store.transaction((tx) =>
          policies.register(tx, { owner: name, policies: declared, actor: { type: 'system' } }),
        );
      } catch (error) {
        const err = /** @type {{ code?: string, message?: string }} */ (error);
        if (err?.code === 'rbac_exists') throw new LoadRefusal(name, 'conflict', 'policy_conflict', err.message ?? '');
        throw error;
      }
    }
    await instances.attach({
      name,
      manifest,
      file: record.bundle?.file ?? null,
      sha256: record.bundle?.sha256 ?? null,
      trust: entry.trust,
      prepared,
    });
    Object.assign(record, { state: 'active', code: null, reason: null, message: null });
    if (!activeOrder.includes(name)) activeOrder.push(name);
    await persist(record);
    log.info('plugin_active', { plugin: name, version: manifest.version });
  }

  async function loadAll() {
    const listed = readPluginList(paths.pluginList, { pluginsDir: paths.plugins, imageDir });
    if (listed.fatal) throw new BootAbortError(null, listed.problems[0].message, listed.problems);
    listProblems = listed.problems;
    for (const problem of listProblems)
      log.warn('plugin_list_entry_invalid', { plugin: problem.plugin, message: problem.message });
    const names = new Set(listed.entries.map((item) => item.name));
    for (const row of await registry.list()) {
      if (!names.has(row.name) && row.state !== 'deactivated') {
        await registry.save({
          name: row.name,
          version: row.version,
          type: row.plugin_type,
          trust: row.trust,
          source: row.source,
          dir: row.dir,
          required: row.required === 1,
          state: 'deactivated',
          reasonCode: 'not_listed',
          reason: `plugin ${row.name}: no longer in the plugin list`,
          bundleSha256: row.bundle_sha256,
          manifestSha256: row.manifest_sha256,
          capabilitiesHash: row.capabilities_hash,
        });
      }
    }
    const candidates = [];
    for (const entry of listed.entries) {
      const record = makeRecord(entry);
      known.set(entry.name, record);
      if (!entry.enabled) {
        await settle(record, park(entry.name, 'deactivated', 'disabled', 'is switched off in the plugin list'));
        continue;
      }
      if (await attempt(record, () => inspect(record))) candidates.push(record);
    }
    const { order, cyclic } = topoSort(
      candidates.map((item) => ({
        name: item.name,
        required: item.manifest.required === true,
        dependencies: item.manifest.dependencies ?? [],
      })),
    );
    for (const name of cyclic)
      await settle(
        known.get(name),
        new LoadRefusal(
          name,
          'precondition_failed',
          'dependency_cycle',
          `is part of, or depends on, a dependency cycle among ${cyclic.join(', ')}`,
        ),
      );
    for (const name of order) await attempt(known.get(name), () => qualify(known.get(name)));
    for (const name of order) {
      const record = known.get(name);
      if (record.state === 'ready') await attempt(record, () => start(record));
    }
    bootLoads = instances.loads();
    return summary();
  }

  /** Runs the whole pipeline again for one plugin with a fresh module instance (breaker or operator reactivation). */
  async function reactivateOne(name) {
    const listed = readPluginList(paths.pluginList, { pluginsDir: paths.plugins, imageDir });
    const entry = listed.entries.find((item) => item.name === name);
    if (entry === undefined || !entry.enabled)
      throw new LoadRefusal(name, 'precondition_failed', 'disabled', 'is not enabled in the plugin list');
    const record = makeRecord(entry);
    known.set(name, record);
    if (await attempt(record, () => inspect(record))) {
      if (await attempt(record, () => qualify(record))) await attempt(record, () => start(record));
    }
    return record;
  }

  /** In-place upgrade of an active child plugin: the old process keeps serving until the new one is ready. */
  async function upgradeOne(name) {
    const current = known.get(name);
    if (current === undefined || current.state !== 'active' || current.entry.trust !== 'unreviewed')
      throw new LoadRefusal(
        name,
        'precondition_failed',
        'operator',
        'only an active unreviewed plugin is upgraded in place',
      );
    const listed = readPluginList(paths.pluginList, { pluginsDir: paths.plugins, imageDir });
    const entry = listed.entries.find((item) => item.name === name);
    if (entry === undefined || !entry.enabled)
      throw new LoadRefusal(name, 'precondition_failed', 'disabled', 'is not enabled in the plugin list');
    const next = makeRecord(entry);
    let prepared;
    try {
      await inspect(next);
      await qualify(next);
      prepared = await instances.prepareChild({ name, manifest: next.manifest, file: next.bundle.file });
    } catch (error) {
      if (error instanceof LoadRefusal)
        return { plugin: name, state: 'kept', reason: error.reason, message: error.message };
      throw error;
    }
    known.set(name, next);
    await attempt(next, () => start(next, { prepared }));
    return next;
  }

  const call = (name, handler, input) => instances.callHandler(name, handler, input);
  const routes = () =>
    [...known.values()]
      .filter((record) => record.state === 'active')
      .flatMap((record) =>
        buildRoutes(record.manifest, call, routeStagesFor(record.manifest), {
          gate: publishableGate,
          pluginDir: record.entry.dir,
          responseCache,
        }),
      );
  const dependentsOf = (name) =>
    [...known.values()]
      .filter(
        (record) =>
          record.name !== name &&
          ['active', 'ready', 'dormant', 'awaiting_approval'].includes(record.state) &&
          (record.manifest?.dependencies ?? []).some((item) => item.plugin === name),
      )
      .map((record) => record.name);
  function summary() {
    return { plugins: [...known.values()].map(view), order: [...activeOrder], listProblems, loads: instances.loads() };
  }

  return {
    known,
    loadAll,
    reactivateOne,
    upgradeOne,
    settle,
    releaseClaims,
    routes,
    call,
    registry,
    instances,
    guard,
    limits,
    activeOrder,
    view,
    summary,
    dependentsOf,
    paths,
    imageDir,
    log,
    unreviewedGate,
    childRunner,
    bootLoads: () => bootLoads,
  };
}
