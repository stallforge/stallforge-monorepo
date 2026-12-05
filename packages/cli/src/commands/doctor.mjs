import fs from 'node:fs';
import path from 'node:path';
import { sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { SLOTS } from '#contracts/src/manifest/validate.mjs';
import { SDK_VERSION } from '#sdk';
import own from '../../package.json' with { type: 'json' };
import { BUNDLER, BUNDLER_PIN, BUNDLER_VERSION } from '../lib/build.mjs';
import { readManifest } from '../lib/inspect.mjs';
import { SDK_PACKAGE } from '../lib/names.mjs';
import { loadTemplates } from '../lib/templates.mjs';

// The author side of the health check: this machine, the pinned tools and the plugin in the folder.
export async function doctor(argv, ctx) {
  const dir = path.resolve(ctx.cwd, argv[0] ?? '.');
  const types = (await loadTemplates()).listTemplates();
  const rows = [
    {
      id: 'node',
      ok: sdkSatisfies(own.engines.node, process.versions.node),
      detail: `${process.version}, needs ${own.engines.node}`,
    },
    {
      id: 'type-stripping',
      ok: Boolean(process.features.typescript),
      detail: `process.features.typescript is ${JSON.stringify(process.features.typescript ?? null)}`,
    },
    {
      id: 'bundler',
      ok: BUNDLER_VERSION === BUNDLER_PIN,
      detail: `${BUNDLER} ${BUNDLER_VERSION} installed, ${BUNDLER_PIN} pinned`,
    },
    { id: 'sdk', ok: true, detail: `${SDK_PACKAGE} ${SDK_VERSION}` },
    { id: 'templates', ok: types.length >= 2, detail: types.join(', ') },
    {
      id: 'slots',
      ok: SLOTS.slots.every((slot) => Array.isArray(slot.handlers)),
      detail: `${SLOTS.slots.length} slots in the registry, each with a handler list`,
    },
  ];
  if (fs.existsSync(path.join(dir, 'plugin.json'))) {
    const read = readManifest(dir);
    rows.push({ id: 'plugin', ok: read.errors.length === 0, detail: read.errors[0] ?? `${read.name} reads cleanly` });
  } else {
    rows.push({ id: 'plugin', ok: true, detail: 'no plugin.json here, plugin checks skipped' });
  }
  for (const row of rows) ctx.out(`${row.ok ? 'ok  ' : 'FAIL'} ${row.id}: ${row.detail}`);
  return rows.every((row) => row.ok) ? 0 : 1;
}
