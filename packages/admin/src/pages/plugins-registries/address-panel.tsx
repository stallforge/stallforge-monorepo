import { useEffect, useState } from 'react';
import { Button, Field, Input, SidePanel, Stack } from '../../kit/index.ts';
import type { ApiClient } from '../../lib/api.ts';
import { useT } from '../../shell/use-t.ts';
import { updateRegistry } from './api.ts';
import { isRegistryAddress, type RegistryRow } from './model.ts';

type Props = {
  row: RegistryRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  api: ApiClient;
  signal: AbortSignal;
  onSaved: () => void;
};

export function AddressPanel({ row, open, onOpenChange, api, signal, onSaved }: Props) {
  const t = useT();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setUrl(row?.url ?? '');
    setError(null);
    setBusy(false);
  }, [row]);

  if (row === null) return null;

  async function onSave() {
    if (!row || !isRegistryAddress(url.trim())) return;
    setBusy(true);
    setError(null);
    try {
      await updateRegistry(api, row.id, { url: url.trim() }, signal);
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ui.pluginsRegistries.error.bad_input'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SidePanel open={open} onOpenChange={onOpenChange} title={t('ui.pluginsRegistries.address.title')}>
      <Stack gap="4">
        {row.kind === 'official' ? <p>{t('ui.pluginsRegistries.address.official_note')}</p> : null}
        <Field
          name="registry-address"
          label={t('ui.pluginsRegistries.address.url')}
          error={url !== '' && !isRegistryAddress(url.trim()) ? t('ui.pluginsRegistries.add.url_hint') : undefined}
        >
          <Input name="registry-address" value={url} onChange={setUrl} />
        </Field>
        {error ? <p>{error}</p> : null}
        <Button variant="primary" disabled={busy || !isRegistryAddress(url.trim())} onClick={() => void onSave()}>
          {t('ui.pluginsRegistries.address.save')}
        </Button>
      </Stack>
    </SidePanel>
  );
}
