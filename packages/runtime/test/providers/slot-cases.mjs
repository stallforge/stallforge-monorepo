// Runs the contract slot-shape cases against a handler map.
import assert from 'node:assert/strict';
import test from 'node:test';
import cacheShape from '#contracts/slot-shapes/cache.json' with { type: 'json' };
import lockShape from '#contracts/slot-shapes/lock.json' with { type: 'json' };
import queueShape from '#contracts/slot-shapes/queue.json' with { type: 'json' };
import { subsetProblems, substitute } from '#contracts/src/slot-shapes/cases.mjs';
import { createMemoryCache } from '../../src/cache/memory-cache.mjs';
import { createSharedCache } from '../../src/providers/cache-shared.mjs';
import { createLeaseLocks } from '../../src/providers/lock.mjs';
import { createDatabaseQueue } from '../../src/providers/queue.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from '../outbox/helpers.mjs';

const DEFAULT_SCOPE = { tenant: 't1', store: 's1' };

async function runCase(shapeCase, handlers) {
  const outputs = {};
  for (const [index, step] of shapeCase.steps.entries()) {
    const handler = handlers[step.handler];
    if (typeof handler !== 'function') throw new Error(`no handler for ${step.handler}`);
    const input = substitute(step.input ?? {}, outputs);
    let output;
    let error = null;
    try {
      output = await handler(input);
    } catch (err) {
      error = err;
    }
    if (step.expect?.error) {
      assert.equal(error?.code, step.expect.error, `${shapeCase.id} step ${index}`);
      continue;
    }
    if (error) throw error;
    const expected = substitute(step.expect?.output ?? {}, outputs);
    const problems = subsetProblems(expected, output);
    assert.equal(problems.length, 0, `${shapeCase.id} step ${index}: ${problems.join('; ')}`);
    const name = step.as ?? `step${index}`;
    outputs[name] = output;
  }
}

function queueHandlers(queue) {
  return {
    enqueue: (input) => queue.enqueue({ ...input, scope: input.scope ?? DEFAULT_SCOPE }),
    reserve: async (input) => {
      const messages = await queue.reserve({ ...input, scope: input.scope ?? DEFAULT_SCOPE });
      return { messages };
    },
    acknowledge: (input) => queue.acknowledge({ ...input, scope: input.scope ?? DEFAULT_SCOPE }),
    depth: (input) => queue.depth({ ...input, scope: input.scope ?? DEFAULT_SCOPE }),
  };
}

function lockHandlers(locks) {
  return {
    acquire: (input) => locks.acquire(input),
    release: (input) => locks.release(input),
    extend: (input) => locks.extend(input),
  };
}

function cacheHandlers(cache) {
  return {
    get: (input) => cache.get(input),
    set: (input) => cache.set(input),
    delete: (input) => cache.delete(input),
    clear: (input) => cache.clear(input),
  };
}

function register(label, shape, openHandlers, { skip = false } = {}) {
  for (const shapeCase of shape.cases) {
    test(`${label}: ${shapeCase.id}`, { skip }, async (t) => {
      const handlers = await openHandlers(t);
      await runCase(shapeCase, handlers);
    });
  }
}

register('sqlite queue', queueShape, async (t) =>
  queueHandlers(createDatabaseQueue({ store: await openSqliteStore(t) })),
);
register(
  'postgres queue',
  queueShape,
  async (t) => queueHandlers(createDatabaseQueue({ store: await openPostgresStore(t) })),
  { skip: skipPg },
);

register('sqlite lock', lockShape, async (t) => lockHandlers(createLeaseLocks({ store: await openSqliteStore(t) })));
register(
  'postgres lock',
  lockShape,
  async (t) => lockHandlers(createLeaseLocks({ store: await openPostgresStore(t) })),
  { skip: skipPg },
);

register('sqlite memory cache', cacheShape, async () => cacheHandlers(createMemoryCache()));
register('sqlite shared cache', cacheShape, async (t) => {
  const store = await openSqliteStore(t);
  const cache = createSharedCache({ cache: createMemoryCache(), store });
  t.after(() => cache.stop());
  return cacheHandlers(cache);
});
register(
  'postgres shared cache',
  cacheShape,
  async (t) => {
    const store = await openPostgresStore(t);
    const cache = createSharedCache({ cache: createMemoryCache(), store });
    t.after(() => cache.stop());
    return cacheHandlers(cache);
  },
  { skip: skipPg },
);
