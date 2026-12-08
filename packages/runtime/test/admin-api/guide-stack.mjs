// Boots a real server with the admin fixture plugins and one administrator made at run time. The password is drawn now
// and kept in memory; nothing is written to a file or to the repository.
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, newPassword, variable } from '../kernel/helpers.mjs';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../fixtures');
const GUIDE_PLUGINS = ['admin-plugin', 'settings-form-plugin', 'screens-plugin', 'i18n-plugin'];

export async function bootGuideStack(t, { plugins = GUIDE_PLUGINS } = {}) {
  const imageDir = mkdtempSync(join(tmpdir(), 'guide-image-'));
  const dataDir = mkdtempSync(join(tmpdir(), 'guide-data-'));
  const list = plugins.map((name) => {
    cpSync(join(fixtures, name), join(imageDir, name), { recursive: true });
    return { name, dir: join(imageDir, name), enabled: true, trust: 'official' };
  });
  writeFileSync(join(dataDir, 'plugins.json'), JSON.stringify(list));
  const owner = { email: 'owner@example.test', password: newPassword() };
  const stack = await boot(t, {
    dir: dataDir,
    imageDir,
    imagePins: null,
    env: {
      ...variable('MASTER_KEY', `ktest:${randomBytes(32).toString('base64')}`),
      ...variable('ADMIN_EMAIL', owner.email),
      ...variable('ADMIN_PASSWORD', owner.password),
    },
  });
  // Settings and scoped admin routes need the instance default store.
  const at = '2030-01-01T00:00:00.000Z';
  await stack.kernel.store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, 'active', 'default', ?)`,
    ['t-guide', 'Guide', at],
  );
  await stack.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, 'active', 'default', ?)`,
    ['s-guide', 't-guide', 'Guide store', at],
  );
  return { ...stack, owner, base: `http://127.0.0.1:${stack.kernel.address.port}` };
}
