// Resolves the active login-provider plugin and maps its authenticate answer for the host sign-in path.
import { AuthError } from './errors.mjs';
import { LOGIN_PROVIDER_SETTING } from './provider-setting.mjs';

const REJECTED = Object.freeze({ status: 'denied', reason: 'bad_credentials' });

function mapUnavailable(error) {
  const code = error?.code;
  if (code === 'unavailable' || code === 'not_configured' || code === 'not_found' || code === 'handler_failed') {
    return new AuthError('auth_provider_unavailable', 'The login provider is not available.', {
      reason: 'unavailable',
      cause: code,
    });
  }
  return null;
}

/**
 * @param {{
 *   slots?: { call: Function } | null | (() => { call: Function } | null),
 *   settings: { get: Function },
 *   store: any,
 *   logger?: { warn?: Function },
 *   callSlot?: Function,
 * }} opts
 */
export function createLoginProviders({ slots = null, settings, store, logger = null, callSlot = null }) {
  const resolveSlots = () => (typeof slots === 'function' ? slots() : slots);

  async function active() {
    const value = await settings.get(store, { ...LOGIN_PROVIDER_SETTING });
    if (value === undefined || value === null || value === '') return null;
    return String(value);
  }

  async function invokeAuthenticate(provider, input) {
    if (typeof callSlot === 'function') {
      return callSlot({
        slot: 'login-provider',
        handler: 'authenticate',
        input,
        provider,
      });
    }
    const area = resolveSlots();
    if (area === null || area === undefined || typeof area.call !== 'function') {
      throw new AuthError('auth_provider_unavailable', 'The login provider is not available.', {
        reason: 'unavailable',
      });
    }
    try {
      return await area.call(null, 'call', [{ slot: 'login-provider', handler: 'authenticate', input, provider }]);
    } catch (error) {
      const mapped = mapUnavailable(error);
      if (mapped !== null) throw mapped;
      throw error;
    }
  }

  /**
   * Call the active provider. Never falls back to the password path on outage.
   * @returns {Promise<
   *   | { status: 'ok', subject: string, email: string | null, email_verified: boolean, display_name: string | null, mfa_satisfied: boolean, provider: string }
   *   | { status: 'denied', reason: string }
   *   | { status: 'challenge', challenge_url: string | null, provider: string }
   * >}
   */
  async function authenticate({ method = 'password', credentials, ip, userAgent }) {
    const provider = await active();
    if (provider === null) {
      throw new AuthError('auth_bad_input', 'No login provider is active.');
    }
    // Credentials only: never pass hashes, vault secrets or other members' data.
    const safeCredentials =
      credentials !== null && typeof credentials === 'object' && !Array.isArray(credentials) ? { ...credentials } : {};
    let result;
    try {
      result = await invokeAuthenticate(provider, {
        method,
        credentials: safeCredentials,
      });
    } catch (error) {
      if (error instanceof AuthError) throw error;
      const mapped = mapUnavailable(error);
      if (mapped !== null) {
        logger?.warn?.('login_provider_unavailable', { provider, code: error?.code ?? 'failed', ip, userAgent });
        throw mapped;
      }
      throw error;
    }
    if (result === null || typeof result !== 'object') {
      throw new AuthError('auth_provider_unavailable', 'The login provider returned an invalid answer.', {
        reason: 'unavailable',
      });
    }
    if (result.outcome === 'rejected') return { ...REJECTED };
    if (result.outcome === 'challenge') {
      return {
        status: 'challenge',
        challenge_url: typeof result.challenge_url === 'string' ? result.challenge_url : null,
        provider,
      };
    }
    if (result.outcome !== 'authenticated') {
      throw new AuthError('auth_provider_unavailable', 'The login provider returned an invalid answer.', {
        reason: 'unavailable',
      });
    }
    if (typeof result.subject !== 'string' || result.subject === '') {
      throw new AuthError('auth_provider_unavailable', 'The login provider returned no subject.', {
        reason: 'unavailable',
      });
    }
    return {
      status: 'ok',
      subject: result.subject,
      email: typeof result.email === 'string' ? result.email : null,
      email_verified: result.email_verified === true,
      display_name: typeof result.display_name === 'string' ? result.display_name : null,
      // Optional host extension: outputs may carry extra keys; absent means local MFA still applies.
      mfa_satisfied: result.mfa_satisfied === true,
      provider,
    };
  }

  return Object.freeze({ active, authenticate });
}
