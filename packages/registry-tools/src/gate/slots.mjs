// Slot contract suites for claimed exclusive slots.
import { runSlotSuite as defaultRunSlotSuite, defineSuite } from '#sdk/slot-suites';
import { fail, pass, skip } from './license.mjs';

const MAX_FAILURES = 10;

export function suiteAvailable(slotName) {
  try {
    const suite = defineSuite(slotName);
    return Boolean(suite.shape) || (suite.cases?.length ?? 0) > 0 || (suite.extraCases?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   manifest: any,
 *   bundleDir: string,
 *   runSlotSuite?: typeof defaultRunSlotSuite,
 *   hasSuite?: (slotName: string) => boolean,
 * }} input
 */
export async function checkSlotSuites({
  manifest,
  bundleDir,
  runSlotSuite = defaultRunSlotSuite,
  hasSuite = suiteAvailable,
}) {
  const claims = Array.isArray(manifest?.slots) ? manifest.slots : [];
  if (claims.length === 0) return skip('slot-suites', 'no slots claimed');

  const failures = [];
  let ran = 0;
  for (const claim of claims) {
    const slotName = claim?.slot;
    if (typeof slotName !== 'string' || slotName === '') continue;
    if (!hasSuite(slotName)) {
      return skip('slot-suites', slotName);
    }
    ran += 1;
    let result;
    try {
      result = await runSlotSuite(slotName, bundleDir, {});
    } catch (error) {
      const err = /** @type {{ message?: string }} */ (error);
      return fail('slot-suites', `${slotName}: ${err.message ?? String(error)}`);
    }
    if (!result.ok) {
      for (const row of result.results ?? []) {
        if (row.status === 'pass') continue;
        failures.push(`${row.part}/${row.id}: ${row.message || row.status}`);
        if (failures.length >= MAX_FAILURES) break;
      }
    }
    if (failures.length >= MAX_FAILURES) break;
  }

  if (failures.length > 0) {
    return fail('slot-suites', failures.join('; '));
  }
  if (ran === 0) return skip('slot-suites', 'no slots claimed');
  return pass('slot-suites', `ran ${ran} slot suite(s)`);
}
