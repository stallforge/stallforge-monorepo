import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { applyTables, declarationOf, deriveSteps, physicalTable } from '../../src/loader/tables.mjs';
import { runMigrations } from '../../src/store/migrate.mjs';
import { findDialectProblems } from '../../src/store/portable.mjs';
import { makeParts } from './helpers.mjs';

const notes = (extra = {}) => ({
  name: 'shop-notes',
  tables: [
    {
      name: 'notes',
      columns: [
        { name: 'title', type: 'text' },
        { name: 'done', type: 'boolean', nullable: true },
        { name: 'amount', type: 'money' },
      ],
      unique: [['title']],
      indexes: [{ columns: ['done'] }],
      ...extra,
    },
  ],
});
const withTable = (change) => {
  const manifest = notes();
  change(manifest.tables[0]);
  return manifest;
};

describe('plugin tables derived from the manifest', () => {
  let parts;
  beforeEach(async () => {
    parts = await makeParts();
  });
  afterEach(async () => {
    await parts.close();
  });
  const apply = (manifest) => applyTables({ store: parts.store, manifest });
  const columnsOf = async () =>
    (await parts.store.all('PRAGMA table_info(p_shop_notes__notes)')).map((column) => column.name);

  it('names tables and creates them with the host columns, every step passing the portable SQL rule', async () => {
    assert.equal(physicalTable('shop-notes', 'notes'), 'p_shop_notes__notes');
    const { steps } = deriveSteps('shop-notes', null, declarationOf(notes()));
    for (const step of steps) assert.deepEqual(findDialectProblems(step.sql), [], step.name);
    assert.deepEqual(await apply(notes()), { steps: 1, revision: 1 });
    assert.deepEqual(await columnsOf(), [
      'id',
      'scope_key',
      'tenant_id',
      'store_id',
      'version',
      'created_at',
      'updated_at',
      'title',
      'done',
      'amount',
    ]);
  });

  it('keeps unique keys per scope and allows empty scope columns', async () => {
    await apply(notes());
    const row = (id, scopeKey, title) =>
      parts.store.run(
        'INSERT INTO p_shop_notes__notes (id, scope_key, tenant_id, store_id, version, created_at, updated_at, title, amount) VALUES (?, ?, NULL, NULL, 1, ?, ?, ?, ?)',
        [id, scopeKey, 'now', 'now', title, 100n],
      );
    await row('1', 'platform', 'same');
    await row('2', 'tenant:a', 'same');
    await assert.rejects(row('3', 'platform', 'same'), (error) => error.code === 'store_unique');
  });

  it('is idempotent and applies later additions as ordered steps in the plugin namespace', async () => {
    await apply(notes());
    assert.deepEqual(await apply(notes()), { steps: 0, revision: 1 });
    const grown = withTable((table) => {
      table.columns.push({ name: 'note', type: 'text', nullable: true });
      table.indexes.push({ columns: ['title', 'note'] });
    });
    assert.deepEqual(await apply(grown), { steps: 2, revision: 3 });
    assert.ok((await columnsOf()).includes('note'));
    const ledger = await parts.store.all(
      "SELECT id FROM schema_migrations WHERE namespace = 'plugin:shop-notes' ORDER BY id",
    );
    assert.deepEqual(
      ledger.map((row) => row.id),
      ['0001', '0002', '0003'],
    );
  });

  for (const [label, manifest, pattern] of [
    ['a dropped column', withTable((table) => table.columns.pop()), /amount was dropped/],
    ['a changed type', withTable((table) => (table.columns[0].type = 'integer')), /changed its type/],
    [
      'a column added as not nullable',
      withTable((table) => table.columns.push({ name: 'extra', type: 'text' })),
      /added as not nullable/,
    ],
    ['a unique key added later', withTable((table) => table.unique.push(['amount'])), /added to the existing table/],
    ['a dropped index', withTable((table) => (table.indexes = [])), /index \(done\)/],
    ['a dropped table', { name: 'shop-notes', tables: [] }, /table notes was dropped/],
  ]) {
    it(`refuses ${label} and leaves the tables as they were`, async () => {
      await apply(notes());
      await assert.rejects(
        apply(manifest),
        (error) =>
          error.reason === 'tables_refused' && error.code === 'precondition_failed' && pattern.test(error.message),
      );
      assert.equal((await columnsOf()).length, 10);
    });
  }

  it('repeats the same step ids after a stop between the steps and the saved declaration', async () => {
    const { steps } = deriveSteps('shop-notes', null, declarationOf(notes()));
    await runMigrations(parts.store, {
      sources: [
        {
          namespace: 'plugin:shop-notes',
          steps: steps.map((step, index) => ({ id: String(index + 1).padStart(4, '0'), ...step })),
        },
      ],
    });
    assert.deepEqual(await apply(notes()), { steps: 1, revision: 1 });
    assert.notEqual(await parts.store.get("SELECT plugin FROM plugin_declarations WHERE plugin = 'shop-notes'"), null);
  });

  it('refuses names that could not be written safely and plugin names that make table names ambiguous', async () => {
    await assert.rejects(
      apply({ name: 'shop-notes', tables: [{ name: 'notes', columns: [{ name: 'x; DROP TABLE y', type: 'text' }] }] }),
      (error) => error.reason === 'tables_refused',
    );
    await assert.rejects(
      apply({ name: 'a--b', tables: [{ name: 'notes', columns: [{ name: 'title', type: 'text' }] }] }),
      (error) => /two hyphens/.test(error.message),
    );
  });

  it('does nothing for a plugin without tables', async () => {
    assert.deepEqual(await apply({ name: 'plain' }), { steps: 0, revision: 0 });
    assert.equal(await parts.store.get("SELECT plugin FROM plugin_declarations WHERE plugin = 'plain'"), null);
  });
});
