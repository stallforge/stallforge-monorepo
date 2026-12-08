import { useEffect, useState } from 'react';
import { Button, Dialog, Field, Input, Select, Stack } from '../../kit/index.ts';
import type { ApiClient } from '../../lib/api.ts';
import { ApiError } from '../../lib/api.ts';
import { useT } from '../../shell/use-t.ts';
import { PERMISSIONS } from '../permissions.ts';

type RoleOption = { id: string; name: string; is_system: boolean };

export function UserEditor({
  api,
  signal,
  can,
  onClose,
  onCreated,
}: {
  api: ApiClient;
  signal: AbortSignal;
  can: (permission: string) => boolean;
  onClose: () => void;
  onCreated: (oneTimePassword: string) => void;
}) {
  const t = useT();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState<string | null>(null);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ roles: RoleOption[] }>('/api/roles', { signal })
      .then((body) => {
        const list = (body.roles ?? []).filter((r) => !r.is_system || can(PERMISSIONS.requireMfa));
        setRoles(list);
      })
      .catch(() => setRoles([]));
  }, [api, signal, can]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const body = await api.post<{ user: { id: string }; one_time_password: string }>(
        '/api/users',
        {
          email,
          display_name: name,
          role_ids: roleId ? [roleId] : [],
        },
        { signal, idempotencyKey: crypto.randomUUID() },
      );
      onCreated(body.one_time_password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('generic.region_failed_body'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('users.create_title')}
      description={t('users.create_body')}
      actions={
        <Stack gap="2">
          <Button variant="secondary" onClick={onClose}>
            {t('users.cancel')}
          </Button>
          <Button variant="primary" busy={busy} onClick={() => void submit()}>
            {t('users.create_submit')}
          </Button>
        </Stack>
      }
    >
      <Stack gap="3">
        {error ? <p role="alert">{error}</p> : null}
        <Field name="display_name" label={t('users.field_name')}>
          <Input name="display_name" value={name} onChange={setName} />
        </Field>
        <Field name="email" label={t('users.field_email')}>
          <Input name="email" type="email" value={email} onChange={setEmail} />
        </Field>
        <Field name="role" label={t('users.field_role')}>
          <Select
            value={roleId}
            onChange={setRoleId}
            options={roles.map((r) => ({ value: r.id, label: r.name }))}
            placeholder={t('users.role_none')}
          />
        </Field>
      </Stack>
    </Dialog>
  );
}
