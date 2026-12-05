import { close } from './handlers/close.ts';
import { execute } from './handlers/execute.ts';
import { migrate } from './handlers/migrate.ts';
import { ping } from './handlers/ping.ts';
import { query } from './handlers/query.ts';
import { testConnection } from './handlers/test-connection.ts';
import { begin, commit, rollback, txQuery } from './handlers/transaction.ts';
import { closeAll } from './pool.ts';

export const handlers = {
  ping,
  test_connection: testConnection,
  query,
  begin,
  tx_query: txQuery,
  commit,
  rollback,
  execute,
  migrate,
  close,
};

// The loader requires a default module with activate; named exports alone are not enough.
// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {
    await closeAll();
  },
};
