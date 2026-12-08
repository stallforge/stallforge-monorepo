// One supervised child process for one unreviewed plugin: spawn under the permission model, speak JSON over IPC,
// answer SDK calls through the host, watch with heartbeats, kill what is blocked or hung, and respawn with a capped backoff.
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLoopbackTransport, MAX_MESSAGE_BYTES, toPlainError } from '#sdk';
import { childMessageProblem } from './protocol.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CHILD_HOST_FILE = path.join(here, 'child-host.mjs');
const SDK_FILES = Object.freeze(['facade.mjs', 'transport-loopback.mjs', 'plain.mjs']);
export const sdkDirectory = () => path.dirname(fileURLToPath(import.meta.resolve('#sdk')));

export function defaultsFor(limits = {}) {
  const blockMs = limits.blockMs ?? 250;
  const timeoutMs = limits.timeoutMs ?? 5000;
  const disposeMs = limits.disposeMs ?? 10_000;
  return {
    heapMb: 128,
    readyMs: 5000,
    killGraceMs: 300,
    pingMs: Math.max(25, Math.floor(blockMs / 2)),
    silenceMs: Math.max(100, blockMs * 2),
    callMs: timeoutMs,
    disposeMs,
    hangStrikes: 3,
    maxInflightSdk: 512,
    maxDeniedPerWindow: 100,
    maxViolations: 5,
    backoffBaseMs: 200,
    backoffMaxMs: 10_000,
    maxRestarts: 5,
    restartWindowMs: 60_000,
    logLines: 20,
    logWindowMs: 60_000,
    logLineChars: 200,
  };
}

function plainFrom(error) {
  if (error && typeof error === 'object' && typeof error.code === 'string' && typeof error.message === 'string') {
    return { code: error.code, message: error.message, details: error.details ?? null };
  }
  return toPlainError(error);
}

function oversized(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value)) > MAX_MESSAGE_BYTES;
  } catch {
    return true;
  }
}

export function createChildSupervisor({
  name,
  manifest,
  bundleFile,
  invoke,
  limits,
  log,
  hooks = {},
  config = {},
  childHostFile = CHILD_HOST_FILE,
  spawn = fork,
  now = () => performance.now(),
}) {
  const cfg = { ...defaultsFor(limits), ...config };
  const transport = createLoopbackTransport({ invoke });
  const restarts = [];
  let link = null;
  let state = 'idle';
  let handlers = [];
  let last = null;
  let stopping = false;
  /** @type {null | (() => void)} */
  let onStopped = null;

  const unavailable = (reason, extra = {}) =>
    Object.assign(new Error(`plugin ${name} is not available (${reason})`), {
      code: 'unavailable',
      details: { plugin: name, reason, ...extra },
    });

  function stopBeat(l) {
    if (l.beat !== null) {
      clearInterval(l.beat);
      l.beat = null;
    }
  }

  function rejectPending(l, error) {
    for (const [, entry] of l.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    l.pending.clear();
  }

  function appendLog(l, text) {
    const cut = String(text).slice(0, cfg.logLineChars);
    const stamp = now();
    l.logs = l.logs.filter((item) => stamp - item.at <= cfg.logWindowMs);
    if (l.logs.length >= cfg.logLines) return;
    l.logs.push({ at: stamp, text: cut });
  }

  function drainStream(l, stream) {
    if (stream === null || stream === undefined) return;
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buf += chunk;
      for (;;) {
        const idx = buf.indexOf('\n');
        if (idx === -1) break;
        appendLog(l, buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
      if (buf.length > cfg.logLineChars) {
        appendLog(l, buf);
        buf = '';
      }
    });
  }

  function openLink() {
    const real = (file) => fs.realpathSync(file);
    const readFiles = [childHostFile, ...SDK_FILES.map((file) => path.join(sdkDirectory(), file)), bundleFile].map(
      real,
    );
    const child = spawn(
      childHostFile,
      [pathToFileURL(real(bundleFile)).href, pathToFileURL(sdkDirectory() + path.sep).href],
      {
        execArgv: [
          '--permission',
          ...readFiles.map((file) => `--allow-fs-read=${file}`),
          '--disallow-code-generation-from-strings',
          `--max-old-space-size=${cfg.heapMb}`,
        ],
        env: {},
        serialization: 'json',
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        cwd: path.dirname(childHostFile),
      },
    );
    const l = {
      child,
      readFiles,
      pending: new Map(),
      nextId: 1,
      pingN: 0,
      lastPong: now(),
      inflightSdk: 0,
      denied: 0,
      deniedWindowStart: now(),
      violations: 0,
      strikes: 0,
      beat: null,
      reason: null,
      onReady: null,
      logs: [],
    };
    l.exited = new Promise((resolve) => {
      child.once('exit', (code, signal) => {
        onExit(l, code, signal);
        resolve();
      });
    });
    child.on('message', (message) => onMessage(l, message));
    child.on('error', (error) => log.warn('child_process_error', { plugin: name, error: String(error?.message) }));
    drainStream(l, child.stdout);
    drainStream(l, child.stderr);
    return l;
  }

  function send(l, message) {
    if (l.child.connected) l.child.send(message, () => {});
  }

  function ask(l, payload, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = l.nextId++;
      const timer = setTimeout(() => {
        l.pending.delete(id);
        l.strikes += 1;
        reject(unavailable('timeout', { timeoutMs }));
        if (l.strikes >= cfg.hangStrikes) kill(l, 'hung');
      }, timeoutMs);
      l.pending.set(id, {
        resolve: (value) => {
          l.strikes = 0;
          resolve(value);
        },
        reject,
        timer,
      });
      send(l, { t: 'call', id, ...payload });
    });
  }

  async function serveSdk(l, { id, m, a }) {
    if (l.inflightSdk >= cfg.maxInflightSdk) {
      return send(l, {
        t: 'ret',
        id,
        ok: false,
        error: { code: 'rate_limited', message: 'too many calls in flight', details: null },
      });
    }
    l.inflightSdk += 1;
    try {
      // The plugin name is the supervisor's own. Nothing the child sends can change it.
      send(l, { t: 'ret', id, ok: true, result: await transport.call(name, m, a) });
    } catch (error) {
      send(l, { t: 'ret', id, ok: false, error: plainFrom(error) });
    } finally {
      l.inflightSdk -= 1;
    }
  }

  function settle(l, message) {
    const entry = l.pending.get(message.id);
    if (entry === undefined) return;
    l.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.ok) {
      if (oversized(message.result)) {
        entry.reject(
          Object.assign(new Error('handler result is larger than the message limit'), {
            code: 'payload_too_large',
            details: null,
          }),
        );
        return;
      }
      entry.resolve(message.result ?? null);
      return;
    }
    entry.reject(plainFrom(message.error ?? { code: 'handler_failed', message: 'handler failed', details: null }));
  }

  function violation(l, problem) {
    l.violations += 1;
    log.warn('child_protocol_violation', { plugin: name, problem, count: l.violations });
    if (l.violations >= cfg.maxViolations) kill(l, 'protocol');
  }

  function deniedByChild(l, message) {
    const stamp = now();
    if (stamp - l.deniedWindowStart > 60_000) {
      l.deniedWindowStart = stamp;
      l.denied = 0;
    }
    l.denied += 1;
    if (l.denied > cfg.maxDeniedPerWindow) {
      violation(l, 'denied flood');
      return;
    }
    hooks.onDenied?.({ capability: message.capability, method: message.method });
  }

  function onMessage(l, message) {
    const problem = childMessageProblem(message);
    if (problem !== null) return violation(l, problem);
    switch (message.t) {
      case 'call':
        return void serveSdk(l, message);
      case 'ret':
        return settle(l, message);
      case 'pong':
        l.lastPong = now();
        return;
      case 'denied':
        return deniedByChild(l, message);
      case 'ready':
      case 'failed':
        return l.onReady?.(message);
      case 'log':
        return appendLog(l, message.text);
      default:
        return;
    }
  }

  function startBeat(l) {
    l.lastPong = now();
    l.beat = setInterval(() => {
      if (now() - l.lastPong > cfg.silenceMs) return kill(l, 'blocked');
      send(l, { t: 'ping', n: ++l.pingN });
    }, cfg.pingMs);
    l.beat.unref();
  }

  function kill(l, reason) {
    l.reason ??= reason;
    try {
      l.child.kill('SIGKILL');
    } catch {
      // already gone
    }
  }

  function onExit(l, code, signal) {
    stopBeat(l);
    const reason = l.reason ?? (signal ? `signal:${signal}` : `code:${code}`);
    last = { code, signal, reason, at: Date.now() };
    rejectPending(l, unavailable('exited', { code, signal, reason: l.reason ?? 'exited' }));
    if (link === l) link = null;
    if (stopping || state === 'stopping' || state === 'stopped') {
      state = 'stopped';
      onStopped?.();
      return;
    }
    void handleCrash(l);
  }

  async function handleCrash(l) {
    const stamp = Date.now();
    restarts.push(stamp);
    while (restarts.length > 0 && stamp - restarts[0] > cfg.restartWindowMs) restarts.shift();
    if (restarts.length > cfg.maxRestarts) {
      state = 'failed';
      hooks.onGiveUp?.(l.reason ?? last?.reason ?? 'restart_cap');
      onStopped?.();
      return;
    }
    state = 'restarting';
    const n = restarts.length - 1;
    const delay = Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * 2 ** n);
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (stopping) {
      state = 'stopped';
      onStopped?.();
      return;
    }
    try {
      await hooks.onRespawn?.('before');
      await start({ activate: true });
      await hooks.onRespawn?.('after');
    } catch (error) {
      log.warn('child_respawn_failed', { plugin: name, error: String(error?.message ?? error) });
      if (!stopping && state !== 'failed') void handleCrash(link ?? l);
    }
  }

  function waitReady(l) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        l.onReady = null;
        kill(l, 'ready_timeout');
        reject(unavailable('timeout', { timeoutMs: cfg.readyMs }));
      }, cfg.readyMs);
      l.onReady = (message) => {
        clearTimeout(timer);
        l.onReady = null;
        resolve(message);
      };
    });
  }

  async function start({ activate: doActivate = true } = {}) {
    if (stopping) throw unavailable('stopping');
    state = 'starting';
    const l = openLink();
    link = l;
    send(l, { t: 'init', manifest });
    const ready = await waitReady(l);
    if (ready.t === 'failed') {
      state = 'failed';
      kill(l, ready.code ?? 'import_failed');
      await l.exited.catch(() => {});
      throw unavailable(ready.code ?? 'import_failed', { message: ready.message });
    }
    handlers = [...ready.handlers];
    startBeat(l);
    state = 'active';
    if (doActivate) await activate();
  }

  async function activate() {
    if (link === null || state !== 'active') throw unavailable('not_active');
    await ask(link, { op: 'activate' }, cfg.callMs);
  }

  async function callHandler(handlerName, input) {
    if (link === null || state !== 'active') throw unavailable('not_active');
    return ask(link, { op: 'handler', name: handlerName, input }, cfg.callMs);
  }

  async function dispose() {
    if (link === null) return;
    try {
      await ask(link, { op: 'dispose' }, cfg.disposeMs);
    } catch {
      kill(link, 'dispose_timeout');
    }
  }

  async function stop() {
    stopping = true;
    state = 'stopping';
    const l = link;
    if (l !== null) {
      stopBeat(l);
      try {
        if (l.child.connected) l.child.disconnect();
      } catch {
        // ignore
      }
      await Promise.race([l.exited, new Promise((resolve) => setTimeout(resolve, cfg.killGraceMs))]);
      if (l.child.exitCode === null && l.child.signalCode === null) kill(l, 'stop');
      await l.exited.catch(() => {});
    }
    link = null;
    state = 'stopped';
    onStopped?.();
  }

  function killNow() {
    stopping = true;
    if (link?.child) {
      try {
        link.child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }

  function stats() {
    return {
      state,
      pid: link?.child?.pid ?? null,
      restarts: restarts.length,
      last_exit: last,
      inflight_sdk: link?.inflightSdk ?? 0,
      read_paths: link?.readFiles ?? [],
    };
  }

  const session = {
    start,
    activate,
    callHandler,
    dispose,
    stop,
    killNow,
    handlerNames: () => [...handlers],
    stats,
    get onStopped() {
      return onStopped;
    },
    set onStopped(fn) {
      onStopped = fn;
    },
  };
  return session;
}
