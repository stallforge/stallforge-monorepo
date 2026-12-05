// The one-time setup token. Only its tagged SHA-256 hash is stored, in one row.
import { hashToken, randomToken, tokenMatches } from '../crypto/tokens.mjs';
import { nowIso } from '../store/normalize.mjs';

const ROW = 'current';

// Replaces any earlier token, so a token printed by an earlier start stops working.
export async function issueSetupToken(store, { now = new Date() } = {}) {
  const token = randomToken(32);
  await store.transaction(async (tx) => {
    await tx.run('DELETE FROM setup_token WHERE id = ?', [ROW]);
    await tx.run('INSERT INTO setup_token (id, token_hash, created_at) VALUES (?, ?, ?)', [
      ROW,
      hashToken(token),
      nowIso(now),
    ]);
  });
  return token;
}

export async function setupTokenMatches(reader, candidate) {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 256) return false;
  const row = await reader.get('SELECT token_hash FROM setup_token WHERE id = ?', [ROW]);
  // A missing row still goes through one comparison, so timing does not tell whether a token exists.
  const same = tokenMatches(candidate, row?.token_hash ?? hashToken('no token is stored'));
  return row !== null && same;
}

export const deleteSetupToken = (tx) => tx.run('DELETE FROM setup_token WHERE id = ?', [ROW]);
