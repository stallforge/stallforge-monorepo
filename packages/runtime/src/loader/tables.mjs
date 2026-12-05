// Plugin tables derived from the manifest declaration: create table, add nullable column, add index. Names become
// p_<plugin>__<table> with host columns. Drops, type changes and other edits are refused.
import crypto from 'node:crypto';
import { runMigrations } from '../store/migrate.mjs';
import { nowIso } from '../store/normalize.mjs';
import { LoadRefusal } from './result.mjs';

const SQL_TYPES = Object.freeze({
  text: 'TEXT',
  integer: 'INTEGER',
  bigint_string: 'BIGINT',
  boolean: 'INTEGER',
  timestamp_iso: 'TEXT',
  json: 'TEXT',
  money: 'BIGINT',
});
const IDENT = /^[a-z][a-z0-9_]{0,60}$/;
const joined = (columns) => columns.join(',');

export const physicalTable = (plugin, table) => `p_${plugin.replaceAll('-', '_')}__${table}`;
const indexName = (physical, columns) => `ix_${physical}__${columns.join('_')}`;
const columnSql = (column) => `${column.name} ${SQL_TYPES[column.type]}${column.nullable ? '' : ' NOT NULL'}`;
const dedupe = (lists) => [...new Map(lists.map((columns) => [joined(columns), columns])).values()];

export function declarationOf(manifest) {
  const tables = (manifest.tables ?? []).map((table) => ({
    name: table.name,
    columns: table.columns.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable === true,
    })),
    unique: dedupe((table.unique ?? []).map((columns) => [...columns])),
    indexes: dedupe((table.indexes ?? []).map((index) => [...index.columns])),
  }));
  return { tables: tables.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) };
}

export const checksumOfDeclaration = (declaration) =>
  crypto.createHash('sha256').update(JSON.stringify(declaration)).digest('hex');

function createTableSql(physical, table) {
  const lines = [
    'id TEXT PRIMARY KEY',
    'scope_key TEXT NOT NULL',
    'tenant_id TEXT',
    'store_id TEXT',
    'version INTEGER NOT NULL',
    'created_at TEXT NOT NULL',
    'updated_at TEXT NOT NULL',
    ...table.columns.map(columnSql),
    ...table.unique.map((columns) => `UNIQUE (scope_key, ${columns.join(', ')})`),
    ...table.columns
      .filter((column) => column.type === 'boolean')
      .map((column) => `CHECK (${column.name} IS NULL OR ${column.name} IN (0, 1))`),
  ];
  const statements = [`CREATE TABLE ${physical} (\n  ${lines.join(',\n  ')}\n);`];
  for (const columns of table.indexes)
    statements.push(`CREATE INDEX ${indexName(physical, columns)} ON ${physical} (scope_key, ${columns.join(', ')});`);
  return statements.join('\n\n');
}

/** Pure: steps without ids, and the problems that make the change unsupported. */
export function deriveSteps(plugin, previous, next) {
  const before = new Map((previous?.tables ?? []).map((table) => [table.name, table]));
  const names = new Set(next.tables.map((table) => table.name));
  const problems = [];
  const steps = [];
  for (const name of before.keys()) if (!names.has(name)) problems.push(`table ${name} was dropped`);
  for (const table of next.tables) {
    const old = before.get(table.name);
    const physical = physicalTable(plugin, table.name);
    if (old === undefined) {
      steps.push({ name: `create_${table.name}`, sql: createTableSql(physical, table) });
      continue;
    }
    const oldColumns = new Map(old.columns.map((column) => [column.name, column]));
    for (const column of old.columns) {
      const now = table.columns.find((item) => item.name === column.name);
      if (now === undefined) problems.push(`column ${table.name}.${column.name} was dropped`);
      else if (now.type !== column.type || now.nullable !== column.nullable)
        problems.push(`column ${table.name}.${column.name} changed its type or nullability`);
    }
    for (const column of table.columns) {
      if (oldColumns.has(column.name)) continue;
      if (!column.nullable)
        problems.push(`column ${table.name}.${column.name} is added as not nullable; add it as nullable`);
      else
        steps.push({
          name: `add_${table.name}_${column.name}`,
          sql: `ALTER TABLE ${physical} ADD COLUMN ${columnSql(column)};`,
        });
    }
    const oldUnique = new Set(old.unique.map(joined));
    const newUnique = new Set(table.unique.map(joined));
    for (const key of oldUnique)
      if (!newUnique.has(key)) problems.push(`unique key (${key}) of ${table.name} was dropped`);
    for (const key of newUnique)
      if (!oldUnique.has(key)) problems.push(`unique key (${key}) was added to the existing table ${table.name}`);
    const oldIndexes = new Set(old.indexes.map(joined));
    const newIndexes = new Set(table.indexes.map(joined));
    for (const key of oldIndexes)
      if (!newIndexes.has(key)) problems.push(`index (${key}) of ${table.name} was dropped`);
    for (const columns of table.indexes) {
      if (!oldIndexes.has(joined(columns)))
        steps.push({
          name: `index_${table.name}_${columns.join('_')}`,
          sql: `CREATE INDEX ${indexName(physical, columns)} ON ${physical} (scope_key, ${columns.join(', ')});`,
        });
    }
  }
  return { steps, problems };
}

function assertIdentifiers(plugin, declaration) {
  const bad = [];
  for (const table of declaration.tables) {
    if (!IDENT.test(table.name)) bad.push(table.name);
    for (const column of table.columns)
      if (!IDENT.test(column.name) || SQL_TYPES[column.type] === undefined) bad.push(`${table.name}.${column.name}`);
    for (const columns of [...table.unique, ...table.indexes])
      for (const column of columns) if (!IDENT.test(column)) bad.push(`${table.name}.${column}`);
  }
  if (bad.length > 0)
    throw new LoadRefusal(
      plugin,
      'manifest_invalid',
      'tables_refused',
      `table, column or type names are not allowed: ${bad.join(', ')}`,
    );
}

/**
 * Brings the plugin's tables up to its declaration. Step ids come from the stored revision, so a run that stopped after
 * the steps but before the declaration was saved repeats the same ids and checksums and applies nothing twice.
 */
export async function applyTables({ store, manifest, clock = () => new Date() }) {
  const next = declarationOf(manifest);
  const row = await store.get('SELECT revision, declaration, checksum FROM plugin_declarations WHERE plugin = ?', [
    manifest.name,
  ]);
  if (row === null && next.tables.length === 0) return { steps: 0, revision: 0 };
  const sum = checksumOfDeclaration(next);
  if (row !== null && row.checksum === sum) return { steps: 0, revision: row.revision };
  if (next.tables.length > 0 && manifest.name.includes('--')) {
    throw new LoadRefusal(
      manifest.name,
      'precondition_failed',
      'tables_refused',
      'a plugin name with two hyphens in a row cannot own tables',
    );
  }
  assertIdentifiers(manifest.name, next);
  const { steps, problems } = deriveSteps(manifest.name, row === null ? null : JSON.parse(row.declaration), next);
  if (problems.length > 0)
    throw new LoadRefusal(
      manifest.name,
      'precondition_failed',
      'tables_refused',
      `the table declaration is not supported as a change: ${problems.join('; ')}`,
      { problems },
    );
  const base = row?.revision ?? 0;
  const numbered = steps.map((step, index) => ({
    id: String(base + index + 1).padStart(4, '0'),
    name: step.name,
    sql: step.sql,
  }));
  try {
    // PostgreSQL tables are created by the data backend's declare (slot migrate); SQLite still runs the derived steps.
    if (numbered.length > 0 && store.kind !== 'postgres')
      await runMigrations(store, { sources: [{ namespace: `plugin:${manifest.name}`, steps: numbered }] });
  } catch (error) {
    const err = /** @type {{ code?: string, message?: string }} */ (error);
    if (String(err?.code).startsWith('migration_'))
      throw new LoadRefusal(
        manifest.name,
        'precondition_failed',
        'tables_failed',
        `the table steps could not be applied: ${err.message}`,
      );
    throw error;
  }
  const revision = base + numbered.length;
  const text = JSON.stringify(next);
  const at = nowIso(clock());
  await store.transaction(async (tx) => {
    const exists = await tx.get('SELECT plugin FROM plugin_declarations WHERE plugin = ?', [manifest.name]);
    if (exists === null)
      await tx.run(
        'INSERT INTO plugin_declarations (plugin, revision, declaration, checksum, updated_at) VALUES (?, ?, ?, ?, ?)',
        [manifest.name, revision, text, sum, at],
      );
    else
      await tx.run(
        'UPDATE plugin_declarations SET revision = ?, declaration = ?, checksum = ?, updated_at = ? WHERE plugin = ?',
        [revision, text, sum, at, manifest.name],
      );
  });
  return { steps: numbered.length, revision };
}
