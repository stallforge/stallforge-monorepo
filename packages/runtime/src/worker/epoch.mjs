// Derived plugin epoch: hash of registry rows so every activation path moves it without a bump call.
import { createHash } from 'node:crypto';

/** @param {any} reader */
export async function readPluginEpoch(reader) {
  const rows = await reader.all(
    'SELECT name, state, version, bundle_sha256, updated_at FROM plugin_registry ORDER BY name',
  );
  return createHash('sha256')
    .update(JSON.stringify(rows.map((r) => [r.name, r.state, r.version, r.bundle_sha256, r.updated_at])))
    .digest('hex');
}
