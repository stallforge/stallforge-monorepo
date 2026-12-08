// The root key list that ships in the image. An empty list refuses the official registry.
import fs from 'node:fs';

const FILE = new URL('./root-keys.json', import.meta.url);
const KEY = /^[A-Za-z0-9+/]{43}=$/;
const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;

export function loadRootKeys(file = FILE) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data?.format !== 1 || !Array.isArray(data.keys) || data.keys.length > 3) {
    throw new TypeError('root-keys.json: format must be 1 and keys at most 3 entries');
  }
  return Object.freeze(
    data.keys.map((key) => {
      if (!ID.test(key?.id) || !KEY.test(key?.public_key)) {
        throw new TypeError('root-keys.json: each key needs a valid id and a base64 raw 32-byte public_key');
      }
      return Object.freeze({
        id: key.id,
        public_key: key.public_key,
        valid_from: key.valid_from ?? null,
        valid_until: key.valid_until ?? null,
      });
    }),
  );
}
