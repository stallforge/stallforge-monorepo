// Real store, vault, settings and audit from the loader helpers, plus a plain manifest table. The manifest table is data, not a stand-in for a service.
import { makeParts } from '../loader/helpers.mjs';

export async function hostParts(t, manifests = {}) {
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  return { parts, manifestOf: (name) => manifests[name] ?? null };
}

export const SECRET = 'sec_8f3a1c9d2b7e4f60';
export async function putSecret(parts, owner, name, plaintext = SECRET) {
  await parts.store.transaction((tx) => parts.vault.put(tx, { owner, name, plaintext }));
}
