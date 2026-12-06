// Event dispatch. A plugin that subscribed with events.on gets the payload in its named handler. Every catalogued event also
// goes to each plugin that claims the event-subscriber slot, as a plain-data envelope through handleEvent. Catalogued events
// are validated against the catalog schema; a failing subscriber never stops another and never reaches the emitter.
import { AsyncLocalStorage } from 'node:async_hooks';
import AjvModule from 'ajv/dist/2020.js';
import eventCatalog from '#contracts/event-catalog.json' with { type: 'json' };
import { bad, HostError } from './errors.mjs';
import { checkShape } from './shape.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;
const EVENT_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,4}$/;
const HANDLER_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
export const MAX_DEPTH = 4;
const depth = new AsyncLocalStorage();

/**
 * @param {{
 *   call: Function,
 *   manifestOf: Function,
 *   isActive: Function,
 *   claimants: Function,
 *   log: any,
 *   clock?: () => Date,
 *   catalog?: any,
 *   keep?: number,
 *   outbox?: null | { append: Function },
 *   scope?: (plugin?: string) => { tenant: string | null, store: string | null },
 * }} options
 */
export function createEvents({
  call,
  manifestOf,
  isActive,
  claimants,
  log,
  clock = () => new Date(),
  catalog = eventCatalog,
  keep = 500,
  outbox = null,
  scope = (_plugin) => ({ tenant: null, store: null }),
}) {
  const ajv = new Ajv2020({ strict: true, allErrors: false });
  const schemas = new Map(catalog.events.map((event) => [event.name, ajv.compile(event.payload_schema)]));
  const subs = [];
  const emitted = [];
  /** @type {Array<(envelope: { name: string, payload: unknown, source: string, scope: { tenant: string | null, store: string | null } }) => unknown>} */
  const watchers = [];
  /** @type {null | { append: Function }} */
  let boundOutbox = outbox;

  function subscribe(plugin, name, handler) {
    if (typeof name !== 'string' || !EVENT_RE.test(name)) throw bad('event name is not valid', 'bad_event');
    if (!(manifestOf(plugin)?.events?.subscribes ?? []).includes(name))
      throw new HostError('event_not_declared', `event ${name} is not in events.subscribes`, { event: name });
    if (typeof handler !== 'string' || !HANDLER_RE.test(handler))
      throw bad('handler must be the name of an exported handler', 'bad_handler');
    if (!subs.some((s) => s.plugin === plugin && s.event === name && s.handler === handler))
      subs.push({ plugin, event: name, handler });
    return null;
  }

  async function deliver(envelope, { skip = new Set() } = {}) {
    const targets = new Map();
    for (const sub of subs)
      if (sub.event === envelope.name && isActive(sub.plugin))
        targets.set(sub.plugin, { handler: sub.handler, input: envelope.payload });
    for (const plugin of claimants('event-subscriber')) {
      if (plugin === envelope.source || targets.has(plugin)) continue;
      if (schemas.has(envelope.name) || (manifestOf(plugin)?.events?.subscribes ?? []).includes(envelope.name))
        targets.set(plugin, { handler: 'handleEvent', input: envelope });
    }
    const delivered = [];
    const failed = [];
    for (const [plugin, target] of targets) {
      if (skip.has(plugin)) continue;
      try {
        await call(plugin, target.handler, structuredClone(target.input));
        delivered.push(plugin);
      } catch (error) {
        const err = /** @type {{ code?: string }} */ (error);
        const code = err?.code ?? 'handler_failed';
        failed.push({ plugin, code });
        log.warn('event_delivery_failed', {
          plugin,
          event: envelope.name,
          handler: target.handler,
          code,
        });
      }
    }
    return { delivered, failed };
  }

  async function fanOut(envelope) {
    const result = await deliver(envelope);
    return { delivered: result.delivered.length };
  }

  async function emit(source, name, payload = null, options = {}) {
    if (typeof name !== 'string' || !EVENT_RE.test(name)) throw bad('event name is not valid', 'bad_event');
    checkShape(payload);
    const validate = schemas.get(name);
    if (validate !== undefined && !validate(payload)) {
      const errors = (validate.errors ?? []).slice(0, 5).map((e) => `${e.instancePath || '(payload)'}: ${e.message}`);
      throw new HostError('bad_input', `the payload of ${name} does not match the event catalog`, {
        reason: 'event_payload',
        event: name,
        errors,
      });
    }
    emitted.push({ source, name, payload: structuredClone(payload) });
    if (emitted.length > keep) emitted.splice(0, emitted.length - keep);

    const eventScope = options.scope ?? scope(source);
    for (const watcher of watchers) {
      try {
        await watcher({ name, payload: structuredClone(payload), source, scope: eventScope });
      } catch (error) {
        log.warn('event_watch_failed', {
          event: name,
          code: /** @type {{ code?: string }} */ (error)?.code ?? 'failed',
        });
      }
    }

    if (boundOutbox !== null) {
      const eventId = await boundOutbox.append(options.tx ?? null, {
        name,
        payload,
        source,
        scope: eventScope,
        entity: options.entity,
      });
      return { delivered: 0, queued: true, event_id: eventId };
    }

    const level = depth.getStore() ?? 0;
    if (level >= MAX_DEPTH)
      throw new HostError('conflict', `events emitted from event handlers nest deeper than ${MAX_DEPTH}`, {
        reason: 'event_depth',
        event: name,
      });
    const envelope = { name, payload: structuredClone(payload), source, emitted_at: clock().toISOString() };
    return depth.run(level + 1, () => fanOut(envelope));
  }

  return {
    subscribe,
    emit,
    deliver,
    watch(handler) {
      if (typeof handler !== 'function') throw bad('watch needs a function', 'bad_input');
      watchers.push(handler);
      return () => {
        const index = watchers.indexOf(handler);
        if (index >= 0) watchers.splice(index, 1);
      };
    },
    setOutbox(next) {
      boundOutbox = next;
    },
    drop(plugin) {
      for (let i = subs.length - 1; i >= 0; i -= 1) if (subs[i].plugin === plugin) subs.splice(i, 1);
    },
    emitted: () => structuredClone(emitted),
    subscriptions: () => subs.map((s) => ({ ...s })),
  };
}
