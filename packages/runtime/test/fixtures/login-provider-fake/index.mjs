// Fake login-provider for runtime tests. Credentials come from plugin settings only.
const fail = (code, message) => Object.assign(new Error(message), { code });
const REJECTED = {
  outcome: 'rejected',
  subject: null,
  email: null,
  display_name: null,
  email_verified: false,
  challenge_url: null,
};

async function setting(ctx, key, fallback) {
  if (ctx?.sdk?.settings?.get) {
    const value = await ctx.sdk.settings.get({ key });
    if (value !== undefined && value !== null) return value;
  }
  if (ctx?.settings && Object.hasOwn(ctx.settings, key)) return ctx.settings[key];
  return fallback;
}

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async describe() {
    return { methods: [{ id: 'password', label: 'Email and password', kind: 'password' }] };
  },
  async authenticate({ method, credentials }, ctx) {
    if (method !== 'password') throw fail('bad_input', `method ${method} is not offered`);
    if ((await setting(ctx, 'force_unavailable', false)) === true) {
      throw fail('unavailable', 'forced outage for tests');
    }
    const acceptedEmail = await setting(ctx, 'accepted_email', null);
    const acceptedPassword = await setting(ctx, 'accepted_password', null);
    if (
      typeof acceptedEmail !== 'string' ||
      typeof acceptedPassword !== 'string' ||
      credentials?.email !== acceptedEmail ||
      credentials?.password !== acceptedPassword
    ) {
      return { ...REJECTED };
    }
    const emailVerified = (await setting(ctx, 'email_verified', true)) === true;
    const mfaSatisfied = (await setting(ctx, 'mfa_satisfied', false)) === true;
    return {
      outcome: 'authenticated',
      subject: String((await setting(ctx, 'subject', 'fake-subject-1')) ?? 'fake-subject-1'),
      email: acceptedEmail,
      display_name: 'Fake User',
      email_verified: emailVerified,
      challenge_url: null,
      mfa_satisfied: mfaSatisfied,
    };
  },
};
