// plugin approve <name> --capabilities <list> [--domains <list>]: the operator's approval from the command line. It works on the
// data folder without a running server, confirms the exact lists, runs the slot suite when the plugin replaces a required one,
// records the approval and audits it with the actor "command-line".
import fs from 'node:fs';
import { createAudit } from '../audit/audit.mjs';
import { loadConfig } from '../config/index.mjs';
import { defaultImageDir } from '../kernel/image-dir.mjs';
import { readBundle, readManifest } from '../loader/bundle.mjs';
import { readPluginList } from '../loader/list.mjs';
import { createPluginRegistry } from '../loader/registry.mjs';
import { ApprovalError, createApprovalService } from '../plugin-admin/approval.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';
import { prepareSystemStore } from '../store/index.mjs';

const USAGE = 'usage: plugin approve <name> --capabilities <a,b> [--domains <x,y>]\n';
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

export async function plugin({ argv, env, stdout, stderr }) {
  const [verb, name, ...rest] = argv;
  const flags = verb === 'approve' && name !== undefined ? parse(rest) : null;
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
