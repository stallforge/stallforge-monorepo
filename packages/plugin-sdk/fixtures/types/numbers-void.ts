import type { VoidInput } from '#contracts/types/numbers';

export const completeVoid: VoidInput = {
  series: 'invoice',
  document_type: 'order',
  document_id: 'ord_1',
  number: 'INV-0001',
  reason: 'duplicate',
};

export const voidWithoutReason: VoidInput = {
  series: 'invoice',
  document_type: 'order',
  document_id: 'ord_2',
  number: 'INV-0002',
};

// @ts-expect-error document_id is required by VoidInput
export const missingDocumentId: VoidInput = {
  series: 'invoice',
  document_type: 'order',
  number: 'INV-0001',
  reason: 'duplicate',
};
