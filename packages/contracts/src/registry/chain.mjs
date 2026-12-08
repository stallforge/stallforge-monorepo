// Two-level Ed25519 chain: root keys → signing certificate → index. Pure module.
import { verifyDetached } from './keys.mjs';

export const REASONS = Object.freeze([
  'no_root_key',
  'unsigned',
  'bad_format',
  'unknown_root_key',
  'root_key_not_valid',
  'bad_root_signature',
  'cert_not_yet_valid',
  'cert_expired',
  'bad_index_signature',
  'key_mismatch',
  'index_expired',
  'index_not_yet_valid',
  'index_older',
]);

const SKEW_MS = 300_000;

const parse = (bytes) => {
  try {
    const value = JSON.parse(Buffer.from(bytes).toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

export function verifyChain({ indexBytes, indexSig, certBytes, certSig, rootKeys, now, lastVersion = 0 }) {
  const fail = (reason, detail) => ({ ok: false, reason, ...(detail === undefined ? {} : { detail }) });
  if (!Array.isArray(rootKeys) || rootKeys.length === 0) return fail('no_root_key');
  if (!indexBytes || !indexSig || !certBytes || !certSig) return fail('unsigned');
  const cert = parse(certBytes);
  const index = parse(indexBytes);
  if (cert === null || index === null || cert.format !== 1 || index.format !== 1) return fail('bad_format');
  const root = rootKeys.find((key) => key.id === cert.root_key_id);
  if (root === undefined) return fail('unknown_root_key');
  const at = now.getTime();
  const issuedAt = Date.parse(cert.not_before);
  if (Number.isFinite(Date.parse(root.valid_from)) && issuedAt < Date.parse(root.valid_from)) {
    return fail('root_key_not_valid');
  }
  if (root.valid_until && issuedAt >= Date.parse(root.valid_until)) return fail('root_key_not_valid');
  if (!verifyDetached(certBytes, certSig, root.public_key)) return fail('bad_root_signature');
  if (at < issuedAt) return fail('cert_not_yet_valid');
  if (at >= Date.parse(cert.expires_at)) return fail('cert_expired');
  if (!verifyDetached(indexBytes, indexSig, cert.public_key)) return fail('bad_index_signature');
  if (index.signing_key_id !== cert.key_id) return fail('key_mismatch');
  if (at >= Date.parse(index.expires_at)) return fail('index_expired');
  if (at < Date.parse(index.issued_at) - SKEW_MS) return fail('index_not_yet_valid');
  if (!Number.isInteger(index.version) || index.version < lastVersion) return fail('index_older');
  return { ok: true, index, cert, root_key_id: root.id };
}
