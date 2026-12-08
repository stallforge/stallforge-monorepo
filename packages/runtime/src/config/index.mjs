// Reads and validates every setting from the environment (secrets may come from a mounted file).
// All problems are reported at once, each naming the variable and the broken rule. Secret values never appear in a message.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { brand } from '#contracts/brand';
import { SETTINGS } from './schema.mjs';

const upper = (text) =>
  String(text)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');

export function envPrefix(value = brand) {
  return upper(value.slug);
}

export function envName(suffix, value = brand) {
  return `${envPrefix(value)}_${suffix}`;
}

// Two plugin or key names can collapse to the same variable name; the caller must refuse such a pair.
export function pluginSecretEnvName(plugin, key, value = brand) {
  return envName(`SECRET_${upper(plugin)}_${upper(key)}`, value);
}

export class ConfigError extends Error {
  constructor(problems) {
    super(`configuration is not valid:\n${problems.map((item) => `  ${item.variable}: ${item.rule}`).join('\n')}`);
    this.name = 'ConfigError';
    this.code = 'config_invalid';
    this.problems = problems;
  }
}

const defaultRead = (file) => fs.readFileSync(file, 'utf8');

// Returns { value, source } or { value: null, source: null }, plus { problem } when the setting is misused.
export function readEnvValue(env, name, { readFile = defaultRead } = {}) {
  const direct = env[name];
  const file = env[`${name}_FILE`];
  const hasDirect = direct !== undefined && direct !== '';
  const hasFile = file !== undefined && file !== '';
  if (hasDirect && hasFile) return { value: null, source: null, problem: `set ${name} or ${name}_FILE, not both` };
  if (hasFile) {
    let text;
    try {
      text = readFile(file);
    } catch (error) {
      return { value: null, source: null, problem: `${name}_FILE could not be read (${error?.code ?? 'error'})` };
    }
    const value = String(text).replace(/\r?\n$/, '');
    if (value === '') return { value: null, source: null, problem: `${name}_FILE is empty` };
    return { value, source: 'file' };
  }
  if (hasDirect) return { value: direct, source: 'env' };
  return { value: null, source: null };
}

export function derivePaths(dataDir) {
  const dir = path.resolve(dataDir);
  return Object.freeze({
    dataDir: dir,
    systemDb: path.join(dir, 'system.db'),
    plugins: path.join(dir, 'plugins'),
    pluginList: path.join(dir, 'plugins.json'),
    uploads: path.join(dir, 'uploads'),
    masterKeyFile: path.join(dir, 'master.key'),
  });
}

function parseValue(setting, raw) {
  switch (setting.kind) {
    case 'path':
      return raw.length <= 4096 && !raw.includes('\0')
        ? { value: raw }
        : { problem: 'must be a path of at most 4096 characters' };
    case 'host':
      return /^[A-Za-z0-9._:[\]-]{1,255}$/.test(raw)
        ? { value: raw }
        : { problem: 'must be a host name or an address' };
    case 'int': {
      const rule = `must be a whole number from ${setting.min} to ${setting.max}`;
      if (!/^-?\d{1,9}$/.test(raw)) return { problem: rule };
      const value = Number(raw);
      return value >= setting.min && value <= setting.max ? { value } : { problem: rule };
    }
    case 'url': {
      let url;
      try {
        url = new URL(raw);
      } catch {
        return { problem: 'must be an http or https URL' };
      }
      if (!['http:', 'https:'].includes(url.protocol) || url.username !== '' || url.password !== '') {
        return { problem: 'must be an http or https URL without credentials' };
      }
      return { value: url.href.replace(/\/$/, '') };
    }
    case 'enum':
      return setting.values.includes(raw) ? { value: raw } : { problem: `must be one of ${setting.values.join(', ')}` };
    case 'email':
      return raw.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(raw)
        ? { value: raw }
        : { problem: 'must look like name@host' };
    case 'secret':
      return raw.length <= 8192 ? { value: raw } : { problem: 'is longer than 8192 characters' };
    case 'bool':
      return raw === 'true' || raw === 'false' ? { value: raw === 'true' } : { problem: 'must be true or false' };
    case 'origins': {
      const parts = raw.split(',').map((entry) => entry.trim());
      if (parts.some((entry) => entry === '')) {
        return { problem: 'must be a comma-separated list of origins with no empty entries' };
      }
      if (parts.length > 20) {
        return { problem: 'must list at most 20 origins' };
      }
      const values = [];
      for (const entry of parts) {
        const parsed = parseAdminOrigin(entry);
        if (parsed.problem) return { problem: parsed.problem };
        values.push(parsed.value);
      }
      return { value: Object.freeze(values) };
    }
    case 'cidrs': {
      const parts = raw
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '');
      if (parts.length === 0 || parts.length > 32) {
        return { problem: 'must list 1 to 32 addresses or ranges separated by commas' };
      }
      for (const part of parts) {
        const [address, bits, extra] = part.split('/');
        const family = net.isIPv4(address) ? 4 : net.isIPv6(address) ? 6 : 0;
        if (family === 0 || extra !== undefined) {
          return { problem: `"${part}" is not an address or a range such as 203.0.113.0/24` };
        }
        if (bits !== undefined) {
          if (!/^\d{1,3}$/.test(bits) || Number(bits) > (family === 4 ? 32 : 128)) {
            return { problem: `"${part}" has a prefix length outside the range of its address family` };
          }
          if (Number(bits) === 0) {
            return { problem: `"${part}" trusts every address; list the ranges of your proxy` };
          }
        }
      }
      return { value: Object.freeze(parts) };
    }
    case 'pattern': {
      if (typeof setting.pattern !== 'string' || setting.pattern === '') {
        throw new Error(`pattern setting ${setting.key} needs a pattern`);
      }
      const re = new RegExp(setting.pattern);
      return re.test(raw) ? { value: raw } : { problem: `must match ${setting.pattern}` };
    }
    default:
      throw new Error(`unknown setting kind ${setting.kind}`);
  }
}

function hostnameOf(host) {
  const value = host.toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? value.slice(1) : value.slice(1, end);
  }
  const colon = value.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(value.slice(colon + 1))) return value.slice(0, colon);
  return value;
}

function isLoopbackHost(host) {
  const name = hostnameOf(host);
  return name === 'localhost' || name === '127.0.0.1' || name === '::1' || name.endsWith('.localhost');
}

function parseAdminOrigin(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw === 'null' || /[\r\n]/.test(raw)) {
    return { problem: 'must be an http or https origin without a path or query' };
  }
  const match = /^(https?):\/\/([^/?#]+)$/i.exec(raw.trim());
  if (match === null) {
    return { problem: 'must be an http or https origin without a path or query' };
  }
  const scheme = match[1].toLowerCase();
  const host = match[2].toLowerCase();
  if (host.length === 0 || host.length > 255) {
    return { problem: 'must be an http or https origin without a path or query' };
  }
  if (scheme === 'http' && !isLoopbackHost(host)) {
    return { problem: 'http origins are only allowed for loopback hosts' };
  }
  return { value: `${scheme}://${host}` };
}

export function loadConfig(env = process.env, options = {}) {
  const prefix = envPrefix(options.brand);
  const problems = [];
  const values = {};
  const sources = {};
  const known = new Set();
  for (const setting of SETTINGS) {
    const name = envName(setting.name, options.brand);
    known.add(name);
    let raw = null;
    let source = 'default';
    if (setting.kind === 'secret') {
      known.add(`${name}_FILE`);
      const found = readEnvValue(env, name, options);
      if (found.problem) {
        problems.push({ variable: name, rule: found.problem });
        continue;
      }
      raw = found.value;
      if (raw !== null) source = found.source;
    } else if (env[name] !== undefined && env[name] !== '') {
      raw = env[name];
      source = 'env';
    }
    if (raw === null) {
      values[setting.key] = setting.default;
      sources[setting.key] = 'default';
      continue;
    }
    const parsed = parseValue(setting, raw);
    if (parsed.problem) {
      problems.push({ variable: name, rule: parsed.problem });
    } else {
      values[setting.key] = parsed.value;
      sources[setting.key] = source;
    }
  }
  for (const variable of Object.keys(env)) {
    if (!variable.startsWith(`${prefix}_`) || known.has(variable) || variable.startsWith(`${prefix}_SECRET_`)) continue;
    problems.push({ variable, rule: 'is not a known setting; check the spelling against the configuration document' });
  }
  if (problems.length > 0) throw new ConfigError(problems);
  const dataDir = path.resolve(values.dataDir);
  return Object.freeze({ ...values, dataDir, paths: derivePaths(dataDir), prefix, sources: Object.freeze(sources) });
}

// Safe to log: secrets appear only as the names of the settings that are present or absent.
export function summarizeConfig(config) {
  const out = { present: [], absent: [] };
  for (const setting of SETTINGS) {
    if (setting.kind === 'secret') (config[setting.key] === null ? out.absent : out.present).push(setting.key);
    else out[setting.key] = config[setting.key];
  }
  return out;
}
