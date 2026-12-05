import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { SLOTS } from '#contracts/src/manifest/validate.mjs';
import { exampleOf, getShape } from '#contracts/src/slot-shapes/index.mjs';
import { SDK_VERSION } from '#sdk';
import own from '../../package.json' with { type: 'json' };
import { CLI_NAME, CLI_PACKAGE, SDK_PACKAGE } from '../lib/names.mjs';
import { loadTemplates } from '../lib/templates.mjs';
import { UsageError } from '../lib/usage.mjs';

const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const LICENSE = /^[A-Za-z0-9.+() -]{1,100}$/;
const GENERATED = ['plugin.json', 'src/index.ts', 'test/plugin.test.ts'];

// A plugin that claims a registry slot: the manifest claim uses the registry mode, and each registry handler gets a stub
// that answers with the shape's example output, so the slot suite tells the author what is left to implement.
function slotFiles(slot, name, values, scopeValue) {
  const claim = { slot: slot.name, mode: slot.mode, ...(slot.scope === null ? {} : { scope_value: scopeValue }) };
  const manifest = {
    manifest_version: 0,
    name,
    version: '0.1.0',
    license: values.LICENSE,
    type: slot.name,
    sdk: values.SDK_RANGE,
    entry: 'src/index.ts',
    capabilities: [],
    slots: [claim],
  };
  const shape = getShape(slot.name);
  const stubs = (slot.handlers ?? []).map(
    (handler) =>
      `  async ${handler}(_input, _ctx) {\n    return ${JSON.stringify(exampleOf(shape, handler)?.output ?? null)};\n  },`,
  );
  const source = [
    `import type { Handlers, PluginContext, PluginModule } from '${SDK_PACKAGE}';`,
    '',
    'export default {',
    '  async activate(_ctx: PluginContext) {},',
    '  async dispose() {},',
    '} satisfies PluginModule;',
    '',
    'export const handlers: Handlers = {',
    ...stubs,
    '};',
    '',
  ].join('\n');
  return [
    { path: 'plugin.json', text: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: 'src/index.ts', text: source },
  ];
}

export async function create(argv, ctx) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      type: { type: 'string', default: 'example' },
      slot: { type: 'string' },
      'scope-value': { type: 'string' },
      license: { type: 'string', default: 'MIT-0' },
      dir: { type: 'string' },
    },
  });
  const [name] = positionals;
  if (!name)
    throw new UsageError(
      `usage: ${CLI_NAME} create NAME [--type TEMPLATE] [--slot SLOT] [--scope-value VALUE] [--license SPDX] [--dir FOLDER]`,
    );
  if (!NAME.test(name))
    throw new UsageError(
      `"${name}" is not a valid plugin name; use lower case letters, digits and hyphens, starting with a letter (at most 63 characters)`,
    );
  if (!LICENSE.test(values.license)) throw new UsageError(`"${values.license}" is not a valid license identifier`);
  const templates = await loadTemplates();
  const types = templates.listTemplates();
  if (!types.includes(values.type))
    throw new UsageError(`unknown template "${values.type}"; available: ${types.join(', ')}`);
  /** @type {{ name: string, mode: string, handlers?: string[] | null, scope?: string | null } | null} */
  let slot = null;
  if (values.slot !== undefined) {
    slot = SLOTS.slots.find((item) => item.name === values.slot) ?? null;
    if (!slot)
      throw new UsageError(
        `unknown slot "${values.slot}"; slots are: ${SLOTS.slots.map((item) => item.name).join(', ')}`,
      );
    if (values.type !== 'example')
      throw new UsageError('--slot starts from the example template; the payment template already claims its slot');
    if (slot.scope !== null && values['scope-value'] === undefined)
      throw new UsageError(`slot ${slot.name} is scoped to ${slot.scope}; pass --scope-value VALUE`);
  }
  const target = path.resolve(ctx.cwd, values.dir ?? name);
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0)
    throw new Error(`${target} already exists and is not empty`);
  const vars = {
    PLUGIN_NAME: name,
    LICENSE: values.license,
    SDK_PACKAGE,
    SDK_RANGE: `^${SDK_VERSION}`,
    CLI_PACKAGE,
    CLI_RANGE: `^${own.version}`,
    CLI_NAME,
  };
  const files = templates.templateFiles(values.type).filter((file) => slot === null || !GENERATED.includes(file.path));
  const written = files.map((file) => ({ path: file.path, text: templates.renderTemplate(file.text, vars) }));
  if (slot) written.push(...slotFiles(slot, name, vars, values['scope-value']));
  for (const file of written) {
    const out = path.join(target, file.path);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, file.text);
  }
  ctx.out(`${name}: created ${written.length} files in ${target}`);
  ctx.out(`next: cd ${path.relative(ctx.cwd, target) || '.'} && npm install && ${CLI_NAME} test`);
  return 0;
}
