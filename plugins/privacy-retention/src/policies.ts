import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, isCode, type Row, textOf } from './common.ts';
import { appendLedger } from './ledger.ts';

export const DATA_CLASSES = ['audit_logs', 'carts', 'sessions', 'customers', 'orders', 'files'] as const;
export const ACTIONS = ['keep', 'anonymize', 'delete'] as const;
export const PERSONAL_DATA_CLASSES: readonly string[] = DATA_CLASSES;

export const KEEP_WARNING = {
  code: 'keep_forever_personal_data',
  message:
    'Keeping personal data forever may conflict with privacy law. The operator is responsible for compliance. Ask for a legal check before you rely on this policy.',
};

export function warningsOf(policy: { data_class: string; action: string }): Array<{ code: string; message: string }> {
  return policy.action === 'keep' && PERSONAL_DATA_CLASSES.includes(policy.data_class) ? [KEEP_WARNING] : [];
}

export function unconfigured(dataClass: string) {
  return {
    data_class: dataClass,
    action: 'keep',
    retention_days: null,
    no_delete: false,
    configured: false,
  };
}

function parsePolicyBody(body: Record<string, Plain>, dataClass: string) {
  for (const key of Object.keys(body)) {
    if (key !== 'action' && key !== 'retention_days' && key !== 'no_delete') {
      throw fail('bad_input', `body must not include ${key}`);
    }
  }
  const action = textOf(body.action, 'action');
  if (!(ACTIONS as readonly string[]).includes(action)) {
    throw fail('bad_input', 'action must be keep, anonymize or delete');
  }
  let retentionDays: number | null = null;
  if (action === 'keep') {
    if (body.retention_days !== undefined && body.retention_days !== null) {
      throw fail('bad_input', 'keep policies must not set retention_days');
    }
  } else {
    if (typeof body.retention_days !== 'number' || !Number.isInteger(body.retention_days)) {
      throw fail('bad_input', 'retention_days must be an integer from 1 to 36500');
    }
    if (body.retention_days < 1 || body.retention_days > 36500) {
      throw fail('bad_input', 'retention_days must be an integer from 1 to 36500');
    }
    retentionDays = body.retention_days;
  }
  let noDelete = false;
  if (body.no_delete !== undefined && body.no_delete !== null) {
    if (typeof body.no_delete !== 'boolean') throw fail('bad_input', 'no_delete must be a boolean');
    noDelete = body.no_delete;
  }
  return { data_class: dataClass, action, retention_days: retentionDays, no_delete: noDelete };
}

function viewPolicy(row: Row) {
  return {
    id: row.id,
    version: row.version,
    data_class: row.data_class,
    action: row.action,
    retention_days: row.retention_days,
    no_delete: row.no_delete,
    configured: true,
  };
}

async function loadByClass(ctx: PluginContext, dataClass: string): Promise<Row | null> {
  const page = await ctx.sdk.data.list({
    table: 'retention_policies',
    where: { data_class: dataClass },
    limit: 1,
  });
  return page.items.length > 0 ? (page.items[0] as Row) : null;
}

export async function upsertRetentionPolicy(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const dataClass = textOf(params.data_class, 'data_class');
  if (!(DATA_CLASSES as readonly string[]).includes(dataClass)) {
    throw fail('bad_input', 'data_class is not a known retention class');
  }
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  const parsed = parsePolicyBody(body, dataClass);

  let existing = await loadByClass(ctx, dataClass);
  if (existing === null) {
    const inserted = await ctx.sdk.data.insert_if_absent({
      table: 'retention_policies',
      key: ['data_class'],
      row: {
        data_class: parsed.data_class,
        action: parsed.action,
        retention_days: parsed.retention_days,
        no_delete: parsed.no_delete,
      },
    });
    existing = inserted.row as Row;
    if (inserted.inserted) {
      await appendLedger(ctx, {
        kind: 'policy_set',
        details: {
          data_class: parsed.data_class,
          action: parsed.action,
          retention_days: parsed.retention_days,
          no_delete: parsed.no_delete,
        },
      });
      const policy = viewPolicy(existing);
      return { status: 200, body: { policy, warnings: warningsOf(parsed), changed: true } };
    }
  }

  if (
    String(existing.action) === parsed.action &&
    (existing.retention_days ?? null) === parsed.retention_days &&
    Boolean(existing.no_delete) === parsed.no_delete
  ) {
    const policy = viewPolicy(existing);
    return { status: 200, body: { policy, warnings: warningsOf(parsed), changed: false } };
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const updated = (await ctx.sdk.data.update({
        table: 'retention_policies',
        id: existing.id,
        expected_version: existing.version,
        patch: {
          action: parsed.action,
          retention_days: parsed.retention_days,
          no_delete: parsed.no_delete,
        },
      })) as Row;
      await appendLedger(ctx, {
        kind: 'policy_set',
        details: {
          data_class: parsed.data_class,
          action: parsed.action,
          retention_days: parsed.retention_days,
          no_delete: parsed.no_delete,
        },
      });
      const policy = viewPolicy(updated);
      return { status: 200, body: { policy, warnings: warningsOf(parsed), changed: true } };
    } catch (error) {
      if (isCode(error, 'version_conflict', 'precondition_failed') && attempt === 0) {
        existing = (await loadByClass(ctx, dataClass)) ?? existing;
        continue;
      }
      throw error;
    }
  }
  throw fail('conflict', 'retention policy changed while updating');
}

export async function listRetentionPolicies(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const items = [];
  for (const dataClass of DATA_CLASSES) {
    const row = await loadByClass(ctx, dataClass);
    if (row === null) {
      const policy = unconfigured(dataClass);
      items.push({ ...policy, warnings: [] });
    } else {
      const policy = viewPolicy(row);
      items.push({
        ...policy,
        warnings: warningsOf({ data_class: String(policy.data_class), action: String(policy.action) }),
      });
    }
  }
  return { status: 200, body: { items } };
}

export async function getRetentionPolicyService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const dataClass = textOf(input.data_class, 'data_class');
  if (!(DATA_CLASSES as readonly string[]).includes(dataClass)) {
    throw fail('bad_input', 'data_class is not a known retention class');
  }
  const row = await loadByClass(ctx, dataClass);
  if (row === null) return { policy: unconfigured(dataClass) };
  return { policy: viewPolicy(row) };
}
