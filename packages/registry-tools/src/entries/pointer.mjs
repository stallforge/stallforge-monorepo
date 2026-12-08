// Source pointer files: one plugin name, many pinned versions. Closed schema by hand.
const FORMAT = 1;
const MAX_VERSIONS = 200;
const MAX_STRING = 300;
const HOSTS = new Set(['github.com', 'gitlab.com', 'codeberg.org']);
const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TAG = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const CLOSED = new Set(['format', 'name', 'repository', 'versions']);
const VERSION_CLOSED = new Set(['version', 'tag', 'commit', 'path']);

function fail(errors) {
  return { ok: false, pointer: null, errors };
}

function asString(value, field, errors, { max = MAX_STRING } = {}) {
  if (typeof value !== 'string' || value.length === 0) {
    errors.push(`${field}: must be a non-empty string`);
    return null;
  }
  if (value.length > max) {
    errors.push(`${field}: is longer than ${max} characters`);
    return null;
  }
  return value;
}

function checkPath(rel, errors) {
  if (rel === undefined) return undefined;
  if (typeof rel !== 'string' || rel.length === 0) {
    errors.push('/versions/path: must be a non-empty string when set');
    return null;
  }
  if (rel.startsWith('/') || rel.includes('..') || rel.includes('\\') || rel.includes('//')) {
    errors.push('/versions/path: must be a relative folder with no ".." or leading slash');
    return null;
  }
  if (rel.length > 200) {
    errors.push('/versions/path: is longer than 200 characters');
    return null;
  }
  return rel;
}

function checkRepository(url, errors) {
  const text = asString(url, '/repository', errors);
  if (text === null) return null;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    errors.push('/repository: must be an https URL');
    return null;
  }
  if (parsed.protocol !== 'https:') {
    errors.push('/repository: must use https');
    return null;
  }
  if (!HOSTS.has(parsed.hostname)) {
    errors.push(`/repository: host must be one of ${[...HOSTS].join(', ')}`);
    return null;
  }
  if (parsed.username || parsed.password) {
    errors.push('/repository: must not carry credentials');
    return null;
  }
  return text;
}

export function parsePointer(bytes) {
  if (bytes == null) return fail(['/: missing bytes']);
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buffer.length > 1024 * 1024) return fail(['/: pointer is larger than 1 MiB']);
  let value;
  try {
    value = JSON.parse(buffer.toString('utf8'));
  } catch {
    return fail(['/: not valid JSON']);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(['/: must be an object']);
  }
  const errors = [];
  for (const key of Object.keys(value)) {
    if (!CLOSED.has(key)) errors.push(`/: unknown field "${key}" is not allowed`);
  }
  if (value.format !== FORMAT) errors.push('/format: must equal 1');
  const name = asString(value.name, '/name', errors, { max: 63 });
  if (name !== null && !NAME.test(name)) errors.push('/name: must be a lower-case plugin name');
  const repository = checkRepository(value.repository, errors);
  if (!Array.isArray(value.versions)) {
    errors.push('/versions: must be an array');
    return fail(errors);
  }
  if (value.versions.length === 0) errors.push('/versions: needs at least one version');
  if (value.versions.length > MAX_VERSIONS) {
    errors.push(`/versions: has more than ${MAX_VERSIONS} items`);
  }
  const versions = [];
  const seen = new Set();
  for (const [index, row] of value.versions.entries()) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      errors.push(`/versions/${index}: must be an object`);
      continue;
    }
    for (const key of Object.keys(row)) {
      if (!VERSION_CLOSED.has(key)) {
        errors.push(`/versions/${index}: unknown field "${key}" is not allowed`);
      }
    }
    const version = asString(row.version, `/versions/${index}/version`, errors, { max: 64 });
    if (version !== null && !SEMVER.test(version)) {
      errors.push(`/versions/${index}/version: must be a semantic version`);
    }
    const tag = asString(row.tag, `/versions/${index}/tag`, errors, { max: 100 });
    if (tag !== null && !TAG.test(tag)) {
      errors.push(`/versions/${index}/tag: does not match the required pattern`);
    }
    const commit = asString(row.commit, `/versions/${index}/commit`, errors, { max: 40 });
    if (commit !== null && !COMMIT.test(commit)) {
      errors.push(`/versions/${index}/commit: must be 40 lower-case hex characters`);
    }
    const rel = checkPath(row.path, errors);
    if (version !== null) {
      if (seen.has(version)) errors.push(`/versions/${index}: duplicate version ${version}`);
      else seen.add(version);
    }
    if (version && tag && commit && (row.path === undefined || rel)) {
      versions.push({ version, tag, commit, ...(rel ? { path: rel } : {}) });
    }
  }
  if (errors.length > 0) return fail(errors);
  return {
    ok: true,
    pointer: { format: FORMAT, name, repository, versions },
    errors: [],
  };
}
