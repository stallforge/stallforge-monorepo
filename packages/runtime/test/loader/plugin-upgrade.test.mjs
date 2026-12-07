import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyTables, declarationOf, deriveSteps, physicalTable } from '../../src/loader/tables.mjs';
import { findDialectProblems } from '../../src/store/portable.mjs';
import { makeParts } from './helpers.mjs';

const monorepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/plugin-upgrade');

const UPGRADE_PLUGINS = [{ name: 'customers' }, { name: 'orders' }];

function sampleValue(type) {
  switch (type) {
    case 'text':
      return 'x';
    case 'integer':
      return 1;
    case 'money':
    case 'bigint_string':
      return 100n;
    case 'boolean':
      return 0;
    case 'json':
      return '{}';
    case 'timestamp_iso':
      return '2026-01-01T00:00:00.000Z';
    default:
      throw new Error(`unexpected column type ${type}`);
  }
}

describe('plugin manifest upgrades preserve legacy rows with additive SQL only', () => {
  let parts;
  beforeEach(async () => {
    parts = await makeParts();
  });
  afterEach(async () => {
    await parts.close();
  });

  for (const entry of UPGRADE_PLUGINS) {
    it(`${entry.name} upgrades from 0.1.0 with additive steps and keeps legacy rows intact`, async () => {
      const previous = JSON.parse(fs.readFileSync(path.join(fixturesDir, `${entry.name}-0.1.0.json`), 'utf8'));
      const current = JSON.parse(
        fs.readFileSync(path.join(monorepoRoot, 'plugins', entry.name, 'plugin.json'), 'utf8'),
      );

      const prevDecl = declarationOf(previous);
      const nextDecl = declarationOf(current);
      const { steps, problems } = deriveSteps(entry.name, prevDecl, nextDecl);
      assert.deepEqual(problems, []);
      assert.ok(steps.length > 0, `expected additive steps for ${entry.name}`);
      for (const step of steps) {
        assert.match(step.sql, /^(ALTER TABLE|CREATE INDEX)\b/, step.sql);
        assert.deepEqual(findDialectProblems(step.sql), [], step.name);
      }

      await applyTables({ store: parts.store, manifest: previous });

      const expectedLegacy = new Map();
      for (const table of previous.tables) {
        const physical = physicalTable(entry.name, table.name);
        const requiredColumns = table.columns.filter((column) => column.nullable !== true);
        const colNames = ['id', 'scope_key', 'tenant_id', 'store_id', 'version', 'created_at', 'updated_at'];
        const values = [
          'legacy-1',
          'store:t1:s1',
          't1',
          's1',
          1,
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
        ];
        const legacyMap = {};
        for (const column of requiredColumns) {
          colNames.push(column.name);
          const val = sampleValue(column.type);
          values.push(val);
          legacyMap[column.name] = val;
        }
        expectedLegacy.set(table.name, legacyMap);
        const placeholders = values.map(() => '?').join(', ');
        await parts.store.run(`INSERT INTO ${physical} (${colNames.join(', ')}) VALUES (${placeholders})`, values);
      }

      await applyTables({ store: parts.store, manifest: current });

      for (const table of current.tables) {
        const prevTable = previous.tables.find((item) => item.name === table.name);
        if (!prevTable) continue;
        const physical = physicalTable(entry.name, table.name);
        const row = await parts.store.get(`SELECT * FROM ${physical} WHERE id = ?`, ['legacy-1']);
        assert.ok(row, `legacy row missing in ${physical}`);
        const legacyMap = expectedLegacy.get(table.name);
        for (const [colName, expected] of Object.entries(legacyMap)) {
          const actual = typeof expected === 'bigint' ? BigInt(row[colName]) : row[colName];
          assert.equal(actual, expected, `${physical}.${colName}`);
        }
        const prevColNames = new Set(prevTable.columns.map((column) => column.name));
        for (const column of table.columns) {
          if (!prevColNames.has(column.name)) {
            assert.equal(row[column.name], null, `new column ${physical}.${column.name} must be null`);
          }
        }
      }
    });
  }
});
