import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'event-catalog.json'), 'utf8'));

const NAMES = ['invoice.issued', 'invoice.voided', 'credit_note.issued', 'credit_note.voided'];

const valid = {
  document_id: 'doc_1',
  order_id: 'ord_1',
  series: 'invoice',
  number: 'INV-000001',
};

test('invoicing catalog events accept the identifier payload and reject missing, extra or non-string values', () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
  for (const name of NAMES) {
    const entry = catalog.events.find((event) => event.name === name);
    assert.ok(entry, name);
    assert.equal(entry.status, 'experimental');
    const validate = ajv.compile(entry.payload_schema);
    assert.equal(validate(valid), true, name);
    for (const bad of [
      { order_id: 'ord_1', series: 'invoice', number: 'INV-000001' },
      { ...valid, extra: 'x' },
      { ...valid, document_id: 5 },
      { ...valid, number: null },
    ]) {
      assert.equal(validate(bad), false, `${name} ${JSON.stringify(bad)}`);
    }
  }
});
