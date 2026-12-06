import assert from 'node:assert/strict';
import test from 'node:test';
import { formatAddress, normalizeAddress, validateAddress } from '../src/address.ts';

test('normalize trims fields and upper-cases the country', () => {
  const normalized = normalizeAddress({
    first_name: '  Ada  ',
    last_name: ' Lovelace ',
    company: ' Analytical ',
    line1: ' 12 Street ',
    line2: ' Suite 3 ',
    city: ' London ',
    region: ' GB-LND ',
    postal_code: ' SW1A 1AA ',
    country: 'gb',
    phone: ' +44 20 ',
  });
  assert.equal(normalized.first_name, 'Ada');
  assert.equal(normalized.last_name, 'Lovelace');
  assert.equal(normalized.company, 'Analytical');
  assert.equal(normalized.line1, '12 Street');
  assert.equal(normalized.line2, 'Suite 3');
  assert.equal(normalized.city, 'London');
  assert.equal(normalized.region, 'GB-LND');
  assert.equal(normalized.postal_code, 'SW1A 1AA');
  assert.equal(normalized.country, 'GB');
  assert.equal(normalized.phone, '+44 20');
});

test('unknown country is bad_input', () => {
  assert.throws(
    () =>
      validateAddress({
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '12 Street',
        city: 'Nowhere',
        postal_code: '000',
        country: 'ZZ',
      }),
    (error: { code?: string }) => error.code === 'bad_input',
  );
});

test('region whose country prefix differs from the country is bad_input', () => {
  assert.throws(
    () =>
      validateAddress({
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main',
        city: 'Paris',
        region: 'US-CA',
        postal_code: '75001',
        country: 'FR',
      }),
    (error: { code?: string }) => error.code === 'bad_input',
  );
});

test('region not of the form CC- plus 1 to 3 letters or digits is bad_input', () => {
  assert.throws(
    () =>
      validateAddress({
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main',
        city: 'Los Angeles',
        region: 'US-CALIF',
        postal_code: '90001',
        country: 'US',
      }),
    (error: { code?: string }) => error.code === 'bad_input',
  );
});

test('over-long fields are bad_input', () => {
  const long = 'x'.repeat(201);
  assert.throws(
    () =>
      validateAddress({
        first_name: long,
        last_name: 'Lovelace',
        line1: '1 Main',
        city: 'London',
        postal_code: 'SW1A',
        country: 'GB',
      }),
    (error: { code?: string }) => error.code === 'bad_input',
  );
});

test('validate_address returns normalized address and formatted snapshot without creating rows', () => {
  const result = validateAddress({
    first_name: ' Ada ',
    last_name: ' Lovelace ',
    company: ' Analytical Engines ',
    line1: ' 12 Street ',
    line2: ' Floor 2 ',
    city: ' London ',
    region: 'GB-LND',
    postal_code: ' SW1A 1AA ',
    country: 'gb',
    phone: ' +44 ',
  });
  assert.equal(result.address.country, 'GB');
  assert.equal(result.address.first_name, 'Ada');
  assert.match(result.formatted, /^Ada Lovelace\n/);
  assert.match(result.formatted, /Analytical Engines/);
  assert.match(result.formatted, /12 Street/);
  assert.match(result.formatted, /Floor 2/);
  assert.match(result.formatted, /London GB-LND SW1A 1AA/);
  assert.match(result.formatted, /United Kingdom/);
  assert.equal(formatAddress(result.address), result.formatted);
});
