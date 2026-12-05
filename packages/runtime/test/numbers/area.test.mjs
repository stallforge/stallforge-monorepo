import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import { createHostAreas } from '../../src/host/index.mjs';
import { createNumbersArea } from '../../src/numbers/area.mjs';
import { createNumbers } from '../../src/numbers/series.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { openSqliteStore } from '../idempotency/helpers.mjs';

const scope = { tenant: 't1', store: 's1' };

test('numbers area allocates through createHostAreas', async (t) => {
  const store = await openSqliteStore(t);
  const numbers = createNumbers({ store });
  await numbers.transaction(scope, (tx) =>
    numbers.define(tx, scope, {
      name: 'invoice',
      prefix: 'I',
      include_year: false,
      pad_width: 3,
      start: 1,
      scope_level: 'store',
    }),
  );
  const audit = createAudit({ store });
  const settings = createSettings({ audit });
  const backend = createSqliteDataBackend({ store });
  const host = createHostAreas({
    store,
    audit,
    vault: { get: async () => null },
    settings,
    backend,
    loader: {
      call: async () => null,
      manifestOf: () => ({ capabilities: ['numbers:use'] }),
      isActive: () => true,
      claimants: () => [],
    },
    log: silentLogger,
    scope: () => scope,
    areas: { numbers: createNumbersArea({ numbers, scope: () => scope }) },
  });
  const out = await host.invoke('shop', 'numbers.allocate', [
    { series: 'invoice', document_type: 'order', document_id: 'd1' },
  ]);
  assert.equal(out.created, true);
  assert.equal(out.value, 1);
  await assert.rejects(
    () =>
      createHostAreas({
        store,
        audit,
        vault: { get: async () => null },
        settings,
        backend,
        loader: {
          call: async () => null,
          manifestOf: () => ({ capabilities: [] }),
          isActive: () => true,
          claimants: () => [],
        },
        log: silentLogger,
        areas: { numbers: createNumbersArea({ numbers, scope: () => scope }) },
      }).invoke('shop', 'numbers.allocate', [{ series: 'invoice', document_type: 'order', document_id: 'd2' }]),
    (e) => e.code === 'capability_denied',
  );
  host.close();
});
