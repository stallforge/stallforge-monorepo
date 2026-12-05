// UNTESTED DRAFT
// Test helper (not a test): commits one row, then dies by SIGKILL in the middle of a second transaction.
import { openSystemStore } from '../../src/store/sqlite-store.mjs';

const store = await openSystemStore({ filePath: process.argv[2] });
await store.exec('CREATE TABLE crash_items (label TEXT PRIMARY KEY)');
await store.run('INSERT INTO crash_items (label) VALUES (?)', ['committed']);
await store.transaction(async (tx) => {
  await tx.run('INSERT INTO crash_items (label) VALUES (?)', ['uncommitted']);
  process.kill(process.pid, 'SIGKILL');
});
