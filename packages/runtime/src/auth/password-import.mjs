// Import password hashes from another system. Supported formats are PHC Argon2id, PHC scrypt, and bcrypt
// (bcrypt is refused here because Node has no built-in verifier and this package adds no dependency).

import { AuthError } from './errors.mjs';
import { importCredential } from './identities.mjs';

export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 10_000;

const BCRYPT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

/**
 * @returns {'argon2id' | 'scrypt' | 'bcrypt' | 'unsupported'}
 */
export function detectPasswordHashFormat(hash) {
  if (typeof hash !== 'string' || hash === '') return 'unsupported';
  if (BCRYPT.test(hash)) return 'bcrypt';
  try {
    const credential = importCredential(hash);
    return credential.algorithm;
  } catch {
    return 'unsupported';
  }
}

/**
 * Prepare a credential for storage. Refuses bcrypt and anything else that is not Argon2id or scrypt PHC.
 */
export function prepareImportedHash(hash) {
  const format = detectPasswordHashFormat(hash);
  if (format === 'bcrypt') {
    throw new AuthError(
      'auth_password_policy',
      'bcrypt hashes cannot be imported: Node has no built-in bcrypt verifier and this runtime adds no bcrypt dependency. Re-hash to Argon2id or scrypt PHC before import.',
      { reason: 'unsupported_format', format: 'bcrypt' },
    );
  }
  if (format === 'unsupported') {
    throw new AuthError('auth_password_policy', 'The imported hash is not a recognised format.', {
      reason: 'unsupported_format',
      format: 'unsupported',
    });
  }
  return importCredential(hash);
}

/**
 * Parse and validate an import file body (JSON array of { email, display_name, hash }).
 */
export function parseImportFile(text, { maxBytes = IMPORT_MAX_BYTES, maxRows = IMPORT_MAX_ROWS } = {}) {
  if (typeof text !== 'string') throw new AuthError('auth_bad_input', 'The import file must be text.');
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new AuthError('auth_bad_input', `The import file must be at most ${maxBytes} bytes.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AuthError('auth_bad_input', 'The import file must be a JSON array.');
  }
  if (!Array.isArray(parsed)) throw new AuthError('auth_bad_input', 'The import file must be a JSON array.');
  if (parsed.length > maxRows) {
    throw new AuthError('auth_bad_input', `The import file holds at most ${maxRows} rows.`);
  }
  return parsed;
}

/**
 * Import rows. Skips existing emails. Invalid rows do not stop the others.
 * @returns {{ created: number, skipped: string[], failed: { index: number, email: string | null, error: string }[], dryRun: boolean }}
 */
export async function importPasswordRows(rows, { store, identities, audit, actor, requestId, dryRun = false } = {}) {
  const created = [];
  const skipped = [];
  const failed = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const email = typeof row?.email === 'string' ? row.email.trim() : null;
    const displayName = typeof row?.display_name === 'string' ? row.display_name.trim() : null;
    const hash = typeof row?.hash === 'string' ? row.hash : null;
    try {
      if (email === null || email === '') throw new AuthError('auth_bad_input', 'email is required');
      if (displayName === null || displayName === '') throw new AuthError('auth_bad_input', 'display_name is required');
      if (hash === null) throw new AuthError('auth_bad_input', 'hash is required');
      const credential = prepareImportedHash(hash);
      const existing = await identities.getByEmail(store, email);
      if (existing !== null) {
        skipped.push(email);
        continue;
      }
      if (dryRun) {
        created.push({ email, dryRun: true });
        continue;
      }
      const identity = await store.transaction((tx) =>
        identities.create(tx, {
          email,
          displayName,
          actorType: 'staff',
          credential,
          emailVerified: false,
          actor,
          requestId,
        }),
      );
      if (audit) {
        await audit.recordNow({
          actor,
          action: 'auth.password_import',
          target: `identity:${identity.id}`,
          details: { algorithm: credential.algorithm },
          requestId,
        });
      }
      created.push({ email, id: identity.id });
    } catch (error) {
      failed.push({
        index,
        email,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return {
    created: created.length,
    created_rows: created,
    skipped,
    failed,
    dryRun,
  };
}
