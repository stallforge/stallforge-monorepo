// One behavior list for every store: SQLite and the provider store must pass the same cases. Only TEXT, INTEGER and
// BIGINT columns are used, the types the portable migration rules allow.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const TABLE = `CREATE TABLE items (
  id TEXT PRIMARY KEY,
  note TEXT NOT NULL,
  n INTEGER NOT NULL,
  big BIGINT
)`;

const code = (expected) => (error) => {
  assert.equal(error?.code, expected, `${error?.code}: ${error?.message}`);
  return true;
};

/**
 * @param {string} name label of the engine
 * @param {(t: import('node:test').TestContext, options: { onHookError: (error: unknown) => void }) => Promise<any>} open
 *   opens a fresh, empty store
 * @param {{ skip?: string | false }} [options]
 */
export function runStoreContract(name, open, { skip = false } = {}) {
  const make = async (t, options = {}) => {
    const store = await open(t, { onHookError: () => {}, ...options });
    await store.exec(TABLE);
    return store;
  };

  test(`${name}: exec runs several statements; run, get and all answer as agreed`, { skip }, async (t) => {
    const store = await make(t);
    await store.exec(
      "CREATE TABLE other (id TEXT PRIMARY KEY); INSERT INTO other (id) VALUES ('x'); INSERT INTO other (id) VALUES ('y')",
    );
    assert.deepEqual(await store.all('SELECT id FROM other ORDER BY id'), [{ id: 'x' }, { id: 'y' }]);
    assert.equal((await store.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['a', 'one', 1])).changes, 1);
    assert.equal((await store.run('UPDATE items SET n = n + 1')).changes, 1);
    assert.equal((await store.run('DELETE FROM items WHERE id = ?', ['nothing'])).changes, 0);
    assert.equal(await store.get('SELECT id FROM items WHERE id = ?', ['missing']), null);
    const row = await store.get('SELECT id, n FROM items WHERE id = ?', ['a']);
    assert.deepEqual(row, { id: 'a', n: 2 });
    row.n = 99;
    assert.deepEqual(await store.get('SELECT n FROM items WHERE id = ?', ['a']), { n: 2 });
    assert.deepEqual(await store.all('SELECT id FROM items WHERE id = ?', ['missing']), []);
  });

  test(`${name}: parameters are checked and values round trip`, { skip }, async (t) => {
    const store = await make(t);
    for (const bad of [undefined, {}, [], Number.NaN, Number.POSITIVE_INFINITY, () => 1]) {
      await assert.rejects(
        store.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['p', bad, 1]),
        code('store_misuse'),
      );
    }
    await assert.rejects(store.get('SELECT 1 AS one', 'not an array'), code('store_misuse'));
    const text = 'zażółć gęślą jaźń \u{1F600} "quoted" \'single\' ?';
    await store.run('INSERT INTO items (id, note, n, big) VALUES (?, ?, ?, ?)', ['empty', '', 0, null]);
    await store.run('INSERT INTO items (id, note, n, big) VALUES (?, ?, ?, ?)', ['uni', text, 7, 12_345_678_901n]);
    assert.deepEqual(await store.get('SELECT note, big FROM items WHERE id = ?', ['empty']), { note: '', big: null });
    assert.deepEqual(await store.get('SELECT note, big FROM items WHERE id = ?', ['uni']), {
      note: text,
      big: 12_345_678_901,
    });
  });

  test(`${name}: commit makes rows visible and a thrown error rolls back and is rethrown as the same object`, {
    skip,
  }, async (t) => {
    const store = await make(t);
    const value = await store.transaction(async (tx) => {
      await tx.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['kept', 'k', 1]);
      assert.equal(tx.inTransaction, true);
      return 'result';
    });
    assert.equal(value, 'result');
    assert.deepEqual(await store.all('SELECT id FROM items'), [{ id: 'kept' }]);
    const failure = new Error('rollback me');
    await assert.rejects(
      store.transaction(async (tx) => {
        await tx.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['gone', 'g', 1]);
        throw failure;
      }),
      (error) => error === failure,
    );
    assert.deepEqual(await store.all('SELECT id FROM items'), [{ id: 'kept' }]);
  });

  test(`${name}: after-commit hooks run in order after commit, never after rollback, and a failing hook is counted`, {
    skip,
  }, async (t) => {
    const seen = [];
    const reported = [];
    const store = await make(t, { onHookError: (error) => reported.push(error) });
    await store.transaction(async (tx) => {
      tx.afterCommit(async () => {
        seen.push(['first', (await store.all('SELECT id FROM items')).length]);
      });
      await tx.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['h', 'h', 1]);
      tx.afterCommit(() => seen.push(['second']));
    });
    assert.deepEqual(seen, [['first', 1], ['second']]);
    seen.length = 0;
    await assert.rejects(
      store.transaction(async (tx) => {
        tx.afterCommit(() => seen.push(['never']));
        throw new Error('no');
      }),
    );
    assert.deepEqual(seen, []);
    const before = store.hookFailures;
    const failure = new Error('hook failed');
    await store.transaction(async (tx) => {
      await tx.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['h2', 'h', 1]);
      tx.afterCommit(() => {
        throw failure;
      });
      tx.afterCommit(() => seen.push(['after failure']));
    });
    assert.equal(store.hookFailures, before + 1);
    assert.deepEqual(reported, [failure]);
    assert.deepEqual(seen, [['after failure']]);
    assert.deepEqual(await store.get('SELECT COUNT(*) AS c FROM items'), { c: 2 });
  });

  test(`${name}: nesting, a store call inside a transaction and a finished handle are refused`, { skip }, async (t) => {
    const store = await make(t);
    await store.transaction(async () => {
      await assert.rejects(
        store.transaction(async () => {}),
        code('store_misuse'),
      );
      await assert.rejects(store.get('SELECT 1 AS one'), code('store_misuse'));
    });
    let handle;
    await store.transaction(async (tx) => {
      handle = tx;
    });
    await assert.rejects(handle.get('SELECT 1 AS one'), code('store_closed'));
    assert.throws(() => handle.afterCommit(() => {}), code('store_closed'));
  });

  test(`${name}: a duplicate key is store_unique; not-null and check violations are store_constraint`, {
    skip,
  }, async (t) => {
    const store = await open(t, { onHookError: () => {} });
    await store.exec(`CREATE TABLE rules (
  id TEXT PRIMARY KEY,
  note TEXT NOT NULL,
  n INTEGER NOT NULL,
  CHECK (n >= 0)
)`);
    await store.run('INSERT INTO rules (id, note, n) VALUES (?, ?, ?)', ['a', 'x', 1]);
    await assert.rejects(
      store.run('INSERT INTO rules (id, note, n) VALUES (?, ?, ?)', ['a', 'y', 1]),
      code('store_unique'),
    );
    await assert.rejects(
      store.run('INSERT INTO rules (id, note, n) VALUES (?, ?, ?)', ['b', null, 1]),
      code('store_constraint'),
    );
    await assert.rejects(
      store.run('INSERT INTO rules (id, note, n) VALUES (?, ?, ?)', ['c', 'z', -1]),
      code('store_constraint'),
    );
    await assert.rejects(
      store.transaction((tx) => tx.run('INSERT INTO rules (id, note, n) VALUES (?, ?, ?)', ['a', 'y', 1])),
      code('store_unique'),
    );
    assert.deepEqual(await store.get('SELECT COUNT(*) AS c FROM rules'), { c: 1 });
  });

  test(`${name}: after close every call is store_closed and a second close is harmless`, { skip }, async (t) => {
    const store = await make(t);
    await store.close();
    await assert.rejects(store.get('SELECT 1 AS one'), code('store_closed'));
    await assert.rejects(store.exec('SELECT 1'), code('store_closed'));
    await assert.rejects(
      store.transaction(async () => {}),
      code('store_closed'),
    );
    await store.close();
  });

  test(`${name}: twenty parallel transactions each add one to a counter`, { skip }, async (t) => {
    const store = await make(t);
    await store.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['counter', 'c', 0]);
    await Promise.all(
      Array.from({ length: 20 }, () =>
        store.transaction(async (tx) => {
          await tx.run('UPDATE items SET n = n + 1 WHERE id = ?', ['counter']);
        }),
      ),
    );
    assert.deepEqual(await store.get('SELECT n FROM items WHERE id = ?', ['counter']), { n: 20 });
  });

  test(`${name}: thirty parallel transactions queue past the provider open-transaction cap`, { skip }, async (t) => {
    const store = await make(t);
    await store.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['burst', 'b', 0]);
    await Promise.all(
      Array.from({ length: 30 }, () =>
        store.transaction(async (tx) => {
          await tx.run('UPDATE items SET n = n + 1 WHERE id = ?', ['burst']);
        }),
      ),
    );
    assert.deepEqual(await store.get('SELECT n FROM items WHERE id = ?', ['burst']), { n: 30 });
  });

  test(`${name}: INTEGER and BIGINT values read back as JavaScript numbers`, { skip }, async (t) => {
    const store = await make(t);
    await store.run('INSERT INTO items (id, note, n, big) VALUES (?, ?, ?, ?)', [
      'num',
      'n',
      2_147_483_647,
      9_007_199_254_740_991,
    ]);
    const row = await store.get('SELECT n, big FROM items WHERE id = ?', ['num']);
    assert.equal(typeof row.n, 'number');
    assert.equal(typeof row.big, 'number');
    assert.deepEqual(row, { n: 2_147_483_647, big: 9_007_199_254_740_991 });
    const summed = await store.get('SELECT SUM(n) AS total, MAX(big) AS top FROM items');
    assert.equal(Number(summed.total), 2_147_483_647);
    assert.equal(Number(summed.top), 9_007_199_254_740_991);
  });
}
