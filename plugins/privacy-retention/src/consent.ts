import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, isCode, limitOf, nowIso, type Row, textOf } from './common.ts';
import { appendLedger } from './ledger.ts';

const PURPOSE_RE = /^[a-z][a-z0-9_]{0,40}$/;

function purposeOf(value: unknown): string {
  const text = textOf(value, 'purpose');
  if (!PURPOSE_RE.test(text)) throw fail('bad_input', 'purpose must match the allowed pattern');
  return text;
}

function policyVersionOf(value: unknown): string {
  const text = textOf(value, 'policy_version');
  if (text.length > 64) throw fail('bad_input', 'policy_version must be 1 to 64 characters');
  return text;
}

export async function recordConsent(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  for (const key of Object.keys(body)) {
    if (key !== 'customer_id' && key !== 'purpose' && key !== 'granted' && key !== 'policy_version') {
      throw fail('bad_input', `body must not include ${key}`);
    }
  }
  const customerId = textOf(body.customer_id, 'customer_id');
  const purpose = purposeOf(body.purpose);
  if (typeof body.granted !== 'boolean') throw fail('bad_input', 'granted must be a boolean');
  const granted = body.granted;
  const policyVersion = policyVersionOf(body.policy_version);
  const now = nowIso();

  const inserted = await ctx.sdk.data.insert_if_absent({
    table: 'consent_records',
    key: ['customer_id', 'purpose'],
    row: granted
      ? {
          customer_id: customerId,
          purpose,
          granted: true,
          granted_at: now,
          withdrawn_at: null,
          policy_version: policyVersion,
        }
      : {
          customer_id: customerId,
          purpose,
          granted: false,
          granted_at: null,
          withdrawn_at: now,
          policy_version: policyVersion,
        },
  });
  if (inserted.inserted) {
    await appendLedger(ctx, {
      kind: granted ? 'consent_granted' : 'consent_withdrawn',
      customer_id: customerId,
      details: { purpose, policy_version: policyVersion },
    });
    return { status: 201, body: inserted.row as Plain };
  }

  const existing = inserted.row as Row;
  if (Boolean(existing.granted) === granted && String(existing.policy_version) === policyVersion) {
    return { status: 200, body: { ...(existing as Plain as Record<string, Plain>), changed: false } };
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current =
      attempt === 0 ? existing : ((await ctx.sdk.data.get({ table: 'consent_records', id: existing.id })) as Row);
    const patch: Record<string, Plain> = {
      granted,
      withdrawn_at: granted ? null : now,
      policy_version: policyVersion,
    };
    if (granted) patch.granted_at = now;
    try {
      const updated = (await ctx.sdk.data.update({
        table: 'consent_records',
        id: current.id,
        expected_version: current.version,
        patch,
      })) as Row;
      await appendLedger(ctx, {
        kind: granted ? 'consent_granted' : 'consent_withdrawn',
        customer_id: customerId,
        details: { purpose, policy_version: policyVersion },
      });
      return { status: 200, body: updated as Plain };
    } catch (error) {
      if (isCode(error, 'version_conflict', 'precondition_failed') && attempt === 0) continue;
      throw error;
    }
  }
  throw fail('conflict', 'consent record changed while updating');
}

export async function listConsents(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const customerId = textOf(params.customer_id, 'customer_id');
  const query = asRecord(request.query) ?? {};
  const limit = limitOf(query);
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
  const page = await ctx.sdk.data.list({
    table: 'consent_records',
    where: { customer_id: customerId },
    limit,
    ...(cursor ? { cursor } : {}),
  });
  return {
    status: 200,
    body: { items: page.items, next_cursor: page.next_cursor },
  } as Plain;
}
