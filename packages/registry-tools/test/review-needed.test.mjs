import assert from 'node:assert/strict';
import test from 'node:test';
import { compareSemver, findPreviousEntry, rangeWidened, reviewNeeded, SENSITIVE } from '../src/review/needed.mjs';

function plainEntry(overrides = {}) {
  return {
    name: 'widget',
    version: '1.1.0',
    type: 'example',
    capabilities: ['data:own'],
    network_domains: [],
    payment_origins: { script: [], frame: [], connect: [] },
    dependencies: [{ plugin: 'orders', range: '^1.2.0' }],
    ...overrides,
  };
}

test('SENSITIVE constants are frozen', () => {
  assert.ok(Object.isFrozen(SENSITIVE));
  assert.ok(Object.isFrozen(SENSITIVE.types));
  assert.ok(Object.isFrozen(SENSITIVE.capabilities));
  assert.throws(() => {
    /** @type {string[]} */ (SENSITIVE.types).push('hack');
  });
});

test('new plugin gives first_listing', () => {
  const result = reviewNeeded({ entry: plainEntry(), previous: null });
  assert.equal(result.required, true);
  assert.ok(result.reasons.includes('first_listing'));
});

test('same capabilities domains origins and dependencies give required false for non-sensitive', () => {
  const entry = plainEntry();
  const previous = plainEntry({ version: '1.0.0' });
  const result = reviewNeeded({ entry, previous });
  assert.equal(result.required, false);
  assert.equal(result.sensitive, false);
  assert.deepEqual(result.reasons, []);
});

test('added capability gives capabilities_added', () => {
  const previous = plainEntry({ capabilities: ['data:own'] });
  const entry = plainEntry({ capabilities: ['data:own', 'events:emit'] });
  const result = reviewNeeded({ entry, previous });
  assert.ok(result.reasons.includes('capabilities_added'));
  assert.equal(result.required, true);
});

test('added domain gives network_domains_added', () => {
  const previous = plainEntry({ network_domains: [] });
  const entry = plainEntry({ network_domains: ['api.example.test'] });
  assert.ok(reviewNeeded({ entry, previous }).reasons.includes('network_domains_added'));
});

test('added origin gives payment_origins_added', () => {
  const previous = plainEntry();
  const entry = plainEntry({
    payment_origins: { script: ['https://js.example.test'], frame: [], connect: [] },
  });
  const result = reviewNeeded({ entry, previous });
  assert.ok(result.reasons.includes('payment_origins_added'));
  assert.ok(result.reasons.includes('sensitive_plugin'));
});

test('new dependency name gives dependencies_added', () => {
  const previous = plainEntry({ dependencies: [{ plugin: 'orders', range: '^1.2.0' }] });
  const entry = plainEntry({
    dependencies: [
      { plugin: 'orders', range: '^1.2.0' },
      { plugin: 'cart', range: '^1.0.0' },
    ],
  });
  assert.ok(reviewNeeded({ entry, previous }).reasons.includes('dependencies_added'));
});

test('dependency range whose minimum lowers gives dependency_range_widened', () => {
  const previous = plainEntry({ dependencies: [{ plugin: 'orders', range: '^1.2.0' }] });
  const entry = plainEntry({ dependencies: [{ plugin: 'orders', range: '^1.0.0' }] });
  assert.ok(reviewNeeded({ entry, previous }).reasons.includes('dependency_range_widened'));
});

test('raised minimum gives nothing', () => {
  const previous = plainEntry({ dependencies: [{ plugin: 'orders', range: '^1.0.0' }] });
  const entry = plainEntry({ dependencies: [{ plugin: 'orders', range: '^1.2.0' }] });
  assert.deepEqual(reviewNeeded({ entry, previous }).reasons, []);
});

test('removed capability gives nothing', () => {
  const previous = plainEntry({ capabilities: ['data:own', 'events:emit'] });
  const entry = plainEntry({ capabilities: ['data:own'] });
  assert.deepEqual(reviewNeeded({ entry, previous }).reasons, []);
});

test('operator change from caret to greater-or-equal counts as widened', () => {
  assert.equal(rangeWidened('^1.2.0', '>=1.2.0'), true);
  assert.equal(rangeWidened('~1.2.0', '>=1.2.0'), true);
  assert.equal(rangeWidened('1.2.0', '>=1.2.0'), true);
  assert.equal(rangeWidened('^1.2.0', '^1.2.0'), false);
});

test('payment type is sensitive on every version', () => {
  const previous = plainEntry({ type: 'payment', version: '1.0.0' });
  const entry = plainEntry({ type: 'payment', version: '1.0.1' });
  const result = reviewNeeded({ entry, previous });
  assert.equal(result.sensitive, true);
  assert.ok(result.reasons.includes('sensitive_plugin'));
  assert.equal(result.required, true);
});

test('tax type is sensitive', () => {
  const result = reviewNeeded({
    entry: plainEntry({ type: 'tax' }),
    previous: plainEntry({ type: 'tax', version: '1.0.0' }),
  });
  assert.ok(result.reasons.includes('sensitive_plugin'));
});

test('sessions:customer capability is sensitive', () => {
  const result = reviewNeeded({
    entry: plainEntry({ capabilities: ['sessions:customer'] }),
    previous: plainEntry({ capabilities: ['sessions:customer'], version: '1.0.0' }),
  });
  assert.ok(result.reasons.includes('sensitive_plugin'));
});

test('any payment_origins entry is sensitive', () => {
  const result = reviewNeeded({
    entry: plainEntry({
      type: 'example',
      payment_origins: { script: [], frame: ['https://pay.example.test'], connect: [] },
    }),
    previous: plainEntry({
      type: 'example',
      version: '1.0.0',
      payment_origins: { script: [], frame: ['https://pay.example.test'], connect: [] },
    }),
  });
  assert.ok(result.reasons.includes('sensitive_plugin'));
});

test('example type with plain capabilities is not sensitive', () => {
  const result = reviewNeeded({
    entry: plainEntry(),
    previous: plainEntry({ version: '1.0.0' }),
  });
  assert.equal(result.sensitive, false);
});

test('previous entry uses highest semver not string order', () => {
  const previousIndex = {
    plugins: [
      plainEntry({ name: 'widget', version: '1.9.0' }),
      plainEntry({ name: 'widget', version: '1.10.0', capabilities: ['data:own', 'events:emit'] }),
      plainEntry({ name: 'other', version: '9.9.9' }),
    ],
  };
  const previous = findPreviousEntry(previousIndex, 'widget');
  assert.equal(previous?.version, '1.10.0');
  assert.ok(compareSemver('1.10.0', '1.9.0') > 0);
  const result = reviewNeeded({
    entry: plainEntry({ version: '1.11.0', capabilities: ['data:own', 'events:emit'] }),
    previous,
  });
  assert.deepEqual(result.reasons, []);
});

test('findPreviousEntry returns null when the name is missing', () => {
  assert.equal(findPreviousEntry({ plugins: [plainEntry({ name: 'other' })] }, 'widget'), null);
  assert.equal(findPreviousEntry(null, 'widget'), null);
});
