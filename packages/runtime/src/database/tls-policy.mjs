// Turns form input into the plugin's connection descriptor and never lets a TLS setting weaken silently.
import { X509Certificate } from 'node:crypto';
import net from 'node:net';
import { HttpError } from '../http/errors.mjs';

export const ACK_TEXT = 'I understand this connection is encrypted but not verified';
const TLS_URL_PARAMS = ['sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat'];
const bad = (field, reason, message) => new HttpError('bad_input', message, { details: { field, reason } });

export function isLoopbackHost(host) {
  const h = String(host)
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  return h === 'localhost' || h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
}

function parseUrl(field, value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw bad(field, 'url', `${field} is not a valid URL`);
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol))
    throw bad(field, 'scheme', `${field} must start with postgres:// or postgresql://`);
  if (url.hostname === '') throw bad(field, 'host', `${field} needs a host`);
  if (TLS_URL_PARAMS.some((key) => url.searchParams.has(key)))
    throw bad(field, 'tls_in_url', 'set the TLS mode in its own field, not in the URL');
  return url;
}

const certificates = (pem) => String(pem).match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];

export function fingerprintOf(pem) {
  const first = certificates(pem)[0];
  if (first === undefined) throw bad('ca_pem', 'no_certificate', 'paste 1 to 10 PEM certificates');
  return new X509Certificate(first).fingerprint256;
}

export function validateConnectionInput(input) {
  const owner = parseUrl('owner_url', input.owner_url);
  const runtime = parseUrl('runtime_url', input.runtime_url);
  const hasCa = typeof input.ca_pem === 'string' && input.ca_pem.trim() !== '';
  let mode = input.tls_mode ?? 'verify-full';
  if (!['verify-full', 'verify-ca-pinned', 'encrypted-unverified', 'plain-local'].includes(mode))
    throw bad('tls_mode', 'unknown', 'unknown TLS mode');
  if (hasCa) {
    if (/PRIVATE KEY/.test(input.ca_pem))
      throw bad('ca_pem', 'private_key', 'the CA field must hold certificates only');
    const blocks = certificates(input.ca_pem);
    if (blocks.length === 0 || blocks.length > 10)
      throw bad('ca_pem', 'no_certificate', 'paste 1 to 10 PEM certificates');
    for (const block of blocks) {
      try {
        new X509Certificate(block);
      } catch {
        throw bad('ca_pem', 'unreadable', 'a certificate could not be read');
      }
    }
    if (mode === 'encrypted-unverified' || mode === 'plain-local')
      throw bad('ca_pem', 'ca_with_mode', 'a CA certificate needs full or pinned verification');
    mode = 'verify-ca-pinned';
  } else if (mode === 'verify-ca-pinned') throw bad('ca_pem', 'ca_required', 'the pinned mode needs a CA certificate');
  const descriptor = {
    runtime_url: String(input.runtime_url),
    owner_url: String(input.owner_url),
    pooled: input.pooled === true,
    tls_mode: mode,
  };
  if (hasCa) descriptor.ca_pem = input.ca_pem;
  if (mode === 'encrypted-unverified') {
    if (input.acknowledge_unverified !== true || input.acknowledgement !== ACK_TEXT)
      throw bad('acknowledgement', 'acknowledgement_required', `type exactly: ${ACK_TEXT}`);
    descriptor.acknowledge_unverified = true;
  }
  if (mode === 'plain-local') {
    const local = (u) =>
      isLoopbackHost(u.hostname) || (input.local === true && !u.hostname.includes('.') && !net.isIP(u.hostname));
    if (!local(owner) || !local(runtime))
      throw bad(
        'tls_mode',
        'plain_not_local',
        'plain text is allowed only for loopback or a flagged single-label service name',
      );
    descriptor.local = true;
  }
  return {
    descriptor,
    warnings: mode === 'encrypted-unverified' ? ['database-tls-unverified'] : [],
    summary: {
      tls_mode: mode,
      pooled: descriptor.pooled,
      ca_fingerprint: hasCa ? fingerprintOf(input.ca_pem) : null,
      unverified: mode === 'encrypted-unverified',
      local: mode === 'plain-local',
    },
  };
}

const CHAIN = [
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
];
export function tlsFindings(facts) {
  const code = facts?.tls_error_code ?? null;
  if (code === null) return null;
  if (CHAIN.includes(code)) {
    return {
      code,
      summary:
        'The server certificate is not signed by a CA this system trusts. Many managed vendors use a private CA.',
      choices: [
        {
          id: 'pin_ca',
          label:
            'Paste the CA certificate from your vendor documentation (recommended); it is pinned and shown as a fingerprint',
        },
        {
          id: 'unverified',
          label:
            'Use encrypted-unverified: encrypted, certificate not checked; needs a typed acknowledgement and is flagged at every boot',
        },
      ],
    };
  }
  if (code === 'CERT_HAS_EXPIRED')
    return {
      code,
      summary: 'The server certificate has expired.',
      choices: [{ id: 'fix_server', label: 'Renew the certificate at your vendor, then test again' }],
    };
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID')
    return {
      code,
      summary: 'The host name does not match the certificate.',
      choices: [{ id: 'use_cert_host', label: 'Use the host name printed on the certificate in the connection URL' }],
    };
  return {
    code,
    summary: 'The TLS handshake failed.',
    choices: [{ id: 'pin_ca', label: 'Paste the CA certificate from your vendor documentation' }],
  };
}
