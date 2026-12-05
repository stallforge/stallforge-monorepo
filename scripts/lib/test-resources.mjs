// Node built-ins only. Published packages never import this file; the plugin test kit has its own copy with the same names.
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * @param {string} variable
 * @param {number} fallback
 */
function cap(variable, fallback) {
  const raw = process.env[variable];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${variable} must be a positive integer, got "${raw}"`);
  return value;
}

/**
 * @param {{ name: string, logRoot?: string }} options
 */
export function createRun({ name, logRoot = '.test-logs' }) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name ?? ''))
    throw new Error('run name must be lowercase letters, digits and single dashes');
  const runId = `${name}-${randomBytes(4).toString('hex')}`;
  const label = `stallforge-test=${runId}`;
  const namePrefix = `sft-${runId}-`;
  const logDir = resolve(logRoot, runId);
  const logFile = join(logDir, 'run.log');
  /** @type {{ container: number, suite: number }} */
  const limits = { container: cap('STALLFORGE_TEST_MAX_CONTAINERS', 2), suite: cap('STALLFORGE_TEST_MAX_SUITES', 4) };
  /** @type {Map<string, { kind: string, id: string, name: string, cleanup: () => unknown }>} */
  const live = new Map();
  let created = 0;
  let removed = 0;
  mkdirSync(logDir, { recursive: true });

  /**
   * @param {string} level
   * @param {string} message
   * @param {Record<string, unknown>} [fields]
   */
  function log(level, message, fields) {
    const extra = fields === undefined ? '' : ` ${JSON.stringify(fields)}`;
    const line = `${new Date().toISOString()} ${String(level).toUpperCase()} [${runId}] ${message}${extra}\n`;
    process.stdout.write(line);
    appendFileSync(logFile, line);
  }

  // Register BEFORE creating the resource, with its planned name; cleanup must tolerate a resource never created.
  /**
   * @param {{ kind: string, id: string, name: string, cleanup: () => unknown }} resource
   */
  function register({ kind, id, name: resourceName, cleanup }) {
    if (typeof cleanup !== 'function') throw new Error('register needs a cleanup function');
    if (live.has(id)) throw new Error(`resource ${id} is already registered`);
    const inUse = [...live.values()].filter((resource) => resource.kind === kind).length;
    if (kind in limits && inUse >= limits[/** @type {'container' | 'suite'} */ (kind)]) {
      throw new Error(`${kind} cap reached (${limits[/** @type {'container' | 'suite'} */ (kind)]})`);
    }
    live.set(id, { kind, id, name: resourceName, cleanup });
    created += 1;
    log('info', 'resource registered', { kind, id, name: resourceName });
  }

  /** @param {string} id */
  function unregister(id) {
    if (live.delete(id)) removed += 1;
  }

  /**
   * @param {string} what
   * @param {number} timeoutMs
   * @param {() => unknown} fn
   */
  async function wait(what, timeoutMs, fn) {
    log('info', `waiting for ${what}`, { timeoutMs });
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() >= deadline) {
        log('error', `timeout waiting for ${what}`, { timeoutMs });
        throw new Error(`timeout after ${timeoutMs} ms waiting for ${what}`);
      }
      await new Promise((done) => setTimeout(done, 50));
    }
  }

  async function cleanupAll() {
    for (const resource of [...live.values()].reverse()) {
      try {
        await resource.cleanup();
        live.delete(resource.id);
        removed += 1;
        log('info', 'resource removed', { kind: resource.kind, id: resource.id });
      } catch (error) {
        log('error', 'cleanup failed', { kind: resource.kind, id: resource.id, error: String(error) });
      }
    }
  }

  function summary() {
    log('info', `resources: created=${created} removed=${removed} remaining=${live.size}`);
    log('info', `log file: ${logFile}`);
    return { created, removed, remaining: live.size };
  }

  function leakCheck() {
    for (const resource of live.values()) log('error', 'leaked resource', { kind: resource.kind, id: resource.id });
    if (live.size > 0) throw new Error(`leak check failed: ${live.size} resource(s) remain`);
    log('info', 'leak check passed');
    return { remaining: 0 };
  }

  function installSignalHandlers() {
    /** @type {Array<[NodeJS.Signals, () => void]>} */
    const handlers = [/** @type {const} */ (['SIGINT', 130]), /** @type {const} */ (['SIGTERM', 143])].map(
      ([signal, code]) => {
        const handler = () => {
          void (async () => {
            log('warn', `received ${signal}, cleaning up`);
            await cleanupAll();
            summary();
            process.exit(code);
          })();
        };
        process.once(signal, handler);
        return /** @type {[NodeJS.Signals, () => void]} */ ([signal, handler]);
      },
    );
    return () => {
      for (const [signal, handler] of handlers) process.off(signal, handler);
    };
  }

  log('info', `run started, log file: ${logFile}`, { label, namePrefix });
  return {
    runId,
    label,
    namePrefix,
    logDir,
    logFile,
    log,
    register,
    unregister,
    wait,
    cleanupAll,
    installSignalHandlers,
    summary,
    leakCheck,
  };
}
