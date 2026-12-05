import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { createLogger, redact } from '../../src/log/index.mjs';
import * as obsLog from '../../src/obs/log.mjs';

test('the route layer logger module is a shim over the one process logger', () => {
  assert.equal(obsLog.createLogger, createLogger);
  assert.equal(obsLog.redact, redact);
  assert.equal(typeof obsLog.revealed, 'function');
  obsLog.silentLogger.info('ignored');
  assert.equal(obsLog.silentLogger.child({}), obsLog.silentLogger);
  const source = fs.readFileSync(new URL('../../src/obs/log.mjs', import.meta.url), 'utf8');
  assert.ok(!/SENSITIVE_KEY\s*=/.test(source), 'the shim must not hold a second redactor');
});
