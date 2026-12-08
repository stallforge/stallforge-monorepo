import { useEffect, useMemo, useState } from 'react';
import { Banner, Button, Field, Input, Skeleton, Stack, ToastRegion } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import {
  attach,
  detach,
  type InstalledAnswer,
  loadInstalled,
  loadUnreviewedSetting,
  removeData,
  setActive,
} from './api.ts';
import { DetachedList } from './detached-list.tsx';
import { type DialogKind, PluginDialogs } from './dialogs.tsx';
import { focusPluginActions, InstalledTable } from './installed-table.tsx';
import {
  dependentsOf,
  detachedFrom,
  errorKey,
  type Filters,
  filterRows,
  type PluginAction,
  type Row,
  rowsFrom,
  type Status,
  statusLabelKey,
  type Trust,
} from './model.ts';
import { RowPanel } from './row-panel.tsx';
import { PluginsFrame } from './tabs-frame.tsx';

type Ready = {
  status: 'ready';
  rows: Row[];
  detached: Row[];
  restart: InstalledAnswer['restart'];
};

type State = { status: 'loading' } | { status: 'forbidden' } | { status: 'error'; message?: string } | Ready;

type ToastItem = { id: string; tone: 'info' | 'success' | 'danger'; text: string };

const READ_PERM = 'plugin:read';
const INSTALL_PERM = 'plugin:install';

export default function PluginsPage({ signal, api, can, href, go, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [filters, setFilters] = useState<Filters>({ search: '', status: 'all', trust: 'all' });
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [panel, setPanel] = useState<Row | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [unreviewedAvailable, setUnreviewedAvailable] = useState(true);

  const permissions = useMemo(() => {
    const set = new Set<string>();
    if (can(READ_PERM)) set.add(READ_PERM);
    if (can(INSTALL_PERM)) set.add(INSTALL_PERM);
    if (can('system:read')) set.add('system:read');
    return set;
  }, [can]);

  async function reload() {
    try {
      const loaded = await loadInstalled(api, signal);
      setState({
        status: 'ready',
        rows: rowsFrom(loaded.plugins, loaded.installs, loaded.notices),
        detached: detachedFrom(loaded.installs),
        restart: loaded.restart,
      });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 403) setState({ status: 'forbidden' });
      else setState({ status: 'error', message: error instanceof Error ? error.message : undefined });
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per mount; reload/api/signal are stable for the page lifetime
  useEffect(() => {
    void reload();
    void loadUnreviewedSetting(api, signal)
      .then((value) => setUnreviewedAvailable(value?.available !== false))
      .catch(() => setUnreviewedAvailable(true));
  }, []);

  function pushToast(tone: ToastItem['tone'], text: string) {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, tone, text }]);
    announce(text);
  }

  function mapError(error: unknown): string {
    if (error instanceof ApiError) {
      const details = error.details as { reason?: string } | undefined;
      const key = errorKey(error.code, details?.reason);
      const translated = t(key); // i18n-dynamic: ui.plugins.error.
      if (translated !== key) return translated;
      return error.message;
    }
    return error instanceof Error ? error.message : t('generic.region_failed_title');
  }

  async function runMutate(work: () => Promise<unknown>, success: string, focusName: string | null) {
    try {
      await work();
      await reload();
      pushToast('success', success);
      focusPluginActions(focusName);
    } catch (error) {
      pushToast('danger', mapError(error));
      if (
        error instanceof ApiError &&
        (error.details as { reason?: string } | undefined)?.reason === 'has_dependents'
      ) {
        const details = error.details as { dependents?: string[] };
        const row = state.status === 'ready' ? state.rows.find((item) => item.name === focusName) : undefined;
        if (row) {
          setDialog({
            kind: 'dependents',
            row,
            dependents: details.dependents ?? dependentsOf(state.status === 'ready' ? state.rows : [], row.name),
          });
        }
      }
    }
  }

  function onAction(action: PluginAction, row: Row) {
    if (action === 'disable') {
      setDialog({ kind: 'disable', row });
      return;
    }
    if (action === 'enable') {
      void runMutate(
        () => setActive(api, row.name, true, signal),
        t('ui.plugins.toast.enabled', { name: row.display_name }),
        row.name,
      );
      return;
    }
    if (action === 'detach') {
      const deps = dependentsOf(state.status === 'ready' ? state.rows : [], row.name);
      if (deps.length > 0) {
        setDialog({ kind: 'dependents', row, dependents: deps });
        return;
      }
      setDialog({ kind: 'detach', row });
    }
  }

  async function onConfirm() {
    if (dialog === null) return;
    const current = dialog;
    setDialog(null);
    if (current.kind === 'disable') {
      await runMutate(
        () => setActive(api, current.row.name, false, signal),
        t('ui.plugins.toast.disabled', { name: current.row.display_name }),
        current.row.name,
      );
      return;
    }
    if (current.kind === 'detach') {
      await runMutate(
        () => detach(api, current.row.name, signal),
        t('ui.plugins.toast.detached', { name: current.row.display_name }),
        null,
      );
      return;
    }
    if (current.kind === 'delete_data') {
      await runMutate(
        () => removeData(api, current.row.name, current.row.name, signal),
        t('ui.plugins.toast.data_removed', { name: current.row.display_name }),
        null,
      );
      return;
    }
    if (current.kind === 'attach_unreviewed') {
      if (current.blocked || !current.checked) return;
      await runMutate(
        () => attach(api, current.row.name, { unreviewed: true }, signal),
        t('ui.plugins.toast.attached', { name: current.row.display_name }),
        current.row.name,
      );
    }
  }

  function onAttach(row: Row) {
    if (row.trust === 'unreviewed') {
      setDialog({
        kind: 'attach_unreviewed',
        row,
        blocked: !unreviewedAvailable,
        checked: false,
      });
      return;
    }
    void runMutate(
      () => attach(api, row.name, undefined, signal),
      t('ui.plugins.toast.attached', { name: row.display_name }),
      row.name,
    );
  }

  if (state.status === 'loading') {
    return <Skeleton label={t('generic.loading', { thing: label('nav.platform.plugins') })} />;
  }
  if (state.status === 'forbidden' || !can(READ_PERM)) {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: READ_PERM })}
      </Banner>
    );
  }
  if (state.status === 'error') {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('generic.region_failed_title')}
        </h1>
        <Button variant="primary" onClick={() => void reload()}>
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }

  const shown = filterRows(state.rows, filters);

  return (
    <>
      <PluginsFrame active="installed" href={href} go={go} api={api} signal={signal} restart={state.restart} can={can}>
        <Stack gap="4">
          <div className="ds-toolbar">
            <Field name="plugin-search" label={t('ui.plugins.search')}>
              <Input
                name="plugin-search"
                value={filters.search}
                onChange={(value) => setFilters((prev) => ({ ...prev, search: value }))}
              />
            </Field>
            <label className="ds-field">
              <span className="ds-field-label">{t('ui.plugins.filter.status')}</span>
              <select
                className="ds-input"
                value={filters.status}
                onChange={(event) =>
                  setFilters((prev) => ({ ...prev, status: event.currentTarget.value as Status | 'all' }))
                }
              >
                <option value="all">{t('ui.plugins.filter.all')}</option>
                {(
                  [
                    'enabled',
                    'disabled',
                    'update_available',
                    'incompatible',
                    'revoked',
                    'revoked_critical',
                    'restart_pending',
                  ] as const
                ).map((status) => (
                  <option key={status} value={status}>
                    {t(statusLabelKey(status)) /* i18n-dynamic: ui.plugins.status. */}
                  </option>
                ))}
              </select>
            </label>
            <label className="ds-field">
              <span className="ds-field-label">{t('ui.plugins.filter.trust')}</span>
              <select
                className="ds-input"
                value={filters.trust}
                onChange={(event) =>
                  setFilters((prev) => ({ ...prev, trust: event.currentTarget.value as Trust | 'all' }))
                }
              >
                <option value="all">{t('ui.plugins.filter.all')}</option>
                <option value="official">{t('plugins.pl_01_text')}</option>
                <option value="reviewed">{t('plugins.pl_01_text_3')}</option>
                <option value="unreviewed">{t('plugins.pl_01_text_5')}</option>
              </select>
            </label>
          </div>

          <InstalledTable rows={shown} permissions={permissions} go={go} onOpen={setPanel} onAction={onAction} />

          <DetachedList
            rows={state.detached}
            permissions={permissions}
            onAttach={onAttach}
            onDeleteData={(row) => setDialog({ kind: 'delete_data', row })}
          />
        </Stack>
      </PluginsFrame>

      <RowPanel row={panel} open={panel !== null} onOpenChange={(open) => !open && setPanel(null)} go={go} />

      <PluginDialogs
        dialog={dialog}
        onClose={() => setDialog(null)}
        onConfirm={onConfirm}
        onUnreviewedChecked={(checked) => {
          if (dialog?.kind === 'attach_unreviewed') {
            setDialog({ ...dialog, checked });
          }
        }}
      />

      <ToastRegion
        items={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
        dismissLabel={t('ui.plugins.cancel')}
      />
    </>
  );
}
