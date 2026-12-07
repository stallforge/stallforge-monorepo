// The plugin-facing sdk object. Every area and method exists. A method whose capability the manifest did not
// declare returns a rejected promise with the plain error code capability_denied and tells the host to audit it.
export const METHODS = Object.freeze({
  'data.get': 'data:own',
  'data.list': 'data:own',
  'data.insert': 'data:own',
  'data.insert_if_absent': 'data:own',
  'data.update': 'data:own',
  'data.delete': 'data:own',
  'data.batch': 'data:own',
  'data.adjust': 'data:own',
  'numbers.allocate': 'numbers:use',
  'numbers.void': 'numbers:use',
  'inbound.once': 'inbound:use',
  'events.emit': 'events:emit',
  'events.on': 'events:subscribe',
  'jobs.register': 'jobs:register',
  'jobs.cancel': 'jobs:register',
  'settings.get': 'settings:read',
  'network.fetch': 'network:fetch',
  'crypto.hmac': 'crypto:use',
  'crypto.random_bytes': 'crypto:use',
  'crypto.sha256': 'crypto:use',
  'crypto.compare': 'crypto:use',
  'crypto.password_hash': 'crypto:use',
  'crypto.password_verify': 'crypto:use',
  'audit.record': 'audit:write',
  'i18n.translate': 'i18n:read',
  'slots.call': 'slots:call',
  'plugins.call': 'plugins:call',
  'sessions.issue_customer': 'sessions:customer',
  'sessions.revoke_customer': 'sessions:customer',
  // null: no capability required (read-only names from active manifests).
  'states.list': null,
  'states.check': null,
});

export function deniedError(capability, method) {
  return {
    code: 'capability_denied',
    message: `the manifest does not declare the capability ${capability}, which ${method} needs`,
    details: { capability, method },
  };
}

export function buildFacade({ manifest, transport, onDenied }) {
  const declared = new Set(manifest.capabilities ?? []);
  const areas = {};
  for (const [qualified, capability] of Object.entries(METHODS)) {
    const [area, method] = qualified.split('.');
    areas[area] ??= {};
    areas[area][method] =
      capability === null || declared.has(capability)
        ? (...args) => transport.call(manifest.name, qualified, args)
        : async () => {
            onDenied?.({ capability, method: qualified });
            throw deniedError(capability, qualified);
          };
  }
  for (const area of Object.values(areas)) Object.freeze(area);
  return Object.freeze(areas);
}
