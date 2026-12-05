import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_IDENTIFIER, physicalTableName } from '../src/data-api/physical-name.mjs';

test('a short name is p_<plugin>__<table> and a hyphen becomes an underscore', () => {
  assert.equal(physicalTableName('shop', 'payments'), 'p_shop__payments');
  assert.equal(physicalTableName('my-shop-plugin', 'orders'), 'p_my_shop_plugin__orders');
});

test('a name of exactly 63 characters is kept as it is', () => {
  const table = 'a'.repeat(63 - 'p_shop__'.length);
  const name = physicalTableName('shop', table);
  assert.equal(name.length, 63);
  assert.equal(name, `p_shop__${table}`);
  assert.equal(MAX_IDENTIFIER, 63);
});

test('a longer name is cut to 63 or fewer, keeps its start and ends with an underscore and ten hex characters', () => {
  const plugin = 'a-very-long-plugin-name-for-testing-things';
  const table = 'a_table_with_a_long_name_that_overflows_the_limit';
  const name = physicalTableName(plugin, table);
  assert.ok(name.length <= 63, String(name.length));
  assert.ok(name.startsWith('p_a_very_long_plugin_name_for_testing'));
  assert.match(name, /_[0-9a-f]{10}$/);
  assert.equal(physicalTableName(plugin, table), name);
});

test('two long pairs that share a long prefix get different names', () => {
  const plugin = 'a-very-long-plugin-name-for-testing-things';
  const one = physicalTableName(plugin, 'shared_long_prefix_table_name_one');
  const two = physicalTableName(plugin, 'shared_long_prefix_table_name_two');
  assert.notEqual(one, two);
  assert.equal(one.slice(0, 40), two.slice(0, 40));
});

test('the hash separates a hyphen plugin from an underscore plugin that would read the same', () => {
  const table = 'a_table_with_a_long_name_that_overflows_the_limit_x';
  assert.notEqual(
    physicalTableName('long-plugin-name-aaaaaaaaaaaa', table),
    physicalTableName('long_plugin_name_aaaaaaaaaaaa', table),
  );
});
