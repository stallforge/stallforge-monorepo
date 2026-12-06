#!/usr/bin/env node
// Prints the value of the plugin's `api_basic` secret setting (base64 of key id, a colon and key secret) from the
// owner's env file. Prints nothing else; the value goes straight into the secret setting.
import { loadCredentials, UsageError } from './credentials.mjs';

const USAGE = 'usage: node plugins/payment-razorpay/tools/encode-credentials.mjs --env-file <path>';

try {
  const { apiBasic } = loadCredentials(process.argv.slice(2), USAGE);
  process.stdout.write(`${apiBasic}\n`);
} catch (error) {
  console.error(error instanceof UsageError ? error.message : 'could not read the env file');
  process.exit(2);
}
