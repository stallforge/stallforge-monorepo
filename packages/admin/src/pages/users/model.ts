import { PERMISSIONS } from '../permissions.ts';

export type UserRow = {
  id: string;
  type: 'staff' | 'team' | 'api-key' | 'partner';
  display_name: string;
  email: string | null;
  status: 'active' | 'disabled';
  roles: readonly {
    assignment_id: string;
    role_id: string;
    role_name: string;
    scope: string;
    narrowing: unknown;
  }[];
  last_sign_in_at: string | null;
  sessions: number;
  mfa?: { enrolled: boolean; required: boolean; state: 'on' | 'off' | 'required_not_set_up' };
};
export type MfaChip = 'enabled' | 'required_not_enrolled' | 'off';
export const mfaChip = (u: Pick<UserRow, 'mfa'>): MfaChip =>
  u.mfa?.state === 'on' ? 'enabled' : u.mfa?.state === 'required_not_set_up' ? 'required_not_enrolled' : 'off';

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export function roleChips(u: Pick<UserRow, 'roles'>, max = 2): { shown: string[]; overflow: number } {
  const names = [...new Set(u.roles.map((r) => r.role_name))].sort(collator.compare);
  return { shown: names.slice(0, max), overflow: Math.max(0, names.length - max) };
}
export function filterUsers(
  rows: readonly UserRow[],
  f: { query?: string; roleId?: string; status?: UserRow['status'] },
): UserRow[] {
  const q = (f.query ?? '').trim().toLocaleLowerCase('en');
  return rows.filter(
    (u) =>
      (q === '' ||
        u.display_name.toLocaleLowerCase('en').includes(q) ||
        (u.email ?? '').toLocaleLowerCase('en').includes(q)) &&
      (f.roleId === undefined || u.roles.some((r) => r.role_id === f.roleId)) &&
      (f.status === undefined || u.status === f.status),
  );
}
export function sortUsers(
  rows: readonly UserRow[],
  key: 'display_name' | 'email' | 'last_sign_in_at',
  dir: 'asc' | 'desc',
): UserRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === 'last_sign_in_at') {
      const av = a.last_sign_in_at ?? '';
      const bv = b.last_sign_in_at ?? '';
      return sign * av.localeCompare(bv) || collator.compare(a.display_name, b.display_name);
    }
    const av = key === 'email' ? (a.email ?? '') : a.display_name;
    const bv = key === 'email' ? (b.email ?? '') : b.display_name;
    return sign * collator.compare(av, bv);
  });
}
export function canDeactivate(target: UserRow, me: { id: string }): { ok: boolean; reason: 'self' | null } {
  return target.id === me.id ? { ok: false, reason: 'self' } : { ok: true, reason: null };
}
/** The server refuses the last superuser (409). The page never guesses; it shows the server message. */
export const readOnlyActions = (can: (p: string) => boolean): boolean => !can(PERMISSIONS.userWrite);
