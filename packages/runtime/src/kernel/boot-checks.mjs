import { createHash, timingSafeEqual } from 'node:crypto';
import { KernelError } from './errors.mjs';

// The boot record says which database is active. This build serves only the SQLite system store in the active state.
export function checkBootRecord(record) {
  if (record === null || record === undefined)
    throw new KernelError('boot_record_missing', 'The system store has no boot record.');
  if (record.provider !== 'sqlite') {
    throw new KernelError(
      'boot_record_provider',
      `The boot record names the provider "${record.provider}", which this build cannot serve.`,
    );
  }
  if (record.state !== 'active')
    throw new KernelError(
      'boot_record_state',
      `The boot record state is "${record.state}"; the store must be active to start.`,
    );
  return record;
}

// The metrics scraper token arrives as a value. Only its digest is kept, and comparison is constant time.
export function tokenMatcher(value) {
  if (value === null || value === undefined) return null;
  if (value.length < 32)
    throw new KernelError('metrics_token_short', 'The metrics token setting must hold at least 32 characters.', 2);
  const digest = createHash('sha256').update(value).digest();
  return {
    matches: (candidate) =>
      typeof candidate === 'string' && timingSafeEqual(createHash('sha256').update(candidate).digest(), digest),
  };
}
