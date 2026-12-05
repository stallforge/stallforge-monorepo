// Maintenance mode on top of the write gate. The setting is persisted and reloaded at boot so a restart keeps the hold.

/**
 * @param {{
 *   gate: { hold: Function, isHeld?: Function },
 *   settings: { get: Function, set: Function },
 *   store: { transaction: Function, get?: Function },
 *   logger?: null | { info: Function, warn: Function, error: Function },
 * }} options
 */
export function createMaintenance({ gate, settings, store, logger = null }) {
  /** @type {null | (() => void)} */
  let release = null;

  function engage() {
    if (release !== null) return;
    release = gate.hold('maintenance', { exemptible: true });
    logger?.info('maintenance_enabled', {});
  }

  function disengage() {
    if (release === null) return;
    release();
    release = null;
    logger?.info('maintenance_disabled', {});
  }

  async function load() {
    const enabled = await settings.get(store, { owner: 'core', key: 'maintenance.enabled' });
    if (enabled === true) engage();
    else disengage();
  }

  /** @param {boolean} enabled @param {{ actor?: object, requestId?: string }} [options] */
  async function set(enabled, { actor, requestId } = {}) {
    const next = enabled === true;
    await store.transaction((tx) =>
      settings.set(tx, {
        owner: 'core',
        key: 'maintenance.enabled',
        value: next,
        actor,
        requestId,
      }),
    );
    if (next) engage();
    else disengage();
    return { enabled: next };
  }

  return Object.freeze({
    load,
    set,
    status: () => ({ enabled: release !== null }),
  });
}
