// Runs inside the child process. It reads only the files the host granted: this file, three SDK files and the plugin bundle.
const [bundleUrl, sdkUrl] = process.argv.slice(2);
const send = (message) => process.send(message);
const waiting = new Map();
let counter = 0;
let ctx = null;
let mod = null;
let handlers = {};
let plain = null;

function failure(error) {
  let details = null;
  if (error?.details !== undefined && error.details !== null) {
    try {
      plain.assertPlain(error.details);
      details = JSON.parse(JSON.stringify(error.details));
    } catch {
      details = null;
    }
  }
  return {
    code: typeof error?.code === 'string' ? error.code : 'handler_failed',
    message: String(error?.message ?? error).slice(0, 300),
    details,
  };
}

// The loopback transport calls this with the plugin name, the qualified method and checked arguments.
function askHost(_plugin, qualified, args) {
  const id = ++counter;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    send({ t: 'call', id, m: qualified, a: args });
  });
}

async function init(manifest) {
  try {
    const facade = await import(new URL('facade.mjs', sdkUrl).href);
    const loopback = await import(new URL('transport-loopback.mjs', sdkUrl).href);
    plain = await import(new URL('plain.mjs', sdkUrl).href);
    const transport = loopback.createLoopbackTransport({ invoke: askHost });
    const sdk = facade.buildFacade({
      manifest,
      transport,
      onDenied: (denial) => send({ t: 'denied', capability: denial.capability, method: denial.method }),
    });
    ctx = Object.freeze({ sdk, plugin: Object.freeze({ name: manifest.name, version: manifest.version }) });
    mod = await import(bundleUrl);
  } catch (error) {
    send({ t: 'failed', code: 'import_failed', message: String(error?.message ?? error).slice(0, 300) });
    return;
  }
  if (typeof mod.default?.activate !== 'function') {
    send({
      t: 'failed',
      code: 'import_failed',
      message: 'the entry has no default export with an activate function',
    });
    return;
  }
  handlers = mod.handlers ?? {};
  send({ t: 'ready', handlers: Object.keys(handlers).filter((name) => typeof handlers[name] === 'function') });
}

async function serve({ id, op, name, input }) {
  try {
    let result = null;
    if (op === 'activate') await mod.default.activate(ctx);
    else if (op === 'dispose') {
      if (typeof mod.default.dispose === 'function') await mod.default.dispose();
    } else if (op === 'handler') {
      if (typeof handlers[name] !== 'function')
        throw Object.assign(new Error(`no handler ${String(name)}`), { code: 'unknown_handler' });
      result = await handlers[name](input, ctx);
    } else throw Object.assign(new Error('unknown operation'), { code: 'bad_input' });
    const value = result === undefined ? null : result;
    plain.assertPlain(value, '$result');
    send({ t: 'ret', id, ok: true, result: value });
  } catch (error) {
    send({ t: 'ret', id, ok: false, error: failure(error) });
  }
}

process.on('message', (message) => {
  switch (message?.t) {
    case 'init':
      void init(message.manifest);
      break;
    case 'ping':
      send({ t: 'pong', n: message.n });
      break;
    case 'ret': {
      const entry = waiting.get(message.id);
      if (entry === undefined) break;
      waiting.delete(message.id);
      if (message.ok) entry.resolve(message.result);
      else entry.reject(message.error);
      break;
    }
    case 'call':
      void serve(message);
      break;
    default:
      break;
  }
});
process.on('disconnect', () => process.exit(0));
