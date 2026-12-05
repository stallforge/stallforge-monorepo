// Reference plugin for the database slot: in-memory tables per plugin and scope. It supports insert and get only,
// which is all the cases need; the rules allow a reference plugin to refuse the other operations.
const known = new Set();
const tables = new Map();
let counter = 0;
const fail = (code, message) => Object.assign(new Error(message), { code });

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async ping() {
    return { ok: true, latency_ms: 0 };
  },
  async migrate({ plugin, tables: declared }) {
    let applied = 0;
    for (const table of declared) {
      if (!known.has(`${plugin}.${table.name}`)) {
        known.add(`${plugin}.${table.name}`);
        applied += 1;
      }
    }
    return { applied };
  },
  async execute({ scope, plugin, operation, input }) {
    if (!known.has(`${plugin}.${input.table}`)) throw fail('bad_input', `table ${input.table} was not migrated`);
    const key = `${scope.tenant_id}|${scope.store_id}|${plugin}|${input.table}`;
    if (!tables.has(key)) tables.set(key, new Map());
    const rows = tables.get(key);
    if (operation === 'insert') {
      counter += 1;
      const row = { ...input.row, id: `r${counter}`, version: 1 };
      rows.set(row.id, row);
      return { result: row };
    }
    if (operation === 'get') {
      if (!rows.has(input.id)) throw fail('not_found', `row ${input.id} was not found`);
      return { result: rows.get(input.id) };
    }
    throw fail('bad_input', `operation ${operation} is not supported by this reference plugin`);
  },
};
