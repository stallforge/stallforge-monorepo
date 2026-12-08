import { writePlugin } from '../../loader/helpers.mjs';

export function versionSource(version, { network = false } = {}) {
  const handlers = [
    `  version: async () => ({ version: ${Number(version)} }),`,
    "  pid: async () => ({ pid: process.getBuiltinModule('node:process').pid }),",
    "  boom: async () => { process.getBuiltinModule('node:process').exit(7); },",
  ];
  if (network) {
    handlers.push(
      "  fetchIt: async (input, ctx) => ctx.sdk.network.fetch(input.url, { headers: input.headers ?? {}, response: 'json' }),",
    );
  }
  return [
    'export const handlers = {',
    handlers.join('\n'),
    '};',
    'export default { async activate() {}, async dispose() {} };',
    '',
  ].join('\n');
}

export function writeVersioned(root, name, version, { capabilities = [], network } = {}) {
  return writePlugin(root, name, {
    manifest: {
      type: 'example',
      version: `${version}.0.0`,
      capabilities,
      ...(network ? { network } : {}),
    },
    source: versionSource(version, { network: (capabilities ?? []).includes('network:fetch') }),
  });
}
