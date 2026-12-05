// Reference plugin for the login-provider slot. The one account below is a fixture for the suite, not a credential
// of anything: the shape says plugin cases sign in as this test account.
const ACCOUNT = { email: 'ada@example.test', password: 'fixture-pass' };
const fail = (code, message) => Object.assign(new Error(message), { code });
const REJECTED = {
  outcome: 'rejected',
  subject: null,
  email: null,
  display_name: null,
  email_verified: false,
  challenge_url: null,
};

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async describe() {
    return { methods: [{ id: 'password', label: 'Email and password', kind: 'password' }] };
  },
  async authenticate({ method, credentials }) {
    if (method !== 'password') throw fail('bad_input', `method ${method} is not offered`);
    if (credentials.email !== ACCOUNT.email || credentials.password !== ACCOUNT.password) return { ...REJECTED };
    return {
      outcome: 'authenticated',
      subject: 'user-ada',
      email: ACCOUNT.email,
      display_name: 'Ada',
      email_verified: true,
      challenge_url: null,
    };
  },
};
