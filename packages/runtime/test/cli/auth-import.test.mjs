import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auth } from '../../src/commands/auth.mjs';
import { envName } from '../../src/config/index.mjs';
import { argon2Available, hashPassword } from '../../src/crypto/password.mjs';
import { EXIT } from '../../src/runtime/exit-codes.mjs';
import { makeBase } from '../auth/helpers.mjs';

const noArgon = argon2Available() ? false : 'not run: crypto.argon2 is not available on this Node';
const FIXTURE_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

function sink() {
  const out = { stdout: '', stderr: '' };
  return { out, stdout: { write: (c) => (out.stdout += c) }, stderr: { write: (c) => (out.stderr += c) } };
}

test('usage when import args are wrong', async () => {
  const io = sink();
  const code = await auth({ argv: ['import'], env: {}, ...io });
  assert.equal(code, EXIT.config);
  assert.match(io.out.stderr, /usage: auth import/);
});

test('import dry-run and live create; stdout never contains the hash', {
  skip: noArgon,
}, async () => {
  const base = await makeBase();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-import-'));
  try {
    await base.audit.close();
    await base.store.close();
    const realHash = await hashPassword('ImportPass-ok1', { algorithm: 'scrypt' });
    const file = path.join(dir, 'users.json');
    fs.writeFileSync(
      file,
      JSON.stringify([
        { email: 'one@example.invalid', display_name: 'One', hash: realHash },
        { email: 'two@example.invalid', display_name: 'Two', hash: FIXTURE_HASH },
      ]),
    );
    const env = { [envName('DATA_DIR')]: base.dir };
    const dry = sink();
    const dryCode = await auth({ argv: ['import', '--file', file, '--dry-run'], env, ...dry });
    assert.equal(dryCode, EXIT.config, 'one row uses a fake hash that fails prepare');
    assert.ok(!dry.out.stdout.includes(realHash));
    assert.ok(!dry.out.stderr.includes(realHash));
    assert.ok(!dry.out.stdout.includes(FIXTURE_HASH));
    assert.ok(!dry.out.stderr.includes(FIXTURE_HASH));

    const liveFile = path.join(dir, 'ok.json');
    fs.writeFileSync(liveFile, JSON.stringify([{ email: 'ok@example.invalid', display_name: 'Ok', hash: realHash }]));
    const live = sink();
    const liveCode = await auth({ argv: ['import', '--file', liveFile, '--json'], env, ...live });
    assert.equal(liveCode, EXIT.ok);
    assert.ok(!live.out.stdout.includes(realHash));
    assert.ok(!live.out.stderr.includes(realHash));
    const summary = JSON.parse(live.out.stdout);
    assert.equal(summary.created, 1);
    assert.equal(summary.failed, 0);
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a hash on the command line is not accepted', async () => {
  const io = sink();
  const code = await auth({
    argv: ['import', '--hash', FIXTURE_HASH],
    env: {},
    ...io,
  });
  assert.equal(code, EXIT.config);
  assert.match(io.out.stderr, /unknown argument|--file|usage/);
  assert.ok(!io.out.stdout.includes(FIXTURE_HASH));
});
