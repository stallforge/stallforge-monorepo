// Revocation sweep: warn on revoked installs; disable on critical, dependents first.
const ACTOR = Object.freeze({ type: 'system', id: 'registry' });
const ACTIVE_STATES = new Set(['active', 'ready', 'dormant', 'awaiting_approval']);

function cut(text, max = 200) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function findRevocation(index, name, version) {
  for (const item of index?.revoked ?? []) {
    if (typeof item === 'string') {
      if (item === `${name}@${version}`) return { name, version, critical: false, reason: null };
      continue;
    }
    if (item?.name === name && item?.version === version) {
      return {
        name,
        version,
        critical: item.critical === true,
        reason: typeof item.reason === 'string' ? item.reason : null,
        revoked_at: item.revoked_at ?? null,
      };
    }
  }
  return null;
}

function loaderApi(loader) {
  return loader?.core ?? loader;
}

/** Attached plugins that declare a dependency on `name` (same rule as checkDisable). */
function attachedDependents(loader, name) {
  const api = loaderApi(loader);
  if (!api || typeof api.list !== 'function') return [];
  const out = [];
  for (const item of api.list()) {
    if (item.name === name) continue;
    if (!ACTIVE_STATES.has(item.state)) continue;
    const manifest = api.manifestOf?.(item.name) ?? null;
    if ((manifest?.dependencies ?? []).some((dep) => (dep.plugin ?? dep.name) === name)) {
      out.push(item.name);
    }
  }
  return out;
}

/** Transitive attached dependents, leaves first so checkDisable succeeds. */
function orderedDependents(loader, root) {
  const seen = new Set();
  const stack = [...attachedDependents(loader, root)];
  while (stack.length > 0) {
    const name = stack.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    for (const dep of attachedDependents(loader, name)) stack.push(dep);
  }
  const remaining = new Set(seen);
  const order = [];
  while (remaining.size > 0) {
    let progressed = false;
    for (const name of [...remaining]) {
      const blockers = attachedDependents(loader, name).filter((dep) => remaining.has(dep));
      if (blockers.length === 0) {
        order.push(name);
        remaining.delete(name);
        progressed = true;
      }
    }
    if (!progressed) {
      order.push(...remaining);
      break;
    }
  }
  return order;
}

function isActive(loader, name) {
  const api = loaderApi(loader);
  const view = typeof api?.get === 'function' ? api.get(name) : null;
  return view?.state === 'active';
}

function pluginVersion(loader, name, fallback) {
  const api = loaderApi(loader);
  const manifest = api?.manifestOf?.(name) ?? null;
  return manifest?.version ?? fallback ?? '-';
}

/**
 * @param {{
 *   store: any,
 *   registry: { indexFor: Function, list: Function },
 *   installs: { list: Function, markRevoked: Function },
 *   notices: { open: Function, closeKind: Function, close: Function },
 *   audit: { recordNow: Function },
 *   activation?: { deactivate: Function },
 *   loader?: any,
 *   clock?: () => Date,
 *   logger?: { warn?: Function },
 * }} context
 */
export async function runRevocationSweep(context) {
  const { store, registry, installs, notices, audit, activation = null, loader = null, logger = null } = context;

  const warned = [];
  const disabled = [];
  const closed = [];

  const rows = (await installs.list()).filter(
    (row) => row.source_kind === 'registry' && row.detached_at == null && row.registry_id,
  );

  for (const row of rows) {
    let index = null;
    try {
      index = await registry.indexFor(row.registry_id, { allowStale: true });
    } catch (error) {
      logger?.warn?.('revocation_index_failed', {
        registry_id: row.registry_id,
        error: String(error?.message ?? error),
      });
      continue;
    }

    const hit = findRevocation(index, row.plugin, row.version);
    if (!hit) {
      const result = await notices.closeKind({
        kind: 'revoked',
        plugin: row.plugin,
        version: row.version,
      });
      if (result.closed > 0) {
        closed.push({ plugin: row.plugin, version: row.version });
        // Informational notice: the registry dropped the revocation; the install record stays revoked.
        await notices.open({
          kind: 'revoked',
          severity: 'info',
          plugin: row.plugin,
          version: row.version,
          code: 'revocation_cleared',
          message: cut(
            `the registry no longer lists a revocation for ${row.plugin}@${row.version}; the plugin stays disabled until an operator enables it`,
          ),
        });
      }
      continue;
    }

    await store.transaction(async (tx) => {
      await installs.markRevoked(tx, row.plugin, row.version, {
        critical: hit.critical,
        reason: hit.reason,
      });
    });

    const severity = hit.critical ? 'critical' : 'warning';
    const code = hit.critical ? 'revoked_critical' : 'revoked';
    const reasonText = hit.reason ? cut(hit.reason) : 'no reason given';
    const message = cut(
      hit.critical
        ? `plugin ${row.plugin}@${row.version} was revoked as critical by its registry: ${reasonText}`
        : `plugin ${row.plugin}@${row.version} was revoked by its registry: ${reasonText}`,
    );

    const opened = await notices.open({
      kind: 'revoked',
      severity,
      plugin: row.plugin,
      version: row.version,
      code,
      message,
    });

    if (opened.created) {
      await audit.recordNow({
        actor: ACTOR,
        action: 'plugin.revoked',
        target: `plugin:${row.plugin}`,
        outcome: 'success',
        details: {
          plugin: row.plugin,
          version: row.version,
          critical: hit.critical,
          reason: hit.reason,
          registry_id: row.registry_id,
          reopened: opened.reopened === true,
        },
      });
      warned.push({ plugin: row.plugin, version: row.version, critical: hit.critical });
    }

    if (!hit.critical || !activation) continue;

    const targets = [...orderedDependents(loader, row.plugin), row.plugin];
    for (const name of targets) {
      const isRoot = name === row.plugin;
      if (!isActive(loader, name) && isRoot) {
        // Already inactive: record and notice stay; no swap.
        continue;
      }
      if (!isActive(loader, name) && !isRoot) continue;

      const depVersion = isRoot ? row.version : pluginVersion(loader, name, '-');
      try {
        await activation.deactivate(name, { actor: ACTOR });
        await audit.recordNow({
          actor: ACTOR,
          action: 'plugin.revoked_disable',
          target: `plugin:${name}`,
          outcome: 'success',
          details: isRoot
            ? { plugin: name, version: row.version, reason: 'revoked_critical' }
            : {
                plugin: name,
                version: depVersion,
                reason: 'dependency_revoked',
                dependency: row.plugin,
                dependency_version: row.version,
              },
        });
        if (!isRoot) {
          await notices.open({
            kind: 'revoked',
            severity: 'critical',
            plugin: name,
            version: depVersion,
            code: 'revoked_critical',
            message: cut(
              `plugin ${name}@${depVersion} was switched off because ${row.plugin}@${row.version} was revoked as critical`,
            ),
          });
        }
        disabled.push({ plugin: name, version: depVersion, root: isRoot });
      } catch (error) {
        const errCode = error?.code ?? 'failed';
        logger?.warn?.('revocation_disable_failed', { plugin: name, error: String(error?.message ?? error) });
        await notices.open({
          kind: 'revoked',
          severity: 'critical',
          plugin: isRoot ? row.plugin : name,
          version: isRoot ? row.version : depVersion,
          code: 'revoked_critical',
          message: cut(
            `plugin ${name} could not be switched off after a critical revocation: ${error?.message ?? errCode}`,
          ),
        });
        await audit.recordNow({
          actor: ACTOR,
          action: 'plugin.revoked_disable',
          target: `plugin:${name}`,
          outcome: 'failure',
          details: {
            plugin: name,
            code: errCode,
            reason: isRoot ? 'revoked_critical' : 'dependency_revoked',
          },
        });
      }
    }
  }

  // Registry freshness notices (status and expiry of last good index).
  try {
    const listed = await registry.list();
    for (const item of listed.registries ?? []) {
      const state = item.state ?? {};
      const status = state.status ?? 'never';
      const expired = state.expires_at && Date.parse(state.expires_at) <= (context.clock?.() ?? new Date()).getTime();
      const stale = status === 'refused' || status === 'unreachable' || (status === 'ok' && expired === true);
      const regKey = item.id;
      if (stale) {
        const code = status === 'refused' ? 'refused' : status === 'unreachable' ? 'unreachable' : 'index_expired';
        await notices.open({
          kind: 'registry_stale',
          severity: 'warning',
          plugin: regKey,
          version: String(state.index_version ?? state.highest_version ?? '-'),
          code,
          message: cut(
            status === 'refused'
              ? `registry ${regKey} refused its latest index (${state.reason ?? 'refused'}); last verified revocations still apply`
              : status === 'unreachable'
                ? `registry ${regKey} is unreachable; last verified revocations still apply`
                : `registry ${regKey} index has expired; last verified revocations still apply`,
          ),
        });
      } else if (status === 'ok') {
        for (const code of ['refused', 'unreachable', 'index_expired']) {
          await notices.close({
            kind: 'registry_stale',
            plugin: regKey,
            version: String(state.index_version ?? state.highest_version ?? '-'),
            code,
          });
          // Also close any prior version keys by scanning active notices for this registry.
        }
        const open = await notices.active();
        for (const notice of open) {
          if (notice.kind === 'registry_stale' && notice.plugin === regKey) {
            await notices.close({
              kind: notice.kind,
              plugin: notice.plugin,
              version: notice.version,
              code: notice.code,
            });
          }
        }
      }
    }
  } catch (error) {
    logger?.warn?.('registry_stale_sweep_failed', { error: String(error?.message ?? error) });
  }

  return { warned, disabled, closed };
}
