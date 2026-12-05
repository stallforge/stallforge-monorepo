#!/usr/bin/env node
// Measures forced RLS overhead against a scratch database. Prints JSON { runs, p50_overhead_pct, p95_overhead_pct }.
import { randomBytes } from 'node:crypto';
import { openSlot, scratchDatabase } from '../test/database/pg-slot.mjs';

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const repetitions = quick ? 2 : 5;
const perArm = quick ? 100 : 500;

function pct(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[index];
}

async function main() {
  if (!process.env.PG_PLUGIN_BUNDLE || !process.env.PG_TEST_URL) {
    console.error('PG_PLUGIN_BUNDLE and PG_TEST_URL are required');
    process.exit(2);
  }
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  const connection = database.connection;
  const q = (sql, params = []) => slot.call('query', { connection, role: 'owner', sql, params, mode: 'run' });
  await q(`CREATE TABLE measure_plain (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, store_id TEXT NOT NULL, n INTEGER NOT NULL)`);
  await q(`CREATE TABLE measure_rls (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, store_id TEXT NOT NULL, n INTEGER NOT NULL)`);
  await q(`ALTER TABLE measure_rls ENABLE ROW LEVEL SECURITY`);
  await q(`ALTER TABLE measure_rls FORCE ROW LEVEL SECURITY`);
  await q(`CREATE POLICY scope_isolation ON measure_rls
    USING (tenant_id = current_setting('app.tenant', true) AND (store_id = current_setting('app.store', true) OR store_id = '-'))
    WITH CHECK (tenant_id = current_setting('app.tenant', true) AND (store_id = current_setting('app.store', true) OR store_id = '-'))`);

  const seed = async (table) => {
    for (let i = 0; i < 40; i += 1) {
      await q(`INSERT INTO ${table} (id, tenant_id, store_id, n) VALUES (?, 't1', 's1', ?)`, [`${table}-${i}`, i]);
    }
  };
  await seed('measure_plain');
  await seed('measure_rls');

  async function arm(table, withPolicy) {
    const times = [];
    for (let i = 0; i < perArm; i += 1) {
      const id = `${table}-${i % 40}`;
      const start = process.hrtime.bigint();
      const { tx } = await slot.call('begin', {
        connection,
        role: 'owner',
        ...(withPolicy ? { scope: { tenant_id: 't1', store_id: 's1' } } : {}),
      });
      try {
        await slot.call('tx_query', {
          tx,
          sql: `SELECT n FROM ${table} WHERE id = ?`,
          params: [id],
          mode: 'one',
        });
        await slot.call('tx_query', {
          tx,
          sql: `SELECT n FROM ${table} WHERE id = ?`,
          params: [`${table}-${(i + 1) % 40}`],
          mode: 'one',
        });
        await slot.call('tx_query', {
          tx,
          sql: `SELECT id FROM ${table} WHERE tenant_id = 't1' ORDER BY n LIMIT 20`,
          params: [],
          mode: 'all',
        });
        const newId = `${table}-new-${randomBytes(4).toString('hex')}`;
        await slot.call('tx_query', {
          tx,
          sql: `INSERT INTO ${table} (id, tenant_id, store_id, n) VALUES (?, 't1', 's1', ?)`,
          params: [newId, i],
          mode: 'run',
        });
        await slot.call('tx_query', {
          tx,
          sql: `UPDATE ${table} SET n = n + 1 WHERE id = ?`,
          params: [newId],
          mode: 'run',
        });
        await slot.call('commit', { tx });
      } catch (error) {
        await slot.call('rollback', { tx }).catch(() => {});
        throw error;
      }
      times.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    return times;
  }

  const samples = [];
  for (let r = 0; r < repetitions; r += 1) {
    const plain = await arm('measure_plain', false);
    const policy = await arm('measure_rls', true);
    const plainAgain = await arm('measure_plain', false);
    const policyAgain = await arm('measure_rls', true);
    const baseline = [...plain, ...plainAgain].sort((a, b) => a - b);
    const treated = [...policy, ...policyAgain].sort((a, b) => a - b);
    const baseP50 = pct(baseline, 50) || 1;
    const treatP50 = pct(treated, 50);
    samples.push(((treatP50 - baseP50) / baseP50) * 100);
  }
  samples.sort((a, b) => a - b);
  const out = {
    runs: repetitions * perArm * 2,
    p50_overhead_pct: Number(pct(samples, 50).toFixed(3)),
    p95_overhead_pct: Number(pct(samples, 95).toFixed(3)),
  };
  console.log(JSON.stringify(out));
  await slot.close();
  const cleaner = await openSlot();
  try {
    await cleaner.call('query', {
      connection: {
        runtime_url: process.env.PG_TEST_URL,
        owner_url: process.env.PG_TEST_URL,
        pooled: false,
        tls_mode: 'plain-local',
      },
      role: 'owner',
      sql: `DROP DATABASE IF EXISTS "${database.name}" WITH (FORCE)`,
      params: [],
      mode: 'run',
    });
  } finally {
    await cleaner.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
