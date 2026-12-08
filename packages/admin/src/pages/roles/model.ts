export type RoleRow = {
  id: string;
  name: string;
  description: string;
  is_system: boolean;
  policies: readonly string[];
  user_count: number;
  require_mfa?: boolean;
};
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function sortRoles(rows: readonly RoleRow[], key: 'name' | 'user_count', dir: 'asc' | 'desc'): RoleRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) =>
    key === 'name'
      ? sign * collator.compare(a.name, b.name)
      : sign * (a.user_count - b.user_count) || collator.compare(a.name, b.name),
  );
}
export const filterRoles = (rows: readonly RoleRow[], query: string): RoleRow[] => {
  const q = query.trim().toLocaleLowerCase('en');
  return q === '' ? [...rows] : rows.filter((r) => r.name.toLocaleLowerCase('en').includes(q));
};
export type MfaState = 'required' | 'optional';
export const mfaState = (role: Pick<RoleRow, 'require_mfa'>): MfaState => (role.require_mfa ? 'required' : 'optional');
/** Delete is offered only when the server would accept it: not a system role and nobody holds it. */
export const canDelete = (role: Pick<RoleRow, 'is_system' | 'user_count'>): boolean =>
  !role.is_system && role.user_count === 0;
