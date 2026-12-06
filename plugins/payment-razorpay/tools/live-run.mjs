#!/usr/bin/env node
// Owner-run live checkout against Razorpay test mode. Boots a scratch kernel on the local PostgreSQL test database
// with the plugin, seeds an INR product and cart, starts checkout, serves a loopback page that opens Razorpay
// Checkout, completes the attempt with the values Checkout returns, optionally waits for the signed webhook, then
// prints the order number and the payment ledger. Exits non-zero on any failure. Credentials come only from the env
// file named by --env-file and are redacted from everything this process prints.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCredentials, redact, UsageError } from './credentials.mjs';

const USAGE =
  'usage: node plugins/payment-razorpay/tools/live-run.mjs --env-file <path> [--webhook-wait <seconds>] [--pay-timeout <seconds>]';
const here = path.dirname(fileURLToPath(import.meta.url));
const SUPPORT = path.resolve(here, '../../../packages/runtime/test/support/razorpay-checkout.mjs');
const RACES = path.resolve(here, '../../../packages/runtime/test/races/helpers.mjs');
const PAGE = path.join(here, 'live-page.html');

/** @param {string[]} argv @param {string} flag @param {number} fallback */
function secondsArg(argv, flag, fallback) {
  const index = argv.indexOf(flag);
  if (index === -1) return fallback;
  const value = Number(argv[index + 1]);
  if (!Number.isInteger(value) || value < 0 || value > 3600) {
    throw new UsageError(`${USAGE}\nrefusing to run: ${flag} takes whole seconds from 0 to 3600`);
  }
  return value;
}

/** Every write to stdout and stderr goes through the redaction, including the kernel's own log lines. */
function redactOutput(secrets) {
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...rest) =>
      write(redact(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk, secrets), ...rest);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {http.IncomingMessage} request */
async function readJson(request) {
  let size = 0;
  const parts = [];
  for await (const part of request) {
    size += part.length;
    if (size > 4096) throw new Error('callback body is too large');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

/**
 * Serves the checkout page and its config on a loopback port and resolves with the Checkout values once the page
 * reports them. `finish` is called with those values and its message is sent back to the page.
 */
function servePage(config, finish) {
  let settle;
  const paid = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  const server = http.createServer(async (request, response) => {
    const send = (status, type, body) => {
      response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
      response.end(body);
    };
    try {
      if (request.method === 'GET' && request.url === '/') return send(200, 'text/html', fs.readFileSync(PAGE));
      if (request.method === 'GET' && request.url === '/config')
        return send(200, 'application/json', JSON.stringify(config));
      if (request.method === 'POST' && request.url === '/callback') {
        const values = await readJson(request);
        const message = await finish(values).then(
          (text) => {
            settle.resolve(values);
            return text;
          },
          (error) => {
            settle.reject(error);
            return 'The order was not completed; see the terminal running the live-run tool.';
          },
        );
        return send(200, 'application/json', JSON.stringify({ message }));
      }
      return send(404, 'text/plain', 'not found');
    } catch {
      return send(400, 'text/plain', 'bad request');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, paid, port: server.address().port }));
  });
}

async function run(argv) {
  const credentials = loadCredentials(argv, USAGE);
  const webhookWait = secondsArg(argv, '--webhook-wait', 0);
  const payTimeout = secondsArg(argv, '--pay-timeout', 600);
  const secrets = [credentials.keySecret, credentials.webhookSecret, credentials.apiBasic];
  redactOutput(secrets);
  if (!process.env.PG_TEST_URL || !process.env.PG_PLUGIN_BUNDLE) {
    throw new UsageError(
      'refusing to run: set PG_TEST_URL to the local PostgreSQL test database and PG_PLUGIN_BUNDLE to the built database plugin bundle',
    );
  }

  const support = await import(pathToFileURL(SUPPORT).href);
  const { rows } = await import(pathToFileURL(RACES).href);
  const cleanups = [];
  const context = { after: (fn) => cleanups.push(fn) };
  let pageServer = null;
  try {
    console.log('booting a scratch kernel with the plugin...');
    const commerce = await support.bootRazorpay(context, credentials);
    await commerce.setSetting('orders', 'capture_mode', 'automatic', commerce.hostScope);
    const { cartId } = await support.seedInrCart(commerce, { stock: 1 });
    const attemptId = `live-${randomBytes(6).toString('hex')}`;
    const started = await support.startCheckout(commerce, attemptId, cartId);
    if (started.status !== 201 || !started.body?.client?.order_id) {
      const code = started.body?.error?.code ?? started.body?.code ?? 'unknown';
      throw new Error(`checkout start failed with HTTP ${started.status} (${code}); check the key id and key secret`);
    }
    const client = started.body.client;
    console.log(`razorpay order created: ${client.order_id} for ${client.amount} ${client.currency} (minor units)`);

    let completed = null;
    const page = await servePage(
      { key_id: client.key_id, order_id: client.order_id, amount: Number(client.amount), currency: client.currency },
      async (values) => {
        const answer = await support.completeCheckout(commerce, attemptId, {
          razorpay_payment_id: String(values.razorpay_payment_id ?? ''),
          razorpay_order_id: String(values.razorpay_order_id ?? ''),
          razorpay_signature: String(values.razorpay_signature ?? ''),
        });
        if (answer.status !== 201) {
          const code = answer.body?.code ?? answer.body?.error?.code ?? 'unknown';
          throw new Error(`checkout complete answered HTTP ${answer.status} (${code})`);
        }
        completed = answer.body;
        return `Order ${answer.body.number ?? answer.body.id} was placed. Return to the terminal for the ledger.`;
      },
    );
    pageServer = page.server;
    console.log(`open http://127.0.0.1:${page.port}/ in a browser and pay with a 3-D Secure test card`);
    console.log(`kernel webhook URL: ${support.webhookUrl(commerce)}`);
    console.log('  (expose it through a tunnel you control and register it in the Razorpay test dashboard to try it)');

    let timer;
    await Promise.race([
      page.paid,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no payment within ${payTimeout} seconds`)), payTimeout * 1000);
      }),
    ]).finally(() => clearTimeout(timer));

    if (webhookWait > 0) {
      console.log(`waiting up to ${webhookWait} seconds for the signed webhook...`);
      const deadline = Date.now() + webhookWait * 1000;
      let events = [];
      while (Date.now() < deadline) {
        events = await rows(commerce, support.PLUGIN, 'webhook_events');
        if (events.length > 0) break;
        await sleep(1000);
      }
      if (events.length === 0) throw new Error(`no webhook arrived within ${webhookWait} seconds`);
      console.log(`webhook: ${events.length} signed event(s) received and recorded`);
    } else {
      console.log('webhook: not waited for (no --webhook-wait); the server-side payment fetch confirmed the payment');
    }

    const [order] = await support.ordersOf(commerce, attemptId);
    if (!order || order.id !== completed?.id) throw new Error('the placed order is not in the orders table');
    console.log(`order number: ${order.number ?? '(none)'} (id ${order.id}, status ${order.status})`);
    console.log('payment ledger:');
    for (const row of await support.ledgerOf(commerce, attemptId)) {
      console.log(`  ${row.kind} ${row.status} ${row.amount} ${row.provider_ref ?? ''}`.trimEnd());
    }
    const [session] = (await rows(commerce, support.PLUGIN, 'sessions')).filter(
      (row) => row.rzp_order_id === client.order_id,
    );
    console.log(`plugin session: ${session?.status ?? 'missing'} (payment ${session?.rzp_payment_id ?? 'none'})`);
    console.log('result: PASS');
  } finally {
    pageServer?.close();
    for (const fn of cleanups) {
      try {
        await fn();
      } catch {
        // Cleanup failures must not hide the run's own result.
      }
    }
  }
}

run(process.argv.slice(2)).then(
  () => process.exit(0),
  (error) => {
    if (error instanceof UsageError) {
      console.error(error.message);
      process.exit(2);
    }
    console.error(`live run failed: ${error?.message ?? error}`);
    console.error('result: FAIL');
    process.exit(1);
  },
);
