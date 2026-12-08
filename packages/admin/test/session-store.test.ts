import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionStore, type StorageLike, TOKEN_KEY } from '../src/auth/session-store.ts';

const memory = (): StorageLike & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
};

test('set keeps the token in memory and in storage under one key', () => {
  const storage = memory();
  const store = createSessionStore(storage);
  store.set('abc');
  assert.deepEqual([...storage.data.keys()], [TOKEN_KEY]);
  assert.equal(store.has(), true);
});
test('a new store restores the saved token', () => {
  const storage = memory();
  createSessionStore(storage).set('abc');
  const fresh = createSessionStore(storage);
  assert.equal(fresh.has(), false);
  assert.equal(fresh.restore(), true);
  assert.equal(fresh.getToken(), 'abc');
});
test('clear removes memory and storage and tells subscribers once', () => {
  const storage = memory();
  const store = createSessionStore(storage);
  let calls = 0;
  store.subscribe(() => {
    calls += 1;
  });
  store.set('abc');
  store.clear();
  store.clear();
  assert.equal(storage.data.size, 0);
  assert.equal(store.has(), false);
  assert.equal(calls, 2);
});
test('getToken is null when signed out and after clear', () => {
  const store = createSessionStore(memory());
  assert.equal(store.getToken(), null);
  store.set('abc');
  store.clear();
  assert.equal(store.getToken(), null);
});
test('getToken is the only member that returns the token, and it never shows up in a copy of the store', () => {
  const store = createSessionStore(memory());
  store.set('super-secret-value');
  for (const [name, member] of Object.entries(store)) {
    if (typeof member !== 'function' || name === 'getToken' || name === 'set' || name === 'subscribe') continue;
    assert.ok(!String((member as () => unknown)()).includes('super-secret-value'), name);
  }
  assert.equal(JSON.stringify(store), '{}'); // functions only: no data property holds the value
});
test('blocked storage does not break the tab session', () => {
  const blocked: StorageLike = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
    removeItem() {
      throw new Error('blocked');
    },
  };
  const store = createSessionStore(blocked);
  assert.equal(store.restore(), false);
  store.set('abc');
  assert.equal(store.has(), true);
  store.clear();
  assert.equal(store.has(), false);
});
