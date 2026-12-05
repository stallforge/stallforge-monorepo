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

export function createEvents({
  call,
  manifestOf,
  isActive,
  claimants,
  log,
  clock = () => new Date(),
  catalog = eventCatalog,
  keep = 500,
}) {
  const ajv = new Ajv2020({ strict: true, allErrors: false });
  const schemas = new Map(catalog.events.map((event) => [event.name, ajv.compile(event.payload_schema)]));
  const subs = [];
  const emitted = [];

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

  async function fanOut(envelope) {
    const targets = new Map();
    for (const sub of subs)
      if (sub.event === envelope.name && isActive(sub.plugin))
        targets.set(sub.plugin, { handler: sub.handler, input: envelope.payload });
    for (const plugin of claimants('event-subscriber')) {
      if (plugin === envelope.source || targets.has(plugin)) continue;
      if (schemas.has(envelope.name) || (manifestOf(plugin)?.events?.subscribes ?? []).includes(envelope.name))
        targets.set(plugin, { handler: 'handleEvent', input: envelope });
    }
    let delivered = 0;
    for (const [plugin, target] of targets) {
      try {
        await call(plugin, target.handler, structuredClone(target.input));
        delivered += 1;
      } catch (error) {
        log.warn('event_delivery_failed', {
          plugin,
          event: envelope.name,
          handler: target.handler,
          code: error?.code ?? 'handler_failed',
        });
      }
    }
    return { delivered };
  }

  async function emit(source, name, payload = null) {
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
    const level = depth.getStore() ?? 0;
    if (level >= MAX_DEPTH)
      throw new HostError('conflict', `events emitted from event handlers nest deeper than ${MAX_DEPTH}`, {
        reason: 'event_depth',
        event: name,
      });
    emitted.push({ source, name, payload: structuredClone(payload) });
    if (emitted.length > keep) emitted.splice(0, emitted.length - keep);
    const envelope = { name, payload: structuredClone(payload), source, emitted_at: clock().toISOString() };
    return depth.run(level + 1, () => fanOut(envelope));
  }

  return {
    subscribe,
    emit,
    drop(plugin) {
      for (let i = subs.length - 1; i >= 0; i -= 1) if (subs[i].plugin === plugin) subs.splice(i, 1);
    },
    emitted: () => structuredClone(emitted),
    subscriptions: () => subs.map((s) => ({ ...s })),
  };
}
