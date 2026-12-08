// One-click install: download, verify in memory, place, approve, activate by swap, roll back as one run.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { explainRange, sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { authorMessage, fingerprint, verifyDetached } from '#contracts/src/registry/keys.mjs';
import { checkSdkRange, readBundle, readManifest, scanBundle, sha256Hex } from '../loader/bundle.mjs';
import { addPluginListEntry, readPluginList, updatePluginList } from '../loader/list.mjs';
import { ApprovalError, createApprovalService } from '../plugin-admin/approval.mjs';
import { newId as defaultNewId } from '../store/normalize.mjs';
import { assertFilePolicy, DownloadError, downloadBundle } from './download.mjs';
import { buildInstallPlan } from './install-plan.mjs';

const INCOMING_MAX_AGE_MS = 60 * 60 * 1000;
const _HEX64 = /^[0-9a-f]{64}$/;

export class InstallError extends Error {
  /** @param {string} code @param {string} reason @param {string} message @param {object} [details] */
  constructor(code, reason, message, details = {}) {
    super(message);
    this.name = 'InstallError';
    this.code = code;
    this.details = { ...details, reason };
  }
}

const sorted = (list) => [...(list ?? [])].map(String).sort();
const sameList = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const paymentSets = (value) => {
  const keys = ['script', 'frame', 'connect'];
  const out = {};
  for (const key of keys) out[key] = sorted(value?.[key] ?? []);
  return out;
};
const samePayment = (a, b) => JSON.stringify(paymentSets(a)) === JSON.stringify(paymentSets(b));

function randomToken() {
  return crypto.randomBytes(8).toString('hex');
}

/** Writes verified in-memory files into a fresh `.incoming-*` folder. */
export async function stageFiles({ files, pluginsDir }) {
  const dir = path.join(pluginsDir, `.incoming-${randomToken()}`);
  await fsPromises.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    for (const file of files) {
      const target = path.join(dir, file.path);
      await fsPromises.mkdir(path.dirname(target), { recursive: true });
      await fsPromises.writeFile(target, file.bytes, { mode: 0o600 });
    }
  } catch (error) {
    await fsPromises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return dir;
}

function compareEntryToManifest(indexEntry, manifest, bundleSha256) {
  const problems = [];
  for (const key of ['name', 'version', 'type', 'sdk']) {
    if (indexEntry[key] !== manifest[key]) problems.push(`${key} differs`);
  }
  if (!sameList(indexEntry.capabilities, manifest.capabilities)) problems.push('capabilities differ');
  if (!sameList(indexEntry.network_domains, manifest.network?.domains)) problems.push('network_domains differ');
  if (!samePayment(indexEntry.payment_origins, manifest.payment_origins ?? { script: [], frame: [], connect: [] })) {
    problems.push('payment_origins differ');
  }
  if (indexEntry.bundle?.sha256 && bundleSha256 && indexEntry.bundle.sha256 !== bundleSha256) {
    problems.push('bundle hash differs');
  }
  return problems;
}

/**
 * Re-verifies a staged folder against the signed index entry.
 * @returns {{ manifest: any, manifestBytes: Buffer, bundleSha256: string | null, reg: any }}
 */
export function verifyStaged({ dir, name, indexEntry, sdkVersion }) {
  const entry = { name, dir };
  const { manifest, manifestBytes } = readManifest(entry);
  const { reg, source, sha256 } = readBundle(entry, manifest, manifestBytes);
  scanBundle(entry, manifest, source);
  checkSdkRange(entry, manifest, sdkVersion);
  const problems = compareEntryToManifest(indexEntry, manifest, sha256 ?? reg?.bundle?.sha256);
  if (indexEntry.bundle?.sha256 && reg?.bundle?.sha256 && indexEntry.bundle.sha256 !== reg.bundle.sha256) {
    problems.push('registry-entry bundle hash differs from the index');
  }
  if (problems.length > 0) {
    throw new InstallError(
      'conflict',
      'entry_mismatch',
      `the staged plugin does not match the signed index: ${problems.join('; ')}`,
      { problems },
    );
  }
  return { manifest, manifestBytes, bundleSha256: sha256 ?? reg?.bundle?.sha256 ?? null, reg };
}

/** Atomic rename into the plugins folder. */
export async function commitStaged(dir, finalDir) {
  await fsPromises.rename(dir, finalDir);
  return finalDir;
}

export async function discardStaged(dir) {
  if (!dir) return;
  await fsPromises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

function removeStaleIncoming(pluginsDir, nowMs) {
  let entries = [];
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('.incoming-')) continue;
    const full = path.join(pluginsDir, entry.name);
    try {
      const age = nowMs - fs.statSync(full).mtimeMs;
      if (age > INCOMING_MAX_AGE_MS) fs.rmSync(full, { recursive: true, force: true });
    } catch {
      // leave it; a later pass can try again
    }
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

/**
 * @param {{
 *   registry: any,
 *   installs: any,
 *   activation: any,
 *   loader: any,
 *   store: any,
 *   audit: any,
 *   settings?: any,
 *   paths: { plugins: string, pluginList: string },
 *   clock?: () => Date,
 *   newId?: () => string,
 *   unreviewedGate?: any,
 *   sdkVersion: string,
 *   approval?: any,
 *   fetchBytes?: any,
 * }} deps
 */
export function createInstaller(deps) {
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

  let chain = Promise.resolve();
  let busy = false;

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
        const listed = readPluginList(paths.pluginList, { pluginsDir: paths.plugins });
        const item = listed.entries.find((entry) => entry.name === name);
        if (!item) return null;
        const manifest = readManifest({ name, dir: item.dir }).manifest;
        const file = path.join(item.dir, manifest.entry ?? 'index.mjs');
        return { dir: item.dir, file };
      },
    });

  const withLock = async (fn) => {
    if (busy) throw new InstallError('conflict', 'install_busy', 'another install is already running');
    const run = chain.then(async () => {
      busy = true;
      try {
        return await fn();
      } finally {
        busy = false;
      }
    });
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  async function auditInstall(outcome, details, actor, requestId) {
    // Audit outcomes are the closed list success|denied|failure; install status lives in details.result.
    const mapped = outcome === 'ok' ? 'success' : outcome === 'rolled_back' ? 'failure' : outcome;
    await audit.recordNow({
      actor: actor ?? { type: 'system' },
      action: 'plugin.install',
      target: details.plugin ? `plugin:${details.plugin}` : 'plugin:install',
      outcome: mapped,
      details: { ...details, result: outcome },
      requestId,
    });
  }

  function officialNames() {
    const listed = readPluginList(paths.pluginList, {
      pluginsDir: paths.plugins,
      imageDir: deps.imageDir ?? null,
    });
    const names = new Set();
    for (const entry of listed.entries) {
      if (entry.trust === 'official' || entry.source === 'image') names.add(entry.name);
    }
    const api = loader?.core ?? loader;
    if (api?.list) {
      for (const item of api.list()) {
        if (item.trust === 'official' || item.source === 'image' || item.source === 'builtin') names.add(item.name);
      }
    }
    return names;
  }

  function installedMap() {
    /** @type {Map<string, { version: string, trust?: string }>} */
    const map = new Map();
    const api = loader?.core ?? loader;
    if (api?.list) {
      for (const item of api.list()) {
        const manifest = api.manifestOf?.(item.name);
        const version = manifest?.version ?? item.version;
        if (version) map.set(item.name, { version, trust: item.trust });
      }
    }
    return map;
  }

  async function loadIndexEntry(registryId, name, version) {
    const index = await registry.indexFor(registryId);
    if (!index) {
      throw new InstallError('conflict', 'registry_unavailable', 'that registry has no verified index', {
        registry_id: registryId,
      });
    }
    const entry = (index.plugins ?? []).find((plugin) => plugin.name === name && plugin.version === version);
    if (!entry) {
      throw new InstallError('not_found', 'not_found', `plugin ${name}@${version} was not found in that registry`);
    }
    const revoked = (index.revoked ?? []).some((item) =>
      typeof item === 'string' ? item === `${name}@${version}` : item?.name === name && item?.version === version,
    );
    if (revoked) {
      throw new InstallError('conflict', 'revoked', `plugin ${name}@${version} is revoked`, {
        plugin: name,
        version,
      });
    }
    return { index, entry };
  }

  async function registryRow(registryId) {
    const listed = await registry.list();
    const row = listed.registries.find((item) => item.id === registryId);
    if (!row) throw new InstallError('not_found', 'not_found', 'that registry was not found');
    return row;
  }

  async function undo(placed) {
    const secondary = [];
    try {
      const api = loader?.core ?? loader;
      const state = api?.get?.(placed.name)?.state ?? api?.list?.()?.find((item) => item.name === placed.name)?.state;
      if (state === 'active' && activation?.deactivate) {
        await activation.deactivate(placed.name, {
          actor: placed.actor,
          reason: 'operator',
          message: 'was rolled back because the install did not finish',
        });
      }
    } catch (error) {
      secondary.push(String(error?.message ?? error));
    }
    try {
      updatePluginList(paths.pluginList, placed.name, null);
    } catch (error) {
      secondary.push(String(error?.message ?? error));
    }
    try {
      await store.transaction((tx) => installs.remove(tx, placed.name, placed.version));
    } catch (error) {
      secondary.push(String(error?.message ?? error));
    }
    try {
      await fsPromises.rm(placed.dir, { recursive: true, force: true });
    } catch (error) {
      secondary.push(String(error?.message ?? error));
    }
    return secondary;
  }

  /**
   * Shared install tail used by the registry path and offline upload.
   */
  async function installDirectory({
    dir,
    source,
    actor,
    confirm,
    requestId,
    trust,
    registryRecord,
    indexEntry,
    skipActivate = false,
  }) {
    const name = indexEntry.name;
    const version = indexEntry.version;
    let finalDir = null;
    let verified;
    try {
      verified = verifyStaged({ dir, name, indexEntry, sdkVersion });
      finalDir = path.join(paths.plugins, `${name}-${version}`);
      if (fs.existsSync(finalDir)) {
        throw new InstallError('conflict', 'already_installed', `plugin ${name} is already installed`);
      }
      await commitStaged(dir, finalDir);
      dir = null;
      addPluginListEntry(paths.pluginList, {
        name,
        dir: `${name}-${version}`,
        enabled: true,
        trust,
      });
      await store.transaction((tx) =>
        installs.record(tx, {
          id: newId(),
          plugin: name,
          version,
          source_kind: source?.kind ?? 'registry',
          registry_id: registryRecord?.id ?? source?.registry_id ?? null,
          index_version: registryRecord?.index_version ?? source?.index_version ?? null,
          bundle_sha256: verified.bundleSha256,
          manifest_sha256: sha256Hex(verified.manifestBytes),
          reviewed: trust === 'reviewed',
          author_key_id: source?.author_key_id ?? null,
          author_verified: source?.author_verified === true,
          dir: `${name}-${version}`,
          installed_by: actor?.id ?? null,
        }),
      );
      try {
        await approval.approve({
          manifest: verified.manifest,
          confirm: { capabilities: confirm.capabilities, network_domains: confirm.network_domains },
          actor,
          requestId,
          approvedBy: actor?.id ?? 'install',
        });
      } catch (error) {
        if (error instanceof ApprovalError) {
          throw new InstallError('bad_input', 'bad_confirmation', error.message, error.details ?? {});
        }
        throw error;
      }
      if (!skipActivate) {
        try {
          await activation.activate(name, { actor });
        } catch (error) {
          throw new InstallError(
            'conflict',
            'activation_failed',
            error instanceof Error ? error.message : 'activation failed',
            { cause: error?.details ?? null },
          );
        }
      }
      const api = loader?.core ?? loader;
      const view = api?.get?.(name) ?? api?.list?.()?.find((item) => item.name === name) ?? { state: 'active' };
      return {
        plugin: name,
        version,
        state: view.state ?? 'active',
        trust,
        dir: finalDir,
        manifest: verified.manifest,
        bundleSha256: verified.bundleSha256,
        has_settings: Array.isArray(verified.manifest.settings) && verified.manifest.settings.length > 0,
      };
    } catch (error) {
      if (dir) await discardStaged(dir);
      if (finalDir) {
        await undo({ name, version, dir: finalDir, actor });
      }
      if (error instanceof InstallError || error instanceof DownloadError) throw error;
      if (error?.name === 'LoadRefusal' || error?.reason) {
        const reason =
          error.reason === 'entry_mismatch' || error.reason === 'bundle_hash_mismatch'
            ? error.reason
            : 'entry_mismatch';
        throw new InstallError('conflict', reason, error.message ?? 'staged plugin verification failed', {
          cause: error?.details ?? null,
        });
      }
      throw error;
    }
  }

  function confirmForStep(step, confirm) {
    if (step.dependency_of == null) {
      return {
        capabilities: confirm.capabilities,
        network_domains: confirm.network_domains,
      };
    }
    const listed = (confirm.dependencies ?? []).find(
      (item) => item.name === step.name && item.version === step.version,
    );
    if (!listed) {
      throw new InstallError(
        'bad_input',
        'bad_confirmation',
        `confirm.dependencies must include ${step.name}@${step.version}`,
      );
    }
    return {
      capabilities: listed.capabilities,
      network_domains: listed.network_domains,
    };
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
        'installing an unreviewed plugin needs confirm.unreviewed set to true',
      );
    }
    return status;
  }

  async function installOneStep({ step, indexEntry, registryRecord, confirm, actor, requestId, author }) {
    const trust = indexEntry.reviewed === true ? 'reviewed' : 'unreviewed';
    if (trust === 'unreviewed') await assertUnreviewedAllowed(confirm);

    assertFilePolicy(indexEntry.files ?? []);
    try {
      if (!sdkSatisfies(indexEntry.sdk, sdkVersion)) {
        throw new InstallError('conflict', 'incompatible_sdk', explainRange(indexEntry.sdk, sdkVersion));
      }
    } catch (error) {
      if (error instanceof InstallError) throw error;
      throw new InstallError('conflict', 'incompatible_sdk', explainRange(String(indexEntry.sdk), sdkVersion));
    }

    if (author.signature === 'invalid') {
      throw new InstallError(
        'conflict',
        'bad_author_signature',
        `the author signature for ${indexEntry.name}@${indexEntry.version} is not valid`,
      );
    }

    const downloaded = await downloadBundle({
      registry: registryRecord,
      entry: indexEntry,
      fetchBytes: deps.fetchBytes ?? registry.fetchBytes,
      blobUrl: (reg, hash) => registry.blobUrl(reg, hash),
    });

    const staged = await stageFiles({ files: downloaded.files, pluginsDir: paths.plugins });
    return installDirectory({
      dir: staged,
      source: {
        kind: 'registry',
        registry_id: registryRecord.id,
        index_version: registryRecord.index_version,
        author_key_id: author.key_id,
        author_verified: author.verified,
      },
      actor,
      confirm: confirmForStep(step, confirm),
      requestId,
      trust,
      registryRecord,
      indexEntry,
    });
  }

  async function install({ target, confirm, actor, requestId }) {
    return withLock(async () => {
      removeStaleIncoming(paths.plugins, clock().getTime());
      const registryId = target.registry_id;
      const name = target.name;
      const version = target.version;

      try {
        if (!confirm || typeof confirm !== 'object') {
          throw new InstallError('bad_input', 'bad_confirmation', 'confirm must be an object');
        }
        if (!Array.isArray(confirm.capabilities) || !Array.isArray(confirm.network_domains)) {
          throw new InstallError(
            'bad_input',
            'bad_confirmation',
            'confirm.capabilities and confirm.network_domains must be lists',
          );
        }
        if (confirm.dependencies !== undefined && !Array.isArray(confirm.dependencies)) {
          throw new InstallError('bad_input', 'bad_confirmation', 'confirm.dependencies must be a list when present');
        }

        const officials = officialNames();
        if (officials.has(name)) {
          throw new InstallError(
            'conflict',
            'official_name',
            `plugin ${name} is an official name and cannot be replaced by an install`,
          );
        }
        const already = installedMap();
        if (already.has(name)) {
          throw new InstallError('conflict', 'already_installed', `plugin ${name} is already installed`);
        }

        const row = await registryRow(registryId);
        const { index, entry } = await loadIndexEntry(registryId, name, version);
        const plan = buildInstallPlan({
          directory: index,
          installed: already,
          target: { name, version, registry_id: registryId },
          sdkVersion,
        });
        if (!plan.ok) {
          throw new InstallError('conflict', plan.blocked.code, plan.blocked.message);
        }

        for (const step of plan.steps) {
          if (officials.has(step.name)) {
            throw new InstallError(
              'conflict',
              'official_name',
              `plugin ${step.name} is an official name and cannot be replaced by an install`,
            );
          }
          if (already.has(step.name) && step.dependency_of == null) {
            throw new InstallError('conflict', 'already_installed', `plugin ${step.name} is already installed`);
          }
          if (step.reviewed !== true) await assertUnreviewedAllowed(confirm);
          if (step.dependency_of != null) {
            const listed = (confirm.dependencies ?? []).find(
              (item) => item.name === step.name && item.version === step.version,
            );
            if (
              !listed ||
              !sameList(listed.capabilities, step.capabilities) ||
              !sameList(listed.network_domains, step.network_domains)
            ) {
              throw new InstallError(
                'bad_input',
                'bad_confirmation',
                `confirm.dependencies must match the plan for ${step.name}@${step.version}`,
              );
            }
          } else if (
            !sameList(confirm.capabilities, step.capabilities) ||
            !sameList(confirm.network_domains, step.network_domains)
          ) {
            throw new InstallError(
              'bad_input',
              'bad_confirmation',
              `confirm must match the capabilities and domains for ${step.name}`,
            );
          }
        }

        const registryRecord = {
          id: row.id,
          url: row.url,
          index_version: index.version,
        };

        /** @type {any[]} */
        const done = [];
        try {
          for (let i = 0; i < plan.steps.length; i += 1) {
            const step = plan.steps[i];
            const indexEntry =
              plan.entries?.[i] ??
              (index.plugins ?? []).find((plugin) => plugin.name === step.name && plugin.version === step.version);
            const author = authorStatus(indexEntry);
            const placed = await installOneStep({
              step,
              indexEntry,
              registryRecord,
              confirm,
              actor,
              requestId,
              author,
            });
            done.push({ ...placed, actor, name: placed.plugin, version: placed.version });
          }
        } catch (error) {
          const secondary = [];
          for (const placed of done.reverse()) {
            secondary.push(...(await undo(placed)));
          }
          const reason = error?.details?.reason ?? error?.code ?? 'activation_failed';
          await auditInstall(
            'rolled_back',
            {
              plugin: name,
              version,
              registry_id: registryId,
              index_version: index.version,
              reason: typeof reason === 'string' ? reason : 'activation_failed',
              secondary: secondary.length > 0 ? secondary.slice(0, 5) : undefined,
            },
            actor,
            requestId,
          );
          if (error instanceof InstallError || error instanceof DownloadError) throw error;
          throw new InstallError(
            'conflict',
            'activation_failed',
            error instanceof Error ? error.message : 'install failed',
          );
        }

        const primary = done[done.length - 1];
        await auditInstall(
          'ok',
          {
            plugin: name,
            version,
            registry_id: registryId,
            index_version: index.version,
            bundle_sha256: primary.bundleSha256,
            trust: primary.trust,
            author_verified: authorStatus(entry).verified,
          },
          actor,
          requestId,
        );

        return {
          plugin: name,
          version,
          state: primary.state,
          configure: { plugin: name, has_settings: primary.has_settings },
          installed: done.map((item) => ({ name: item.plugin ?? item.name, version: item.version })),
        };
      } catch (error) {
        if (error instanceof DownloadError) {
          await auditInstall(
            'denied',
            {
              plugin: name,
              version,
              registry_id: registryId,
              reason: error.details?.reason ?? 'bundle_hash_mismatch',
              path: error.details?.path,
            },
            actor,
            requestId,
          );
          throw new InstallError(error.code, error.details.reason, error.message, error.details);
        }
        if (error instanceof InstallError) {
          if (error.details?.reason !== 'activation_failed') {
            await auditInstall(
              'denied',
              {
                plugin: name,
                version,
                registry_id: registryId,
                reason: error.details.reason,
              },
              actor,
              requestId,
            );
          }
          throw error;
        }
        throw error;
      }
    });
  }

  async function review(target) {
    const { buildReviewModel } = await import('./review.mjs');
    return buildReviewModel({
      registry,
      loader,
      paths,
      unreviewedGate,
      sdkVersion,
      target,
      imageDir: deps.imageDir ?? null,
    });
  }

  return {
    review,
    install,
    installDirectory: (input) => withLock(() => installDirectory(input)),
    runLocked: withLock,
    stageFiles,
    verifyStaged,
    commitStaged,
    discardStaged,
  };
}
