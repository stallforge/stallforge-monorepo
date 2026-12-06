// @ts-nocheck
// The process the kill test SIGKILLs. It boots the kernel on the parent's data folder and PostgreSQL database, then
// answers calls over IPC until it is killed. Started by killed-after-authorization.test.mjs, never by the runner.
import { bootCommerce } from '../setup/commerce.mjs';
import { raceFixtures } from './helpers.mjs';

const { dataDir, imageDir, masterKey, admin } = JSON.parse(process.argv[2] ?? '{}');

// bootCommerce wants a test context; this process only ends by a signal, so its cleanups never run.
const context = { after() {} };

const send = (message) => process.send?.(message);

async function answer(commerce, message) {
  if (message.op === 'call') {
    const headers = message.headers ?? {};
    const response = message.staff
      ? await commerce.call(message.method, message.route, { body: message.body, headers })
      : await commerce.h.call(message.method, message.route, { body: message.body, headers });
    return { status: response.status, text: await response.text() };
  }
  if (message.op === 'rows') return { items: (await commerce.readRows(message.plugin, message.table)).items };
  throw new Error(`unknown op ${message.op}`);
}

try {
  const commerce = await bootCommerce(context, { dataDir, imageDir, masterKey, admin, extraPlugins: raceFixtures() });
  process.on('message', (message) => {
    answer(commerce, message).then(
      (result) => send({ id: message.id, ok: true, result }),
      (error) => send({ id: message.id, ok: false, error: String(error?.message ?? error) }),
    );
  });
  send({ ready: true });
} catch (error) {
  send({ ready: false, error: String(error?.stack ?? error) });
  process.exit(1);
}
