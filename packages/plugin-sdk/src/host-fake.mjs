// A fake host that implements every sdk area in memory. The real loader and host replace it later behind the
// same invoke interface. It is also the reference for the rules the specs state.
import crypto from 'node:crypto';
import net from 'node:net';
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import slotsRegistry from '#contracts/slots.json' with { type: 'json' };
import { createReferenceStore, DataError } from '#contracts/src/data-api/reference-store.mjs';
import { isBlockedAddress, isBlockedHostName } from '#contracts/src/net/blocked-address.mjs';
import { createReferenceNumbers } from '#contracts/src/numbers/reference-series.mjs';
import { METHODS } from './facade.mjs';
import { createGuard } from './guard.mjs';
import { errorAnswer, matchRoute, normalizeRouteAnswer, normalizeRouteRequest } from './host-contract.mjs';
import { HOST_LIMITS } from './limits.mjs';
import { assertPlain } from './plain.mjs';
import { findShapeProblem, integerAmountsAsText } from './shape.mjs';

export class HostError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'HostError';
    this.code = code;
    this.details = details;
  }
}

export const DISPOSE_TIMEOUT_MS = HOST_LIMITS.disposeMs;
export const RESTART_RECOMMENDED_AFTER = 10;
export const MAX_CALL_DEPTH = 8;
const MAX_BODY_BYTES = 1024 * 1024;
const CODE_SET = new Set(errorCodes.codes.map((entry) => entry.code));
const EVENT_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,4}$/;
const ACTION_RE = /^[a-z][a-z0-9_.]{0,60}$/;
const PLACEHOLDER_RE = /\{\{secret\.([a-z][a-z0-9_]*)\}\}/g;
const SLOT_BY_NAME = new Map(slotsRegistry.slots.map((slot) => [slot.name, slot]));
const DIMENSION_RE = /^[a-z][a-z0-9_-]{0,40}$/;
const STATE_RE = /^[a-z][a-z0-9_]{0,40}$/;
const copy = (value) => structuredClone(value);
const bad = (message, reason) => new HostError('bad_input', message, { reason });
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest();
const claimKey = (slot, scopeValue) => `${slot}|${scopeValue ?? '*'}`;

export const webhookPath = (plugin, name) => `/webhooks/${plugin}/${name}`;

// Money must be a string of minor units and dates must be ISO strings (see shape.mjs). Called for event
// payloads, audit input and JSON fetch bodies; it also runs the plain-data check so a direct host call that
// skipped the transport cannot reach the recursion with a circular value.
function checkShape(value) {
  assertPlain(value);
  const found = findShapeProblem(value);
  if (found) throw new HostError('bad_input', found.message, { reason: found.reason, path: found.path });
}

// Reads the answer body as a stream with a running byte count and cancels the stream, which closes the
// connection, as soon as the limit is passed. The body is never held in full beyond the limit.
async function readLimited(response, limit) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new HostError('payload_too_large', 'the response body is too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function plainOrNull(value) {
  if (value === undefined || value === null) return null;
  try {
    assertPlain(value);
    return copy(value);
  } catch {
    return null;
  }
}

// A thrown value keeps its code when the code is on the closed list; anything else becomes handler_failed.
function normalizeError(error) {
  const message = String(error?.message ?? error);
  if (typeof error?.code === 'string' && CODE_SET.has(error.code)) {
    return { code: error.code, message, details: plainOrNull(error.details) };
  }
  return {
    code: 'handler_failed',
    message,
    details: { plugin_code: typeof error?.code === 'string' ? error.code : null },
  };
}

function bytesOf(input) {
  if (!input || typeof input !== 'object') throw bad('input must be an object', 'bad_shape');
  const text = input.data_text;
  const base64 = input.data_base64;
  if ((text === undefined) === (base64 === undefined))
    throw bad('give exactly one of data_text and data_base64', 'bad_shape');
  if (text !== undefined) {
    if (typeof text !== 'string') throw bad('data_text must be a string', 'bad_shape');
    return Buffer.from(text, 'utf8');
  }
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64))
    throw bad('data_base64 is not base64', 'bad_shape');
  return Buffer.from(base64, 'base64');
}

export function createHost({
  scope = { tenant: 'tenant-test', store: 'store-test' },
  fetchImpl = (...args) => fetch(...args),
  allowLoopback = false,
  now = () => new Date(),
  limits = {},
  numberSeries = [],
} = {}) {
  let currentScope = { ...scope };
  const store = createReferenceStore({ now });
  const numbers = createReferenceNumbers({ now });
  const seriesReady = new Set(); // scopes that already hold the series from numberSeries
  const inboundSeen = new Set(); // JSON [tenant, store, plugin, event_id] of claimed inbound events
  const fakeSessions = []; // in-memory customer sessions scoped by tenant + store
  const plugins = new Map(); // name -> { manifest, handlers, ctx }
  const claims = new Map(); // slot key -> plugin name (exclusive slots only)
  const multiClaims = new Map(); // slot key -> Set of plugin names (multi and fan-out)
  const subs = []; // { plugin, event, handler }
  const jobs = new Map(); // `${plugin}|${id}` -> { plugin, id, handler, schedule, cancelled }
  const settings = new Map(); // plugin -> { key: value }
  const secrets = new Map(); // plugin -> { key: value }
  const translations = new Map(); // `${plugin}|${locale}` -> { key: text }
  const audit = [];
  const emitted = [];
  const logs = [];
  let loads = 0;
  let callDepth = 0;

  async function nestedCall(fn) {
    if (callDepth >= MAX_CALL_DEPTH) {
      throw new HostError('unavailable', `nested call depth limit of ${MAX_CALL_DEPTH} exceeded`, {
        limit: MAX_CALL_DEPTH,
      });
    }
    callDepth += 1;
    try {
      return await fn();
    } finally {
      callDepth -= 1;
    }
  }

  function entry(plugin) {
    const found = plugins.get(plugin);
    if (!found) throw new HostError('unknown_plugin', `plugin ${plugin} is not attached`);
    return found;
  }

  // The series of numberSeries exist in every scope that is used: a store-level series once per store, a
  // tenant-level series once per tenant.
  function ensureSeries(scopeNow) {
    for (const def of numberSeries) {
      const mark =
        def.scope_level === 'tenant'
          ? `${scopeNow.tenant}|*|${def.name}`
          : `${scopeNow.tenant}|${scopeNow.store}|${def.name}`;
      if (seriesReady.has(mark)) continue;
      numbers.define(scopeNow, def);
      seriesReady.add(mark);
    }
  }

  const settingOf = (plugin, key) => (entry(plugin).manifest.settings ?? []).find((item) => item.key === key);
  const record = (plugin, source, action, outcome, details = null) =>
    audit.push({ at: now().toISOString(), plugin, source, action, outcome, details });

  const guard = createGuard({
    limits,
    onOpen(plugin, reason) {
      record(plugin, 'host', 'plugin_deactivated', 'deactivated', { reason });
      for (const job of jobs.values()) if (job.plugin === plugin) job.cancelled = true;
    },
  });

  function requireHandler(plugin, handler) {
    if (typeof entry(plugin).handlers[handler] !== 'function') {
      throw new HostError('unknown_handler', `handler ${String(handler)} is not exported by ${plugin}`);
    }
  }

  function secretValue(plugin, key) {
    const declared = settingOf(plugin, key);
    if (declared?.type !== 'secret') throw new HostError('unknown_setting', `${key} is not a declared secret setting`);
    const value = secrets.get(plugin)?.[key];
    if (value === undefined) throw new HostError('secret_not_set', `the secret setting ${key} has no value`);
    return value;
  }

  async function runHandler(plugin, handler, input) {
    requireHandler(plugin, handler);
    const target = entry(plugin);
    let result;
    try {
      result = await guard.run(plugin, handler, () => target.handlers[handler](copy(input), target.ctx));
      if (result === undefined) result = null;
      assertPlain(result, '$result');
    } catch (error) {
      const plain = normalizeError(error);
      throw new HostError(plain.code, plain.message, plain.details);
    }
    return copy(result);
  }

  async function dispatch(source, name, payload) {
    emitted.push({ source, name, payload: copy(payload) });
    let delivered = 0;
    for (const sub of subs.filter((item) => item.event === name)) {
      if (!plugins.has(sub.plugin)) continue;
      try {
        await runHandler(sub.plugin, sub.handler, payload);
        delivered += 1;
      } catch (error) {
        logs.push({
          plugin: sub.plugin,
          message: 'handler_failed',
          fields: { handler: sub.handler, code: error.code },
        });
      }
    }
    return { delivered };
  }

  function substitute(plugin, text) {
    return text.replace(PLACEHOLDER_RE, (_, key) => secretValue(plugin, key));
  }

  async function networkFetch(plugin, args) {
    const [url, init = {}] = args;
    if (typeof url !== 'string') throw bad('url must be a string', 'bad_url');
    let target;
    try {
      target = new URL(url);
    } catch {
      throw bad('url is not valid', 'bad_url');
    }
    if (target.protocol !== 'https:' && !(allowLoopback && target.protocol === 'http:'))
      throw bad('only https urls are allowed', 'bad_url');
    const domains = entry(plugin).manifest.network?.domains ?? [];
    const dynamic = (entry(plugin).manifest.capabilities ?? []).includes('network:fetch_dynamic');
    if (!dynamic && !domains.includes(target.hostname)) {
      throw new HostError('network_domain_denied', `domain ${target.hostname} is not declared`, {
        domain: target.hostname,
      });
    }
    if (dynamic && (target.username !== '' || target.password !== ''))
      throw bad('urls may not carry credentials', 'bad_url');
    // The fake does not resolve names, so it cannot show rebinding; only the real host pins the checked address.
    const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!allowLoopback && dynamic && net.isIP(host) !== 0) {
      throw new HostError('network_address_denied', `address ${target.hostname} must be a name`, {
        domain: target.hostname,
      });
    }
    if (!allowLoopback && (isBlockedHostName(host) || isBlockedAddress(host))) {
      throw new HostError('network_address_denied', `address ${target.hostname} is private`, {
        domain: target.hostname,
      });
    }
    const timeoutMs = init.timeout_ms ?? 10_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000)
      throw bad('timeout_ms must be 1 to 30000', 'bad_timeout');
    if (init.response !== undefined && init.response !== 'text' && init.response !== 'json')
      throw bad('response must be text or json', 'bad_response');
    const method = init.method ?? 'GET';
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw bad('method is not allowed', 'bad_method');
    const headers = {};
    for (const [name, value] of Object.entries(init.headers ?? {})) {
      if (typeof value !== 'string') throw bad('header values must be strings', 'bad_header');
      headers[name] = substitute(plugin, value);
    }
    if (init.body !== undefined && typeof init.body !== 'string') throw bad('body must be a string', 'bad_body');
    if (init.body !== undefined) {
      // A body that is JSON is held to the money and date rules before the placeholders are filled in.
      let sentJson;
      try {
        sentJson = JSON.parse(init.body);
      } catch {
        sentJson = undefined;
      }
      if (sentJson !== undefined) {
        const integerHost = entry(plugin).manifest.network?.integer_amount_host;
        checkShape(integerHost === target.hostname ? integerAmountsAsText(sentJson) : sentJson);
      }
    }
    const body = init.body === undefined ? undefined : substitute(plugin, init.body);
    let response;
    let bodyBytes;
    try {
      response = await fetchImpl(target, {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      bodyBytes = await readLimited(response, MAX_BODY_BYTES);
    } catch (error) {
      if (error instanceof HostError) throw error;
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError')
        throw new HostError('network_timeout', `no answer within ${timeoutMs} ms`);
      throw new HostError('network_failed', 'the outbound call failed');
    }
    const redact = (text) =>
      Object.values(secrets.get(plugin) ?? {}).reduce(
        (acc, secret) => (secret ? acc.split(secret).join('[redacted]') : acc),
        text,
      );
    const outHeaders = {};
    response.headers.forEach((value, key) => {
      outHeaders[key.toLowerCase()] = redact(value);
    });
    const bodyText = redact(bodyBytes.toString('utf8'));
    const result = { status: response.status, headers: outHeaders, body_text: bodyText };
    if (init.response === 'json') {
      let parsed;
      try {
        parsed = bodyText === '' ? null : JSON.parse(bodyText);
      } catch {
        throw new HostError('bad_response_json', 'the response body is not JSON');
      }
      const found = findShapeProblem(parsed);
      if (found) {
        // A provider that sends money as a number is read with response "text" and converted by the plugin.
        throw new HostError(
          'bad_response_json',
          `${found.message}; read this answer with response "text" and convert it yourself`,
          {
            reason: found.reason,
            path: found.path,
          },
        );
      }
      result.json = parsed;
    }
    return result;
  }

  const FAKE_HASH_PREFIX = '$fake-scrypt$';
  const FAKE_HASH_RE = /^\$fake-scrypt\$([A-Za-z0-9+/]+={0,2})\$([A-Za-z0-9+/]+={0,2})$/;

  function exactKeys(input, allowed) {
    if (input === null || typeof input !== 'object' || Array.isArray(input))
      throw bad('crypto input must be a plain object', 'bad_shape');
    for (const key of Object.keys(input)) {
      if (!allowed.includes(key)) throw bad('unexpected field', 'bad_shape');
    }
  }

  function fakePasswordHash(password) {
    const text = password.normalize('NFKC');
    const len = Array.from(text).length;
    if (len < 12 || len > 128) throw bad('the password must have 12 to 128 characters', 'password_policy');
    const salt = crypto.randomBytes(16);
    const tag = crypto.scryptSync(Buffer.from(text, 'utf8'), salt, 32, { N: 1024, r: 8, p: 1 });
    // The fake host never produces a hash a real host accepts.
    return `${FAKE_HASH_PREFIX}${salt.toString('base64')}$${tag.toString('base64')}`;
  }

  function fakePasswordVerify(password, stored) {
    const text = password.normalize('NFKC');
    const len = Array.from(text).length;
    const match =
      len >= 1 && len <= 1024 && typeof stored === 'string' && stored.length <= 512 ? FAKE_HASH_RE.exec(stored) : null;
    if (!match) {
      crypto.scryptSync(Buffer.from('dummy password for equal cost', 'utf8'), Buffer.alloc(16, 1), 32, {
        N: 1024,
        r: 8,
        p: 1,
      });
      return { ok: false, needs_rehash: false };
    }
    const salt = Buffer.from(match[1], 'base64');
    const tag = Buffer.from(match[2], 'base64');
    if (salt.length < 8 || tag.length < 16 || tag.length > 64) {
      crypto.scryptSync(Buffer.from('dummy password for equal cost', 'utf8'), Buffer.alloc(16, 1), 32, {
        N: 1024,
        r: 8,
        p: 1,
      });
      return { ok: false, needs_rehash: false };
    }
    const derived = crypto.scryptSync(Buffer.from(text, 'utf8'), salt, tag.length, { N: 1024, r: 8, p: 1 });
    const ok = derived.length === tag.length && crypto.timingSafeEqual(derived, tag);
    return { ok, needs_rehash: false };
  }

  const CUSTOMER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
  const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

  function requireStoreScope() {
    const valid =
      currentScope !== null &&
      currentScope !== undefined &&
      typeof currentScope.tenant === 'string' &&
      currentScope.tenant !== '' &&
      currentScope.tenant !== 'platform' &&
      typeof currentScope.store === 'string' &&
      currentScope.store !== '' &&
      currentScope.store !== 'platform' &&
      currentScope.store !== '-';
    if (!valid) throw new HostError('precondition_failed', 'customer sessions need a store scope');
    return currentScope;
  }

  function sessionsCall(plugin, method, args) {
    if (method !== 'issue_customer' && method !== 'revoke_customer')
      throw new HostError('unknown_method', `method sessions.${String(method)} does not exist`);
    if (args.length !== 1) throw bad('sessions calls take one input object', 'bad_shape');
    const [input] = args;
    if (method === 'issue_customer') {
      exactKeys(input, ['customer_id', 'ttl_seconds']);
      if (typeof input.customer_id !== 'string' || !CUSTOMER_ID_RE.test(input.customer_id))
        throw bad('customer_id is not valid', 'bad_customer_id');
      const ttl = input.ttl_seconds ?? 2_592_000;
      if (!Number.isInteger(ttl) || ttl < 300 || ttl > 2_592_000)
        throw bad('ttl_seconds must be an integer from 300 to 2592000', 'bad_ttl');
      const where = requireStoreScope();
      const id = crypto.randomBytes(16).toString('base64url');
      const secret = crypto.randomBytes(32).toString('base64url');
      const expires_at = new Date(now().getTime() + ttl * 1000).toISOString();
      fakeSessions.push({
        id,
        tenant: where.tenant,
        store: where.store,
        customer_id: input.customer_id,
        expires_at,
        revoked_at: null,
      });
      record(plugin, 'plugin', 'sessions.customer_issued', 'ok', { session_id: id, customer_id: input.customer_id });
      return {
        session_id: id,
        set_cookie: `sf_sid=sfc_${id}.${secret}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${ttl}; Secure`,
        expires_at,
      };
    }

    exactKeys(input, ['session_id', 'customer_id', 'except_session_id']);
    const hasSession = input.session_id !== undefined;
    const hasCustomer = input.customer_id !== undefined;
    if (hasSession === hasCustomer) throw bad('provide exactly one of session_id or customer_id', 'bad_shape');
    if (hasSession) {
      if (input.except_session_id !== undefined) throw bad('except_session_id requires customer_id', 'bad_shape');
      if (typeof input.session_id !== 'string' || !SESSION_ID_RE.test(input.session_id))
        throw bad('session_id is not valid', 'bad_shape');
    } else {
      if (typeof input.customer_id !== 'string' || !CUSTOMER_ID_RE.test(input.customer_id))
        throw bad('customer_id is not valid', 'bad_customer_id');
      if (
        input.except_session_id !== undefined &&
        (typeof input.except_session_id !== 'string' || !SESSION_ID_RE.test(input.except_session_id))
      ) {
        throw bad('except_session_id is not valid', 'bad_shape');
      }
    }
    const where = requireStoreScope();
    const at = now().toISOString();
    let revoked = 0;
    for (const row of fakeSessions) {
      if (row.tenant !== where.tenant || row.store !== where.store || row.revoked_at !== null) continue;
      if (hasSession) {
        if (row.id === input.session_id) {
          row.revoked_at = at;
          revoked += 1;
        }
      } else if (row.customer_id === input.customer_id && row.id !== input.except_session_id) {
        row.revoked_at = at;
        revoked += 1;
      }
    }
    record(plugin, 'plugin', 'sessions.customer_revoked', 'ok', {
      session_id: hasSession ? input.session_id : (input.except_session_id ?? null),
      revoked,
    });
    return {
      revoked,
      clear_cookie: 'sf_sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Secure',
    };
  }

  function cryptoCall(plugin, method, args) {
    if (args.length !== 1) throw bad('crypto calls take one input object', 'bad_shape');
    const [input] = args;
    if (method === 'hmac') {
      if (typeof input?.secret !== 'string') throw bad('secret must name a secret setting', 'bad_shape');
      if (input.encoding !== undefined && input.encoding !== 'hex' && input.encoding !== 'base64')
        throw bad('encoding must be hex or base64', 'bad_shape');
      const key = secretValue(plugin, input.secret);
      return crypto
        .createHmac('sha256', key)
        .update(bytesOf(input))
        .digest(input.encoding ?? 'hex');
    }
    if (method === 'sha256') return crypto.createHash('sha256').update(bytesOf(input)).digest('hex');
    if (method === 'random_bytes') {
      if (!Number.isInteger(input?.length) || input.length < 1 || input.length > 1024)
        throw bad('length must be 1 to 1024', 'bad_shape');
      return crypto.randomBytes(input.length).toString('base64');
    }
    if (method === 'password_hash') {
      exactKeys(input, ['password']);
      if (typeof input.password !== 'string') throw bad('password must be a string', 'bad_shape');
      return { hash: fakePasswordHash(input.password) };
    }
    if (method === 'password_verify') {
      exactKeys(input, ['password', 'hash']);
      if (typeof input.password !== 'string' || typeof input.hash !== 'string')
        throw bad('password and hash must be strings', 'bad_shape');
      return fakePasswordVerify(input.password, input.hash);
    }
    if (method !== 'compare') throw new HostError('unknown_method', `method crypto.${String(method)} does not exist`);
    if (typeof input?.a !== 'string' || typeof input?.b !== 'string') throw bad('a and b must be strings', 'bad_shape');
    return crypto.timingSafeEqual(sha256(Buffer.from(input.a, 'utf8')), sha256(Buffer.from(input.b, 'utf8')));
  }

  const host = {
    emitted,
    logs,
    audit,
    store,
    guard,
    state(name) {
      if (!plugins.has(name)) return 'absent';
      return guard.isOpen(name) ? 'deactivated' : 'active';
    },
    // Route calls follow the host contract: the answer is { status, headers, body }, errors are answers, never throws.
    async callRoute(plugin, request) {
      try {
        const call = normalizeRouteRequest(request);
        const target = entry(plugin);
        for (const route of target.manifest.routes ?? []) {
          if (route.method !== call.method) continue;
          const params = matchRoute(route.path, call.path);
          if (params === null) continue;
          return normalizeRouteAnswer(await runHandler(plugin, route.handler, { ...call, params }));
        }
        throw new HostError('not_found', `no route ${call.method} ${call.path} in plugin ${plugin}`);
      } catch (error) {
        return errorAnswer(error);
      }
    },
    setScope(next) {
      currentScope = { ...next };
    },
    isAttached: (name) => plugins.has(name),
    // Exclusive slots: a second claimant fails. Multi and fan-out slots accept every claimant.
    claimSlots(manifest) {
      const wanted = manifest.slots ?? [];
      for (const claim of wanted) {
        const key = claimKey(claim.slot, claim.scope_value);
        if (claim.mode === 'exclusive') {
          const holder = claims.get(key);
          if (holder && holder !== manifest.name) {
            throw new HostError('slot_conflict', `slot ${claim.slot} is already active with plugin ${holder}`, {
              slot: claim.slot,
              active_plugin: holder,
            });
          }
        }
      }
      for (const claim of wanted) {
        const key = claimKey(claim.slot, claim.scope_value);
        if (claim.mode === 'exclusive') claims.set(key, manifest.name);
        else {
          const set = multiClaims.get(key) ?? new Set();
          set.add(manifest.name);
          multiClaims.set(key, set);
        }
      }
    },
    attachPlugin({ manifest, handlers, ctx }) {
      plugins.set(manifest.name, { manifest, handlers: handlers ?? {}, ctx });
      store.declare(manifest.name, manifest.tables ?? []);
      for (const job of manifest.jobs ?? []) {
        const schedule = job.cron ? { cron: job.cron } : { every_ms: job.every_ms };
        jobs.set(`${manifest.name}|${job.id}`, {
          plugin: manifest.name,
          id: job.id,
          handler: job.handler,
          schedule,
          cancelled: false,
        });
      }
      loads += 1;
    },
    detachPlugin(name) {
      plugins.delete(name);
      for (let i = subs.length - 1; i >= 0; i -= 1) if (subs[i].plugin === name) subs.splice(i, 1);
      for (const key of [...jobs.keys()]) if (jobs.get(key).plugin === name) jobs.delete(key);
      for (const [key, holder] of [...claims]) if (holder === name) claims.delete(key);
      for (const [key, set] of [...multiClaims]) {
        set.delete(name);
        if (set.size === 0) multiClaims.delete(key);
      }
      guard.reset(name);
    },
    recordDenial({ plugin, capability, method }) {
      record(plugin, 'host', 'capability_denied', 'denied', { capability, method });
    },
    setSetting(plugin, key, value) {
      const declared = settingOf(plugin, key);
      if (!declared || declared.type === 'secret')
        throw new HostError('unknown_setting', `${key} is not a declared plain setting`);
      const ok = declared.type === 'enum' ? declared.values.includes(value) : typeof value === declared.type;
      if (!ok) throw bad(`value does not match the setting type ${declared.type}`, 'bad_setting_value');
      settings.set(plugin, { ...(settings.get(plugin) ?? {}), [key]: value });
    },
    setSecret(plugin, key, value) {
      const declared = settingOf(plugin, key);
      if (declared?.type !== 'secret' || typeof value !== 'string' || value === '') {
        throw new HostError('unknown_setting', `${key} is not a declared secret setting`);
      }
      secrets.set(plugin, { ...(secrets.get(plugin) ?? {}), [key]: value });
    },
    setTranslations(plugin, locale, map) {
      translations.set(`${plugin}|${locale}`, { ...map });
    },
    listJobs: () => [...jobs.values()].map((job) => copy(job)),
    loadedVersionsSinceStart: () => loads,
    restartRecommended: () => loads >= RESTART_RECOMMENDED_AFTER,
    async emitExternal(name, payload = null) {
      return dispatch('core', name, payload);
    },
    callHandler: (plugin, handler, input = null) => runHandler(plugin, handler, input),
    async runJob(plugin, id) {
      const job = jobs.get(`${plugin}|${id}`);
      if (!job || job.cancelled) throw new HostError('not_found', `job ${id} is not scheduled`);
      return runHandler(plugin, job.handler, null);
    },
    // The host routes POST /webhooks/<plugin>/<name> here.
    async deliverWebhook(plugin, name, { headers = {}, body = '' } = {}) {
      const declared = (entry(plugin).manifest.webhooks ?? []).find((item) => item.name === name);
      if (!declared) throw new HostError('not_found', `webhook ${name} is not declared by ${plugin}`);
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
      const lower = {};
      for (const [key, value] of Object.entries(headers)) lower[key.toLowerCase()] = String(value);
      const result = await runHandler(plugin, declared.handler, {
        headers: lower,
        body_text: bytes.toString('utf8'),
        body_base64: bytes.toString('base64'),
      });
      const good =
        result &&
        typeof result === 'object' &&
        Number.isInteger(result.status) &&
        result.status >= 100 &&
        result.status <= 599 &&
        typeof result.body_text === 'string';
      if (!good) throw new HostError('bad_webhook_response', 'a webhook handler must return a status and a body_text');
      return { status: result.status, body_text: result.body_text };
    },
    async invoke(plugin, qualified, args) {
      const target = entry(plugin);
      // Own property only: a plain lookup would find constructor and __proto__ on the object prototype.
      if (typeof qualified !== 'string' || !Object.hasOwn(METHODS, qualified))
        throw new HostError('unknown_method', `method ${String(qualified)} does not exist`);
      const needed = METHODS[qualified];
      // A method mapped to null needs no capability (states.list / states.check).
      if (needed !== null && !(target.manifest.capabilities ?? []).includes(needed)) {
        host.recordDenial({ plugin, capability: needed, method: qualified });
        throw new HostError('capability_denied', `the manifest does not declare ${needed}`, {
          capability: needed,
          method: qualified,
        });
      }
      const [area, method] = qualified.split('.');
      switch (area) {
        case 'data':
          if (args.length !== 1) throw bad('data calls take one input object', 'bad_shape');
          try {
            return store.execute(currentScope, plugin, method, args[0]);
          } catch (error) {
            if (error instanceof DataError) throw new HostError(error.code, error.message, error.details);
            throw error;
          }
        case 'numbers': {
          if (args.length !== 1) throw bad('numbers calls take one input object', 'bad_shape');
          try {
            ensureSeries(currentScope);
            return numbers[method](currentScope, args[0]);
          } catch (error) {
            if (error instanceof DataError) throw new HostError(error.code, error.message, error.details);
            throw error;
          }
        }
        case 'inbound': {
          const input = args.length === 1 ? args[0] : null;
          if (input === null || typeof input !== 'object' || Array.isArray(input))
            throw bad('inbound calls take one input object', 'bad_shape');
          if (Object.keys(input).join() !== 'event_id')
            throw bad('the input holds event_id and nothing else', 'bad_shape');
          const id = input.event_id;
          if (typeof id !== 'string' || id.length < 1 || id.length > 200)
            throw bad('event_id must be 1 to 200 characters', 'bad_event_id');
          // Check and add in one synchronous step, so parallel first calls have one winner.
          const mark = JSON.stringify([currentScope.tenant, currentScope.store, plugin, id]);
          if (inboundSeen.has(mark)) return { first: false };
          inboundSeen.add(mark);
          return { first: true };
        }
        case 'settings': {
          const declared = settingOf(plugin, args[0]);
          if (!declared) throw new HostError('unknown_setting', `${String(args[0])} is not a declared setting`);
          if (declared.type === 'secret')
            throw new HostError('secret_not_readable', `${declared.key} is a secret setting and cannot be read`);
          const stored = settings.get(plugin)?.[declared.key];
          return stored !== undefined ? stored : (declared.default ?? null);
        }
        case 'events': {
          const [name, second] = args;
          if (typeof name !== 'string' || !EVENT_RE.test(name)) throw bad('event name is not valid', 'bad_event');
          const events = target.manifest.events ?? {};
          if (method === 'emit') {
            if (!(events.emits ?? []).includes(name))
              throw new HostError('event_not_declared', `event ${name} is not in events.emits`, { event: name });
            checkShape(second ?? null);
            return dispatch(plugin, name, second ?? null);
          }
          if (!(events.subscribes ?? []).includes(name))
            throw new HostError('event_not_declared', `event ${name} is not in events.subscribes`, { event: name });
          requireHandler(plugin, second);
          if (!subs.some((s) => s.plugin === plugin && s.event === name && s.handler === second))
            subs.push({ plugin, event: name, handler: second });
          return null;
        }
        case 'jobs': {
          const job = jobs.get(`${plugin}|${args[0]}`);
          if (!job) throw bad(`job ${String(args[0])} is not declared in the manifest`, 'job_not_declared');
          if (method === 'cancel') {
            job.cancelled = true;
            return null;
          }
          const schedule = args[1];
          const cronOk =
            typeof schedule?.cron === 'string' &&
            /^[^ ]+( [^ ]+){4}$/.test(schedule.cron) &&
            Object.keys(schedule).length === 1;
          const everyOk =
            Number.isInteger(schedule?.every_ms) &&
            schedule.every_ms >= 1000 &&
            schedule.every_ms <= 86_400_000 &&
            Object.keys(schedule).length === 1;
          if (!cronOk && !everyOk)
            throw bad('schedule must be { cron } or { every_ms } with every_ms 1000 to 86400000', 'bad_schedule');
          job.schedule = copy(schedule);
          job.cancelled = false;
          return null;
        }
        case 'network':
          return networkFetch(plugin, args);
        case 'crypto':
          return cryptoCall(plugin, method, args);
        case 'sessions':
          return sessionsCall(plugin, method, args);
        case 'audit': {
          const [input] = args;
          if (!input || typeof input.action !== 'string' || !ACTION_RE.test(input.action))
            throw bad('action is not valid', 'bad_action');
          checkShape(input);
          record(plugin, 'plugin', input.action, 'ok', {
            target: input.target ?? null,
            details: input.details ?? null,
          });
          return { recorded: true };
        }
        case 'plugins': {
          if (args.length !== 1 || !args[0] || typeof args[0] !== 'object')
            throw bad('plugins.call takes one input object', 'bad_shape');
          const { plugin: callee, service, input = null } = args[0];
          if (typeof callee !== 'string' || typeof service !== 'string')
            throw bad('plugin and service must be strings', 'bad_shape');
          const deps = target.manifest.dependencies ?? [];
          if (!deps.some((item) => item.plugin === callee)) {
            throw new HostError('capability_denied', `plugin ${callee} is not listed in dependencies`, {
              plugin: callee,
              service,
            });
          }
          const calleeEntry = entry(callee);
          const declared = (calleeEntry.manifest.services ?? []).find((item) => item.name === service);
          if (!declared) {
            throw new HostError('not_found', `service ${service} is not declared by ${callee}`, {
              plugin: callee,
              service,
            });
          }
          checkShape(input);
          return nestedCall(() => runHandler(callee, declared.handler, input));
        }
        case 'slots': {
          if (args.length !== 1 || !args[0] || typeof args[0] !== 'object')
            throw bad('slots.call takes one input object', 'bad_shape');
          const { slot, handler, input = null, provider } = args[0];
          if (typeof slot !== 'string' || typeof handler !== 'string')
            throw bad('slot and handler must be strings', 'bad_shape');
          const registry = SLOT_BY_NAME.get(slot);
          if (!registry) throw new HostError('not_found', `slot ${slot} is not in the registry`, { slot });
          const key = claimKey(slot, undefined);
          let providerName = provider;
          if (registry.mode === 'multi' || registry.mode === 'fan-out') {
            if (typeof providerName !== 'string' || providerName === '') {
              throw bad(`slot ${slot} is ${registry.mode} and needs a provider`, 'provider_required');
            }
            const holders = multiClaims.get(key) ?? new Set();
            if (!holders.has(providerName)) {
              throw new HostError('not_found', `plugin ${providerName} does not claim slot ${slot}`, {
                slot,
                provider: providerName,
              });
            }
          } else {
            // Exclusive claims may carry a scope_value. A channel-scoped slot (notification) routes on
            // input.channel: the exact claim first, then the unscoped one, never a claim for another channel.
            // Other slots match any claim for the slot name, the same way the runtime claimants() helper does.
            const channel =
              registry.scope === 'channel' && typeof input?.channel === 'string' ? input.channel : undefined;
            let holder;
            if (channel !== undefined) {
              const exact = claims.get(claimKey(slot, channel));
              const unscoped = claims.get(key);
              holder = providerName !== undefined && providerName === unscoped ? unscoped : (exact ?? unscoped);
            } else {
              const holders = [...claims].filter(([claim]) => claim.startsWith(`${slot}|`)).map(([, name]) => name);
              holder =
                providerName !== undefined && holders.includes(providerName)
                  ? providerName
                  : (claims.get(key) ?? holders[0]);
            }
            if (providerName !== undefined && providerName !== holder) {
              throw new HostError('not_found', `plugin ${String(providerName)} does not claim slot ${slot}`, {
                slot,
                provider: providerName,
              });
            }
            providerName = holder;
            if (!providerName) throw new HostError('not_found', `no plugin claims slot ${slot}`, { slot });
          }
          checkShape(input);
          return nestedCall(() => runHandler(providerName, handler, input));
        }
        case 'states': {
          const collect = (dimension) => {
            const names = new Set();
            /** @type {{ from: string, to: string }[]} */
            const transitions = [];
            const seen = new Set();
            for (const [name, item] of plugins) {
              if (guard.isOpen(name)) continue;
              const machine = item.manifest.states?.[dimension];
              if (!machine) continue;
              for (const state of machine.add ?? []) names.add(state);
              for (const pair of machine.transitions ?? []) {
                const pairKey = `${pair.from}\0${pair.to}`;
                if (seen.has(pairKey)) continue;
                seen.add(pairKey);
                transitions.push({ from: pair.from, to: pair.to });
              }
            }
            transitions.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
            return { states: [...names].sort(), transitions };
          };
          if (method === 'list') {
            const dimension = args[0];
            if (typeof dimension !== 'string' || !DIMENSION_RE.test(dimension))
              throw bad('dimension is not a valid name', 'bad_dimension');
            return collect(dimension);
          }
          if (method === 'check') {
            if (args.length !== 1 || args[0] === null || typeof args[0] !== 'object' || Array.isArray(args[0]))
              throw bad('states.check takes one input object', 'bad_shape');
            const { dimension, from, to } = args[0];
            if (typeof dimension !== 'string' || !DIMENSION_RE.test(dimension))
              throw bad('dimension is not a valid name', 'bad_dimension');
            if (typeof from !== 'string' || !STATE_RE.test(from) || typeof to !== 'string' || !STATE_RE.test(to))
              throw bad('from and to must be valid state names', 'bad_state');
            const { states, transitions } = collect(dimension);
            const known = new Set(states);
            const allowed = [
              ...new Set(transitions.filter((pair) => pair.from === from).map((pair) => pair.to)),
            ].sort();
            if (known.has(from) && known.has(to) && transitions.some((pair) => pair.from === from && pair.to === to))
              return { allowed: true };
            throw new HostError('conflict', `transition from ${from} to ${to} is not allowed`, {
              from,
              to,
              allowed,
            });
          }
          throw new HostError('unknown_method', `method states.${method} does not exist`);
        }
        default: {
          const [key, options = {}] = args;
          if (typeof key !== 'string') throw bad('key must be a string', 'bad_key');
          const text = translations.get(`${plugin}|${options.locale ?? 'en'}`)?.[key] ?? key;
          return text.replace(/\{([a-z_]+)\}/g, (whole, name) =>
            options.vars?.[name] === undefined ? whole : String(options.vars[name]),
          );
        }
      }
    },
  };
  return host;
}
