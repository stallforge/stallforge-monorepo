// Notification outbox: messages wait here until a notification plugin delivers them. A delivered message loses its payload.
import { newId, nowIso } from '../store/normalize.mjs';

const KEEP_SENT_MS = 7 * 86_400_000;

export function createOutbox({ clock = () => new Date() } = {}) {
  const parse = (row) => ({
    id: row.id,
    kind: row.kind,
    recipient: row.recipient,
    payload: JSON.parse(row.payload_json),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  });
  return {
    async enqueue(tx, { kind, recipient, payload, ttlMs }) {
      const now = clock();
      const id = newId();
      await tx.run(
        'INSERT INTO outbox_messages (id, kind, recipient, payload_json, status, attempts, created_at, expires_at, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          id,
          kind,
          recipient,
          JSON.stringify(payload),
          'pending',
          0,
          nowIso(now),
          nowIso(new Date(now.getTime() + ttlMs)),
          null,
        ],
      );
      return { id };
    },
    async listPending(reader, { limit = 50, kind } = {}) {
      const bound = Math.min(Math.max(Number(limit) || 50, 1), 500);
      const now = nowIso(clock());
      const rows =
        kind === undefined
          ? await reader.all(
              "SELECT id, kind, recipient, payload_json, created_at, expires_at FROM outbox_messages WHERE status = 'pending' AND expires_at > ? ORDER BY created_at, id LIMIT ?",
              [now, bound],
            )
          : await reader.all(
              "SELECT id, kind, recipient, payload_json, created_at, expires_at FROM outbox_messages WHERE status = 'pending' AND kind = ? AND expires_at > ? ORDER BY created_at, id LIMIT ?",
              [kind, now, bound],
            );
      return rows.map(parse);
    },
    async markSent(tx, id) {
      const done = await tx.run(
        "UPDATE outbox_messages SET status = 'sent', payload_json = '{}', sent_at = ?, attempts = attempts + 1 WHERE id = ? AND status = 'pending'",
        [nowIso(clock()), id],
      );
      return done.changes > 0;
    },
    async purge(store) {
      const now = clock().getTime();
      const done = await store.run(
        "DELETE FROM outbox_messages WHERE expires_at <= ? OR (status = 'sent' AND sent_at <= ?)",
        [nowIso(new Date(now)), nowIso(new Date(now - KEEP_SENT_MS))],
      );
      return done.changes;
    },
  };
}
