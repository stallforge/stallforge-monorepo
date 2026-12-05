// Reference plugin for the backup-destination slot: archives in memory, hashed with the SDK crypto call.
const parts = new Map();
const done = new Map();
const fail = (code, message) => Object.assign(new Error(message), { code });

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async upload({ backup_id, part, content_base64, final }) {
    const list = parts.get(backup_id) ?? [];
    list[part] = Buffer.from(content_base64, 'base64');
    parts.set(backup_id, list);
    if (final) done.set(backup_id, Buffer.concat(list));
    return { received: list[part].length, complete: Boolean(final) };
  },
  async list() {
    return {
      backups: [...done].map(([backup_id, bytes]) => ({
        backup_id,
        size: bytes.length,
        created_at: '2026-01-01T00:00:00Z',
      })),
    };
  },
  async verify({ backup_id, checksum_sha256 }, ctx) {
    const bytes = done.get(backup_id);
    if (!bytes) throw fail('not_found', `backup ${backup_id} is not stored`);
    const hash = await ctx.sdk.crypto.sha256({ data_base64: bytes.toString('base64') });
    return { matches: hash === checksum_sha256 };
  },
  async delete({ backup_id }) {
    parts.delete(backup_id);
    return { deleted: done.delete(backup_id) };
  },
};
