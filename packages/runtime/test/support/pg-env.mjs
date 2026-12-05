// Shared Postgres test environment: names only when not run; fail hard when required.
import fs from 'node:fs';

export function pgEnv({ required = process.env.PG_REQUIRED === '1' } = {}) {
  const bundle = process.env.PG_PLUGIN_BUNDLE ?? '';
  const url = process.env.PG_TEST_URL ?? '';
  const missing = [];
  if (!bundle) missing.push('PG_PLUGIN_BUNDLE');
  else if (!fs.existsSync(bundle)) missing.push('PG_PLUGIN_BUNDLE (file missing)');
  if (!url) missing.push('PG_TEST_URL');
  if (missing.length === 0) {
    return {
      ok: true,
      reason: '',
      bundle,
      url,
      pooledUrl: process.env.PG_TEST_POOLED_URL ?? '',
    };
  }
  const reason = `not run: ${missing.join(', ')}`;
  if (required) {
    const error = new Error(reason);
    error.code = 'pg_required';
    throw error;
  }
  return { ok: false, reason, bundle, url, pooledUrl: process.env.PG_TEST_POOLED_URL ?? '' };
}
