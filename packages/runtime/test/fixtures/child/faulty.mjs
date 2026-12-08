// Hostile handlers for direct supervisor fault tests. These bypass the loader scan on purpose.
export const handlers = {
  spin: async () => {
    for (;;) {
      /* block the event loop */
    }
  },
  hang: async () => new Promise(() => {}),
  exit: async () => {
    const proc = process.getBuiltinModule('node:process');
    proc.exit(3);
  },
  ok: async (input) => ({ ok: true, n: input?.n ?? 0 }),
  flood: async (input, ctx) => {
    const n = Number(input?.n ?? 20);
    const jobs = [];
    for (let i = 0; i < n; i += 1) jobs.push(ctx.sdk.settings.get({ key: 'x' }).catch((error) => error));
    return { results: await Promise.all(jobs) };
  },
  raw: async (input) => {
    const messages = Array.isArray(input?.messages) ? input.messages : [];
    for (const message of messages) process.send(message);
    return { sent: messages.length };
  },
  hog: async () => {
    const chunks = [];
    for (;;) chunks.push(Buffer.alloc(1024 * 1024, 0x61).toString('utf8'));
  },
  chatty: async () => {
    const line = `${'x'.repeat(1024)}\n`;
    for (let i = 0; i < 1024; i += 1) process.stdout.write(line);
    return { ok: true };
  },
  slowDispose: async () => ({ ok: true }),
};

export default {
  async activate() {},
  async dispose() {
    await new Promise(() => {});
  },
};
