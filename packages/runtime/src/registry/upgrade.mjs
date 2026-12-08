// Operator-confirmed upgrade of an installed plugin: download, verify, swap, roll back on failure.
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { explainRange, sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { authorMessage, fingerprint, verifyDetached } from '#contracts/src/registry/keys.mjs';
import { sha256Hex } from '../loader/bundle.mjs';
import { readPluginList, updatePluginList } from '../loader/list.mjs';
import { ApprovalError, createApprovalService } from '../plugin-admin/approval.mjs';
import { newId as defaultNewId, nowIso } from '../store/normalize.mjs';
import { assertFilePolicy, DownloadError, downloadBundle } from './download.mjs';
import { commitStaged, discardStaged, InstallError, stageFiles, verifyStaged } from './install.mjs';
import { buildReviewModel } from './review.mjs';

function parseVersion(version) {
  const match = String(version).match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) throw new TypeError(`not a semver: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isGreaterVersion(next, current) {
  try {
    const a = parseVersion(next);
    const b = parseVersion(current);
    const cmp = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    return cmp > 0;
  } catch {
    return false;
  }
}

function compareSemverDesc(a, b) {
  try {
    const left = parseVersion(a);
    const right = parseVersion(b);
    return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
  } catch {
    return String(b).localeCompare(String(a));
  }
}

function authorStatus(indexEntry) {
  const author = indexEntry?.author;
  if (!author || (!author.signature && !author.public_key)) {
    return { signature: 'absent', verified: false, key_id: null, fingerprint: null };
  }
  const ok = verifyDetached(
    authorMessage(indexEntry.name, indexEntry.version, indexEntry.bundle?.sha256),
    author.signature,
    author.public_key,
  );
  if (!ok) return { signature: 'invalid', verified: false, key_id: author.key_id ?? null, fingerprint: null };
  return {
    signature: 'valid',
    verified: true,
    key_id: author.key_id ?? null,
    fingerprint: fingerprint(author.public_key),
  };
}

function gateReasonCode(status) {
  if (!status) return 'unreviewed_setting_off';
  if (status.reason === 'node_too_old') return 'unreviewed_node_too_old';
  if (status.reason === 'setting_off') return 'unreviewed_setting_off';
  if (status.reason) return `unreviewed_${status.reason}`;
  return 'unreviewed_setting_off';
}

function listDiff(before, after) {
  const a = new Set((before ?? []).map(String));
  const b = new Set((after ?? []).map(String));
  return {
    added: [...b].filter((item) => !a.has(item)).sort(),
    removed: [...a].filter((item) => !b.has(item)).sort(),
  };
}

function snapshotListEntry(pluginList, name) {
  const raw = JSON.parse(fs.readFileSync(pluginList, 'utf8'));
  const entry = raw.find((item) => item?.name === name);
  return entry ? structuredClone(entry) : null;
}

function restoreListEntry(pluginList, name, snapshot) {
  if (snapshot === null) {
    updatePluginList(pluginList, name, null);
    return;
  }
  const raw = JSON.parse(fs.readFileSync(pluginList, 'utf8'));
  const index = raw.findIndex((item) => item?.name === name);
  if (index === -1) raw.push(snapshot);
  else raw[index] = snapshot;
  const temporary = `${pluginList}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, pluginList);
}

/**
 * @param {{
 *   registry: any,
 *   installs: any,
 *   activation: any,
 *   loader: any,
 *   store: any,
 *   audit: any,
 *   paths: { plugins: string, pluginList: string },
 *   clock?: () => Date,
 *   newId?: () => string,
 *   unreviewedGate?: any,
 *   sdkVersion: string,
 *   fetchBytes?: any,
 *   imageDir?: string | null,
 *   runLocked?: (fn: () => Promise<any>) => Promise<any>,
 *   approval?: any,
 * }} deps
 */
export function createUpgradeManager(deps) {
  const {
    registry,
    installs,
    activation,
    loader,
    store,
    audit,
    paths,
    clock = () => new Date(),
    newId = defaultNewId,
    unreviewedGate = null,
    sdkVersion,
  } = deps;

  const runLocked =
    deps.runLocked ??
    (async (fn) => {
      return fn();
    });

  const approval =
    deps.approval ??
    createApprovalService({
      store,
      audit,
      registry: loader?.core?.registry ?? loader?.registry,
      manifests: async () => {
        const api = loader?.core ?? loader;
        if (!api?.list) return [];
        return api
          .list()
          .map((plugin) => api.manifestOf?.(plugin.name))
          .filter((manifest) => manifest !== null);
      },
      locate: async (name) => {
        const api = loader?.core ?? loader;
        if (typeof api?.bundleOf === 'function') return api.bundleOf(name);
        return null;
      },
    });

  async function auditUpgrade(outcome, details, actor, requestId) {
    const mapped = outcome === 'ok' ? 'success' : outcome === 'rolled_back' ? 'failure' : outcome;
    await audit.recordNow({
      actor: actor ?? { type: 'system' },
      action: 'plugin.upgrade',
      target: details.plugin ? `plugin:${details.plugin}` : 'plugin:upgrade',
      outcome: mapped,
      details: { ...details, result: outcome },
      requestId,
    });
  }

  async function assertUnreviewedAllowed(confirm) {
    if (!unreviewedGate) {
      throw new InstallError(
        'conflict',
        'unreviewed_setting_off',
        'unreviewed plugins are not available on this instance',
      );
    }
    const status = await unreviewedGate.status();
    if (!status.available) {
      throw new InstallError('conflict', gateReasonCode(status), status.reason ?? 'unreviewed plugins are refused', {
        ...status,
      });
    }
    if (confirm?.unreviewed !== true) {
      throw new InstallError(
        'bad_input',
        'unreviewed_confirmation_missing',
        'upgrading to an unreviewed plugin needs confirm.unreviewed set to true',
      );
    }
    return status;
  }

  function currentView(name) {
    const api = loader?.core ?? loader;
    return api?.get?.(name) ?? api?.list?.()?.find((item) => item.name === name) ?? null;
  }

  function dependentsBreaking(name, nextVersion) {
    const api = loader?.core ?? loader;
    const plugins = typeof api?.list === 'function' ? api.list() : [];
    const broken = [];
    for (const item of plugins) {
      if (item.name === name) continue;
      if (!['active', 'ready', 'dormant', 'awaiting_approval'].includes(item.state)) continue;
      const manifest = api.manifestOf?.(item.name) ?? loader?.manifestOf?.(item.name);
      for (const dep of manifest?.dependencies ?? []) {
        if ((dep.plugin ?? dep.name) !== name) continue;
        const range = dep.range ?? dep.version;
        let ok = false;
        try {
          ok = sdkSatisfies(range, nextVersion);
        } catch {
          ok = false;
        }
        if (!ok) broken.push({ name: item.name, range: String(range) });
      }
    }
    return broken;
  }

  async function newestCompatible(registryId, name, currentVersion) {
    const index = await registry.indexFor(registryId);
    if (!index) return null;
    const revoked = new Set(
      (index.revoked ?? []).map((item) => (typeof item === 'string' ? item : `${item?.name}@${item?.version}`)),
    );
    const candidates = (index.plugins ?? [])
      .filter((plugin) => plugin.name === name && !revoked.has(`${plugin.name}@${plugin.version}`))
      .filter((plugin) => {
        try {
          return sdkSatisfies(plugin.sdk, sdkVersion) && isGreaterVersion(plugin.version, currentVersion);
        } catch {
          return false;
        }
      })
      .sort((a, b) => compareSemverDesc(a.version, b.version));
    return candidates[0] ?? null;
  }

  async function reviewUpgrade(name, { registry_id: registryIdIn } = {}) {
    const row = await installs.current(name);
    if (!row) {
      const listed = readPluginList(paths.pluginList, {
        pluginsDir: paths.plugins,
        imageDir: deps.imageDir ?? null,
      });
      const official = listed.entries.find(
        (entry) => entry.name === name && (entry.trust === 'official' || entry.source === 'image'),
      );
      if (official) throw new InstallError('conflict', 'official_name', `plugin ${name} is an official name`);
      throw new InstallError('not_found', 'not_installed', `plugin ${name} is not installed from a registry`);
    }

    const registryId = registryIdIn ?? row.registry_id;
    if (!registryId) {
      throw new InstallError('conflict', 'not_an_upgrade', `plugin ${name} has no registry to upgrade from`);
    }

    const next = await newestCompatible(registryId, name, row.version);
    if (!next) {
      return { upgrade: null, plugin: name, version: row.version };
    }

    const model = await buildReviewModel({
      registry,
      loader,
      paths,
      unreviewedGate,
      sdkVersion,
      target: { registry_id: registryId, name, version: next.version },
      imageDir: deps.imageDir ?? null,
    });
    // Review model treats an installed name as already_installed; clear that for upgrades.
    if (model.blocked?.code === 'already_installed') model.blocked = null;

    const view = currentView(name);
    const oldCaps = view?.capabilities ?? loader?.manifestOf?.(name)?.capabilities ?? [];
    const oldDomains = loader?.manifestOf?.(name)?.network?.domains ?? [];
    const capability_change = {
      added: listDiff(oldCaps, next.capabilities).added,
      removed: listDiff(oldCaps, next.capabilities).removed,
    };
    const domainChange = listDiff(oldDomains, next.network_domains);
    if (domainChange.added.length || domainChange.removed.length) {
      capability_change.network_domains = domainChange;
    }

    const oldTrust = row.reviewed ? 'reviewed' : 'unreviewed';
    const newTrust = next.reviewed === true ? 'reviewed' : 'unreviewed';
    const trust_change = oldTrust === newTrust ? null : { from: oldTrust, to: newTrust };
    const runsAsChild = view?.trust === 'unreviewed' || view?.runs_as === 'child';
    const old_code_stays_in_memory = !(oldTrust === 'unreviewed' && newTrust === 'unreviewed' && runsAsChild);

    if (!model.blocked && !isGreaterVersion(next.version, row.version)) {
      model.blocked = { reason: 'not_an_upgrade', message: `${next.version} is not greater than ${row.version}` };
    }
    const breaking = dependentsBreaking(name, next.version);
    if (!model.blocked && breaking.length > 0) {
      model.blocked = {
        reason: 'dependency_range',
        message: `upgrading ${name} to ${next.version} breaks ${breaking.map((item) => item.name).join(', ')}`,
        dependents: breaking.map((item) => item.name),
      };
    }
    // Prefer `reason` on blocking items (plan correction).
    if (model.blocked?.code && !model.blocked.reason) {
      model.blocked = { ...model.blocked, reason: model.blocked.code };
    }

    return {
      ...model,
      upgrade: {
        version: next.version,
        registry_id: registryId,
        reviewed: next.reviewed === true,
        compat: model.compat,
      },
      old_code_stays_in_memory,
      capability_change,
      trust_change,
      blocked: model.blocked,
    };
  }

  async function cleanupFailed({
    name,
    listSnapshot,
    newDir,
    newFolder,
    actor,
    requestId,
    reason,
    message,
    details = {},
  }) {
    if (listSnapshot !== undefined) restoreListEntry(paths.pluginList, name, listSnapshot);
    if (newDir) await discardStaged(newDir);
    if (newFolder) await fsPromises.rm(newFolder, { recursive: true, force: true }).catch(() => undefined);
    await auditUpgrade('rolled_back', { plugin: name, reason, message, ...details }, actor, requestId);
  }

  async function upgrade({ name, version, registry_id: registryId, confirm, actor, requestId }) {
    return runLocked(async () => {
      let stagedDir = null;
      let finalDir = null;
      let listSnapshot = null;
      let switched = false;

      try {
        if (!confirm || typeof confirm !== 'object') {
          throw new InstallError('bad_input', 'bad_confirmation', 'confirm must be an object');
        }
        const row = await installs.current(name);
        if (!row) {
          throw new InstallError('not_found', 'not_installed', `plugin ${name} is not installed from a registry`);
        }
        const view = currentView(name);
        if (!view) {
          throw new InstallError('not_found', 'not_installed', `plugin ${name} is not loaded`);
        }

        const targetRegistry = registryId ?? row.registry_id;
        if (!targetRegistry) {
          throw new InstallError('conflict', 'not_an_upgrade', `plugin ${name} has no registry to upgrade from`);
        }

        if (!isGreaterVersion(version, row.version)) {
          throw new InstallError(
            'conflict',
            'not_an_upgrade',
            `${version} is not greater than the installed ${row.version}`,
            { installed: row.version, requested: version },
          );
        }

        const listed = await registry.list();
        const registryRecord = listed.registries.find((item) => item.id === targetRegistry);
        if (!registryRecord) throw new InstallError('not_found', 'not_found', 'that registry was not found');

        const index = await registry.indexFor(targetRegistry);
        if (!index) {
          throw new InstallError('conflict', 'registry_unavailable', 'that registry has no verified index');
        }
        const indexEntry = (index.plugins ?? []).find((plugin) => plugin.name === name && plugin.version === version);
        if (!indexEntry) {
          throw new InstallError('not_found', 'not_found', `plugin ${name}@${version} was not found`);
        }
        const revoked = (index.revoked ?? []).some((item) =>
          typeof item === 'string' ? item === `${name}@${version}` : item?.name === name && item?.version === version,
        );
        if (revoked) {
          throw new InstallError('conflict', 'revoked', `plugin ${name}@${version} is revoked`);
        }

        try {
          if (!sdkSatisfies(indexEntry.sdk, sdkVersion)) {
            throw new InstallError('conflict', 'incompatible_sdk', explainRange(indexEntry.sdk, sdkVersion));
          }
        } catch (error) {
          if (error instanceof InstallError) throw error;
          throw new InstallError('conflict', 'incompatible_sdk', explainRange(String(indexEntry.sdk), sdkVersion));
        }

        const breaking = dependentsBreaking(name, version);
        if (breaking.length > 0) {
          throw new InstallError(
            'conflict',
            'dependency_range',
            `upgrading ${name} to ${version} breaks ${breaking.map((item) => item.name).join(', ')}`,
            { dependents: breaking.map((item) => item.name) },
          );
        }

        const trust = indexEntry.reviewed === true ? 'reviewed' : 'unreviewed';
        const oldTrust = row.reviewed ? 'reviewed' : 'unreviewed';
        if (trust === 'unreviewed') await assertUnreviewedAllowed(confirm);

        const author = authorStatus(indexEntry);
        if (author.signature === 'invalid') {
          throw new InstallError(
            'conflict',
            'bad_author_signature',
            `the author signature for ${name}@${version} is not valid`,
          );
        }

        assertFilePolicy(indexEntry.files ?? []);

        const downloaded = await downloadBundle({
          registry: registryRecord,
          entry: indexEntry,
          fetchBytes: deps.fetchBytes ?? registry.fetchBytes,
          blobUrl: (reg, hash) => registry.blobUrl(reg, hash),
        });

        stagedDir = await stageFiles({ files: downloaded.files, pluginsDir: paths.plugins });
        const verified = verifyStaged({ dir: stagedDir, name, indexEntry, sdkVersion });
        finalDir = path.join(paths.plugins, `${name}-${version}`);
        if (fs.existsSync(finalDir)) {
          throw new InstallError('conflict', 'already_installed', `folder for ${name}@${version} already exists`);
        }
        await commitStaged(stagedDir, finalDir);
        stagedDir = null;

        try {
          await approval.approve({
            manifest: verified.manifest,
            confirm: { capabilities: confirm.capabilities, network_domains: confirm.network_domains },
            actor,
            requestId,
            approvedBy: actor?.id ?? 'upgrade',
          });
        } catch (error) {
          if (error instanceof ApprovalError) {
            throw new InstallError('bad_input', 'bad_confirmation', error.message, error.details ?? {});
          }
          throw error;
        }

        listSnapshot = snapshotListEntry(paths.pluginList, name);
        const relativeDir = `${name}-${version}`;
        const childPath =
          oldTrust === 'unreviewed' &&
          trust === 'unreviewed' &&
          (view.trust === 'unreviewed' || view.runs_as === 'child');

        if (childPath) {
          updatePluginList(paths.pluginList, name, { dir: relativeDir, trust, enabled: true });
          switched = true;
          const result = await loader.upgrade(name, { actor });
          if (result?.state === 'kept') {
            restoreListEntry(paths.pluginList, name, listSnapshot);
            switched = false;
            await fsPromises.rm(finalDir, { recursive: true, force: true }).catch(() => undefined);
            finalDir = null;
            await auditUpgrade(
              'failure',
              {
                plugin: name,
                version,
                reason: result.reason ?? 'upgrade_kept',
                message: result.message ?? 'the new child did not start',
                runs_as: 'child',
              },
              actor,
              requestId,
            );
            throw new InstallError(
              'conflict',
              'upgrade_kept',
              result.message ?? 'the new child did not start; the old version stays',
              { reason: result.reason, message: result.message },
            );
          }
        } else {
          await activation.replace(name, {
            actor,
            switchTo: () => {
              updatePluginList(paths.pluginList, name, { dir: relativeDir, trust, enabled: true });
              switched = true;
            },
            restore: () => {
              restoreListEntry(paths.pluginList, name, listSnapshot);
              switched = false;
            },
          });
        }

        const previousDir = row.dir;
        const previousAbsolute = path.join(paths.plugins, previousDir);
        const olderPrevious = row.previous_dir;
        if (olderPrevious && olderPrevious !== previousDir && olderPrevious !== relativeDir) {
          await fsPromises
            .rm(path.join(paths.plugins, olderPrevious), { recursive: true, force: true })
            .catch(() => undefined);
        }

        await store.transaction(async (tx) => {
          await installs.remove(tx, name, row.version);
          await installs.record(tx, {
            id: newId(),
            plugin: name,
            version,
            source_kind: row.source_kind ?? 'registry',
            registry_id: targetRegistry,
            index_version: registryRecord.index_version ?? row.index_version,
            bundle_sha256: verified.bundleSha256,
            manifest_sha256: sha256Hex(verified.manifestBytes),
            reviewed: trust === 'reviewed',
            author_key_id: author.key_id,
            author_verified: author.verified === true,
            dir: relativeDir,
            installed_by: actor?.id ?? null,
            installed_at: nowIso(clock()),
            previous_version: row.version,
            previous_dir: previousDir,
          });
        });

        const status = loader.status?.() ?? loader.core?.status?.() ?? { restartRecommended: false, reasons: [] };
        await auditUpgrade(
          'ok',
          {
            plugin: name,
            version,
            previous_version: row.version,
            runs_as: childPath ? 'child' : 'process',
            from: previousAbsolute,
            to: finalDir,
          },
          actor,
          requestId,
        );

        const after = currentView(name);
        return {
          plugin: name,
          version,
          state: after?.state ?? 'active',
          previous_version: row.version,
          previous_dir: previousDir,
          activation: childPath ? 'child' : 'swap',
          restart: {
            recommended: status.restartRecommended === true,
            reasons: status.reasons ?? [],
          },
          restart_recommended: status.restartRecommended === true,
          reasons: status.reasons ?? [],
        };
      } catch (error) {
        if (switched && listSnapshot) {
          restoreListEntry(paths.pluginList, name, listSnapshot);
        }
        if (stagedDir) await discardStaged(stagedDir);
        if (finalDir) await fsPromises.rm(finalDir, { recursive: true, force: true }).catch(() => undefined);

        if (error instanceof InstallError || error instanceof DownloadError) {
          if (error.details?.reason !== 'upgrade_kept') {
            await auditUpgrade(
              'rolled_back',
              {
                plugin: name,
                reason: error.details?.reason ?? error.code,
                message: error.message,
              },
              actor,
              requestId,
            ).catch(() => undefined);
          }
          throw error;
        }

        await cleanupFailed({
          name,
          listSnapshot,
          newDir: stagedDir,
          newFolder: finalDir,
          actor,
          requestId,
          reason: error?.code ?? 'activation_failed',
          message: error instanceof Error ? error.message : String(error),
        }).catch(() => undefined);

        if (error?.name === 'LoaderError' || error?.code === 'precondition_failed') {
          throw new InstallError('conflict', 'activation_failed', error.message ?? 'activation failed', {
            cause: error?.details ?? null,
          });
        }
        throw error;
      }
    });
  }

  return Object.freeze({ reviewUpgrade, upgrade });
}
