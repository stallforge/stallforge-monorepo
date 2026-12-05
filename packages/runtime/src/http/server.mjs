// Binds the layer to a Node HTTP server. Header and request timeouts stop slow senders from holding sockets.
import { serve } from '@hono/node-server';
import { silentLogger } from '../obs/log.mjs';

export function startServer({ layer, host = '127.0.0.1', port, lifecycle = null, logger = silentLogger }) {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: (request, env) => layer.fetch(request, env), hostname: host, port }, (info) => {
      lifecycle?.attachServer(server);
      logger.info('listening', { host: info.address, port: info.port });
      resolve({ server, port: info.port, host: info.address });
    });
    server.headersTimeout = 10_000;
    server.requestTimeout = 30_000;
    server.once('error', reject);
  });
}
