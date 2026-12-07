// Thin HTTP client for settings, tenants, stores and number series. Tokens and secrets come from files or stdin only.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { loadConfig } from '../config/index.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';

const USAGE = `usage: admin <verb> ... --token-file <path> [--url <base>]
  admin settings list <owner> [--tenant-id T] [--store-id S]
  admin settings set <owner> <key> <value> [--tenant-id T] [--store-id S]
  admin settings set-secret <owner> <key> (--from-file <path> | --stdin)
  admin series list [--tenant-id T] [--store-id S]
  admin series define <name> --pad N --start N [--prefix P] [--year] [--tenant-wide]
  admin tenant list
  admin tenant create <name> [--store-name N] [--time-zone Z]
  admin store create <tenant_id> <name> [--time-zone Z]
`;

const TOKEN = /^[A-Za-z0-9._~+/=-]{8,512}$/;

const VERBS = {
  'settings list': (a) => ({ method: 'GET', path: `/api/settings/${a.owner}${a.scopeQuery}` }),
  'settings set': (a) => ({
    method: 'PUT',
    path: `/api/settings/${a.owner}/${a.key}`,
    body: { value: parseValue(a.value), ...a.scopeBody },
  }),
  'settings set-secret': (a) => ({
    method: 'PUT',
    path: `/api/settings/${a.owner}/${a.key}`,
    body: { value: a.secret },
  }),
  'series list': (a) => ({ method: 'GET', path: `/api/numbers/series${a.scopeQuery}` }),
  'series define': (a) => ({
    method: 'POST',
    path: '/api/numbers/series',
    body: {
      name: a.name,
      prefix: a.prefix ?? '',
      include_year: a.year === true,
      pad_width: a.pad,
      start: a.start,
      scope_level: a.tenantWide ? 'tenant' : 'store',
      ...a.scopeBody,
    },
  }),
  'tenant list': () => ({ method: 'GET', path: '/api/tenants' }),
  'tenant create': (a) => ({
    method: 'POST',
    path: '/api/tenants',
    body: {
      name: a.name,
      ...(a.storeName ? { store_name: a.storeName } : {}),
      ...(a.timeZone ? { time_zone: a.timeZone } : {}),
    },
  }),
  'store create': (a) => ({
    method: 'POST',
    path: `/api/tenants/${a.tenantId}/stores`,
    body: { name: a.name, ...(a.timeZone ? { time_zone: a.timeZone } : {}) },
  }),
};

function parseValue(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function takeFlags(args) {
  const flags = {
    tokenFile: null,
    url: null,
    fromFile: null,
    stdin: false,
    prefix: null,
    pad: null,
    start: null,
    year: false,
    tenantWide: false,
    storeName: null,
    timeZone: null,
    tenantId: null,
    storeId: null,
  };
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--token') return { error: 'use --token-file <path>; secrets must not appear on the command line' };
    if (arg === '--stdin') {
      flags.stdin = true;
      continue;
    }
    if (arg === '--year') {
      flags.year = true;
      continue;
    }
    if (arg === '--tenant-wide') {
      flags.tenantWide = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) {
      return { error: `missing value for ${arg}` };
    }
    i += 1;
    if (arg === '--token-file') flags.tokenFile = value;
    else if (arg === '--url') flags.url = value;
    else if (arg === '--from-file') flags.fromFile = value;
    else if (arg === '--prefix') flags.prefix = value;
    else if (arg === '--pad') flags.pad = Number(value);
    else if (arg === '--start') flags.start = Number(value);
    else if (arg === '--store-name') flags.storeName = value;
    else if (arg === '--time-zone') flags.timeZone = value;
    else if (arg === '--tenant-id') flags.tenantId = value;
    else if (arg === '--store-id') flags.storeId = value;
    else return { error: `unknown flag ${arg}` };
  }
  return { flags, positionals };
}

function baseUrl(flags, env) {
  if (flags.url) return flags.url.replace(/\/$/, '');
  const config = loadConfig(env);
  if (config.publicUrl) return String(config.publicUrl).replace(/\/$/, '');
  return `http://${config.host}:${config.port}`;
}

function scopeParts(flags) {
  const query = new URLSearchParams();
  const body = {};
  if (flags.tenantId) {
    query.set('tenant_id', flags.tenantId);
    body.tenant_id = flags.tenantId;
  }
  if (flags.storeId) {
    query.set('store_id', flags.storeId);
    body.store_id = flags.storeId;
  }
  const text = query.toString();
  return { scopeQuery: text ? `?${text}` : '', scopeBody: body };
}

function parseArgs(argv) {
  const taken = takeFlags(argv);
  if (taken.error) return { error: taken.error };
  const { flags, positionals } = taken;
  if (flags.tokenFile === null) return { error: 'missing --token-file <path>' };

  const [a, b, c, d] = positionals;
  let verb = null;
  /** @type {Record<string, any>} */
  let args = { ...scopeParts(flags) };

  if (a === 'settings' && b === 'list' && c) {
    verb = 'settings list';
    args = { ...args, owner: c };
  } else if (a === 'settings' && b === 'set' && c && d !== undefined && positionals[4] !== undefined) {
    verb = 'settings set';
    args = { ...args, owner: c, key: d, value: positionals[4] };
  } else if (a === 'settings' && b === 'set-secret' && c && d) {
    verb = 'settings set-secret';
    args = { ...args, owner: c, key: d };
  } else if (a === 'series' && b === 'list') {
    verb = 'series list';
  } else if (a === 'series' && b === 'define' && c) {
    if (!Number.isInteger(flags.pad) || !Number.isInteger(flags.start)) {
      return { error: 'series define needs --pad N and --start N' };
    }
    verb = 'series define';
    args = {
      ...args,
      name: c,
      prefix: flags.prefix,
      pad: flags.pad,
      start: flags.start,
      year: flags.year,
      tenantWide: flags.tenantWide,
    };
  } else if (a === 'tenant' && b === 'list') {
    verb = 'tenant list';
  } else if (a === 'tenant' && b === 'create' && c) {
    verb = 'tenant create';
    args = { ...args, name: c, storeName: flags.storeName, timeZone: flags.timeZone };
  } else if (a === 'store' && b === 'create' && c && d) {
    verb = 'store create';
    args = { ...args, tenantId: c, name: d, timeZone: flags.timeZone };
  } else {
    return { error: 'unknown verb' };
  }

  return { verb, args, flags };
}

function readSecret(flags, readFile, stdinText) {
  if (flags.fromFile && flags.stdin) return { error: 'use only one of --from-file or --stdin' };
  if (flags.fromFile) {
    const raw = readFile(flags.fromFile, 'utf8');
    return { secret: String(raw).replace(/\n$/, '') };
  }
  if (flags.stdin) return { secret: String(stdinText ?? '').replace(/\n$/, '') };
  return { error: 'set-secret needs --from-file <path> or --stdin' };
}

export async function admin({
  argv,
  env,
  stdout,
  stderr,
  fetchImpl = fetch,
  readFile = fs.readFileSync,
  stdinText = null,
}) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr.write(`${parsed.error}\n${USAGE}`);
    return EXIT.config;
  }
  const { verb, args, flags } = parsed;
  let token;
  try {
    token = String(readFile(flags.tokenFile, 'utf8')).trim();
  } catch {
    stderr.write(`could not read token file ${flags.tokenFile}\n`);
    return EXIT.config;
  }
  if (!TOKEN.test(token)) {
    stderr.write('the token file must hold one bearer token of 8 to 512 allowed characters\n');
    return EXIT.config;
  }
  if (verb === 'settings set-secret') {
    const secret = readSecret(flags, readFile, stdinText);
    if (secret.error) {
      stderr.write(`${secret.error}\n${USAGE}`);
      return EXIT.config;
    }
    args.secret = secret.secret;
  }

  const request = VERBS[verb](args);
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
  const init = { method: request.method, headers };
  if (request.body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['idempotency-key'] = crypto.randomUUID();
    init.body = JSON.stringify(request.body);
  }
  const response = await fetchImpl(`${baseUrl(flags, env)}${request.path}`, init);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (response.status < 200 || response.status >= 300) {
    const code = json?.error?.code ?? 'request_failed';
    const message = json?.error?.message ?? text.slice(0, 300) ?? response.statusText;
    stderr.write(`${code}: ${message}\n`);
    return EXIT.failure;
  }
  stdout.write(`${JSON.stringify(json, null, 2)}\n`);
  return EXIT.ok;
}
