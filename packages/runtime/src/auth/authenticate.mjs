// Turns a session token (cookie or bearer) into an actor for the route layer. It never throws for a bad token: no actor.
import { readCookie, SESSION_COOKIE } from './cookies.mjs';
import { ipNotAllowed } from './ip-allow.mjs';

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]{8,512})$/;

export function createSessionAuthenticator({ sessions, cookieName = SESSION_COOKIE, ipAllowed = null }) {
  return async function authenticate({ headers, ip }) {
    let token;
    if (typeof headers.authorization === 'string' && headers.authorization !== '') {
      const match = BEARER.exec(headers.authorization);
      // A dot marks an API key: that value belongs to the API-key authenticator.
      if (match === null || match[1].includes('.')) return null;
      token = match[1];
    } else {
      token = readCookie(headers.cookie, cookieName);
    }
    if (token === null || token === undefined) return null;
    const found = await sessions.resolve(token);
    if (found === null) return null;
    // The session is real, so refusing it is an answer, not "no actor". Public routes (probe, sign-in) swallow the throw
    // in the layer and still answer, which lets the admin show its refusal screen.
    if (ipAllowed !== null && !(await ipAllowed({ type: found.identity.actorType, ip: ip ?? null })))
      throw ipNotAllowed(ip);
    return {
      id: found.identity.id,
      type: found.identity.actorType,
      sessionId: found.session.id,
      authEpoch: found.identity.authEpoch,
      limited: found.session.scope === 'enroll',
    };
  };
}

// The first authenticator that returns an actor wins.
export const chainAuthenticators =
  (...authenticators) =>
  async (input) => {
    for (const authenticate of authenticators) {
      const actor = await authenticate(input);
      if (actor !== null && actor !== undefined) return actor;
    }
    return null;
  };
