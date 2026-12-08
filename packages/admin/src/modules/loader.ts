import { MODULE_LOAD_TIMEOUT_MS } from '../brand/limits.ts';

export type LoadError = 'blocked' | 'timeout' | 'network' | 'shape';
export type LoadResult =
  | { ok: true; module: { default: { mount: (container: unknown, host: unknown) => unknown } } }
  | { ok: false; error: LoadError };
export type Importer = (url: string) => Promise<unknown>;

const PLUGIN = /^[a-z][a-z0-9-]{0,40}$/;
const HASH = /^[0-9a-f]{64}$/;

/** The only address a module may come from: the API base, the fixed route, the plugin name and the hash. */
export function moduleUrl(apiBase: string, plugin: string, hash: string): string | null {
  if (!PLUGIN.test(plugin) || !HASH.test(hash)) return null;
  return `${apiBase.replace(/\/+$/, '')}/api/admin/modules/${plugin}/${hash}`;
}

export async function loadModule(
  input: { apiBase: string; url: string; plugin: string; hash: string },
  importer: Importer,
  timeoutMs = MODULE_LOAD_TIMEOUT_MS,
): Promise<LoadResult> {
  if (moduleUrl(input.apiBase, input.plugin, input.hash) !== input.url) return { ok: false, error: 'blocked' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const loaded = await Promise.race([importer(input.url), timeout]);
    if (loaded === 'timeout') return { ok: false, error: 'timeout' };
    const value = (loaded as { default?: { mount?: unknown } } | null)?.default;
    if (typeof value !== 'object' || value === null || typeof value.mount !== 'function') {
      return { ok: false, error: 'shape' };
    }
    return { ok: true, module: loaded as Extract<LoadResult, { ok: true }>['module'] };
  } catch (error) {
    return { ok: false, error: error instanceof SyntaxError ? 'shape' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export type Running =
  | { state: 'mounted'; unmount: () => void }
  | { state: 'failed'; reason: 'throw' | 'timeout' | 'shape' };

/** Mount with a timeout. A failure leaves nothing mounted; `unmount` runs once, swallows its own errors and is safe to call again. */
export async function startModule(
  module: Extract<LoadResult, { ok: true }>['module'],
  container: unknown,
  host: unknown,
  timeoutMs = MODULE_LOAD_TIMEOUT_MS,
): Promise<Running> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const result = await Promise.race([Promise.resolve().then(() => module.default.mount(container, host)), timeout]);
    if (result === 'timeout') return { state: 'failed', reason: 'timeout' };
    if (
      result !== undefined &&
      result !== null &&
      !(typeof result === 'object' && typeof (result as { unmount?: unknown }).unmount === 'function')
    ) {
      return { state: 'failed', reason: 'shape' };
    }
    const inner = result as { unmount?: () => unknown } | undefined | null;
    let done = false;
    return {
      state: 'mounted',
      unmount() {
        if (done) return;
        done = true;
        try {
          void Promise.resolve(inner?.unmount?.()).catch(() => undefined);
        } catch {
          /* a module that throws while leaving must not stop navigation */
        }
      },
    };
  } catch {
    return { state: 'failed', reason: 'throw' };
  } finally {
    clearTimeout(timer);
  }
}
