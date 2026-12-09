import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { AlertDialog, Banner, Button, Skeleton, Stack, ToastRegion } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useT } from '../../shell/use-t.ts';
import { PluginsFrame } from '../plugins/tabs-frame.tsx';
import { AddRegistryPanel } from './add-panel.tsx';
import { AddressPanel } from './address-panel.tsx';
import { listRegistries, refreshRegistry, removeRegistry, updateRegistry } from './api.ts';
import type { RegistryAction, RegistryRow } from './model.ts';
import { RegistriesTable } from './registries-table.tsx';

const INSTALL_PERM = 'plugin:install';

type ToastItem = { id: string; tone: 'info' | 'success' | 'danger'; text: string };

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; rows: RegistryRow[] };

export default function RegistriesPage({ signal, api, can, href, go, announce }: PageProps) {
  const t = useT();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [addOpen, setAddOpen] = useState(false);
  const [addressRow, setAddressRow] = useState<RegistryRow | null>(null);
  const [removeRow, setRemoveRow] = useState<RegistryRow | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const permissions = useMemo(() => {
    const set = new Set<string>();
    if (can(INSTALL_PERM)) set.add(INSTALL_PERM);
    return set;
  }, [can]);

  async function load() {
    setState({ status: 'loading' });
    try {
      const answer = await listRegistries(api, signal);
      setState({ status: 'ready', rows: answer.registries });
    } catch (error) {
      const message = error instanceof Error ? error.message : t('ui.pluginsRegistries.load_error');
      setState({ status: 'error', message });
      announce(message);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per mount; api/signal stay for the page lifetime
  useEffect(() => {
    void load();
  }, []);

  function pushToast(tone: ToastItem['tone'], text: string) {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, tone, text }]);
  }

  async function onAction(action: RegistryAction, row: RegistryRow) {
    try {
      if (action === 'refresh') {
        await refreshRegistry(api, row.id, signal);
        pushToast('success', t('ui.pluginsRegistries.toast.refreshed'));
        await load();
        return;
      }
      if (action === 'enable' || action === 'disable') {
        await updateRegistry(api, row.id, { enabled: action === 'enable' }, signal);
        pushToast(
          'success',
          t(action === 'enable' ? 'ui.pluginsRegistries.toast.enabled' : 'ui.pluginsRegistries.toast.disabled', {
            name: row.name,
          }),
        );
        await load();
        return;
      }
      if (action === 'change_address') {
        setAddressRow(row);
        return;
      }
      if (action === 'remove') {
        setRemoveRow(row);
      }
    } catch (error) {
      pushToast('danger', error instanceof Error ? error.message : t('ui.pluginsRegistries.error.conflict'));
    }
  }

  async function confirmRemove() {
    if (!removeRow) return;
    try {
      await removeRegistry(api, removeRow.id, signal);
      pushToast('success', t('ui.pluginsRegistries.toast.removed', { name: removeRow.name }));
      setRemoveRow(null);
      await load();
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.details as { reason?: string } | undefined)?.reason === 'official_registry'
      ) {
        pushToast('danger', t('ui.pluginsRegistries.error.official_registry'));
      } else {
        pushToast('danger', error instanceof Error ? error.message : t('ui.pluginsRegistries.error.conflict'));
      }
    }
  }

  let body: ReactNode;
  if (state.status === 'loading') {
    body = <Skeleton label={t('ui.pluginsRegistries.load_error')} />;
  } else if (state.status === 'error') {
    body = (
      <Banner title={t('ui.pluginsRegistries.load_error')} tone="danger">
        <p>{state.message}</p>
        <Button variant="secondary" onClick={() => void load()}>
          {t('ui.pluginsRegistries.retry')}
        </Button>
      </Banner>
    );
  } else {
    body = (
      <Stack gap="4">
        {can(INSTALL_PERM) ? (
          <div>
            <Button variant="secondary" onClick={() => setAddOpen(true)}>
              {t('ui.pluginsRegistries.action.add')}
            </Button>
          </div>
        ) : null}
        <RegistriesTable
          rows={state.rows}
          permissions={permissions}
          onAction={(action, row) => void onAction(action, row)}
        />
      </Stack>
    );
  }

  return (
    <>
      <PluginsFrame active="registries" href={href} go={go} api={api} signal={signal} restart={null} can={can}>
        {body}
      </PluginsFrame>
      <AddRegistryPanel
        open={addOpen}
        onOpenChange={setAddOpen}
        api={api}
        signal={signal}
        onAdded={(name) => {
          pushToast('success', t('ui.pluginsRegistries.toast.added', { name }));
          void load();
        }}
      />
      <AddressPanel
        row={addressRow}
        open={addressRow !== null}
        onOpenChange={(open) => {
          if (!open) setAddressRow(null);
        }}
        api={api}
        signal={signal}
        onSaved={() => {
          pushToast('success', t('ui.pluginsRegistries.toast.address'));
          void load();
        }}
      />
      <AlertDialog
        open={removeRow !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveRow(null);
        }}
        title={t('ui.pluginsRegistries.remove.title', { name: removeRow?.name ?? '' })}
        description={t('ui.pluginsRegistries.remove.body')}
        confirmLabel={t('ui.pluginsRegistries.remove.confirm')}
        cancelLabel={t('ui.pluginsRegistries.cancel')}
        level={1}
        tone="danger"
        onConfirm={() => void confirmRemove()}
      />
      <ToastRegion
        items={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
        dismissLabel={t('ui.pluginsRegistries.cancel')}
      />
    </>
  );
}
