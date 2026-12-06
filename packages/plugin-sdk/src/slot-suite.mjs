// Contract test suites for slots. A suite has host cases (the activation rule of the slot's mode, checked
// against the fake host) and plugin cases (the handler shape and example behaviour, checked against a plugin
// folder). A slot whose handler list is not written yet reports "not_run", never "pass".
import assert from 'node:assert/strict';
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import events from '#contracts/event-catalog.json' with { type: 'json' };
import slots from '#contracts/slots.json' with { type: 'json' };
import { subsetProblems, substitute } from '#contracts/src/slot-shapes/cases.mjs';
import { compileShape, getShape } from '#contracts/src/slot-shapes/index.mjs';
import { loadPlugin, unloadPlugin } from './loader.mjs';
import { checkNetworkOption } from './network-option.mjs';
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
  const shape = getShape(slotName);
  return {
    slot: slot.name,
    mode: slot.mode,
    scope: slot.scope,
    contractVersion: slot.contract_version,
    status: slot.status,
    handlers: slot.handlers,
    shape,
    cases: shape?.cases ?? [],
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

// Loads the plugin folder into a fresh host, runs body, and always unloads. Throws when the plugin does not load.
async function withPlugin(dir, { afterLoad, scanProfile, allowRelative, network }, body) {
  const fixture = createFixture(network ?? {});
  const loaded = await loadPlugin({ dir, ...fixture, scanProfile, allowRelative });
  if (loaded.state !== 'active') throw new Error(`the plugin did not load: ${loaded.errors.join('; ')}`);
  try {
    if (afterLoad) await afterLoad(loaded, fixture);
    return await body({ fixture, loaded });
  } finally {
    await unloadPlugin(loaded, fixture.host);
  }
}

function matchExpectBranch(branch, { rejected, output, outputs }) {
  if (branch.error !== undefined) {
    if (rejected === null) return `expected the error ${branch.error} but the call returned an answer`;
    if (rejected.code !== branch.error)
      return `expected the error ${branch.error} but got ${rejected.code}: ${rejected.message}`;
    return null;
  }
  if (rejected !== null) return `the call failed with ${rejected.code}: ${rejected.message}`;
  if (branch.not_output !== undefined) {
    const forbidden = substitute(branch.not_output, outputs);
    const mismatch = subsetProblems(forbidden, output);
    return mismatch.length > 0 ? null : `expected output not to match ${JSON.stringify(forbidden)}`;
  }
  const expected = substitute(branch.output, outputs);
  const mismatch = subsetProblems(expected, output);
  return mismatch.length > 0 ? mismatch.join('; ') : null;
}

// One shape case: its steps run in order against one loaded plugin.
async function runShapeCase(kase, compiled, { fixture, loaded }, inputDefaults) {
  const id = `case:${kase.id}`;
  const outputs = {};
  for (const [index, step] of kase.steps.entries()) {
    const label = `step ${index + 1} (${step.handler})`;
    const handler = compiled.handler(step.handler);
    let input;
    try {
      input = substitute(step.input, outputs);
    } catch (error) {
      return fail(id, `${label}: ${error.message}`);
    }
    const inputProblems = handler.inputProblems(input);
    if (inputProblems.length > 0)
      return fail(id, `${label}: the case input does not fit the shape: ${inputProblems.join('; ')}`);
    let output;
    let rejected = null;
    try {
      // The defaults are merged after the shape check, so a case input is still checked as written, and a key the
      // case sets is never replaced.
      const sent = inputDefaults ? { ...inputDefaults, ...input } : input;
      output = await fixture.host.callHandler(loaded.plugin.name, step.handler, sent);
    } catch (error) {
      rejected = error;
    }
    const branches = step.expect.any_of ?? [step.expect];
    if (rejected === null && branches.some((branch) => branch.error === undefined)) {
      const outputProblems = handler.outputProblems(output);
      if (outputProblems.length > 0)
        return fail(id, `${label}: the output does not fit the shape: ${outputProblems.join('; ')}`);
    }
    const problems = [];
    let matched = false;
    for (const branch of branches) {
      let problem;
      try {
        problem = matchExpectBranch(branch, { rejected, output, outputs });
      } catch (error) {
        return fail(id, `${label}: ${error.message}`);
      }
      if (problem === null) {
        matched = true;
        break;
      }
      problems.push(problem);
    }
    if (!matched) {
      return fail(
        id,
        branches.length === 1
          ? `${label}: ${problems[0]}`
          : `${label}: none of any_of matched (${problems.join(' | ')})`,
      );
    }
    if (rejected === null && step.as !== undefined) outputs[step.as] = output;
  }
  return pass(id);
}

// inputDefaults is a test-harness option: an object merged under each case input (for example a connection
// descriptor the plugin needs on every call). Anything else is a mistake in the test.
function checkInputDefaults(inputDefaults) {
  if (inputDefaults === undefined) return;
  const plain =
    inputDefaults !== null &&
    typeof inputDefaults === 'object' &&
    Object.getPrototypeOf(inputDefaults) === Object.prototype;
  if (!plain) throw new TypeError('inputDefaults must be a plain object');
}

// The handler shape and the cases, against a plugin folder. Every case starts from a fresh load.
export async function runPluginCases(
  suite,
  dir,
  { afterLoad, inputDefaults, scanProfile, allowRelative, network } = {},
) {
  checkInputDefaults(inputDefaults);
  checkNetworkOption(network);
  const load = { afterLoad, scanProfile, allowRelative, network };
  if (suite.handlers === null || !suite.shape) {
    return [
      {
        id: 'shape',
        status: 'not_run',
        message: 'shape pending: the handler shape for this slot is not written yet',
      },
    ];
  }
  const results = [];
  try {
    await withPlugin(dir, load, async ({ loaded }) => {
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
    });
  } catch (error) {
    return [fail('loads', error.message.replace(/^the plugin did not load: /, ''))];
  }
  if (suite.cases.length === 0) results.push(fail('has-plugin-cases', 'the suite for this slot has no plugin cases'));
  const compiled = compileShape(suite.shape);
  for (const kase of suite.cases) {
    try {
      results.push(await withPlugin(dir, load, (context) => runShapeCase(kase, compiled, context, inputDefaults)));
    } catch (error) {
      results.push(fail(`case:${kase.id}`, error.message));
    }
  }
  for (const item of suite.extraCases) {
    try {
      await withPlugin(dir, load, (context) => item.run(context));
      results.push(pass(item.id));
    } catch (error) {
      results.push(fail(item.id, error.message));
    }
  }
  return results;
}

// The host cases and the plugin cases of one slot in one call.
export async function runSlotSuite(slotName, dir, options) {
  const suite = defineSuite(slotName);
  const host = (await runHostCases(suite)).map((item) => ({ part: 'host', ...item }));
  const plugin = (await runPluginCases(suite, dir, options)).map((item) => ({
    part: 'plugin',
    ...item,
  }));
  const results = [...host, ...plugin];
  return { slot: slotName, ok: results.every((item) => item.status === 'pass'), results };
}
