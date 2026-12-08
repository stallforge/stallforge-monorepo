// One outbound request that connects to an address the host already checked, so a second name lookup cannot move it.
// The url keeps the original name for the Host header and the TLS certificate check. Redirects are never followed.
import https from 'node:https';
import { HostError } from './errors.mjs';

const flatten = (headers) =>
  Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : String(value)]),
  );

export function pinnedRequest({
  url,
  address,
  family,
  method,
  headers,
  body,
  timeoutMs,
  maxBytes,
  transport = https,
  agent = null,
}) {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(timeoutMs);
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const fail = () =>
      finish(
        reject,
        signal.aborted
          ? new HostError('network_timeout', `no answer within ${timeoutMs} ms`)
          : new HostError('network_failed', 'the outbound call failed'),
      );
    const lookup = (_host, options, done) =>
      options?.all ? done(null, [{ address, family }]) : done(null, address, family);
    const req = transport.request(
      url,
      { method, headers, lookup, agent: agent ?? false, servername: url.hostname, signal },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            finish(reject, new HostError('payload_too_large', 'the response body is too large'));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () =>
          finish(resolve, { status: res.statusCode, headers: flatten(res.headers), bytes: Buffer.concat(chunks) }),
        );
        res.on('error', fail);
        res.on('aborted', fail);
      },
    );
    req.on('error', fail);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
