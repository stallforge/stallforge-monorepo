// Real SQLite file, real audit writer, a movable clock. Nothing is mocked.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAudit } from '../../src/audit/audit.mjs';
import { createIdentities } from '../../src/auth/identities.mjs';
import { createRateLimiter } from '../../src/auth/rate-limit.mjs';
import { createSessions } from '../../src/auth/sessions.mjs';
import { createSignIn } from '../../src/auth/signin.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';

export function makeClock(start = Date.parse('2030-01-01T00:00:00.000Z')) {
  let current = start;
  return {
    now: () => new Date(current),
    advance: (ms) => {
      current += ms;
    },
  };
}
export const randomPassword = () => `pw-${crypto.randomBytes(12).toString('base64url')}`;

export async function makeBase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-test-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  const audit = createAudit({ store });
  return {
    dir,
    store,
    audit,
    clock: makeClock(),
    async close() {
      await audit.close();
      await store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// The sign-in building blocks without the service wrapper.
export async function makeCore({
  ipLimit = { max: 1000, windowMs: 60_000 },
  lockout,
  sessionAbsoluteMs,
  sessionIdleMs,
  sessionKeepMs,
  beforeDisable = async () => {},
} = {}) {
  const base = await makeBase();
  const identities = createIdentities({ audit: base.audit, clock: base.clock.now, beforeDisable });
  const sessions = createSessions({
    store: base.store,
    clock: base.clock.now,
    absoluteMs: sessionAbsoluteMs,
    idleMs: sessionIdleMs,
    keepMs: sessionKeepMs,
  });
  const ipLimiter = createRateLimiter({ ...ipLimit, clock: () => base.clock.now().getTime() });
  const { verify, signIn } = createSignIn({
    store: base.store,
    audit: base.audit,
    sessions,
    ipLimiter,
    clock: base.clock.now,
    lockout,
  });
  return { ...base, identities, sessions, ipLimiter, verify, signIn };
}

// `t` needs { store, identities }.
export async function addUser(
  t,
  { email = 'user@example.invalid', actorType = 'staff', password = randomPassword(), credential } = {},
) {
  const prepared = credential ?? (await t.identities.prepareCredential(password));
  const identity = await t.store.transaction((tx) =>
    t.identities.create(tx, {
      email,
      displayName: 'Test User',
      actorType,
      credential: prepared,
      actor: { type: 'system' },
      requestId: 'seed',
    }),
  );
  return { identity, password };
}

export async function failureReasons(t, action = 'auth.sign_in') {
  const rows = await t.store.all(
    "SELECT details_json FROM audit_log WHERE action = ? AND outcome IN ('failure', 'denied') ORDER BY id",
    [action],
  );
  return rows.map((row) => JSON.parse(row.details_json).reason);
}
