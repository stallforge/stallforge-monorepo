import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createIdentities } from '../../src/auth/identities.mjs';
import { createSessions } from '../../src/auth/sessions.mjs';
import { security } from '../../src/commands/security.mjs';
import { envName } from '../../src/config/index.mjs';
import { EXIT } from '../../src/runtime/exit-codes.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { newId, nowIso } from '../../src/store/normalize.mjs';
import { addUser, makeBase } from '../auth/helpers.mjs';

function sink() {
  const out = { stdout: '', stderr: '' };
  return { out, stdout: { write: (c) => (out.stdout += c) }, stderr: { write: (c) => (out.stderr += c) } };
}

async function seeded() {
  const base = await makeBase();
  const identities = createIdentities({ audit: base.audit, clock: base.clock.now, beforeDisable: async () => {} });
  const user = await addUser({ store: base.store, identities }, { email: 'Owner@Example.invalid' });
  await base.audit.close();
  await base.store.close();
  return { base, user, env: { [envName('DATA_DIR')]: base.dir } };
}

async function reopen(dir) {
  const { store } = await prepareSystemStore({ dataDir: dir });
  const audit = createAudit({ store });
  return {
    store,
    audit,
    async close() {
      await audit.close();
      await store.close();
    },
  };
}

const run = (env, ...argv) => {
  const io = sink();
  return security({ argv, env, ...io }).then((code) => ({ code, ...io.out }));
};

test('no verb or an unknown verb prints usage and exits with the config code', async () => {
  const { env, base } = await seeded();
  try {
    for (const argv of [[], ['nope'], ['mfa-reset'], ['ip-allowlist-clear', 'extra']]) {
      const result = await run(env, ...argv);
      assert.equal(result.code, EXIT.config);
      assert.match(result.stderr, /usage: security/);
    }
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
});

test('a missing system store is refused with the plugin command wording', async () => {
  const { base } = await seeded();
  try {
    const nowhere = path.join(base.dir, 'nowhere');
    const result = await run({ [envName('DATA_DIR')]: nowhere }, 'ip-allowlist-clear');
    assert.equal(result.code, EXIT.config);
    assert.match(result.stderr, /there is no system store/);
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
});

test('mfa-reset on an unknown email changes nothing and exits with the config code', async () => {
  const { env, base } = await seeded();
  try {
    const result = await run(env, 'mfa-reset', 'nobody@example.invalid');
    assert.equal(result.code, EXIT.config);
    assert.match(result.stderr, /nothing was changed/);
    const opened = await reopen(base.dir);
    try {
      assert.equal((await opened.audit.list({ action: 'security.mfa_reset' })).length, 0);
    } finally {
      await opened.close();
    }
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
});

test('mfa-reset removes factor rows, secret and codes, bumps the epoch, ends sessions and audits command-line', async () => {
  const { env, base, user } = await seeded();
  try {
    const opened = await reopen(base.dir);
    try {
      const sessions = createSessions({ store: opened.store, clock: () => new Date() });
      await opened.store.transaction(async (tx) => {
        await sessions.create(tx, {
          identityId: user.identity.id,
          authEpoch: user.identity.authEpoch,
          ip: '203.0.113.9',
        });
        const at = nowIso();
        await tx.run(
          `INSERT INTO mfa_factors
            (id, identity_id, kind, vault_name, status, last_step, failed_count, locked_until, created_at, confirmed_at)
           VALUES (?, ?, 'totp', ?, 'active', 1, 0, NULL, ?, ?)`,
          [newId(), user.identity.id, `mfa.${user.identity.id}`, at, at],
        );
        await tx.run(
          'INSERT INTO mfa_recovery_codes (id, identity_id, code_hash, created_at, used_at) VALUES (?, ?, ?, ?, NULL)',
          [newId(), user.identity.id, 'sha256:deadbeef', at],
        );
        await tx.run(
          'INSERT INTO mfa_recovery_codes (id, identity_id, code_hash, created_at, used_at) VALUES (?, ?, ?, ?, NULL)',
          [newId(), user.identity.id, 'sha256:cafebabe', at],
        );
        await tx.run(
          "INSERT INTO secrets (id, owner, name, key_id, ciphertext, created_at, updated_at) VALUES (?, 'core', ?, 'k1', 'cipher', ?, ?)",
          [newId(), `mfa.${user.identity.id}`, at, at],
        );
      });
    } finally {
      await opened.close();
    }

    const result = await run(env, 'mfa-reset', 'Owner@Example.invalid');
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout, /two-step verification was reset/);
    assert.ok(!result.stdout.includes('deadbeef'));
    assert.ok(!result.stdout.includes('cipher'));

    const after = await reopen(base.dir);
    try {
      assert.equal(
        (await after.store.all('SELECT id FROM mfa_factors WHERE identity_id = ?', [user.identity.id])).length,
        0,
      );
      assert.equal(
        (await after.store.all('SELECT id FROM mfa_recovery_codes WHERE identity_id = ?', [user.identity.id])).length,
        0,
      );
      assert.equal(
        (await after.store.all("SELECT id FROM secrets WHERE owner = 'core' AND name = ?", [`mfa.${user.identity.id}`]))
          .length,
        0,
      );
      const identity = await after.store.get('SELECT auth_epoch FROM identities WHERE id = ?', [user.identity.id]);
      assert.equal(Number(identity.auth_epoch), user.identity.authEpoch + 1);
      assert.equal(
        (
          await after.store.all('SELECT id FROM sessions WHERE identity_id = ? AND revoked_at IS NULL', [
            user.identity.id,
          ])
        ).length,
        0,
      );
      const [row] = await after.audit.list({ action: 'security.mfa_reset' });
      assert.equal(row.actor.id, 'command-line');
    } finally {
      await after.close();
    }
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
});

test('mfa-reset works for a user whose role requires two-step verification', async () => {
  const { env, base, user } = await seeded();
  try {
    const opened = await reopen(base.dir);
    try {
      const at = nowIso();
      const roleId = newId();
      await opened.store.run(
        'INSERT INTO roles (id, name, description, is_system, require_mfa, created_at, updated_at) VALUES (?, ?, ?, 0, 1, ?, ?)',
        [roleId, 'mfa-required', '', at, at],
      );
      await opened.store.run(
        "INSERT INTO actors (id, actor_type, display_name, status, created_at, updated_at) VALUES (?, 'staff', ?, 'active', ?, ?)",
        [user.identity.id, 'Owner', at, at],
      );
      await opened.store.run(
        'INSERT INTO assignments (id, actor_id, role_id, scope_key, tenant_id, store_id, narrowing_json, created_at, created_by) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, NULL)',
        [newId(), user.identity.id, roleId, 'platform', at],
      );
      await opened.store.run(
        `INSERT INTO mfa_factors
          (id, identity_id, kind, vault_name, status, last_step, failed_count, locked_until, created_at, confirmed_at)
         VALUES (?, ?, 'totp', ?, 'active', 1, 0, NULL, ?, ?)`,
        [newId(), user.identity.id, `mfa.${user.identity.id}`, at, at],
      );
    } finally {
      await opened.close();
    }
    const result = await run(env, 'mfa-reset', user.identity.email);
    assert.equal(result.code, EXIT.ok);
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
});

test('unlock clears the lock counters and audits', async () => {
  const { env, base, user } = await seeded();
  try {
    const opened = await reopen(base.dir);
    try {
      await opened.store.run(
        "UPDATE credentials SET failed_count = 3, lock_level = 2, locked_until = ? WHERE identity_id = ? AND kind = 'password'",
        [nowIso(new Date(Date.now() + 3600_000)), user.identity.id],
      );
    } finally {
      await opened.close();
    }
    const result = await run(env, 'unlock', user.identity.email);
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout, /sign-in lock was cleared/);
    const after = await reopen(base.dir);
    try {
      const row = await after.store.get(
        "SELECT failed_count, lock_level, locked_until FROM credentials WHERE identity_id = ? AND kind = 'password'",
        [user.identity.id],
      );
      assert.equal(Number(row.failed_count), 0);
      assert.equal(Number(row.lock_level), 0);
      assert.equal(row.locked_until, null);
      const [auditRow] = await after.audit.list({ action: 'security.unlock' });
      assert.equal(auditRow.actor.id, 'command-line');
    } finally {
      await after.close();
    }
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
});

test('sessions-revoke ends every session and prints the count', async () => {
  const { env, base, user } = await seeded();
  try {
    const opened = await reopen(base.dir);
    try {
      const sessions = createSessions({ store: opened.store, clock: () => new Date() });
      await opened.store.transaction(async (tx) => {
        await sessions.create(tx, { identityId: user.identity.id, authEpoch: user.identity.authEpoch });
        await sessions.create(tx, { identityId: user.identity.id, authEpoch: user.identity.authEpoch });
      });
    } finally {
      await opened.close();
    }
    const result = await run(env, 'sessions-revoke', user.identity.email);
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout, /ended 2 sessions/);
    const after = await reopen(base.dir);
    try {
      assert.equal(
        (
          await after.store.all('SELECT id FROM sessions WHERE identity_id = ? AND revoked_at IS NULL', [
            user.identity.id,
          ])
        ).length,
        0,
      );
      const [row] = await after.audit.list({ action: 'security.sessions_revoked' });
      assert.equal(row.actor.id, 'command-line');
    } finally {
      await after.close();
    }
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
});

test('ip-allowlist-clear empties the setting even when the stored text does not parse and audits counts', async () => {
  const { env, base } = await seeded();
  try {
    const opened = await reopen(base.dir);
    try {
      const settings = (await import('../../src/settings/settings.mjs')).createSettings({
        audit: opened.audit,
        vault: null,
      });
      await opened.store.transaction(async (tx) => {
        await settings.set(tx, {
          owner: 'core',
          key: 'security.admin_ip_allowlist',
          value: 'not an address,also bad',
          actor: { type: 'system', id: 'seed' },
          requestId: 'seed',
        });
      });
    } finally {
      await opened.close();
    }
    const result = await run(env, 'ip-allowlist-clear');
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout, /allow-list is empty/);
    const after = await reopen(base.dir);
    try {
      const settings = (await import('../../src/settings/settings.mjs')).createSettings({
        audit: after.audit,
        vault: null,
      });
      assert.equal(await settings.get(after.store, { owner: 'core', key: 'security.admin_ip_allowlist' }), '');
      const [row] = await after.audit.list({ action: 'security.ip_allowlist_changed' });
      assert.equal(row.actor.id, 'command-line');
      assert.deepEqual(row.details, { old_count: 2, new_count: 0 });
    } finally {
      await after.close();
    }
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
});

test('every verb leaves exactly one security.* row with the command-line actor', async () => {
  const { env, base, user } = await seeded();
  try {
    for (const [verb, args] of [
      ['mfa-reset', [user.identity.email]],
      ['unlock', [user.identity.email]],
      ['sessions-revoke', [user.identity.email]],
      ['ip-allowlist-clear', []],
    ]) {
      const result = await run(env, verb, ...args);
      assert.equal(result.code, EXIT.ok, verb);
    }
    const after = await reopen(base.dir);
    try {
      for (const action of [
        'security.mfa_reset',
        'security.unlock',
        'security.sessions_revoked',
        'security.ip_allowlist_changed',
      ]) {
        const rows = await after.audit.list({ action });
        assert.equal(rows.length, 1, action);
        assert.equal(rows[0].actor.id, 'command-line');
      }
    } finally {
      await after.close();
    }
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
});

test('the main entry with the security command and no verb prints usage and exits 2', async () => {
  const { main } = await import('../../src/main.mjs');
  const io = sink();
  assert.equal(await main({ argv: ['security'], env: {}, ...io }), EXIT.config);
  assert.match(io.out.stderr, /usage: security/);
});
