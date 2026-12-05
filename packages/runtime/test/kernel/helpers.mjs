// @ts-nocheck
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envName } from '../../src/config/index.mjs';
import { createKernel } from '../../src/kernel/assemble.mjs';

export const newPassword = () => `pw-${randomBytes(12).toString('hex')}`;
export const variable = (name, value) => ({ [envName(name)]: value });
export const entries = async (audit, action) => {
  const found = await audit.list({ action });
  return Array.isArray(found) ? found : found.entries;
};

export function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kernel-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Boots a real kernel on a free port with log lines collected. Multi-boot tests call stop() before the next boot.
export async function boot(t, { dir = tempDir(t), env = {}, ...options } = {}) {
  const lines = [];
  const kernel = await createKernel({
    env: {
      // Fast HTTP drain in tests (floor is 1000ms); GATE_DRAIN_MS alone does not shorten lifecycle.shutdown.
      ...variable('DRAIN_MS', '1000'),
      ...env,
    },
    dataDir: dir,
    port: 0,
    host: '127.0.0.1',
    dormancy: 'off',
    write: (line) => lines.push(JSON.parse(line)),
    ...options,
  });
  const stop = async () => {
    await kernel.shutdown('test');
  };
  t.after(stop);
  await kernel.start();
  const call = (method, route, { body, token, headers = {} } = {}) =>
    fetch(`http://127.0.0.1:${kernel.address.port}${route}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const setupToken = () => lines.find((line) => line.msg === 'setup_required')?.setup_token;
  return { kernel, lines, call, dir, stop, setupToken };
}

export async function adminSession(h, email = 'owner@example.test') {
  const password = newPassword();
  const made = await h.call('POST', '/api/setup/admin', {
    body: { token: h.setupToken(), email, password, display_name: 'Owner' },
  });
  assert.equal(made.status, 201);
  const signedIn = await h.call('POST', '/api/auth/sign-in', { body: { email, password, mode: 'bearer' } });
  assert.equal(signedIn.status, 200);
  return { email, password, token: (await signedIn.json()).token };
}
