import { useEffect, useMemo, useState } from 'react';
import {
  Banner,
  Button,
  Field,
  FormErrorSummary,
  Input,
  PageHeader,
  Skeleton,
  Stack,
  Switch,
  Textarea,
} from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { PERMISSIONS } from '../permissions.ts';
import {
  applyRefusal,
  buildMatrix,
  type Catalog,
  cellOf,
  diffToUpdate,
  dirty,
  type Matrix,
  type RoleInput,
  selfLockout,
  toggle,
} from './matrix.ts';
import { PLATFORM_ONLY } from './platform-only.ts';

type Loaded =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error' }
  | { status: 'ready'; role: RoleInput; matrix: Matrix; roleIds: readonly string[] };

export default function RoleEditorPage({ signal, params, api, can, setDirty, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const roleId = params.roleId ?? '';
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  const [saving, setSaving] = useState(false);
  const [summary, setSummary] = useState<{ id: string; label: string; message: string }[]>([]);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    void attempt;
    setLoaded({ status: 'loading' });
    Promise.all([
      api.get<RoleInput>(`/api/roles/${encodeURIComponent(roleId)}`, { signal }),
      api.get<Catalog>('/api/policies', { signal }),
      api.get<{ roles?: { id: string; name: string }[]; identity?: { id: string } }>('/api/admin/session', {
        signal,
      }),
      api.get<{ roles: RoleInput[] }>('/api/roles', { signal }),
    ])
      .then(([role, policies, session, allRoles]) => {
        const names = new Set((session as { roles?: string[] }).roles ?? []);
        const roleIds = (allRoles.roles ?? []).filter((r) => names.has(r.name)).map((r) => r.id);
        const built = buildMatrix({
          policies,
          roles: allRoles.roles ?? [role],
          platformOnly: new Set(PLATFORM_ONLY),
          canEditPlatformOnly: can(PERMISSIONS.requireMfa) || can('plugin:install'),
          readOnly: !can(PERMISSIONS.roleWrite) || role.is_system,
        });
        setName(role.name);
        setDescription(role.description);
        setMatrix(built);
        setLoaded({ status: 'ready', role, matrix: built, roleIds });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setLoaded(error instanceof ApiError && error.status === 403 ? { status: 'forbidden' } : { status: 'error' });
      });
  }, [api, roleId, signal, attempt, can]);

  const changes = matrix ? dirty(matrix, roleId) : { added: [], removed: [] };
  const lock =
    matrix && loaded.status === 'ready'
      ? selfLockout(matrix, { roleIds: loaded.roleIds }, [PERMISSIONS.roleRead, PERMISSIONS.roleWrite])
      : { lockedOut: false, missing: [] as string[] };
  const dirtyNow =
    changes.added.length + changes.removed.length > 0 ||
    (loaded.status === 'ready' && (name !== loaded.role.name || description !== loaded.role.description));

  useEffect(() => {
    setDirty(dirtyNow ? () => true : null);
    return () => setDirty(null);
  }, [dirtyNow, setDirty]);

  const groups = useMemo(() => matrix?.groups ?? [], [matrix]);

  if (loaded.status === 'loading' || matrix === null)
    return <Skeleton label={t('generic.loading', { thing: label('nav.platform.roles') })} />;
  if (loaded.status === 'forbidden') {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: PERMISSIONS.roleRead })}
      </Banner>
    );
  }
  if (loaded.status === 'error') {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('generic.region_failed_title')}
        </h1>
        <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }

  const role = loaded.role;
  const canSave = can(PERMISSIONS.roleWrite) && !role.is_system && !lock.lockedOut && dirtyNow && !saving;

  async function save() {
    if (!matrix || !canSave) return;
    setSaving(true);
    setSummary([]);
    const body = diffToUpdate(role, { name, description, policies: matrix.edited[roleId] ?? [] });
    try {
      await api.put(`/api/roles/${encodeURIComponent(roleId)}`, body, {
        signal,
        idempotencyKey: crypto.randomUUID(),
      });
      announce(t('generic.saved'));
      setAttempt((n) => n + 1);
    } catch (error) {
      if (error instanceof ApiError) {
        const details =
          error.details && typeof error.details === 'object'
            ? (error.details as { policies?: readonly string[] })
            : undefined;
        setMatrix(applyRefusal(matrix, roleId, { code: error.code, message: error.message, details }));
        setSummary([{ id: 'role-matrix', label: t('roles.save'), message: error.message }]);
      }
    } finally {
      setSaving(false);
    }
  }

  async function toggleMfa(required: boolean) {
    if (!can(PERMISSIONS.requireMfa)) return;
    await api.put(
      `/api/roles/${encodeURIComponent(roleId)}/require-mfa`,
      { required },
      { signal, idempotencyKey: crypto.randomUUID() },
    );
    announce(t('generic.saved'));
    setAttempt((n) => n + 1);
  }

  return (
    <Stack gap="4">
      <div data-page-heading tabIndex={-1}>
        <PageHeader title={t('roles.edit_title', { name: role.name })} />
      </div>
      {role.is_system ? <Banner title={t('users.the_superuser_role_cannot_be_edited')} tone="warning" /> : null}
      {lock.lockedOut ? (
        <Banner title={t('roles.self_lockout_title')} tone="danger">
          {t('roles.self_lockout', { permission: lock.missing.join(', ') })}
        </Banner>
      ) : null}
      {summary.length > 0 ? <FormErrorSummary title={t('generic.error_summary_title')} entries={summary} /> : null}
      {dirtyNow ? (
        <Banner
          title={t('users.rl_06_text_2', { added: changes.added.length, removed: changes.removed.length })}
          tone="info"
        />
      ) : null}
      <Field name="name" label={t('roles.field_name')}>
        <Input name="name" value={name} onChange={setName} disabled={role.is_system || !can(PERMISSIONS.roleWrite)} />
      </Field>
      <Field name="description" label={t('roles.field_description')}>
        <Textarea
          name="description"
          value={description}
          onChange={setDescription}
          disabled={role.is_system || !can(PERMISSIONS.roleWrite)}
        />
      </Field>
      <Switch
        label={t('roles.require_mfa')}
        checked={role.require_mfa === true}
        disabled={!can(PERMISSIONS.requireMfa) || role.is_system}
        onChange={(checked) => void toggleMfa(checked)}
      />
      <p>{t('roles.require_mfa_help')}</p>
      <section id="role-matrix" aria-labelledby="role-matrix-heading">
        <h2 id="role-matrix-heading">{t('roles.matrix_label')}</h2>
        {groups.map((group) => (
          <section key={group.owner}>
            <h3>{group.owner}</h3>
            {group.rows.length === 0 ? <p>{t('roles.group_empty')}</p> : null}
            {group.rows.map((row) => (
              <fieldset key={row.resource}>
                <legend>{row.resource}</legend>
                {row.operations.map((operation) => {
                  const cell = cellOf(matrix, roleId, row.resource, operation);
                  return (
                    <label key={cell.policy}>
                      <input
                        type="checkbox"
                        checked={cell.held}
                        disabled={cell.locked !== null}
                        aria-disabled={cell.locked !== null}
                        aria-label={t('roles.cell_label', {
                          resource: row.resource,
                          operation,
                          role: role.name,
                        })}
                        onChange={() => setMatrix(toggle(matrix, roleId, cell.policy))}
                      />
                      {operation}
                      {cell.locked === 'platform_only' ? ` (${t('roles.cell_platform_only')})` : null}
                      {cell.error ? <span role="alert">{cell.error}</span> : null}
                    </label>
                  );
                })}
              </fieldset>
            ))}
          </section>
        ))}
      </section>
      <Stack gap="2">
        <Button variant="primary" busy={saving} disabled={!canSave} onClick={() => void save()}>
          {t('roles.save')}
        </Button>
        <Button
          variant="secondary"
          disabled={!dirtyNow || saving}
          onClick={() => {
            setName(role.name);
            setDescription(role.description);
            setMatrix(loaded.matrix);
            setSummary([]);
          }}
        >
          {t('roles.discard')}
        </Button>
      </Stack>
    </Stack>
  );
}
