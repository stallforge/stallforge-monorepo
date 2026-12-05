// Setup routes. They exist only in the setup stage; the handlers also check the data themselves, so a stale stage cannot reopen them.
import { randomBytes } from 'node:crypto';
import { HttpError } from '../http/errors.mjs';
import { defineRoute } from '../http/route.mjs';
import { renderSetupPage } from './page.mjs';

const text = (max, min = 1) => ({ type: 'string', minLength: min, maxLength: max });

function wantsHtml(headers) {
  const accept = String(headers?.accept ?? headers?.Accept ?? '');
  return accept.includes('text/html');
}

function htmlPage(stage) {
  const nonce = randomBytes(16).toString('base64url');
  const { html, csp } = renderSetupPage({ nonce, stage });
  return {
    status: 200,
    text: html,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': csp,
    },
  };
}

export const routes = [
  defineRoute({
    method: 'GET',
    path: '/setup',
    stages: ['setup'],
    policy: { public: true, reason: 'setup: tells the operator how to finish the first-run setup' },
    handler: async (ctx) => {
      if (!(await ctx.services.setup.isOpen())) throw new HttpError('not_found', 'No such route.');
      if (wantsHtml(ctx.headers)) return htmlPage('setup');
      return {
        body: {
          stage: 'setup',
          admin_endpoint: '/api/setup/admin',
          fields: ['token', 'email', 'password', 'display_name'],
          note: 'The token is printed once in the server log when the process starts.',
        },
      };
    },
  }),
  defineRoute({
    method: 'GET',
    path: '/admin/setup',
    stages: ['system'],
    policy: {
      public: true,
      reason: 'setup: signed-in operators open the database setup document; every action checks its own permission',
    },
    handler: async () => htmlPage('system'),
  }),
  defineRoute({
    method: 'POST',
    path: '/api/setup/admin',
    stages: ['setup'],
    idempotency: 'none',
    policy: { public: true, reason: 'setup: creates the first administrator with the one-time token' },
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['token', 'email', 'password', 'display_name'],
        properties: { token: text(256), email: text(320, 3), password: text(1024), display_name: text(200) },
      },
    },
    handler: async (ctx) => {
      const { token, email, password, display_name: displayName } = ctx.body;
      const identity = await ctx.services.setup.complete({
        token,
        email,
        password,
        displayName,
        ip: ctx.ip,
        requestId: ctx.requestId,
      });
      return {
        status: 201,
        body: { id: identity.id, email: identity.email, display_name: identity.displayName, next: '/api/auth/sign-in' },
      };
    },
  }),
];
