// The data backend over the database slot. The plugin runs every statement: this side maps the scope, the error codes and
// the declaration. A plugin never reaches here with SQL; the only inputs are the eight brokered operations.
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import { physicalTableName } from '#contracts/src/data-api/physical-name.mjs';
import { DataError, OPERATIONS } from '#contracts/src/data-api/reference-store.mjs';
import { toSlotScope } from '../tenancy/scope.mjs';

const LISTED = new Set(errorCodes.codes.map((entry) => entry.code));

function toDataError(error) {
  if (error instanceof DataError) return error;
  const listed = typeof error?.code === 'string' && LISTED.has(error.code);
  const code = listed ? error.code : 'internal_error';
  if (code === 'internal_error') return new DataError(code, 'the database could not complete the data operation', null);
  return new DataError(code, String(error?.message ?? code), error?.details ?? null);
}

/**
 * @param {{
 *   call: (handler: string, input: object) => Promise<any>,
 *   ownerCall?: (handler: string, input: object) => Promise<any>,
 *   rowLevelSecurity?: boolean,
 * }} options
 */
export function createPostgresDataBackend({ call, ownerCall = call, rowLevelSecurity = true }) {
  const declared = new Map();
  const guard = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      throw toDataError(error);
    }
  };
  return {
    name: 'postgres',
    async declare(plugin, tables) {
      await guard(() => ownerCall('migrate', { plugin, tables, row_level_security: rowLevelSecurity }));
      declared.set(plugin, new Set(tables.map((table) => table.name)));
    },
    async execute(scope, plugin, op, input) {
      if (!OPERATIONS.includes(op))
        throw new DataError('unknown_method', `data operation "${String(op)}" does not exist`, null);
      const out = await guard(() => call('execute', { scope: toSlotScope(scope), plugin, operation: op, input }));
      return out.result;
    },
    async rowCount(scope, plugin, table) {
      if (!declared.get(plugin)?.has(table))
        throw new DataError('bad_input', `table "${table}" is not declared by this plugin`, {
          reason: 'unknown_table',
          table,
        });
      const slot = toSlotScope(scope);
      const name = physicalTableName(plugin, table);
      return guard(async () => {
        const { tx } = await call('begin', { scope: slot, plugin });
        try {
          const { rows } = await call('tx_query', {
            tx,
            plugin,
            sql: `SELECT COUNT(*) AS n FROM "${name}" WHERE tenant_id = ? AND store_id = ?`,
            params: [slot.tenant_id, slot.store_id],
            mode: 'one',
          });
          await call('commit', { tx, plugin });
          return Number(rows[0]?.n ?? 0);
        } catch (error) {
          await call('rollback', { tx, plugin }).catch(() => undefined);
          throw error;
        }
      });
    },
    async close() {},
  };
}
