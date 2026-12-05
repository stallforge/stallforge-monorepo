// Every setting the runtime reads from the environment: one list for the loader, the documentation test and the doctor
// command. Names get the product prefix at load time; a secret also accepts a "_FILE" twin naming a mounted file.
// The meaning of each setting is written in docs/configuration.md; a new setting is added in both places.
export const SETTINGS = Object.freeze(
  [
    { key: 'dataDir', name: 'DATA_DIR', kind: 'path', default: './data' },
    { key: 'host', name: 'HOST', kind: 'host', default: '127.0.0.1' },
    { key: 'port', name: 'PORT', kind: 'int', min: 1, max: 65535, default: 3000 },
    { key: 'publicUrl', name: 'PUBLIC_URL', kind: 'url', default: null },
    { key: 'logLevel', name: 'LOG_LEVEL', kind: 'enum', values: ['debug', 'info', 'warn', 'error'], default: 'info' },
    { key: 'masterKey', name: 'MASTER_KEY', kind: 'secret', default: null },
    { key: 'masterKeyPrevious', name: 'MASTER_KEY_PREVIOUS', kind: 'secret', default: null },
    { key: 'signingKey', name: 'SIGNING_KEY', kind: 'secret', default: null },
    { key: 'adminEmail', name: 'ADMIN_EMAIL', kind: 'email', default: null },
    { key: 'adminPassword', name: 'ADMIN_PASSWORD', kind: 'secret', default: null },
    { key: 'metricsToken', name: 'METRICS_TOKEN', kind: 'secret', default: null },
    { key: 'pluginTimeoutMs', name: 'PLUGIN_TIMEOUT_MS', kind: 'int', min: 100, max: 60000, default: 5000 },
    { key: 'pluginBlockLimitMs', name: 'PLUGIN_BLOCK_LIMIT_MS', kind: 'int', min: 10, max: 5000, default: 250 },
    { key: 'sessionAbsoluteDays', name: 'SESSION_ABSOLUTE_DAYS', kind: 'int', min: 1, max: 90, default: 14 },
    { key: 'sessionIdleHours', name: 'SESSION_IDLE_HOURS', kind: 'int', min: 1, max: 720, default: 24 },
    { key: 'auditRetentionDays', name: 'AUDIT_RETENTION_DAYS', kind: 'int', min: 0, max: 3650, default: 365 },
    { key: 'drainMs', name: 'DRAIN_MS', kind: 'int', min: 1000, max: 120000, default: 25000 },
    { key: 'gateDrainMs', name: 'GATE_DRAIN_MS', kind: 'int', min: 500, max: 120000, default: 10000 },
    { key: 'activation', name: 'ACTIVATION', kind: 'enum', values: ['swap', 'restart'], default: 'swap' },
    { key: 'allowUnreviewedPlugins', name: 'ALLOW_UNREVIEWED_PLUGINS', kind: 'bool', default: false },
    { key: 'databaseConnectionPath', name: 'DATABASE_CONNECTION_PATH', kind: 'path', default: null },
    { key: 'jobs', name: 'JOBS', kind: 'enum', values: ['inline', 'worker'], default: 'inline' },
    { key: 'workerHealthPort', name: 'WORKER_HEALTH_PORT', kind: 'int', min: 1, max: 65535, default: 8081 },
    { key: 'cachePollMs', name: 'CACHE_POLL_MS', kind: 'int', min: 0, max: 60_000, default: 1000 },
  ].map((entry) => Object.freeze(entry)),
);
