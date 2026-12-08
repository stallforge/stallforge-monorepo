// SDK compatibility sweep: record one notice and audit when the loader refused a plugin for sdk_range.
import { SDK_VERSION } from '#sdk';

const ACTOR = Object.freeze({ type: 'system', id: 'registry' });

function cut(text, max = 200) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function loaderApi(loader) {
  return loader?.core ?? loader;
}

function noticeVersion(pluginVersion) {
  return `${pluginVersion ?? '-'}@sdk${SDK_VERSION}`;
}

function isOfficialImage(view) {
  return view?.trust === 'official' && (view?.source === 'image' || view?.source === 'builtin');
}

/**
 * @param {{
 *   loader: any,
 *   notices: { open: Function, close: Function, active: Function },
 *   audit: { recordNow: Function },
 *   logger?: { warn?: Function },
 * }} context
 */
export async function runCompatSweep(context) {
  const { loader, notices, audit, logger = null } = context;
  const opened = [];
  const closed = [];
  const api = loaderApi(loader);
  if (!api || typeof api.list !== 'function') return { opened, closed };

  /** @type {Set<string>} */
  const stillIncompatible = new Set();

  for (const view of api.list()) {
    if (view.reason !== 'sdk_range') continue;
    const version = view.version ?? '-';
    const keyVersion = noticeVersion(version);
    stillIncompatible.add(`${view.name}\0${keyVersion}`);

    const severity = isOfficialImage(view) ? 'critical' : 'warning';
    const range = view.message ?? 'sdk range not satisfied';
    const message = cut(`plugin ${view.name}@${version} does not satisfy the running SDK ${SDK_VERSION}: ${range}`);

    const result = await notices.open({
      kind: 'sdk_incompatible',
      severity,
      plugin: view.name,
      version: keyVersion,
      code: 'sdk_range_not_supported',
      message,
    });

    if (result.created) {
      await audit.recordNow({
        actor: ACTOR,
        action: 'plugin.sdk_incompatible',
        target: `plugin:${view.name}`,
        outcome: 'success',
        details: {
          plugin: view.name,
          version,
          range: view.message ?? null,
          sdk_version: SDK_VERSION,
          reopened: result.reopened === true,
        },
      });
      opened.push({ plugin: view.name, version: keyVersion });
    }
  }

  try {
    const active = await notices.active();
    for (const notice of active) {
      if (notice.kind !== 'sdk_incompatible') continue;
      if (stillIncompatible.has(`${notice.plugin}\0${notice.version}`)) continue;
      await notices.close({
        kind: notice.kind,
        plugin: notice.plugin,
        version: notice.version,
        code: notice.code,
      });
      closed.push({ plugin: notice.plugin, version: notice.version });
    }
  } catch (error) {
    logger?.warn?.('compat_close_failed', { error: String(error?.message ?? error) });
  }

  return { opened, closed };
}
