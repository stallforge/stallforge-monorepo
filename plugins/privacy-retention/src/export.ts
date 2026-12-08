import type { Plain, PluginContext } from '#sdk';
import { asRecord, listAll, textOf } from './common.ts';
import { listLedgerEntries } from './ledger.ts';

const SCOPE_NOTE =
  'This export holds only what the privacy plugin stores. Customers, orders and other plugins export their own data through their own routes.';

export async function exportCustomerRecords(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const customerId = textOf(params.customer_id, 'customer_id');
  const consents = await listAll(ctx, 'consent_records', { customer_id: customerId });
  const erasureRequests = await listAll(ctx, 'erasure_requests', { customer_id: customerId });
  const legalHolds = await listAll(ctx, 'legal_holds', { customer_id: customerId });
  const ledger = await listLedgerEntries(ctx, {
    customer_id: customerId,
    order: 'desc',
    limit: 200,
  });
  return {
    status: 200,
    body: {
      customer_id: customerId,
      consents,
      erasure_requests: erasureRequests,
      legal_holds: legalHolds,
      ledger: ledger.items,
      ledger_truncated: ledger.next_cursor !== null,
      scope_note: SCOPE_NOTE,
    },
  } as Plain;
}
