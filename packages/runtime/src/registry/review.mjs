// Review model for the install page: built only from verified directory data, never fetches.

import { explainRange, sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { authorMessage, fingerprint, verifyDetached } from '#contracts/src/registry/keys.mjs';
import { readPluginList } from '../loader/list.mjs';
import { InstallError } from './install.mjs';
import { buildInstallPlan } from './install-plan.mjs';

function authorOf(entry) {
  const author = entry?.author;
  if (!author || (!author.signature && !author.public_key)) {
    return { signature: 'absent', key_fingerprint: null };
  }
  const ok = verifyDetached(
    authorMessage(entry.name, entry.version, entry.bundle?.sha256),
    author.signature,
    author.public_key,
  );
  return {
    signature: ok ? 'valid' : 'invalid',
    key_fingerprint: ok ? fingerprint(author.public_key) : null,
  };
}

function officialNames(paths, loader, imageDir) {
  const listed = readPluginList(paths.pluginList, { pluginsDir: paths.plugins, imageDir });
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

function installedMap(loader) {
  /** @type {Map<string, { version: string, trust?: string }>} */
  const map = new Map();
  const api = loader?.core ?? loader;
  if (!api?.list) return map;
  for (const item of api.list()) {
    const manifest = api.manifestOf?.(item.name);
    const version = manifest?.version ?? item.version;
    if (version) map.set(item.name, { version, trust: item.trust });
  }
  return map;
}

/**
 * @param {{
 *   registry: any,
 *   loader: any,
 *   paths: { plugins: string, pluginList: string },
 *   unreviewedGate?: any,
 *   sdkVersion: string,
 *   target: { registry_id: string, name: string, version: string },
 *   imageDir?: string | null,
 * }} input
 */
export async function buildReviewModel({
  registry,
  loader,
  paths,
  unreviewedGate = null,
  sdkVersion,
  target,
  imageDir = null,
}) {
  const listed = await registry.list();
  const row = listed.registries.find((item) => item.id === target.registry_id);
  if (!row) throw new InstallError('not_found', 'not_found', 'that registry was not found');

  const index = await registry.indexFor(target.registry_id);
  if (!index) throw new InstallError('not_found', 'not_found', 'that registry has no verified index');

  const entry = (index.plugins ?? []).find(
    (plugin) => plugin.name === target.name && plugin.version === target.version,
  );
  if (!entry) throw new InstallError('not_found', 'not_found', `plugin ${target.name}@${target.version} was not found`);

  const installed = installedMap(loader);
  const officials = officialNames(paths, loader, imageDir);
  const plan = buildInstallPlan({
    directory: index,
    installed,
    target: { name: target.name, version: target.version, registry_id: target.registry_id },
    sdkVersion,
  });

  const gate = unreviewedGate ? await unreviewedGate.status() : null;
  const needsUnreviewed = entry.reviewed !== true || (plan.steps ?? []).some((step) => step.reviewed !== true);

  /** @type {{ code: string, message: string } | null} */
  let blocked = plan.ok ? null : { code: plan.blocked.code, message: plan.blocked.message };
  if (!blocked && officials.has(target.name)) {
    blocked = {
      code: 'official_name',
      message: `plugin ${target.name} is an official name and cannot be replaced by an install`,
    };
  }
  if (!blocked && installed.has(target.name)) {
    blocked = { code: 'already_installed', message: `plugin ${target.name} is already installed` };
  }
  if (!blocked) {
    try {
      if (!sdkSatisfies(entry.sdk, sdkVersion)) {
        blocked = { code: 'incompatible_sdk', message: explainRange(entry.sdk, sdkVersion) };
      }
    } catch {
      blocked = { code: 'incompatible_sdk', message: explainRange(String(entry.sdk), sdkVersion) };
    }
  }
  if (!blocked && needsUnreviewed && gate && !gate.available) {
    const code =
      gate.reason === 'node_too_old'
        ? 'unreviewed_node_too_old'
        : gate.reason === 'setting_off'
          ? 'unreviewed_setting_off'
          : `unreviewed_${gate.reason ?? 'setting_off'}`;
    blocked = { code, message: 'unreviewed plugins are not allowed on this instance' };
  }

  const author = authorOf(entry);
  if (!blocked && author.signature === 'invalid') {
    blocked = { code: 'bad_author_signature', message: 'the author signature is not valid' };
  }

  const files = entry.files ?? [];
  const fileBytes = files.reduce((sum, file) => sum + (file.bytes ?? 0), 0);
  const willInstall = (plan.dependencies ?? []).filter((item) => item.state === 'will_install');

  return {
    plugin: {
      name: entry.name,
      version: entry.version,
      summary: entry.summary,
      license: entry.license,
      type: entry.type,
      sdk: entry.sdk,
    },
    registry: {
      id: row.id,
      name: row.name,
      kind: row.kind,
      index_version: index.version,
    },
    compat: {
      ok: blocked?.code !== 'incompatible_sdk',
      range: entry.sdk,
      sdk_version: sdkVersion,
    },
    reviewed: entry.reviewed === true,
    capabilities: [...(entry.capabilities ?? [])],
    network_domains: [...(entry.network_domains ?? [])],
    payment_origins: entry.payment_origins ?? { script: [], frame: [], connect: [] },
    dependencies: plan.dependencies ?? [],
    unreviewed_gate: {
      needed: needsUnreviewed,
      available: gate?.available ?? false,
      setting_on: gate?.setting_on ?? false,
      node_ok: gate?.node_ok ?? true,
      node_version: gate?.node_version ?? null,
      reason: gate?.reason ?? null,
    },
    author,
    source: entry.source ?? null,
    files: { count: files.length, bytes: fileBytes },
    download: {
      bytes: entry.bundle?.bytes ?? null,
      sha256: entry.bundle?.sha256 ?? null,
    },
    installed: installed.has(entry.name) ? { version: installed.get(entry.name).version } : null,
    blocked,
    confirm_required: {
      capabilities: [...(entry.capabilities ?? [])],
      network_domains: [...(entry.network_domains ?? [])],
      dependencies: willInstall.map((item) => ({
        name: item.name,
        version: item.version,
        capabilities: item.capabilities ?? [],
        network_domains: item.network_domains ?? [],
      })),
      unreviewed: needsUnreviewed,
    },
  };
}
