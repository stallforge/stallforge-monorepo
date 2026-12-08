// Boots the kernel with the settings-form fixture plugin for admin form e2e tests.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKernelLoader } from '../../../runtime/src/kernel/loader-adapter.mjs';
import { adminSession, boot, tempDir, variable } from '../../../runtime/test/kernel/helpers.mjs';
import { writePlugin } from '../../../runtime/test/loader/helpers.mjs';

const fixtureRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../runtime/test/fixtures/settings-form-plugin',
);

function fixtureManifest() {
  return JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'plugin.json'), 'utf8'));
}

/**
 * @param {import('node:test').TestContext} t
 * @param {{ plugins?: string[] }} [options]
 */
export async function startServer(t, options = {}) {
  const dir = tempDir(t);
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  const names = options.plugins?.length ? options.plugins : ['settings-form-demo'];
  const pluginsJson = [];
  for (const name of names) {
    const owner = name === 'settings-form-plugin' ? 'settings-form-demo' : name;
    const manifest = fixtureManifest();
    const source = fs.readFileSync(path.join(fixtureRoot, 'index.mjs'), 'utf8');
    const written = writePlugin(imageDir, owner, {
      manifest: {
        type: manifest.type,
        capabilities: manifest.capabilities,
        settings: manifest.settings,
        settings_schema: manifest.settings_schema,
        ui_schema: manifest.ui_schema,
        actions: manifest.actions,
      },
      source,
    });
    fs.copyFileSync(path.join(fixtureRoot, 'settings.schema.json'), path.join(written.dir, 'settings.schema.json'));
    fs.copyFileSync(path.join(fixtureRoot, 'settings.ui.json'), path.join(written.dir, 'settings.ui.json'));
    pluginsJson.push({
      name: owner,
      dir: path.join(imageDir, owner),
      enabled: true,
      trust: 'official',
    });
  }
  fs.writeFileSync(path.join(dir, 'plugins.json'), JSON.stringify(pluginsJson));
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  const h = await boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey) },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true } }),
  });
  const admin = await adminSession(h);
  const at = '2030-01-01T00:00:00.000Z';
  await h.kernel.store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, 'active', 'default', ?)`,
    ['t1', 'Default', at],
  );
  await h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, 'active', 'default', ?)`,
    ['s1', 't1', 'Default store', at],
  );
  return {
    url: `http://127.0.0.1:${h.kernel.address.port}`,
    h,
    admin,
    captured: [],
    close: async () => {},
  };
}

export async function createStaff(server, { email, permissions }) {
  const slug = email
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
    .slice(0, 40);
  const roleResponse = await server.h.call('POST', '/api/roles', {
    token: server.admin.token,
    headers: { 'idempotency-key': `settings-role-${slug}` },
    body: { name: `role-${slug}`, description: email, policies: permissions },
  });
  assert.equal(roleResponse.status, 201, await roleResponse.clone().text());
  const role = await roleResponse.json();
  const userResponse = await server.h.call('POST', '/api/users', {
    token: server.admin.token,
    headers: { 'idempotency-key': `settings-user-${slug}` },
    body: { email, display_name: email, role_ids: [role.id] },
  });
  assert.equal(userResponse.status, 201, await userResponse.clone().text());
  const user = await userResponse.json();
  assert.equal(typeof user.one_time_password, 'string');
  return {
    email,
    password: user.one_time_password,
  };
}

export async function signInBearer(server, staff) {
  const response = await server.h.call('POST', '/api/auth/sign-in', {
    body: { email: staff.email, password: staff.password, mode: 'bearer' },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const signed = await response.json();
  assert.equal(typeof signed.token, 'string');
  return signed.token;
}
