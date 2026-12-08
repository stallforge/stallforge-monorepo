// Offline upload path: unpack a single-file bundle, verify in memory, then share the install tail.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { validateManifestText } from '#contracts/src/manifest/validate.mjs';
import { packBundle, unpackBundle } from '#contracts/src/registry/bundle-file.mjs';
import { LIMITS } from '#contracts/src/registry/index-format.mjs';
import { formatFinding, scan } from '#sdk/scan';
import { checkSdkRange, sha256Hex } from '../loader/bundle.mjs';
import { addPluginListEntry, readPluginList } from '../loader/list.mjs';
import { newId as defaultNewId } from '../store/normalize.mjs';
import { commitStaged, discardStaged, stageFiles, verifyStaged } from './install.mjs';

export { packBundle, unpackBundle };

export const MAX_UPLOAD_BYTES = LIMITS.maxTotalBytes;
export const MAX_BASE64_CHARS = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const BAD_INPUT = new Set(['bad_upload', 'unreviewed_confirmation_missing', 'bad_confirmation']);

export function refusal(reason, message, cause) {
  return Object.assign(new Error(String(message).slice(0, 300), cause === undefined ? undefined : { cause }), {
    code: BAD_INPUT.has(reason) ? 'bad_input' : 'conflict',
    details: { reason },
  });
}

/** Strict base64: length before characters, characters before decode. */
export function decodeUpload(text) {
  if (typeof text !== 'string' || text.length === 0) throw refusal('bad_upload', 'the upload is empty');
  if (text.length > MAX_BASE64_CHARS) {
    throw refusal('bad_upload', `the upload is larger than ${MAX_UPLOAD_BYTES} bytes`);
  }
  if (text.length % 4 !== 0 || !BASE64.test(text)) {
    throw refusal('bad_upload', 'the upload is not base64 text');
  }
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  if ((text.length / 4) * 3 - padding > MAX_UPLOAD_BYTES) {
    throw refusal('bad_upload', `the upload is larger than ${MAX_UPLOAD_BYTES} bytes`);
  }
  return Buffer.from(text, 'base64');
}

function findBundleBytes(byPath, manifest, entry) {
  const hashed = entry?.bundle?.sha256 ? `${entry.bundle.sha256}.mjs` : null;
  if (hashed && byPath.has(hashed)) return byPath.get(hashed);
  if (manifest.entry && byPath.has(manifest.entry)) return byPath.get(manifest.entry);
  if (entry?.bundle?.file && byPath.has(entry.bundle.file)) return byPath.get(entry.bundle.file);
  return undefined;
}

function toIndexEntry(manifest, entry, files) {
  return {
    name: manifest.name,
    version: manifest.version,
    type: manifest.type,
    sdk: manifest.sdk,
    summary: entry.summary ?? `${manifest.name} ${manifest.version}`,
    license: manifest.license,
    capabilities: [...(manifest.capabilities ?? [])],
    network_domains: [...(manifest.network?.domains ?? [])],
    payment_origins: manifest.payment_origins ?? { script: [], frame: [], connect: [] },
    dependencies: (manifest.dependencies ?? []).map((dep) => ({
      name: dep.plugin ?? dep.name,
      range: dep.range ?? dep.version,
    })),
    reviewed: false,
    bundle: entry.bundle,
    manifest: entry.manifest,
    files: files.map((file) => ({
      path: file.path,
      sha256: sha(file.bytes),
      bytes: file.bytes.length,
    })),
    author: entry.author,
    source: entry.source ?? null,
  };
}

function dependencyStatus(manifest, installedNames) {
  /** @type {Array<{ name: string, range: string, state: string, version?: string }>} */
  const dependencies = [];
  for (const dep of manifest.dependencies ?? []) {
    const name = dep.plugin ?? dep.name;
    const range = dep.range ?? dep.version;
    const listed = installedNames instanceof Map ? installedNames.get(name) : null;
    if (!listed) {
      dependencies.push({ name, range, state: 'missing' });
      continue;
    }
    let ok = false;
    try {
      ok = sdkSatisfies(range, listed.version);
    } catch {
      ok = false;
    }
    if (!ok) {
      dependencies.push({ name, range, state: 'range', version: listed.version });
    } else {
      dependencies.push({ name, range, state: 'installed', version: listed.version });
    }
  }
  const missing = dependencies.find((item) => item.state === 'missing' || item.state === 'range');
  return { dependencies, missing };
}

/** Pure: no disk, no network. Returns what the install tail needs, or throws a refusal. */
export function verifyUpload(buffer, { sdkVersion, installedNames, officialNames }) {
  const unpacked = unpackBundle(buffer);
  if (!unpacked.ok) throw refusal(unpacked.reason, unpacked.detail);
  const byPath = new Map(unpacked.files.map((file) => [file.path, file.bytes]));
  const manifestBytes = byPath.get('plugin.json');
  const entryBytes = byPath.get('registry-entry.json');
  if (manifestBytes === undefined || entryBytes === undefined) {
    throw refusal('entry_mismatch', 'plugin.json and registry-entry.json are both required');
  }
  const checked = validateManifestText(manifestBytes.toString('utf8'));
  if (!checked.ok) {
    throw refusal('entry_mismatch', `plugin.json is invalid: ${checked.errors.join('; ')}`);
  }
  const manifest = checked.manifest;
  let entry;
  try {
    entry = JSON.parse(entryBytes.toString('utf8'));
  } catch (cause) {
    throw refusal('entry_mismatch', 'registry-entry.json is not JSON', cause);
  }
  const bundleBytes = findBundleBytes(byPath, manifest, entry);
  if (bundleBytes === undefined) {
    throw refusal('entry_mismatch', `the entry file ${manifest.entry} is not in the bundle`);
  }
  if (entry?.bundle?.sha256 !== sha(bundleBytes) || entry?.manifest?.sha256 !== sha(manifestBytes)) {
    throw refusal('entry_mismatch', 'registry-entry.json does not match the files');
  }
  if (entry.name !== manifest.name || entry.version !== manifest.version) {
    throw refusal('entry_mismatch', 'registry-entry.json names another plugin');
  }
  try {
    checkSdkRange({ name: manifest.name }, manifest, sdkVersion);
  } catch (cause) {
    throw refusal('incompatible_sdk', `the plugin needs SDK ${manifest.sdk}`, cause);
  }
  const scanResult = scan(bundleBytes.toString('utf8'), { capabilities: manifest.capabilities });
  if (!scanResult.ok) {
    const lines = scanResult.errors.map((finding) => formatFinding(finding, 'bundle'));
    throw refusal('entry_mismatch', `the bundle failed the safety scan: ${lines.join('; ')}`);
  }
  if (officialNames.has(manifest.name)) {
    throw refusal('official_name', `${manifest.name} is an official plugin name`);
  }
  if (installedNames instanceof Map ? installedNames.has(manifest.name) : installedNames.has(manifest.name)) {
    throw refusal('already_installed', `${manifest.name} is already installed`);
  }
  return {
    manifest,
    entry,
    files: unpacked.files,
    indexEntry: toIndexEntry(manifest, entry, unpacked.files),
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
 * Builds the review model for an uploaded bundle. Always unreviewed; never fetches.
 */
export function buildUploadReviewModel({
  manifest,
  entry,
  files,
  gate,
  sdkVersion,
  installed,
  blocked: blockedIn = null,
}) {
  const installedMap =
    installed instanceof Map
      ? installed
      : new Map(Object.entries(installed ?? {}).map(([name, value]) => [name, value]));
  const { dependencies, missing } = dependencyStatus(manifest, installedMap);
  /** @type {{ code: string, message: string } | null} */
  let blocked = blockedIn;
  if (!blocked && missing) {
    blocked = {
      code: missing.state === 'range' ? 'dependency_range' : 'dependency_missing',
      message:
        missing.state === 'range'
          ? `installed ${missing.name}@${missing.version} does not satisfy ${missing.range}`
          : `dependency ${missing.name} is not installed`,
    };
  }
  if (!blocked && gate && !gate.available) {
    blocked = {
      code: gateReasonCode(gate),
      message: 'unreviewed plugins are not allowed on this instance',
    };
  }
  const fileBytes = files.reduce((sum, file) => sum + file.bytes.length, 0);
  return {
    plugin: {
      name: manifest.name,
      version: manifest.version,
      summary: entry.summary ?? null,
      license: manifest.license,
      type: manifest.type,
      sdk: manifest.sdk,
    },
    registry: null,
    compat: {
      ok: blocked?.code !== 'incompatible_sdk',
      range: manifest.sdk,
      sdk_version: sdkVersion,
    },
    reviewed: false,
    capabilities: [...(manifest.capabilities ?? [])],
    network_domains: [...(manifest.network?.domains ?? [])],
    payment_origins: manifest.payment_origins ?? { script: [], frame: [], connect: [] },
    dependencies,
    unreviewed_gate: {
      needed: true,
      available: gate?.available ?? false,
      setting_on: gate?.setting_on ?? false,
      node_ok: gate?.node_ok ?? true,
      node_version: gate?.node_version ?? null,
      reason: gate?.reason ?? null,
    },
    author: { signature: 'absent', key_fingerprint: null },
    source: { kind: 'upload' },
    files: { count: files.length, bytes: fileBytes },
    download: {
      bytes: entry.bundle?.bytes ?? null,
      sha256: entry.bundle?.sha256 ?? null,
    },
    installed: installedMap.has(manifest.name) ? { version: installedMap.get(manifest.name).version } : null,
    blocked,
    confirm_required: {
      capabilities: [...(manifest.capabilities ?? [])],
      network_domains: [...(manifest.network?.domains ?? [])],
      dependencies: [],
      unreviewed: true,
    },
  };
}

/**
 * Places an uploaded bundle into the data folder while the server is stopped.
 * The plugin is listed as disabled and unreviewed; approval and enable are separate steps.
 */
export async function placeUploadOffline({
  verified,
  config,
  store,
  audit,
  installs,
  sdkVersion,
  newId = defaultNewId,
  actor = { type: 'system', id: 'command-line' },
}) {
  const { manifest, indexEntry, files } = verified;
  const name = manifest.name;
  const version = manifest.version;
  const finalDir = path.join(config.paths.plugins, `${name}-${version}`);
  if (fs.existsSync(finalDir)) {
    throw refusal('already_installed', `${name} is already installed`);
  }
  let staged = null;
  let placed = null;
  let listed = false;
  let recorded = false;
  try {
    staged = await stageFiles({ files, pluginsDir: config.paths.plugins });
    verifyStaged({ dir: staged, name, indexEntry, sdkVersion });
    await commitStaged(staged, finalDir);
    staged = null;
    placed = finalDir;
    addPluginListEntry(config.paths.pluginList, {
      name,
      dir: `${name}-${version}`,
      enabled: false,
      trust: 'unreviewed',
    });
    listed = true;
    const manifestBytes = fs.readFileSync(path.join(finalDir, 'plugin.json'));
    await store.transaction((tx) =>
      installs.record(tx, {
        id: newId(),
        plugin: name,
        version,
        source_kind: 'upload',
        registry_id: null,
        index_version: null,
        bundle_sha256: indexEntry.bundle?.sha256 ?? null,
        manifest_sha256: sha256Hex(manifestBytes),
        reviewed: false,
        author_key_id: null,
        author_verified: false,
        dir: `${name}-${version}`,
        installed_by: actor?.id ?? null,
      }),
    );
    recorded = true;
    await audit.recordNow({
      actor,
      action: 'plugin.install',
      target: `plugin:${name}`,
      outcome: 'success',
      details: { source: 'upload', result: 'ok', plugin: name, version, trust: 'unreviewed' },
    });
    return {
      name,
      version,
      capabilities: [...(manifest.capabilities ?? [])],
      domains: [...(manifest.network?.domains ?? [])],
      dir: finalDir,
    };
  } catch (error) {
    if (staged) await discardStaged(staged);
    if (recorded) {
      await store.transaction((tx) => installs.remove(tx, name, version)).catch(() => undefined);
    }
    if (listed) {
      try {
        const raw = JSON.parse(fs.readFileSync(config.paths.pluginList, 'utf8'));
        if (Array.isArray(raw)) {
          fs.writeFileSync(
            config.paths.pluginList,
            `${JSON.stringify(
              raw.filter((item) => item?.name !== name),
              null,
              2,
            )}\n`,
            { mode: 0o600 },
          );
        }
      } catch {
        // leave list; a later refusal check will still see residue
      }
    }
    if (placed) await fsPromises.rm(placed, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * @param {{
 *   installer: any,
 *   unreviewedGate: any,
 *   listNames: () => Promise<{ installedNames: Set<string> | Map<string, any>, officialNames: Set<string> }>,
 *   installedMap?: () => Map<string, { version: string }>,
 *   audit: any,
 *   sdkVersion: string,
 *   pluginsDir: string,
 * }} deps
 */
export function createUploadService(deps) {
  const { installer, unreviewedGate, listNames, installedMap = () => new Map(), audit, sdkVersion, pluginsDir } = deps;

  const context = async () => {
    const names = await listNames();
    return { sdkVersion, ...names };
  };

  async function denied(actor, requestId, reason, error, plugin = null) {
    await audit.recordNow({
      actor: actor ?? { type: 'system' },
      action: 'plugin.install',
      target: plugin ? `plugin:${plugin}` : 'plugin:upload',
      outcome: 'denied',
      details: { source: 'upload', reason, result: 'denied' },
      requestId,
    });
    return error;
  }

  return {
    /** Reads untrusted bytes, installs nothing. */
    async check(body, actor, requestId) {
      if (body == null || typeof body !== 'object') throw refusal('bad_upload', 'the upload body is required');
      if (Object.hasOwn(body, 'url')) throw refusal('bad_upload', 'an upload cannot install from a URL');
      try {
        const verified = verifyUpload(decodeUpload(body.file_base64), await context());
        const status = unreviewedGate ? await unreviewedGate.status() : { available: false, reason: 'setting_off' };
        const installed = installedMap();
        return buildUploadReviewModel({
          manifest: verified.manifest,
          entry: verified.entry,
          files: verified.files,
          gate: status,
          sdkVersion,
          installed,
        });
      } catch (error) {
        if (error?.details?.reason === undefined) throw error;
        if (error.details.reason === 'bad_upload' || error.code === 'bad_input') {
          throw await denied(actor, requestId, error.details.reason, error);
        }
        await denied(actor, requestId, error.details.reason, error);
        return {
          plugin: null,
          registry: null,
          compat: { ok: false, range: null, sdk_version: sdkVersion },
          reviewed: false,
          capabilities: [],
          network_domains: [],
          payment_origins: { script: [], frame: [], connect: [] },
          dependencies: [],
          unreviewed_gate: {
            needed: true,
            available: false,
            setting_on: false,
            node_ok: true,
            node_version: null,
            reason: null,
          },
          author: { signature: 'absent', key_fingerprint: null },
          source: { kind: 'upload' },
          files: { count: 0, bytes: 0 },
          download: { bytes: null, sha256: null },
          installed: null,
          blocked: { code: error.details.reason, message: error.message },
          confirm_required: {
            capabilities: [],
            network_domains: [],
            dependencies: [],
            unreviewed: true,
          },
        };
      }
    },

    async install(body, actor, requestId) {
      if (body == null || typeof body !== 'object') throw refusal('bad_upload', 'the upload body is required');
      if (Object.hasOwn(body, 'url')) throw refusal('bad_upload', 'an upload cannot install from a URL');
      let staged = null;
      let pluginName = null;
      try {
        const verified = verifyUpload(decodeUpload(body.file_base64), await context());
        pluginName = verified.manifest.name;
        const status = unreviewedGate ? await unreviewedGate.status() : { available: false, reason: 'setting_off' };
        if (!status.available) {
          throw refusal(gateReasonCode(status), 'unreviewed plugins cannot be installed now');
        }
        if (body.confirm?.unreviewed !== true) {
          throw refusal('unreviewed_confirmation_missing', 'confirm that this plugin is unreviewed');
        }
        const installed = installedMap();
        const { missing } = dependencyStatus(verified.manifest, installed);
        if (missing) {
          throw refusal(
            missing.state === 'range' ? 'dependency_range' : 'dependency_missing',
            missing.state === 'range'
              ? `installed ${missing.name}@${missing.version} does not satisfy ${missing.range}`
              : `dependency ${missing.name} is not installed`,
          );
        }
        if (!body.confirm || typeof body.confirm !== 'object') {
          throw refusal('bad_confirmation', 'confirm must be an object');
        }
        staged = await installer.stageFiles({ files: verified.files, pluginsDir });
        const result = await installer.installDirectory({
          dir: staged,
          source: { kind: 'upload' },
          actor,
          requestId,
          trust: 'unreviewed',
          confirm: body.confirm,
          registryRecord: null,
          indexEntry: verified.indexEntry,
        });
        staged = null;
        await audit.recordNow({
          actor: actor ?? { type: 'system' },
          action: 'plugin.install',
          target: `plugin:${result.plugin}`,
          outcome: 'success',
          details: {
            source: 'upload',
            result: 'ok',
            plugin: result.plugin,
            version: result.version,
            trust: 'unreviewed',
            bundle_sha256: result.bundleSha256,
          },
          requestId,
        });
        return {
          plugin: result.plugin,
          version: result.version,
          state: result.state,
          configure: { plugin: result.plugin, has_settings: result.has_settings },
          installed: [{ name: result.plugin, version: result.version }],
        };
      } catch (error) {
        if (staged !== null) await installer.discardStaged(staged);
        if (error?.details?.reason !== undefined) {
          throw await denied(actor, requestId, error.details.reason, error, pluginName);
        }
        throw error;
      }
    },
  };
}

/** Helper for tests and the CLI: list official and installed names from a plugin list file. */
export function namesFromList(pluginListPath, { pluginsDir, imageDir = null } = {}) {
  const listed = readPluginList(pluginListPath, { pluginsDir, imageDir });
  const installedNames = new Set(listed.entries.map((item) => item.name));
  const officialNames = new Set(
    listed.entries.filter((item) => item.trust === 'official' || item.source === 'image').map((item) => item.name),
  );
  return { installedNames, officialNames, listed };
}
