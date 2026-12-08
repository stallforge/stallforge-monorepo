// plugin approve / plugin install-bundle: operator tools that work on the data folder without a running server.
import fs from 'node:fs';
import { SDK_VERSION } from '#sdk';
import { createAudit } from '../audit/audit.mjs';
import { loadConfig } from '../config/index.mjs';
import { defaultImageDir } from '../kernel/image-dir.mjs';
import { readBundle, readManifest } from '../loader/bundle.mjs';
import { readPluginList } from '../loader/list.mjs';
import { createPluginRegistry } from '../loader/registry.mjs';
import { ApprovalError, createApprovalService } from '../plugin-admin/approval.mjs';
import { createInstalls } from '../registry/installs.mjs';
import { MAX_UPLOAD_BYTES, namesFromList, placeUploadOffline, verifyUpload } from '../registry/upload.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';
import { prepareSystemStore } from '../store/index.mjs';

const USAGE =
  'usage: plugin approve <name> --capabilities <a,b> [--domains <x,y>]\n' + '       plugin install-bundle <file>\n';

const split = (text) =>
  text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

function parse(args) {
  const out = { capabilities: null, domains: [] };
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (value === undefined) return null;
    if (args[i] === '--capabilities') out.capabilities = split(value);
    else if (args[i] === '--domains') out.domains = split(value);
    else return null;
  }
  return out.capabilities === null ? null : out;
}

async function approve({ argv, env, stdout, stderr }) {
  const [, name, ...rest] = argv;
  const flags = name !== undefined ? parse(rest) : null;
  if (flags === null) {
    stderr.write(USAGE);
    return EXIT.config;
  }
  const config = loadConfig(env);
  if (!fs.existsSync(config.paths.systemDb)) {
    stderr.write(`there is no system store at ${config.paths.systemDb}; start the server once first\n`);
    return EXIT.config;
  }
  const { store } = await prepareSystemStore({ dataDir: config.paths.dataDir });
  const audit = createAudit({ store });
  try {
    const listed = readPluginList(config.paths.pluginList, {
      pluginsDir: config.paths.plugins,
      imageDir: defaultImageDir(),
    });
    const entry = listed.entries.find((item) => item.name === name);
    if (entry === undefined) {
      stderr.write(`plugin ${name} is not in the plugin list\n`);
      return EXIT.config;
    }
    const { manifest } = readManifest(entry);
    const service = createApprovalService({
      store,
      audit,
      registry: createPluginRegistry({ store, audit }),
      manifests: async () =>
        listed.entries
          .filter((item) => item.enabled)
          .flatMap((item) => {
            try {
              return [readManifest(item).manifest];
            } catch {
              return [];
            }
          }),
      locate: async (target) => {
        const found = listed.entries.find((item) => item.name === target);
        if (found === undefined) return null;
        const read = readManifest(found);
        const { file } = readBundle(found, read.manifest, read.manifestBytes);
        return file === null ? null : { dir: found.dir, file };
      },
    });
    const result = await service.approve({
      manifest,
      confirm: { capabilities: flags.capabilities, network_domains: flags.domains },
      actor: { type: 'system', id: 'command-line' },
      approvedBy: 'command-line',
    });
    stdout.write(`${JSON.stringify(result)}\n`);
    return EXIT.ok;
  } catch (error) {
    const err = /** @type {Error & { code?: unknown }} */ (error);
    if (error instanceof ApprovalError || typeof err.code === 'string') {
      stderr.write(`${err.message}\n`);
      return EXIT.failure;
    }
    throw error;
  } finally {
    await audit.close();
    await store.close();
  }
}

async function installBundle({ argv, env, stdout, stderr }) {
  const [, file, ...extra] = argv;
  if (file === undefined || extra.length > 0) {
    stderr.write(USAGE);
    return EXIT.config;
  }
  const config = loadConfig(env);
  if (!fs.existsSync(config.paths.systemDb)) {
    stderr.write(`there is no system store at ${config.paths.systemDb}; start the server once first\n`);
    return EXIT.config;
  }
  let buffer;
  try {
    if (fs.statSync(file).size > MAX_UPLOAD_BYTES) {
      throw new Error(`${file} is larger than ${MAX_UPLOAD_BYTES} bytes`);
    }
    buffer = fs.readFileSync(file);
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    stderr.write(`${err.message}\n`);
    return EXIT.config;
  }
  const { store } = await prepareSystemStore({ dataDir: config.paths.dataDir });
  const audit = createAudit({ store });
  const installs = createInstalls({ store });
  try {
    const names = namesFromList(config.paths.pluginList, {
      pluginsDir: config.paths.plugins,
      imageDir: defaultImageDir(),
    });
    const verified = verifyUpload(buffer, {
      sdkVersion: SDK_VERSION,
      installedNames: names.installedNames,
      officialNames: names.officialNames,
    });
    const placed = await placeUploadOffline({
      verified,
      config,
      store,
      audit,
      installs,
      sdkVersion: SDK_VERSION,
    });
    stdout.write(`installed ${placed.name} ${placed.version} as unreviewed and disabled\n`);
    const caps = placed.capabilities.join(',');
    const domains = placed.domains.length ? ` --domains ${placed.domains.join(',')}` : '';
    stdout.write(`next: plugin approve ${placed.name} --capabilities ${caps}${domains}\n`);
    stdout.write('then turn the plugin on in the admin or set "enabled" in the plugin list and start the server\n');
    return EXIT.ok;
  } catch (error) {
    if (typeof error?.code === 'string' && error?.details?.reason !== undefined) {
      stderr.write(`${error.message} (${error.details.reason})\n`);
      return EXIT.config;
    }
    const err = /** @type {{ message?: string }} */ (error);
    stderr.write(`${err.message}\n`);
    return EXIT.config;
  } finally {
    await audit.close();
    await store.close();
  }
}

export async function plugin(args) {
  const [verb] = args.argv;
  if (verb === 'approve' && args.argv[1] !== undefined) return approve(args);
  if (verb === 'install-bundle') return installBundle(args);
  args.stderr.write(USAGE);
  return EXIT.config;
}
