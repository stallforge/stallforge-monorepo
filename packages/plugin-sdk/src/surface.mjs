// Every public symbol of the SDK with its signature and stability. A test keeps this list equal to the
// facade methods and to the exports of the package, and the sync tool copies it into the contracts list.
const method = (id, signature) => ({ id: `sdk:${id}`, kind: 'method', signature, stability: 'stable' });
const rule = (id, signature) => ({ id: `sdk:${id}`, kind: 'module', signature, stability: 'stable' });
const exported = (name, signature) => ({
  id: `sdk:export.${name}`,
  kind: 'export',
  signature,
  stability: 'experimental',
});
const subpath = (name, signature) => ({
  id: `sdk:subpath.${name}`,
  kind: 'subpath',
  signature,
  stability: 'experimental',
});

export const SDK_SURFACE = Object.freeze([
  method('data.get', 'data.get(input: GetInput): Promise<Row>'),
  method('data.list', 'data.list(input: ListInput): Promise<ListResult>'),
  method('data.insert', 'data.insert(input: InsertInput): Promise<Row>'),
  method('data.insert_if_absent', 'data.insert_if_absent(input: InsertIfAbsentInput): Promise<InsertIfAbsentResult>'),
  method('data.update', 'data.update(input: UpdateInput): Promise<Row>'),
  method('data.delete', 'data.delete(input: DeleteInput): Promise<{ deleted: true }>'),
  method('data.batch', 'data.batch(input: BatchInput): Promise<BatchResult>'),
  method('data.adjust', 'data.adjust(input: AdjustInput): Promise<Row>'),
  method('numbers.allocate', 'numbers.allocate(input: AllocateInput): Promise<AllocateResult>'),
  method('numbers.void', 'numbers.void(input: VoidInput): Promise<VoidResult>'),
  method('inbound.once', 'inbound.once(input: { event_id: string }): Promise<{ first: boolean }>'),
  method('events.emit', 'events.emit(name: string, payload?: Plain): Promise<{ delivered: number }>'),
  method('events.on', 'events.on(name: string, handler: string): Promise<null>'),
  method(
    'jobs.register',
    'jobs.register(id: string, schedule: { cron: string } | { every_ms: number }): Promise<null>',
  ),
  method('jobs.cancel', 'jobs.cancel(id: string): Promise<null>'),
  method('settings.get', 'settings.get(key: string): Promise<string | number | boolean | null>'),
  method('network.fetch', 'network.fetch(url: string, init?: FetchInit): Promise<FetchResult>'),
  method(
    'crypto.hmac',
    'crypto.hmac(input: DataBytes & { secret: string; encoding?: "hex" | "base64" }): Promise<string>',
  ),
  method('crypto.random_bytes', 'crypto.random_bytes(input: { length: number }): Promise<string>'),
  method('crypto.sha256', 'crypto.sha256(input: DataBytes): Promise<string>'),
  method('crypto.compare', 'crypto.compare(input: { a: string; b: string }): Promise<boolean>'),
  method('crypto.password_hash', 'crypto.password_hash(input: { password: string }): Promise<{ hash: string }>'),
  method(
    'crypto.password_verify',
    'crypto.password_verify(input: { password: string; hash: string }): Promise<{ ok: boolean; needs_rehash: boolean }>',
  ),
  method(
    'audit.record',
    'audit.record(input: { action: string; target?: string; details?: Plain }): Promise<{ recorded: true }>',
  ),
  method(
    'i18n.translate',
    'i18n.translate(key: string, options?: { locale?: string; vars?: Record<string, string | number> }): Promise<string>',
  ),
  method(
    'slots.call',
    'slots.call(input: { slot: string; handler: string; input?: Plain; provider?: string }): Promise<Plain>',
  ),
  method('plugins.call', 'plugins.call(input: { plugin: string; service: string; input?: Plain }): Promise<Plain>'),
  method(
    'states.list',
    'states.list(dimension: string): Promise<{ states: string[]; transitions: { from: string; to: string }[] }>',
  ),
  method(
    'states.check',
    'states.check(input: { dimension: string; from: string; to: string }): Promise<{ allowed: true }>',
  ),
  method(
    'sessions.issue_customer',
    'sessions.issue_customer(input: { customer_id: string; ttl_seconds?: number }): Promise<{ session_id: string; set_cookie: string; expires_at: string }>',
  ),
  method(
    'sessions.revoke_customer',
    'sessions.revoke_customer(input: { session_id: string } | { customer_id: string; except_session_id?: string }): Promise<{ revoked: number; clear_cookie: string }>',
  ),
  rule('plugin.activate', 'default.activate(ctx: PluginContext): Promise<void>'),
  rule('plugin.dispose', 'default.dispose?(): Promise<void>'),
  rule(
    'plugin.handlers',
    'handlers: Record<string, (input: Record<string, Plain>, ctx: PluginContext) => Promise<Plain>>',
  ),
  rule('plugin.context', 'PluginContext = { sdk: Sdk; plugin: { name: string; version: string } }'),
  rule(
    'rules.plain-data',
    'null, boolean, finite number, string, array and plain object only; no function, class instance, Date, Map, Set, typed array, Buffer, bigint, symbol, undefined, promise, Error, cycle or accessor',
  ),
  rule('rules.plain-error', 'PlainError = { code: ErrorCode; message: string; details: object | null }'),
  rule(
    'rules.webhook',
    'webhook handler(input: { headers: lowercase names; body_text: string; body_base64: string }): Promise<{ status: number; body_text: string }>',
  ),
  exported('PlainDataError', 'class PlainDataError extends Error { code: "not_plain"; details: { path: string } }'),
  exported('assertPlain', 'assertPlain(value: unknown): void'),
  exported('MAX_MESSAGE_BYTES', 'const MAX_MESSAGE_BYTES: number'),
  exported('createLoopbackTransport', 'createLoopbackTransport(host): Transport'),
  exported('toPlainError', 'toPlainError(error: unknown): PlainError'),
  exported('METHODS', 'const METHODS: Record<string, Capability | null>'),
  exported('buildFacade', 'buildFacade(options): Sdk'),
  exported('deniedError', 'deniedError(capability: string, method: string): PlainError'),
  exported('DISPOSE_TIMEOUT_MS', 'const DISPOSE_TIMEOUT_MS: number'),
  exported('HostError', 'class HostError extends Error { code: ErrorCode; details: object | null }'),
  exported('RESTART_RECOMMENDED_AFTER', 'const RESTART_RECOMMENDED_AFTER: number'),
  exported('createHost', 'createHost(options?): Host'),
  exported('webhookPath', 'webhookPath(plugin: string, name: string): string'),
  exported('SDK_VERSION', 'const SDK_VERSION: string'),
  exported('loadPlugin', 'loadPlugin(options): Promise<LoadResult>'),
  exported('unloadPlugin', 'unloadPlugin(loaded, host, options?): Promise<UnloadResult>'),
  subpath(
    'host-contract',
    'HOST_LIMITS, resolveLimits(partial), INSTANCE_METHODS, assertAdapter(adapter), assertInstance(instance), lowerHeaders(headers), matchRoute(template, path), normalizeRouteRequest(request), normalizeRouteAnswer(answer), errorAnswer(error), createGuard(options)',
  ),
  subpath(
    'conformance',
    'CONFORMANCE_GROUPS, runHostConformance(adapter, { skip, only, onlyCases }), createTestkitAdapter()',
  ),
  subpath('scan', 'scan(source, options), formatFinding(finding, fileName), SCAN_RULES, SDK_PACKAGE'),
  subpath(
    'slot-suites',
    'defineSuite(slot), runHostCases(suite), runPluginCases(suite, dir, options), runSlotSuite(slot, dir, options)',
  ),
  subpath(
    'testkit',
    'createFixture(options), baseManifest(extra), makePluginDir(options), trackTimers(), withTimerCheck(fn)',
  ),
  subpath('money', 'calculate, allocate, roundDiv, parseMinor, exponentFor, EXPONENTS'),
]);
