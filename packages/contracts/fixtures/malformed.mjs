// Malformed manifests. Each case starts from a valid fixture, applies one mutation, and names the error
// path and the text the readable error must contain. base is a folder name under fixtures/plugins.
export const MALFORMED = [
  {
    id: 'missing-name',
    base: 'hello',
    mutate: (m) => {
      delete m.name;
    },
    path: '(manifest)',
    snippet: 'missing required field "name"',
  },
  {
    id: 'missing-license',
    base: 'hello',
    mutate: (m) => {
      delete m.license;
    },
    path: '(manifest)',
    snippet: 'missing required field "license"',
  },
  {
    id: 'missing-capabilities',
    base: 'hello',
    mutate: (m) => {
      delete m.capabilities;
    },
    path: '(manifest)',
    snippet: 'missing required field "capabilities"',
  },
  {
    id: 'missing-sdk-range',
    base: 'hello',
    mutate: (m) => {
      delete m.sdk;
    },
    path: '(manifest)',
    snippet: 'missing required field "sdk"',
  },
  {
    id: 'wrong-manifest-version',
    base: 'hello',
    mutate: (m) => {
      m.manifest_version = 1;
    },
    path: '/manifest_version',
    snippet: 'must be 0',
  },
  {
    id: 'bad-name',
    base: 'hello',
    mutate: (m) => {
      m.name = 'Bad Name';
    },
    path: '/name',
    snippet: 'required format',
  },
  {
    id: 'bad-semver',
    base: 'hello',
    mutate: (m) => {
      m.version = '1.2';
    },
    path: '/version',
    snippet: 'required format',
  },
  {
    id: 'bad-sdk-range',
    base: 'hello',
    mutate: (m) => {
      m.sdk = '^1';
    },
    path: '/sdk',
    snippet: 'required format',
  },
  {
    id: 'unknown-capability',
    base: 'hello',
    mutate: (m) => {
      m.capabilities = ['events:emit', 'files:write'];
    },
    path: '/capabilities/1',
    snippet: 'must be one of',
  },
  {
    id: 'duplicate-capability',
    base: 'hello',
    mutate: (m) => {
      m.capabilities = ['events:emit', 'events:emit'];
    },
    path: '/capabilities',
    snippet: 'items must be unique',
  },
  {
    id: 'extra-top-level-field',
    base: 'hello',
    mutate: (m) => {
      m.extra = true;
    },
    path: '(manifest)',
    snippet: 'unknown field "extra"',
  },
  {
    id: 'extension-prefix-not-allowed',
    base: 'hello',
    mutate: (m) => {
      m['x-note'] = 'a';
    },
    path: '(manifest)',
    snippet: 'unknown field "x-note"',
  },
  {
    id: 'network-without-capability',
    base: 'hello',
    mutate: (m) => {
      m.network = { domains: ['example.test'] };
    },
    path: '/capabilities',
    snippet: 'network:fetch',
  },
  {
    id: 'entry-escapes-folder',
    base: 'hello',
    mutate: (m) => {
      m.entry = '../x.mjs';
    },
    path: '/entry',
    snippet: 'required format',
  },
  {
    id: 'secret-with-default',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.settings[0].default = 'abc';
    },
    path: '/settings/0/default',
    snippet: 'not allowed',
  },
  {
    id: 'enum-without-values',
    base: 'kitchen-sink',
    mutate: (m) => {
      delete m.settings[1].values;
    },
    path: '/settings/1',
    snippet: 'missing required field "values"',
  },
  {
    id: 'enum-default-not-in-values',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.settings[1].default = 'other';
    },
    path: '/settings/1/default',
    snippet: 'not one of',
  },
  {
    id: 'string-default-wrong-type',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.settings[2].default = 5;
    },
    path: '/settings/2/default',
    snippet: 'must be of type string',
  },
  {
    id: 'duplicate-setting-key',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.settings.push({ key: 'label', type: 'string' });
    },
    path: '/settings/5',
    snippet: 'already declared',
  },
  {
    id: 'unknown-column-type',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.tables[0].columns[1].type = 'float';
    },
    path: '/tables/0/columns/1/type',
    snippet: 'must be one of',
  },
  {
    id: 'reserved-column-name',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.tables[0].columns[0].name = 'tenant_id';
    },
    path: '/tables/0/columns/0/name',
    snippet: 'reserved',
  },
  {
    id: 'unique-unknown-column',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.tables[0].unique = [['nope']];
    },
    path: '/tables/0/unique/0/0',
    snippet: 'not declared',
  },
  {
    id: 'index-on-json-column',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.tables[0].indexes = [{ columns: ['raw'] }];
    },
    path: '/tables/0/indexes/0/columns/0',
    snippet: 'json column',
  },
  {
    id: 'route-without-policy',
    base: 'kitchen-sink',
    mutate: (m) => {
      delete m.routes[0].policy;
    },
    path: '/routes/0',
    snippet: 'missing required field "policy"',
  },
  {
    id: 'duplicate-route',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.routes.push(structuredClone(m.routes[0]));
    },
    path: '/routes/2',
    snippet: 'already declared',
  },
  {
    id: 'unknown-slot',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.slots = [{ slot: 'teleporter', mode: 'multi' }];
    },
    path: '/slots/0/slot',
    snippet: 'unknown slot',
  },
  {
    id: 'slot-wrong-mode',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.slots = [{ slot: 'payment', mode: 'exclusive' }];
    },
    path: '/slots/0/mode',
    snippet: 'has mode "multi" in the registry',
  },
  {
    id: 'job-with-both-schedules',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.jobs[0].cron = '0 3 * * *';
    },
    path: '/jobs/0',
    snippet: 'exactly one of cron or every_ms',
  },
  {
    id: 'job-interval-too-small',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.jobs[0].every_ms = 10;
    },
    path: '/jobs/0/every_ms',
    snippet: 'must be >= 1000',
  },
  {
    id: 'webhook-bad-name',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.webhooks[0].name = 'Bad Name';
    },
    path: '/webhooks/0/name',
    snippet: 'required format',
  },
  {
    id: 'handlers-without-entry',
    base: 'kitchen-sink',
    mutate: (m) => {
      delete m.entry;
    },
    path: '/entry',
    snippet: 'required when routes, webhooks or jobs',
  },
  {
    id: 'translation-bad-locale',
    base: 'kitchen-sink',
    mutate: (m) => {
      m.translations = { EN_us: 'i18n/x.json' };
    },
    path: '/translations',
    snippet: 'property name "EN_us"',
  },
];
