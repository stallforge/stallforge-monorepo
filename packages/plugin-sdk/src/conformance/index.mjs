// The conformance suite: one list of cases in groups, run against a host adapter.
import { assertAdapter, assertInstance } from '../host-contract.mjs';
import { casesCore } from './cases-core.mjs';
import { guardCases } from './cases-guard.mjs';
import { casesIo } from './cases-io.mjs';
import { context } from './helpers.mjs';

export { createTestkitAdapter } from './testkit-adapter.mjs';

const CASES = [...casesCore, ...casesIo, ...guardCases];
export const CONFORMANCE_GROUPS = Object.freeze([
  'load-and-refuse',
  'slots',
  'capabilities',
  'plain-data',
  'lifecycle',
  'webhooks',
  'routes',
  'events-and-jobs',
  'data',
  'guard',
]);

export async function runHostConformance(adapter, { skip = {}, only = null } = {}) {
  assertAdapter(adapter);
  for (const [group, reason] of Object.entries(skip)) {
    if (!CONFORMANCE_GROUPS.includes(group)) throw new TypeError(`skip names an unknown group "${group}"`);
    if (typeof reason !== 'string' || reason.trim().length < 5)
      throw new TypeError(`skipping the group "${group}" needs a stated reason`);
  }
  const results = [];
  for (const kase of CASES) {
    if (only && !only.includes(kase.group)) continue;
    const mark = { group: kase.group, id: kase.id };
    if (Object.hasOwn(skip, kase.group)) {
      results.push({ ...mark, status: 'skipped', message: skip[kase.group] });
      continue;
    }
    let host;
    try {
      host = assertInstance(await adapter.create({ limits: kase.limits ?? {} }));
      await kase.run(context(host));
      results.push({ ...mark, status: 'pass', message: '' });
    } catch (error) {
      results.push({ ...mark, status: 'fail', message: error?.message ?? String(error) });
    } finally {
      try {
        await host?.close();
      } catch {
        // a close that fails must not hide the result of the case
      }
    }
  }
  return { adapter: adapter.name, results, ok: results.every((item) => item.status !== 'fail') };
}
