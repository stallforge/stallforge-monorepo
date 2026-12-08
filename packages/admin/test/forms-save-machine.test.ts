import assert from 'node:assert/strict';
import test from 'node:test';
import { canSave, INITIAL, nextSave, type SaveState } from '../src/forms/save-machine.ts';

const answer = (op: 'save' | 'validate', status: number, body: unknown = {}) => ({
  type: 'answer' as const,
  op,
  status,
  body,
});
const saving: SaveState = { status: 'saving' };
const ERR = { errors: [{ path: '/note', code: 'maxLength', params: { limit: 40 } }] };

test('idle to saving to saved on a 200', () => {
  let s = nextSave(INITIAL, { type: 'save' });
  assert.equal(s.status, 'saving');
  s = nextSave(s, answer('save', 200, { version: 'v1:bbbb' }));
  assert.equal(s.status, 'saved');
});
test('validating answers with no errors return to idle, with errors become invalid', () => {
  const v = nextSave(INITIAL, { type: 'validate' });
  assert.equal(v.status, 'validating');
  assert.equal(nextSave(v, answer('validate', 200, { valid: true, errors: [] })).status, 'idle');
  const bad = nextSave(v, answer('validate', 200, { valid: false, errors: ERR.errors }));
  assert.equal(bad.status, 'invalid');
});
test('a 422 or a 400 with errors is invalid and keeps the error list', () => {
  for (const status of [400, 422]) {
    const s = nextSave(saving, answer('save', status, ERR));
    assert.equal(s.status, 'invalid');
    assert.deepEqual(s.status === 'invalid' && s.errors.length, 1);
  }
});
test('a 400 with no usable errors is a plain failure', () =>
  assert.deepEqual(nextSave(saving, answer('save', 400, { error: { code: 'bad_input' } })), {
    status: 'failed',
    httpStatus: 400,
  }));
test('a 409 is a conflict with no server copy yet, and the server copy arrives after', () => {
  const c = nextSave(saving, answer('save', 409, { error: { code: 'conflict' } }));
  assert.deepEqual(c, { status: 'conflict', server: null });
  const loaded = nextSave(c, { type: 'server-loaded', server: { version: 'v1:cccc', values: { note: 'theirs' } } });
  assert.deepEqual(loaded, { status: 'conflict', server: { version: 'v1:cccc', values: { note: 'theirs' } } });
});
test('a conflict is left only by choosing reload or keep editing, not by typing or saving', () => {
  const c: SaveState = { status: 'conflict', server: null };
  assert.equal(nextSave(c, { type: 'edit' }), c);
  assert.equal(nextSave(c, { type: 'save' }), c);
  assert.equal(nextSave(c, { type: 'keep-editing' }).status, 'idle');
  assert.equal(nextSave(c, { type: 'reload' }).status, 'idle');
});
test('403 is forbidden and the save button stays off', () => {
  const s = nextSave(saving, answer('save', 403));
  assert.equal(s.status, 'forbidden');
  assert.equal(nextSave(s, { type: 'save' }), s);
});
test('a network failure is offline, and saving resumes only after the connection is back', () => {
  const s = nextSave(saving, answer('save', 0, null));
  assert.equal(s.status, 'offline');
  assert.equal(nextSave(s, { type: 'save' }), s);
  assert.equal(nextSave(s, { type: 'online' }).status, 'idle');
});
test('a server failure is failed with its status, and typing clears it', () => {
  const s = nextSave(saving, answer('save', 503));
  assert.deepEqual(s, { status: 'failed', httpStatus: 503 });
  assert.equal(nextSave(s, { type: 'edit' }).status, 'idle');
});
test('typing clears a saved or invalid result line', () => {
  assert.equal(nextSave({ status: 'saved' }, { type: 'edit' }).status, 'idle');
  assert.equal(nextSave({ status: 'invalid', errors: [] }, { type: 'edit' }).status, 'idle');
});
test('a second press while a request is out does nothing', () => {
  assert.equal(nextSave(saving, { type: 'save' }), saving);
  assert.equal(nextSave({ status: 'validating' }, { type: 'save' }).status, 'validating');
});
test('an answer for the wrong operation or with no request out is ignored', () => {
  assert.equal(nextSave(INITIAL, answer('save', 200)), INITIAL);
  assert.equal(nextSave(saving, answer('validate', 200)), saving);
});
test('canSave is true only for a dirty, writable form with no request out, conflict, refusal or lost connection', () => {
  assert.equal(canSave(INITIAL, false, true), true);
  assert.equal(canSave(INITIAL, true, true), false); // read-only
  assert.equal(canSave(INITIAL, false, false), false); // nothing changed
  for (const s of [
    saving,
    { status: 'conflict', server: null },
    { status: 'forbidden' },
    { status: 'offline' },
  ] as SaveState[])
    assert.equal(canSave(s, false, true), false, s.status);
  assert.equal(canSave({ status: 'invalid', errors: [] }, false, true), true);
});
test('no event leaves the machine in a state without a status', () => {
  const states: SaveState[] = [
    INITIAL,
    saving,
    { status: 'validating' },
    { status: 'saved' },
    { status: 'conflict', server: null },
    { status: 'invalid', errors: [] },
    { status: 'offline' },
    { status: 'forbidden' },
    { status: 'failed', httpStatus: 500 },
  ];
  const events = [
    { type: 'save' },
    { type: 'validate' },
    { type: 'edit' },
    { type: 'keep-editing' },
    { type: 'reload' },
    { type: 'online' },
    answer('save', 200),
    answer('validate', 409),
    answer('save', 0),
  ] as const;
  for (const s of states) for (const e of events) assert.equal(typeof nextSave(s, e).status, 'string');
});
