// Direct import of the hash-pinned database plugin bundle for boot, before the loader can read the plugin list.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { KernelError } from '../kernel/errors.mjs';
import { checkImagePin } from '../kernel/image-pins.mjs';

function sha256OfFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function resolveBundle(imageDir, plugin) {
  const dir = path.join(imageDir, plugin);
  const candidates = [
    path.join(dir, 'index.mjs'),
    ...fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name, 'index.mjs')),
  ];
  const found = candidates.find((file) => fs.existsSync(file));
  if (found === undefined) throw new KernelError('database_bundle_missing', `no bundle for ${plugin} under ${dir}`, 2);
  return found;
}

/**
 * @param {{ imageDir: string, pins?: Map<string, string> | null, plugin?: string }} input
 */
export async function createBootCall({ imageDir, pins = null, plugin = 'database-postgres' }) {
  if (typeof imageDir !== 'string' || imageDir === '') throw new TypeError('imageDir is required');
  const file = resolveBundle(imageDir, plugin);
  const sha256 = sha256OfFile(file);
  const pinError = checkImagePin(pins, { name: plugin, type: 'database', sha256 });
  if (pinError !== null) throw new KernelError('image_pin_mismatch', pinError, 2);
  const mod = await import(pathToFileURL(file).href);
  const handlers = mod.default?.handlers ?? mod.handlers;
  if (handlers === null || typeof handlers !== 'object') {
    throw new KernelError('database_bundle_invalid', `bundle ${plugin} has no handlers`, 2);
  }
  let closed = false;
  return {
    sha256,
    /**
     * @param {string} handler
     * @param {any} [input]
     * @param {any} [_options]
     */
    async call(handler, input = null, _options = {}) {
      if (closed) throw new KernelError('database_boot_closed', 'the boot database call is closed');
      const fn = handlers[handler];
      if (typeof fn !== 'function') {
        throw new KernelError('unknown_handler', `boot database call has no handler ${String(handler)}`);
      }
      return fn(input, { plugin });
    },
    async close() {
      closed = true;
      if (typeof handlers.dispose === 'function') await handlers.dispose();
    },
  };
}

/**
 * @param {{ call: Function, close?: Function, sha256?: string } | null} initial
 */
export function createLateBoundCall(initial) {
  /** @type {{ call: Function, close?: Function, sha256?: string } | null} */
  let current = initial;
  return {
    get sha256() {
      return current?.sha256 ?? null;
    },
    /**
     * @param {string} handler
     * @param {any} [input]
     * @param {any} [options]
     */
    async call(handler, input, options) {
      if (current === null) throw new KernelError('database_boot_unbound', 'no database call is bound yet');
      return current.call(handler, input, options);
    },
    /** @param {{ call: Function, close?: Function, sha256?: string } | null} next */
    bind(next) {
      const prior = current;
      current = next;
      // Drop the boot-time bundle instance so its pools do not outlive the swap to the loader.
      if (prior && prior !== next && typeof prior.close === 'function') {
        void Promise.resolve(prior.close()).catch(() => undefined);
      }
    },
    async close() {
      const prior = current;
      current = null;
      if (prior && typeof prior.close === 'function') await prior.close();
    },
  };
}
