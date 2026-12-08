// security <verb>: recovery for a locked-out administrator. Works on the data folder with no server running and audits as the
// system actor "command-line". It never prints a secret, a code or a hash.
import fs from 'node:fs';
import { createAudit } from '../audit/audit.mjs';
import { createIdentities } from '../auth/identities.mjs';
import { ADMIN_IP_ALLOWLIST_SETTING } from '../auth/ip-allow.mjs';
import { revokeAllForIdentity } from '../auth/sessions.mjs';
import { loadConfig } from '../config/index.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';
import { createSettings } from '../settings/settings.mjs';
import { prepareSystemStore } from '../store/index.mjs';
import { newId, nowIso } from '../store/normalize.mjs';

const USAGE = `usage: security <verb>
  security mfa-reset <email>
  security ip-allowlist-clear
  security unlock <email>
  security sessions-revoke <email>
`;
const COMMAND_LINE = Object.freeze({ type: 'system', id: 'command-line' });
const NEEDS_EMAIL = new Set(['mfa-reset', 'unlock', 'sessions-revoke']);

export async function security({ argv, env, stdout, stderr }) {
  const [verb, ...rest] = argv;
  const wanted = NEEDS_EMAIL.has(verb) ? 1 : verb === 'ip-allowlist-clear' ? 0 : null;
  if (wanted === null || rest.length !== wanted) {
    stderr.write(USAGE);
    return EXIT.config;
  }
  const config = loadConfig(env);
  if (!fs.existsSync(config.paths.systemDb)) {
    stderr.write(`there is no system store at ${config.paths.systemDb}; start the server once first\n`);
    return EXIT.config;
  }
  const { store } = await prepareSystemStore({ dataDir: config.paths.dataDir });
  const audit = createAudit({ store });
  try {
    const requestId = `command-line:${newId()}`;
    if (verb === 'ip-allowlist-clear') return await clearAllowlist({ store, audit, requestId, stdout });
    const identities = createIdentities({ audit, beforeDisable: async () => {} });
    const [email] = rest;
    const who = await identities.getByEmail(store, email);
    if (who === null) {
      stderr.write(`no account has the email ${email}; nothing was changed\n`);
      return EXIT.config;
    }
    await VERBS[verb]({ store, audit, identities, who, requestId, stdout });
    return EXIT.ok;
  } finally {
    await audit.close();
    await store.close();
  }
}

const done = ({ audit, requestId }, tx, action, who, details = {}) =>
  audit.record(tx, { actor: COMMAND_LINE, action, target: `identity:${who.id}`, details, requestId });

const VERBS = {
  // Removes the factor, its secret, the recovery codes and any open challenge, then bumps the epoch, which also ends every
  // session. It does not go through the HTTP disable path, which needs a code and refuses while a role requires MFA.
  'mfa-reset': async (c) => {
    await c.store.transaction(async (tx) => {
      await tx.run('DELETE FROM mfa_recovery_codes WHERE identity_id = ?', [c.who.id]);
      await tx.run('DELETE FROM mfa_challenges WHERE identity_id = ?', [c.who.id]);
      await tx.run('DELETE FROM mfa_factors WHERE identity_id = ?', [c.who.id]);
      await tx.run("DELETE FROM secrets WHERE owner = 'core' AND name = ?", [`mfa.${c.who.id}`]);
      await c.identities.bumpEpoch(tx, c.who.id);
      await done(c, tx, 'security.mfa_reset', c.who);
    });
    c.stdout.write(`two-step verification was reset for ${c.who.email}; all their sessions ended\n`);
  },
  unlock: async (c) => {
    await c.store.transaction(async (tx) => {
      await c.identities.unlock(tx, { identityId: c.who.id, actor: COMMAND_LINE, requestId: c.requestId });
      await done(c, tx, 'security.unlock', c.who);
    });
    c.stdout.write(`the sign-in lock was cleared for ${c.who.email}\n`);
  },
  'sessions-revoke': async (c) => {
    const count = await c.store.transaction(async (tx) => {
      const ended = await revokeAllForIdentity(tx, c.who.id, nowIso());
      await done(c, tx, 'security.sessions_revoked', c.who, { count: ended });
      return ended;
    });
    c.stdout.write(`ended ${count} session${count === 1 ? '' : 's'} for ${c.who.email}\n`);
  },
};

async function clearAllowlist({ store, audit, requestId, stdout }) {
  const settings = createSettings({ audit, vault: null });
  await store.transaction(async (tx) => {
    const before = await settings.get(tx, { ...ADMIN_IP_ALLOWLIST_SETTING });
    const oldCount = typeof before === 'string' ? before.split(',').filter((part) => part.trim() !== '').length : 0;
    await settings.set(tx, { ...ADMIN_IP_ALLOWLIST_SETTING, value: '', actor: COMMAND_LINE, requestId });
    await audit.record(tx, {
      actor: COMMAND_LINE,
      action: 'security.ip_allowlist_changed',
      target: 'core/security.admin_ip_allowlist',
      details: { old_count: oldCount, new_count: 0 },
      requestId,
    });
  });
  stdout.write('the admin address allow-list is empty; every address may reach the admin\n');
  return EXIT.ok;
}
