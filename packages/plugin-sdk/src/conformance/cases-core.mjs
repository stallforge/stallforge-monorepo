// Conformance cases: load and refuse, slots, capabilities, plain data, lifecycle.
import assert from 'node:assert/strict';
import { baseManifest, makePluginDir } from '../testkit.mjs';
import { LIMITS, spec, write } from './helpers.mjs';

export const casesCore = [];
const add = (group, id, run, limits) => casesCore.push({ group, id, run, limits });
const claim = (slot, mode) => ({ slots: [{ slot, mode }] });
const NOOP = 'async a() {}';

add('load-and-refuse', 'a-valid-plugin-goes-active', async ({ host, up }) => {
  const result = await up(spec('c-valid', 'async ok() { return { ok: true }; }'));
  assert.equal(result.name, 'c-valid');
  assert.equal(await host.state('c-valid'), 'active');
  assert.deepEqual(await host.callHandler('c-valid', 'ok'), { ok: true });
});

add('load-and-refuse', 'a-bad-manifest-is-refused-with-a-field-path', async ({ host }) => {
  const result = await host.load(makePluginDir({ manifest: baseManifest({ name: 'Bad Name' }) }));
  assert.equal(result.state, 'refused');
  assert.equal(result.code, 'manifest_invalid');
  assert.ok(result.errors[0].startsWith('/name'), result.errors[0]);
});

add('load-and-refuse', 'an-sdk-range-the-host-does-not-support-is-refused', async ({ load }) => {
  const result = await load(spec('c-range', NOOP, { sdk: '^9.0.0' }));
  assert.equal(result.state, 'refused');
  assert.equal(result.code, 'sdk_range_not_supported');
});

add(
  'load-and-refuse',
  'a-forbidden-import-is-refused-by-name-and-leaves-nothing-behind',
  async ({ host, load, rejects }) => {
    const source = `import fs from 'node:fs';\nexport default { async activate() {} };\nexport const handlers = {};\n`;
    const result = await load({ name: 'c-fs', source });
    assert.equal(result.state, 'refused');
    assert.equal(result.code, 'precondition_failed');
    const text = result.errors.join(' ');
    assert.ok(text.includes('c-fs') && text.includes('node:fs'), text);
    assert.notEqual(await host.state('c-fs'), 'active');
    await rejects(host.callHandler('c-fs', 'x'), 'unknown_plugin');
  },
);

add('load-and-refuse', 'a-dynamic-import-with-a-variable-is-refused', async ({ load }) => {
  const source = `const target = 'x';\nexport default { async activate() { await import(target); } };\nexport const handlers = {};\n`;
  const result = await load({ name: 'c-dyn', source });
  assert.equal(result.state, 'refused');
  assert.equal(result.code, 'precondition_failed');
});

add('load-and-refuse', 'a-plugin-name-can-only-be-loaded-once-at-a-time', async ({ up, load }) => {
  await up(spec('c-dup', NOOP));
  const again = await load(spec('c-dup', NOOP));
  assert.equal(again.state, 'refused');
  assert.equal(again.code, 'conflict');
});

add('slots', 'an-exclusive-slot-has-one-holder-and-the-refusal-names-it', async ({ up, load }) => {
  await up(spec('c-first', NOOP, claim('cache', 'exclusive')));
  const second = await load(spec('c-second', NOOP, claim('cache', 'exclusive')));
  assert.equal(second.state, 'refused');
  assert.equal(second.code, 'slot_conflict');
  assert.ok(second.errors.join(' ').includes('c-first'), second.errors.join(' '));
});

add('slots', 'an-exclusive-slot-frees-when-the-holder-unloads', async ({ host, up }) => {
  await up(spec('c-first', NOOP, claim('cache', 'exclusive')));
  await host.unload('c-first');
  await up(spec('c-third', NOOP, claim('cache', 'exclusive')));
});

add('slots', 'multi-and-fan-out-slots-accept-several-claimants', async ({ up }) => {
  await up(spec('c-pay-one', NOOP, claim('payment', 'multi')));
  await up(spec('c-pay-two', NOOP, claim('payment', 'multi')));
  await up(spec('c-sink-one', NOOP, claim('audit-sink', 'fan-out')));
  await up(spec('c-sink-two', NOOP, claim('audit-sink', 'fan-out')));
});

add('slots', 'a-slot-conflict-is-found-before-the-module-runs', async ({ up, load }) => {
  delete globalThis.__conformanceProbe;
  await up(spec('c-first', NOOP, claim('cache', 'exclusive')));
  const probe = 'globalThis.__conformanceProbe = true;';
  const second = await load(spec('c-second', NOOP, claim('cache', 'exclusive'), probe));
  assert.equal(second.code, 'slot_conflict');
  assert.equal(globalThis.__conformanceProbe, undefined);
});

add('capabilities', 'a-declared-capability-works', async ({ host, up }) => {
  const body = `async go(input, ctx) { await ctx.sdk.events.emit('ping', { n: 1 }); return null; }`;
  await up(spec('c-emit', body, { capabilities: ['events:emit'], events: { emits: ['ping'] } }));
  await host.callHandler('c-emit', 'go');
  assert.ok((await host.emitted()).some((e) => e.name === 'ping' && e.source === 'c-emit'));
});

add('capabilities', 'an-undeclared-capability-is-denied-and-audited', async ({ host, up, rejects }) => {
  // The area name sits in a variable on purpose: the scan cannot see it, so the host check is what stops the call.
  const body = `async go(input, ctx) { const area = 'events'; await ctx.sdk[area].emit('ping', null); return null; }`;
  await up(spec('c-deny', body));
  await rejects(host.callHandler('c-deny', 'go'), 'capability_denied');
  const audit = await host.audit();
  assert.ok(audit.some((e) => e.plugin === 'c-deny' && e.action === 'capability_denied' && e.outcome === 'denied'));
});

add('capabilities', 'an-event-that-is-not-declared-is-refused', async ({ host, up, rejects }) => {
  const body = `async go(input, ctx) { await ctx.sdk.events.emit('other', null); return null; }`;
  await up(spec('c-event', body, { capabilities: ['events:emit'], events: { emits: ['ping'] } }));
  await rejects(host.callHandler('c-event', 'go'), 'event_not_declared');
});

add('capabilities', 'a-secret-setting-is-never-readable-by-the-plugin', async ({ host, up, rejects }) => {
  const settings = [
    { key: 'api_key', type: 'secret', label: 'Key' },
    { key: 'mode', type: 'string', label: 'Mode', default: 'a' },
  ];
  await up(
    spec('c-secret', 'async read(input, ctx) { return ctx.sdk.settings.get(input.key); }', {
      capabilities: ['settings:read'],
      settings,
    }),
  );
  await host.setSecret('c-secret', 'api_key', 'value-from-the-test');
  await rejects(host.callHandler('c-secret', 'read', { key: 'api_key' }), 'secret_not_readable');
  assert.equal(await host.callHandler('c-secret', 'read', { key: 'mode' }), 'a');
  await host.setSetting('c-secret', 'mode', 'b');
  assert.equal(await host.callHandler('c-secret', 'read', { key: 'mode' }), 'b');
});

add('plain-data', 'a-result-that-is-not-plain-data-is-rejected', async ({ host, up, rejects }) => {
  await up(
    spec(
      'c-plain',
      `async date() { return new Date(); },\nasync fn() { return () => 1; },\nasync ok() { return { a: [1, 'b', null] }; }`,
    ),
  );
  await rejects(host.callHandler('c-plain', 'date'), 'not_plain');
  await rejects(host.callHandler('c-plain', 'fn'), 'not_plain');
  assert.deepEqual(await host.callHandler('c-plain', 'ok'), { a: [1, 'b', null] });
});

add('plain-data', 'input-and-result-are-copies', async ({ host, up }) => {
  await up(
    spec('c-copy', 'async bump(input) { input.n = 99; kept.n += 1; return kept; }', {}, 'const kept = { n: 0 };'),
  );
  const input = { n: 1 };
  const first = await host.callHandler('c-copy', 'bump', input);
  assert.deepEqual(input, { n: 1 });
  first.n = 100;
  assert.equal((await host.callHandler('c-copy', 'bump', { n: 1 })).n, 2);
});

add('lifecycle', 'dispose-is-awaited-before-unload-returns', async ({ host, up, rejects }) => {
  delete globalThis.__conformanceDispose;
  const source = `export default { async activate() {}, async dispose() { for (let i = 0; i < 5; i += 1) await Promise.resolve(); globalThis.__conformanceDispose = 'done'; } };\nexport const handlers = { async a() {} };\n`;
  await up({ name: 'c-dispose', source });
  const result = await host.unload('c-dispose');
  assert.equal(globalThis.__conformanceDispose, 'done');
  assert.deepEqual(result.errors, []);
  await rejects(host.callHandler('c-dispose', 'a'), 'unknown_plugin');
  delete globalThis.__conformanceDispose;
});

add(
  'lifecycle',
  'a-dispose-that-never-finishes-is-cut-off-with-dispose_timeout',
  async ({ host, up }) => {
    const source = `export default { async activate() {}, async dispose() { await new Promise(() => {}); } };\nexport const handlers = {};\n`;
    await up({ name: 'c-hang', source });
    const result = await host.unload('c-hang');
    assert.ok(
      result.errors.some((text) => text.includes('dispose_timeout')),
      result.errors.join('; '),
    );
    assert.notEqual(await host.state('c-hang'), 'active');
  },
  LIMITS,
);

add('lifecycle', 'every-load-gets-a-fresh-module', async ({ host }) => {
  const dir = write(spec('c-fresh', 'async count() { n += 1; return { n }; }', {}, 'let n = 0;'));
  assert.equal((await host.load(dir)).state, 'active');
  await host.callHandler('c-fresh', 'count');
  assert.equal((await host.callHandler('c-fresh', 'count')).n, 2);
  await host.unload('c-fresh');
  assert.equal((await host.load(dir)).state, 'active');
  assert.equal((await host.callHandler('c-fresh', 'count')).n, 1);
});
