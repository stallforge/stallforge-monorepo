// Registry index and certificate parsers, canonical bytes, and bundle path rules.
import fs from 'node:fs';
import AjvModule from 'ajv/dist/2020.js';

const Ajv2020 = AjvModule.default ?? AjvModule;
const readJson = (relative) => JSON.parse(fs.readFileSync(new URL(relative, import.meta.url), 'utf8'));

export const INDEX_SCHEMA = readJson('../../schemas/registry-index.schema.json');
export const SIGNING_KEY_SCHEMA = readJson('../../schemas/registry-signing-key.schema.json');

export const LIMITS = Object.freeze({
  indexBytes: 5 * 1024 * 1024,
  maxFiles: 64,
  maxFileBytes: 4 * 1024 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
});

const EXTENSIONS = Object.freeze(['.mjs', '.json', '.md', '.txt']);
const FORBIDDEN_NAMES = Object.freeze(['package.json', 'package-lock.json']);
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const PATH_PATTERN = /^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/)*[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:mjs|json|md|txt)$/;

export const FILE_RULES = Object.freeze({
  maxFiles: LIMITS.maxFiles,
  maxFileBytes: LIMITS.maxFileBytes,
  maxTotalBytes: LIMITS.maxTotalBytes,
  pattern: PATH_PATTERN,
  extensions: EXTENSIONS,
  forbiddenNames: FORBIDDEN_NAMES,
});

const DAY_MS = 86_400_000;
const CERT_MAX_DAYS = 100;
const MAX_ERRORS = 20;

const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
const validateIndexSchema = ajv.compile(INDEX_SCHEMA);
const validateCertSchema = ajv.compile(SIGNING_KEY_SCHEMA);

function pointerErrors(errors) {
  const out = [];
  for (const error of errors ?? []) {
    if (out.length >= MAX_ERRORS) break;
    const where = error.instancePath === '' ? '/' : error.instancePath;
    const p = error.params ?? {};
    let text;
    switch (error.keyword) {
      case 'required':
        text = `missing required field "${p.missingProperty}"`;
        break;
      case 'additionalProperties':
        text = `unknown field "${p.additionalProperty}" is not allowed`;
        break;
      case 'const':
        text = `must equal ${JSON.stringify(p.allowedValue)}`;
        break;
      case 'pattern':
        text = 'does not match the required pattern';
        break;
      case 'maxLength':
        text = `is longer than ${p.limit} characters`;
        break;
      case 'maxItems':
        text = `has more than ${p.limit} items`;
        break;
      default:
        text = error.message ?? error.keyword;
    }
    out.push(`${where}: ${text}`);
  }
  return out;
}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key]);
    return out;
  }
  return value;
}

export function canonicalIndexBytes(index) {
  return Buffer.from(`${JSON.stringify(sortValue(index), null, 2)}\n`, 'utf8');
}

export function checkFilePath(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 100) return false;
  if (filePath.includes('\\') || filePath.includes('//') || filePath.startsWith('/') || filePath.includes('..')) {
    return false;
  }
  const segments = filePath.split('/');
  if (segments.length > 5) return false;
  if (segments[0] === 'node_modules') return false;
  for (const segment of segments) {
    if (segment === '' || segment.startsWith('.') || !SEGMENT.test(segment)) return false;
  }
  const base = segments[segments.length - 1];
  if (FORBIDDEN_NAMES.includes(base)) return false;
  if (!EXTENSIONS.some((ext) => base.endsWith(ext))) return false;
  return PATH_PATTERN.test(filePath);
}

function duplicatePluginKeys(plugins) {
  const seen = new Map();
  const errors = [];
  for (const [index, entry] of plugins.entries()) {
    const key = `${entry.name}@${entry.version}`;
    if (seen.has(key)) {
      errors.push(`/plugins/${index}: duplicate name+version "${key}" already at /plugins/${seen.get(key)}`);
    } else {
      seen.set(key, index);
    }
  }
  return errors;
}

function filePathErrors(plugins) {
  const errors = [];
  for (const [p, entry] of plugins.entries()) {
    for (const [f, file] of (entry.files ?? []).entries()) {
      if (!checkFilePath(file.path)) {
        errors.push(`/plugins/${p}/files/${f}/path: path is not allowed by the file rules`);
      }
    }
  }
  return errors;
}

export function parseIndex(bytes) {
  if (bytes == null) return { ok: false, errors: ['/: missing bytes'] };
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buffer.length > LIMITS.indexBytes) {
    return { ok: false, errors: [`/: index is ${buffer.length} bytes; the limit is ${LIMITS.indexBytes}`] };
  }
  let index;
  try {
    index = JSON.parse(buffer.toString('utf8'));
  } catch {
    return { ok: false, errors: ['/: not valid JSON'] };
  }
  if (!validateIndexSchema(index)) {
    return { ok: false, errors: pointerErrors(validateIndexSchema.errors) };
  }
  const extras = [...duplicatePluginKeys(index.plugins), ...filePathErrors(index.plugins)].slice(0, MAX_ERRORS);
  if (extras.length > 0) return { ok: false, errors: extras };
  return { ok: true, index };
}

export function parseCertificate(bytes) {
  if (bytes == null) return { ok: false, errors: ['/: missing bytes'] };
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  let cert;
  try {
    cert = JSON.parse(buffer.toString('utf8'));
  } catch {
    return { ok: false, errors: ['/: not valid JSON'] };
  }
  if (!validateCertSchema(cert)) {
    return { ok: false, errors: pointerErrors(validateCertSchema.errors) };
  }
  const start = Date.parse(cert.not_before);
  const end = Date.parse(cert.expires_at);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { ok: false, errors: ['/: not_before or expires_at is not a valid time'] };
  }
  if (start >= end) {
    return { ok: false, errors: ['/not_before: must be before expires_at'] };
  }
  if (end - start > CERT_MAX_DAYS * DAY_MS) {
    return { ok: false, errors: [`/expires_at: lifetime must be at most ${CERT_MAX_DAYS} days`] };
  }
  return { ok: true, cert };
}
