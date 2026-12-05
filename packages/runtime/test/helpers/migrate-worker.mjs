// UNTESTED DRAFT
// Test helper (not a test): one instance that migrates a shared data folder and prints the steps it applied.
import { runMigrations } from '../../src/store/migrate.mjs';
import { openSystemStore } from '../../src/store/sqlite-store.mjs';

const [dataDir, count] = process.argv.slice(2);
const steps = Array.from({ length: Number(count) }, (_, index) => {
  const id = String(index + 1).padStart(4, '0');
  return { id, name: `race_${id}`, sql: `CREATE TABLE race_${id} (\n  id TEXT PRIMARY KEY\n);\n` };
});
const store = await openSystemStore({ dataDir });
try {
  const { applied } = await runMigrations(store, { sources: [{ namespace: 'plugin:race', steps }] });
  console.log(JSON.stringify({ applied: applied.map((item) => item.id) }));
} finally {
  await store.close();
}
