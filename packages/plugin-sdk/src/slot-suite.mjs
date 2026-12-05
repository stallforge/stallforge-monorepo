// Contract test suites for slots. A suite has host cases (the activation rule of the slot's mode, checked
// against the fake host) and plugin cases (the handler shape and example behaviour, checked against a plugin
// folder). A slot whose handler list is not written yet reports "not_run", never "pass".
import assert from 'node:assert/strict';
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import events from '#contracts/event-catalog.json' with { type: 'json' };
import slots from '#contracts/slots.json' with { type: 'json' };
import { loadPlugin, unloadPlugin } from './loader.mjs';
import { baseManifest, createFixture, makePluginDir } from './testkit.mjs';

const statusEvent = events.events.find((item) => item.name === 'payment.status_changed');
const STATUSES = statusEvent.payload_schema.properties.status.enum;
const CODES = new Set(errorCodes.codes.map((entry) => entry.code));

const pass = (id) => ({ id, status: 'pass', message: '' });
const fail = (id, message) => ({ id, status: 'fail', message });

const paymentCases = [
  {
    id: 'create-session-returns-a-session-and-a-known-status',
    async run({ fixture, loaded }) {
      const result = await fixture.host.callHandler(loaded.plugin.name, 'createSession', {
        order_id: 'o1',
        amount: '1000',
        currency: 'USD',
        capture_method: 'automatic',
      });
      assert.equal(typeof result.session_id, 'string');
      assert.ok(result.session_id.length > 0);
      assert.ok(STATUSES.includes(result.status), `unknown status ${result.status}`);
    },
  },
  {
    id: 'status-changes-emit-catalogued-events',
    async run({ fixture, loaded }) {
      await fixture.host.callHandler(loaded.plugin.name, 'createSession', {
        order_id: 'o2',
        amount: '500',
        currency: 'USD',
        capture_method: 'manual',
      });
      assert.ok(
        (loaded.plugin.manifest.events.emits ?? []).includes('payment.status_changed'),
        'the manifest must list payment.status_changed in events.emits',
      );
      const seen = fixture.host.emitted.filter((item) => item.name === 'payment.status_changed');
      assert.ok(seen.length >= 1, 'no payment.status_changed event was emitted');
      for (const item of seen) {
        assert.deepEqual(Object.keys(item.payload).sort(), ['session_id', 'status']);
        assert.ok(STATUSES.includes(item.payload.status));
      }
    },
  },
  {
    id: 'refund-on-an-unknown-session-fails-with-a-listed-code',
    async run({ fixture, loaded }) {
      await assert.rejects(
        () =>
          fixture.host.callHandler(loaded.plugin.name, 'refund', {
            session_id: 'does-not-exist',
            amount: '1',
            refund_key: 'k1',
          }),
        (error) => CODES.has(error.code),
      );
    },
  },
  {
    id: 'webhook-handler-answers-with-a-status-and-a-body',
    async run({ fixture, loaded }) {
      const webhook = loaded.plugin.manifest.webhooks[0];
      assert.ok(webhook, 'the manifest must declare an inbound webhook');
      const secret = loaded.plugin.manifest.settings.find((setting) => setting.type === 'secret');
      if (secret) fixture.host.setSecret(loaded.plugin.name, secret.key, 'test-only-value-made-by-the-suite');
      const answer = await fixture.host.deliverWebhook(loaded.plugin.name, webhook.name, {
        headers: { 'X-Test': '1' },
        body: 'not a signed event',
      });
      assert.ok(Number.isInteger(answer.status));
      assert.equal(typeof answer.body_text, 'string');
    },
  },
];

export function defineSuite(slotName) {
  const slot = slots.slots.find((item) => item.name === slotName);
  if (!slot) throw new Error(`unknown slot ${slotName}`);
  return {
    slot: slot.name,
    mode: slot.mode,
    scope: slot.scope,
    contractVersion: slot.contract_version,
    status: slot.status,
    handlers: slot.handlers,
    extraCases: slotName === 'payment' ? paymentCases : [],
  };
}

// The activation rule of the slot's mode, against the fake host. Needs no plugin code.
export async function runHostCases(suite) {
  const fixture = createFixture();
  const claim = { slot: suite.slot, mode: suite.mode, ...(suite.scope ? { scope_value: 'shared' } : {}) };
  const make = (name) =>
    loadPlugin({
      dir: makePluginDir({ manifest: baseManifest({ name, type: suite.slot, slots: [claim] }) }),
      ...fixture,
    });
  const results = [];
  const first = await make('suite-first');
  results.push(
    first.state === 'active'
      ? pass('first-claimant-activates')
      : fail('first-claimant-activates', first.errors.join('; ')),
  );
  const second = await make('suite-second');
  if (suite.mode === 'exclusive') {
    const ok = second.state === 'refused' && second.code === 'slot_conflict';
    results.push(ok ? pass('second-claimant-fails') : fail('second-claimant-fails', `state ${second.state}`));
    await unloadPlugin(first, fixture.host);
    const third = await make('suite-third');
    results.push(
      third.state === 'active'
        ? pass('slot-frees-after-unload')
        : fail('slot-frees-after-unload', third.errors.join('; ')),
    );
  } else {
    results.push(
      second.state === 'active'
        ? pass('second-claimant-accepted')
        : fail('second-claimant-accepted', second.errors.join('; ')),
    );
  }
  return results;
}

// The handler shape and the example cases, against a plugin folder.
export async function runPluginCases(suite, dir) {
  if (suite.handlers === null) {
    return [
      { id: 'shape', status: 'not_run', message: 'shape pending: the handler list for this slot is not written yet' },
    ];
  }
  const fixture = createFixture();
  const loaded = await loadPlugin({ dir, ...fixture });
  if (loaded.state !== 'active') return [fail('loads', loaded.errors.join('; '))];
  const results = [];
  const claim = loaded.plugin.manifest.slots.find((item) => item.slot === suite.slot);
  results.push(
    claim && claim.mode === suite.mode
      ? pass('claims-the-slot')
      : fail('claims-the-slot', `no claim of ${suite.slot} with mode ${suite.mode}`),
  );
  const missing = suite.handlers.filter((name) => typeof loaded.plugin.module?.handlers?.[name] !== 'function');
  results.push(
    missing.length === 0
      ? pass('exports-every-handler')
      : fail('exports-every-handler', `missing: ${missing.join(', ')}`),
  );
  for (const item of suite.extraCases) {
    try {
      await item.run({ fixture, loaded });
      results.push(pass(item.id));
    } catch (error) {
      results.push(fail(item.id, error.message));
    }
  }
  await unloadPlugin(loaded, fixture.host);
  return results;
}
