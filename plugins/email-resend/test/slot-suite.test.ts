import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runSlotSuite } from '#sdk/slot-suites';
import { createFakeResend, FAKE } from './support/fake-resend.ts';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the notification slot suite passes on the email channel', async () => {
  const fake = createFakeResend();
  const report = await runSlotSuite('notification', dir, {
    allowRelative: true,
    network: { fetchImpl: fake.fetchImpl },
    afterLoad: (
      _loaded: unknown,
      fixture: {
        host: {
          setSetting(p: string, k: string, v: unknown): void;
          setSecret(p: string, k: string, v: string): void;
        };
      },
    ) => {
      fixture.host.setSetting('email-resend', 'from_address', FAKE.from);
      fixture.host.setSecret('email-resend', 'api_key', FAKE.apiKey);
    },
  });
  const failed = (report.results ?? []).filter((item: { status: string }) => item.status !== 'pass');
  assert.deepEqual(
    failed,
    [],
    failed.map((item: { id: string; message?: string }) => `${item.id}: ${item.message ?? ''}`).join('; '),
  );
  assert.equal(report.ok, true);
});
