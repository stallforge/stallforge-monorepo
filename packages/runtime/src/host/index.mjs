// The host areas as one object. invoke(plugin, qualified, args) is what the loader hands to the SDK loopback transport:
// it checks the method exists, the plugin is known and the capability was declared (the facade already refused and audited an
// undeclared call; this check keeps the host safe on its own), then dispatches to the area. attach and detach are called
// when a plugin becomes active or is detached.
import { METHODS } from '#sdk';
import {
  createAuditArea,
  createCryptoArea,
  createDataArea,
  createI18nArea,
  createSecrets,
  createSettingsArea,
  settingOf,
} from './areas.mjs';
import { createPluginsArea, createSlotsArea } from './dispatch.mjs';
import { bad, HostError, toHostError } from './errors.mjs';
import { createEvents } from './events.mjs';
import { createJobs } from './jobs.mjs';
import { createNetworkArea } from './network.mjs';
import { createStatesArea } from './states.mjs';
import { createWebhooks } from './webhooks.mjs';

const platform = (_plugin) => ({ tenant: null, store: null });

function sinkEntry(entry) {
  const both = entry.scope?.tenantId != null || entry.scope?.storeId != null;
  return {
    id: entry.id,
    at: entry.at,
    actor: entry.actor?.id ? `${entry.actor.type}:${entry.actor.id}` : String(entry.actor?.type ?? 'system'),
    action: entry.action,
    target: entry.target ?? null,
    outcome: entry.outcome,
    scope: both ? { tenant_id: entry.scope.tenantId ?? null, store_id: entry.scope.storeId ?? null } : null,
    details: entry.details ?? {},
  };
}

export function createHostAreas({
  store,
  audit,
  vault,
  settings,
  backend,
  loader,
  log,
  clock = () => new Date(),
  network = {},
  scope = platform,
  allowRun = () => true,
  outbox = null,
  tickLock = null,
  onRun = null,
  areas = {},
}) {
  const manifestOf = (name) => loader.manifestOf(name);
  let currentScope = scope;
  const secrets = createSecrets({ vault, store, manifestOf });
  const data = createDataArea({ backend, manifestOf, scope: (plugin) => currentScope(plugin) });
  const events = createEvents({
    call: loader.call,
    manifestOf,
    isActive: loader.isActive,
    claimants: loader.claimants,
    log,
    clock,
    outbox,
    scope: (plugin) => currentScope(plugin),
  });
  const jobs = createJobs({
    call: loader.call,
    manifestOf,
    isActive: loader.isActive,
    log,
    clock,
    allowRun,
    tickLock,
    onRun,
  });
  const webhooks = createWebhooks({ call: loader.call, manifestOf, isActive: loader.isActive });
  const settingsArea = createSettingsArea({
    settings,
    store,
    manifestOf,
    scope: (plugin) => currentScope(plugin),
  });
  const cryptoArea = createCryptoArea({ secrets });
  const auditArea = createAuditArea({ audit, scope: (plugin) => currentScope(plugin) });
  const networkArea = createNetworkArea({ manifestOf, secrets, ...network });
  const i18n = createI18nArea();
  const slots = createSlotsArea({
    loader,
    scope: (plugin) => currentScope(plugin),
    log,
  });
  const plugins = createPluginsArea({
    loader,
    scope: (plugin) => currentScope(plugin),
  });
  const states = createStatesArea({
    bridge: {
      manifestOf,
      isActive: (name) => loader.isActive(name),
      list: () => (typeof loader.list === 'function' ? loader.list() : []),
    },
  });
  const sinks = new Map();

  async function invoke(plugin, qualified, args) {
    if (typeof qualified !== 'string' || !Object.hasOwn(METHODS, qualified))
      throw new HostError('unknown_method', `method ${String(qualified)} does not exist`);
    const manifest = manifestOf(plugin);
    if (manifest === null) throw new HostError('unknown_plugin', `plugin ${plugin} is not attached`);
    const needed = METHODS[qualified];
    // A method mapped to null needs no capability (states.list / states.check).
    if (needed !== null && !(manifest.capabilities ?? []).includes(needed)) {
      await audit.recordNow({
        actor: { type: 'plugin', id: plugin },
        action: 'capability.denied',
        target: qualified,
        outcome: 'denied',
        details: { capability: needed, method: qualified },
      });
      throw new HostError('capability_denied', `the manifest does not declare ${needed}`, {
        capability: needed,
        method: qualified,
      });
    }
    const [area, method] = qualified.split('.');
    try {
      if (Object.hasOwn(areas, area)) {
        const handler = areas[area];
        if (handler === undefined || typeof handler.call !== 'function')
          throw new HostError('unavailable', `area ${area} is not available`);
        return await handler.call(plugin, method, args);
      }
      switch (area) {
        case 'data':
          return await data.call(plugin, method, args);
        case 'settings':
          return await settingsArea.call(plugin, method, args);
        case 'events':
          if (method !== 'emit') return events.subscribe(plugin, args[0], args[1]);
          if (!(manifest.events?.emits ?? []).includes(args[0]))
            throw new HostError('event_not_declared', `event ${String(args[0])} is not in events.emits`, {
              event: String(args[0]),
            });
          return await events.emit(plugin, args[0], args[1] ?? null);
        case 'jobs':
          return method === 'cancel' ? jobs.cancel(plugin, args[0]) : jobs.register(plugin, args[0], args[1]);
        case 'network':
          return await networkArea.call(plugin, method, args);
        case 'crypto':
          return await cryptoArea.call(plugin, method, args);
        case 'audit':
          return await auditArea.call(plugin, method, args);
        case 'i18n':
          return i18n.call(plugin, method, args);
        case 'slots':
          return await slots.call(plugin, method, args);
        case 'plugins':
          return await plugins.call(plugin, method, args);
        case 'states':
          return await states.call(plugin, method, args);
        default:
          throw new HostError('unavailable', `area ${area} is not available`);
      }
    } catch (error) {
      const mapped = toHostError(error);
      if (mapped.code === 'internal_error') log.error('host_call_failed', { plugin, method: qualified, error });
      throw mapped;
    }
  }

  function attach(plugin) {
    jobs.attach(plugin);
    if ((manifestOf(plugin)?.slots ?? []).some((claim) => claim.slot === 'audit-sink')) {
      const remove = audit.addSink({
        name: `plugin:${plugin}`,
        handle: (entry) =>
          entry.actor?.type === 'plugin' && entry.actor.id === plugin
            ? undefined
            : loader.call(plugin, 'write', { entries: [sinkEntry(entry)] }),
      });
      sinks.set(plugin, remove);
    }
  }
  function detach(plugin) {
    events.drop(plugin);
    jobs.detach(plugin);
    data.detach(plugin);
    sinks.get(plugin)?.();
    sinks.delete(plugin);
  }

  async function setSetting(plugin, key, value, actor = { type: 'system' }, scope) {
    const declared = settingOf(manifestOf(plugin), key);
    if (declared === undefined || declared.type === 'secret')
      throw new HostError('unknown_setting', `${String(key)} is not a declared plain setting`);
    const ok = declared.type === 'enum' ? declared.values.includes(value) : typeof value === declared.type;
    if (!ok) throw bad(`value does not match the setting type ${declared.type}`, 'bad_setting_value');
    await store.transaction((tx) => settings.set(tx, { owner: plugin, key, value, actor, scope }));
  }
  async function setSecret(plugin, key, value, actor = { type: 'system' }) {
    if (settingOf(manifestOf(plugin), key)?.type !== 'secret' || typeof value !== 'string' || value === '')
      throw new HostError('unknown_setting', `${String(key)} is not a declared secret setting`);
    await store.transaction((tx) => settings.setSecret(tx, { owner: plugin, key, plaintext: value, actor }));
  }

  return Object.freeze({
    invoke,
    attach,
    detach,
    close() {
      jobs.close();
      for (const remove of sinks.values()) remove();
      sinks.clear();
    },
    events,
    jobs,
    webhooks,
    secrets,
    i18n,
    slots,
    setScope(next) {
      currentScope = typeof next === 'function' ? next : () => ({ ...next });
    },
    setOutbox(next) {
      events.setOutbox(next);
    },
    setSetting,
    setSecret,
  });
}
