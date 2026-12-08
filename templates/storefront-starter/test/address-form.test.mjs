import assert from 'node:assert/strict';
import test from 'node:test';
import { ADDRESS_MAX, addressFromForm, addressToForm } from '../src/lib/address-form.ts';

const base = {
  first_name: ' Asha ',
  last_name: 'Rao',
  line1: '12 Example Lane',
  city: 'Pune',
  postal_code: '411001',
  country: 'in',
};
const formOf = (fields) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
};

test('trims, upper-cases the country, drops empty optionals and ignores unknown keys', () => {
  const result = addressFromForm(formOf({ ...base, company: '  ', phone: '', customer_id: 'cus_other', admin: '1' }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    first_name: 'Asha',
    last_name: 'Rao',
    line1: '12 Example Lane',
    city: 'Pune',
    postal_code: '411001',
    country: 'IN',
  });
  assert.equal('customer_id' in result.value, false);
});

test('reports each field by name: required, too long and invalid', () => {
  const result = addressFromForm(
    formOf({ ...base, first_name: '', line1: 'x'.repeat(ADDRESS_MAX + 1), country: 'India', region: 'maharashtra' }),
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, { first_name: 'required', line1: 'too_long', country: 'invalid', region: 'invalid' });
});

test('a region in the server shape is upper-cased and kept', () => {
  const result = addressFromForm(formOf({ ...base, region: 'in-mh' }));
  assert.equal(result.value.region, 'IN-MH');
});

test('update mode sends null for an emptied optional and an explicit default flag', () => {
  const result = addressFromForm(formOf({ ...base, company: '' }), 'update');
  assert.equal(result.value.company, null);
  assert.equal(result.value.is_default, false);
  assert.equal(addressFromForm(formOf({ ...base, is_default: 'on' }), 'update').value.is_default, true);
});

test('addressToForm returns strings for the fields the form shows and nothing else', () => {
  const form = addressToForm({ ...base, id: 'adr_1', customer_id: 'cus_1', company: null, is_default: true });
  assert.equal(form.company, '');
  assert.equal(form.is_default, 'on');
  assert.equal('id' in form, false);
  assert.equal('customer_id' in form, false);
});
