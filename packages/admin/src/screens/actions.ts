import { fillRoute, isDeclaredRoute, pick } from './bindings.ts';

export type ActionDef = {
  route: string;
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: Record<string, { bind: string } | string | number | boolean>;
  confirm?: { title: string; text: string; confirmLabel: string };
  successText?: string;
};
export type ActionPlan = {
  method: ActionDef['method'];
  url: string;
  body: string | undefined;
  headers: Record<string, string>;
  needsConfirm: boolean;
};

const METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Builds the request from declared fields only. `row` and `params` feed bindings and route parameters; nothing is evaluated. */
export function planAction(
  action: ActionDef,
  row: unknown,
  params: Readonly<Record<string, string>>,
  newKey: () => string,
): ActionPlan | null {
  if (!METHODS.has(action.method) || !isDeclaredRoute(action.route)) return null;
  const rowParams: Record<string, string> = { ...params };
  for (const name of action.route.matchAll(/:([A-Za-z][A-Za-z0-9_]{0,31})/g)) {
    const param = name[1];
    if (param === undefined) continue;
    const found = pick(row, param);
    if (typeof found === 'string' || typeof found === 'number') rowParams[param] = String(found);
  }
  const url = fillRoute(action.route, rowParams);
  if (url === null) return null;
  let body: string | undefined;
  if (action.body !== undefined) {
    const out: Record<string, unknown> = {};
    for (const [field, spec] of Object.entries(action.body)) {
      if (typeof spec === 'object') {
        const value = pick(row, spec.bind);
        if (value !== undefined) out[field] = value;
      } else {
        out[field] = spec;
      }
    }
    body = JSON.stringify(out);
  }
  return {
    method: action.method,
    url,
    body,
    headers: { 'idempotency-key': newKey(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    needsConfirm: action.confirm !== undefined,
  };
}

export type Outcome = { ok: true; text: string | null } | { ok: false; text: string };

/** Success shows the declared text. Failure shows the server's own message, cut to 300 characters, as plain text. */
export async function outcomeOf(
  res: { ok: boolean; status: number; json(): Promise<unknown> },
  action: ActionDef,
): Promise<Outcome> {
  if (res.ok) return { ok: true, text: action.successText ?? null };
  const body = await res.json().catch(() => null);
  const message = pick(body, 'error.message');
  return {
    ok: false,
    text: typeof message === 'string' && message !== '' ? message.slice(0, 300) : `The request failed (${res.status}).`,
  };
}
