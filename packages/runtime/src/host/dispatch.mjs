// Slot and plugin service dispatch for the real host. Depth is tracked per async context with
// AsyncLocalStorage, so the guard applies to in-process plugins only (the same process that holds
// the call stack). The host never retries a provider or service call on its own.
import { AsyncLocalStorage } from 'node:async_hooks';
import slotsRegistry from '#contracts/slots.json' with { type: 'json' };
import { compileShape, getShape } from '#contracts/src/slot-shapes/index.mjs';
import { bad, HostError, isListed } from './errors.mjs';

export const MAX_CALL_DEPTH = 8;

const SLOT_BY_NAME = new Map(slotsRegistry.slots.map((slot) => [slot.name, slot]));
const depthStore = new AsyncLocalStorage();
/** @type {Map<string, ReturnType<typeof compileShape>>} */
const compiledBySlot = new Map();

function compiledFor(slot) {
  const cached = compiledBySlot.get(slot);
  if (cached) return cached;
  const shape = getShape(slot);
  if (shape === null) return null;
  const compiled = compileShape(shape);
  compiledBySlot.set(slot, compiled);
  return compiled;
}

function handlerSchema(slot, handler) {
  const compiled = compiledFor(slot);
  if (compiled === null) throw new HostError('not_found', `slot ${slot} has no shape`, { slot });
  const schema = compiled.handler(handler);
  if (schema === null) throw new HostError('not_found', `handler ${handler} is not on slot ${slot}`, { slot, handler });
  return schema;
}

function validateInput(slot, handler, input) {
  const problems = handlerSchema(slot, handler).inputProblems(input ?? null);
  if (problems.length > 0) throw bad(problems[0], 'slot_input');
}

function validateOutput(slot, handler, output) {
  const problems = handlerSchema(slot, handler).outputProblems(output ?? null);
  if (problems.length > 0) {
    throw new HostError('handler_failed', `provider returned an invalid ${slot}.${handler} result`, {
      problems,
    });
  }
}

function mapProviderError(error) {
  if (error instanceof HostError) return error;
  if (isListed(error?.code)) {
    return new HostError(error.code, String(error.message ?? error.code).slice(0, 300), error.details ?? null);
  }
  return new HostError('handler_failed', String(error?.message ?? error).slice(0, 300), {
    plugin_code: typeof error?.code === 'string' ? error.code : null,
  });
}

async function withDepth(fn) {
  const current = depthStore.getStore() ?? 0;
  if (current >= MAX_CALL_DEPTH) {
    throw new HostError('unavailable', `nested call depth limit of ${MAX_CALL_DEPTH} exceeded`, {
      limit: MAX_CALL_DEPTH,
    });
  }
  return depthStore.run(current + 1, fn);
}

async function callOnce(loader, provider, handler, input) {
  try {
    return await loader.call(provider, handler, input);
  } catch (error) {
    throw mapProviderError(error);
  }
}

/**
 * @param {{ loader: { call: Function, claimants: Function }, scope?: Function, log?: object }} opts
 */
export function createSlotsArea({ loader }) {
  return {
    /**
     * @param {string} _plugin
     * @param {string} method
     * @param {unknown[]} args
     */
    async call(_plugin, method, args) {
      if (method !== 'call') throw new HostError('unknown_method', `method slots.${method} does not exist`);
      if (args.length !== 1 || !args[0] || typeof args[0] !== 'object')
        throw bad('slots.call takes one input object', 'bad_shape');
      const { slot, handler, input = null, provider } = /** @type {Record<string, unknown>} */ (args[0]);
      if (typeof slot !== 'string' || typeof handler !== 'string')
        throw bad('slot and handler must be strings', 'bad_shape');
      const registry = SLOT_BY_NAME.get(slot);
      if (!registry) throw new HostError('not_found', `slot ${slot} is not in the registry`, { slot });

      // Channel-scoped slots (notification) route on input.channel; every other slot ignores it.
      const channel = /** @type {Record<string, unknown> | null} */ (input)?.channel;
      const scopeValue = registry.scope === 'channel' && typeof channel === 'string' ? channel : undefined;
      const holders = loader.claimants(slot, scopeValue) ?? [];
      if (registry.mode === 'fan-out') {
        validateInput(slot, handler, input);
        return withDepth(async () => {
          const results = [];
          for (const name of holders) {
            const result = await callOnce(loader, name, handler, input);
            validateOutput(slot, handler, result);
            results.push({ provider: name, result });
          }
          return results;
        });
      }

      let providerName = typeof provider === 'string' ? provider : undefined;
      if (registry.mode === 'multi') {
        if (typeof providerName !== 'string' || providerName === '')
          throw bad(`slot ${slot} is ${registry.mode} and needs a provider`, 'provider_required');
        if (!holders.includes(providerName)) {
          throw new HostError('not_found', `plugin ${providerName} does not claim slot ${slot}`, {
            slot,
            provider: providerName,
          });
        }
      } else {
        // A named provider wins when it is a claimant (getStatus and describe carry no channel); else the best match.
        const holder = providerName !== undefined && holders.includes(providerName) ? providerName : holders[0];
        if (providerName !== undefined && providerName !== holder) {
          throw new HostError('not_found', `plugin ${String(providerName)} does not claim slot ${slot}`, {
            slot,
            provider: providerName,
          });
        }
        providerName = holder;
        if (!providerName) throw new HostError('not_found', `no plugin claims slot ${slot}`, { slot });
      }

      validateInput(slot, handler, input);
      return withDepth(async () => {
        const result = await callOnce(loader, providerName, handler, input);
        validateOutput(slot, handler, result);
        return result;
      });
    },
  };
}

/**
 * @param {{ loader: { call: Function, manifestOf: Function }, scope?: Function }} opts
 */
export function createPluginsArea({ loader }) {
  return {
    /**
     * @param {string} plugin
     * @param {string} method
     * @param {unknown[]} args
     */
    async call(plugin, method, args) {
      if (method !== 'call') throw new HostError('unknown_method', `method plugins.${method} does not exist`);
      if (args.length !== 1 || !args[0] || typeof args[0] !== 'object')
        throw bad('plugins.call takes one input object', 'bad_shape');
      const { plugin: callee, service, input = null } = /** @type {Record<string, unknown>} */ (args[0]);
      if (typeof callee !== 'string' || typeof service !== 'string')
        throw bad('plugin and service must be strings', 'bad_shape');
      const caller = loader.manifestOf(plugin);
      if (caller === null) throw new HostError('unknown_plugin', `plugin ${plugin} is not attached`);
      const deps = caller.dependencies ?? [];
      if (!deps.some((item) => item.plugin === callee)) {
        throw new HostError('capability_denied', `plugin ${callee} is not listed in dependencies`, {
          plugin: callee,
          service,
        });
      }
      const calleeManifest = loader.manifestOf(callee);
      if (calleeManifest === null) throw new HostError('unknown_plugin', `plugin ${callee} is not attached`);
      const declared = (calleeManifest.services ?? []).find((item) => item.name === service);
      if (!declared) {
        throw new HostError('not_found', `service ${service} is not declared by ${callee}`, {
          plugin: callee,
          service,
        });
      }
      return withDepth(() => callOnce(loader, callee, declared.handler, input));
    },
  };
}
