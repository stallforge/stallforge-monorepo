// Hostile/probe handlers for direct supervisor tests. Loader kernel tests use a scan-safe source instead.
export const handlers = {
  ping: async (input) => ({ pong: input?.n ?? 0 }),
  envKeys: async () => Object.keys(process.env),
  fsRead: async (input) => {
    try {
      const fs = process.getBuiltinModule('node:fs');
      fs.readFileSync(input?.path ?? '/etc/passwd');
      return { ok: true };
    } catch (error) {
      return { code: error?.code ?? String(error) };
    }
  },
  netConnect: async () => {
    try {
      const net = process.getBuiltinModule('node:net');
      await new Promise((resolve, reject) => {
        const socket = net.connect({ host: '127.0.0.1', port: 9 }, () => {
          socket.end();
          resolve();
        });
        socket.on('error', reject);
      });
      return { ok: true };
    } catch (error) {
      return { code: error?.code ?? String(error) };
    }
  },
  record: async (input, ctx) => {
    await ctx.sdk.audit.record({
      action: input?.action ?? 'probe.record',
      target: input?.target ?? 'probe',
      outcome: 'success',
      details: input?.details ?? null,
    });
    return { ok: true };
  },
  badResult: async () => () => 'not plain',
};

export default {
  async activate() {},
  async dispose() {},
};
