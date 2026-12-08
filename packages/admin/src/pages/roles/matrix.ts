export type Catalog = {
  owners: readonly {
    owner: string;
    resources: readonly { resource: string; operations: readonly string[] }[];
  }[];
};
export type RoleInput = {
  id: string;
  name: string;
  description: string;
  is_system: boolean;
  policies: readonly string[];
  require_mfa?: boolean;
};
export type Cell = {
  policy: string;
  resource: string;
  operation: string;
  held: boolean;
  /** viaWildcard means a `resource:*` or `*:*` entry grants it; toggling it off expands the wildcard first. */
  viaWildcard: boolean;
  locked: null | 'platform_only' | 'system_role' | 'read_only';
  error: string | null;
};
export type Row = { resource: string; operations: readonly string[] };
export type Group = { owner: string; rows: readonly Row[] };
export type Matrix = {
  groups: readonly Group[];
  catalog: ReadonlyMap<string, readonly string[]>;
  original: Readonly<Record<string, readonly string[]>>;
  edited: Readonly<Record<string, readonly string[]>>;
  platformOnly: ReadonlySet<string>;
  canEditPlatformOnly: boolean;
  readOnly: boolean;
  roles: readonly RoleInput[];
  errors: Readonly<Record<string, string>>;
};

const collator = new Intl.Collator('en', { numeric: true });

export function buildMatrix(input: {
  policies: Catalog;
  roles: readonly RoleInput[];
  platformOnly?: ReadonlySet<string>;
  canEditPlatformOnly?: boolean;
  readOnly?: boolean;
}): Matrix {
  const catalog = new Map<string, readonly string[]>();
  const owners = [...input.policies.owners].sort((a, b) =>
    a.owner === 'core' ? -1 : b.owner === 'core' ? 1 : collator.compare(a.owner, b.owner),
  );
  const groups = owners.map((o) => ({
    owner: o.owner,
    rows: [...o.resources]
      .sort((a, b) => collator.compare(a.resource, b.resource))
      .map((r) => {
        const operations = [...r.operations].sort(collator.compare);
        catalog.set(r.resource, operations);
        return { resource: r.resource, operations };
      }),
  }));
  const original: Record<string, readonly string[]> = {};
  for (const role of input.roles) original[role.id] = [...role.policies].sort();
  return {
    groups,
    catalog,
    original,
    edited: { ...original },
    platformOnly: input.platformOnly ?? new Set(),
    canEditPlatformOnly: input.canEditPlatformOnly ?? false,
    readOnly: input.readOnly ?? false,
    roles: input.roles,
    errors: {},
  };
}

export const policyOf = (resource: string, operation: string): string => `${resource}:${operation}`;

function grants(held: ReadonlySet<string>, resource: string, operation: string): 'explicit' | 'wildcard' | null {
  if (held.has(policyOf(resource, operation))) return 'explicit';
  if (held.has('*:*') || held.has(`${resource}:*`)) return 'wildcard';
  return null;
}

export function cellOf(matrix: Matrix, roleId: string, resource: string, operation: string): Cell {
  const role = matrix.roles.find((r) => r.id === roleId);
  const held = new Set(matrix.edited[roleId] ?? []);
  const how = grants(held, resource, operation);
  const policy = policyOf(resource, operation);
  const locked: Cell['locked'] = role?.is_system
    ? 'system_role'
    : matrix.readOnly
      ? 'read_only'
      : matrix.platformOnly.has(policy) && !matrix.canEditPlatformOnly
        ? 'platform_only'
        : null;
  return {
    policy,
    resource,
    operation,
    held: how !== null,
    viaWildcard: how === 'wildcard',
    locked,
    error: matrix.errors[`${roleId}|${policy}`] ?? null,
  };
}

/** Returns a new matrix; a locked cell returns the same matrix object so callers can detect "nothing changed". */
export function toggle(matrix: Matrix, roleId: string, policy: string): Matrix {
  const [resource, operation] = policy.split(':') as [string, string];
  const cell = cellOf(matrix, roleId, resource, operation);
  if (cell.locked !== null) return matrix;
  const next = new Set(matrix.edited[roleId] ?? []);
  if (cell.held && cell.viaWildcard) {
    const wasAll = next.delete('*:*');
    next.delete(`${resource}:*`);
    const targets = wasAll ? [...matrix.catalog.entries()] : [[resource, matrix.catalog.get(resource) ?? []] as const];
    for (const [res, ops] of targets) for (const op of ops) next.add(policyOf(res, op));
    next.delete(policy);
  } else if (cell.held) {
    next.delete(policy);
  } else {
    next.add(policy);
  }
  const errors = { ...matrix.errors };
  delete errors[`${roleId}|${policy}`];
  return { ...matrix, edited: { ...matrix.edited, [roleId]: [...next].sort() }, errors };
}

export function dirty(matrix: Matrix, roleId: string): { added: readonly string[]; removed: readonly string[] } {
  const before = new Set(matrix.original[roleId] ?? []);
  const after = new Set(matrix.edited[roleId] ?? []);
  return {
    added: [...after].filter((p) => !before.has(p)).sort(),
    removed: [...before].filter((p) => !after.has(p)).sort(),
  };
}

/** Body for PUT /api/roles/:id. The server answers 409 for the system role, so it is never sent. */
export function diffToUpdate(
  role: RoleInput & { version?: string | number },
  edited: { name?: string; description?: string; policies: readonly string[] },
): { name: string; description: string; policies: string[]; version?: string | number } {
  const body: { name: string; description: string; policies: string[]; version?: string | number } = {
    name: (edited.name ?? role.name).trim(),
    description: (edited.description ?? role.description).trim(),
    policies: [...new Set(edited.policies)].sort(),
  };
  if (role.version !== undefined) body.version = role.version;
  return body;
}

/**
 * True when, after the edit, none of the roles the member holds still grants every permission needed to
 * reach this page.
 */
export function selfLockout(
  matrix: Matrix,
  session: { roleIds: readonly string[] },
  needed: readonly string[],
): { lockedOut: boolean; missing: readonly string[] } {
  const held = new Set<string>();
  for (const id of session.roleIds) for (const p of matrix.edited[id] ?? []) held.add(p);
  const has = (policy: string) => {
    const [resource] = policy.split(':') as [string, string];
    return held.has('*:*') || held.has(`${resource}:*`) || held.has(policy);
  };
  const missing = needed.filter((p) => !has(p));
  return { lockedOut: missing.length > 0, missing };
}

/** Puts a server refusal on the cell it names. Falls back to the first policy found in the message. */
export function applyRefusal(
  matrix: Matrix,
  roleId: string,
  error: { code: string; message: string; details?: { policies?: readonly string[] } },
): Matrix {
  if (!['conflict', 'rbac_platform_only', 'platform_only'].includes(error.code)) return matrix;
  const named = error.details?.policies ?? [...matrix.platformOnly].filter((p) => error.message.includes(p));
  const errors = { ...matrix.errors };
  for (const policy of named) errors[`${roleId}|${policy}`] = error.message;
  return { ...matrix, errors };
}
