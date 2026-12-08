// Whether unreviewed plugins may be installed and run on this instance. Two conditions: the Node version and the
// instance setting. The setting lives in the settings table (owner core, platform scope), never in the environment.
import { CHILD_PROCESS_MIN, compareVersions } from '../runtime/node-policy.mjs';

export const UNREVIEWED_SETTING = Object.freeze({ owner: 'core', key: 'plugins.allow_unreviewed' });

/** Pure: the answer for a Node version and a setting value. Node is checked first because it cannot be fixed in the admin. */
export function childPathStatus({ version = process.versions.node, allowed = false } = {}) {
  const nodeOk = compareVersions(version, CHILD_PROCESS_MIN) >= 0;
  let reason = null;
  if (!nodeOk) reason = 'node_too_old';
  else if (allowed !== true) reason = 'setting_off';
  return Object.freeze({
    node_version: version,
    node_min: CHILD_PROCESS_MIN,
    node_ok: nodeOk,
    setting_on: allowed === true,
    available: reason === null,
    reason,
  });
}

export function createUnreviewedGate({ store, settings, version = process.versions.node }) {
  return Object.freeze({
    async status() {
      const value = await settings.get(store, { ...UNREVIEWED_SETTING });
      return childPathStatus({ version, allowed: value === true });
    },
    async write(tx, { enabled, actor, requestId }) {
      await settings.set(tx, { ...UNREVIEWED_SETTING, value: enabled === true, actor, requestId });
    },
  });
}
