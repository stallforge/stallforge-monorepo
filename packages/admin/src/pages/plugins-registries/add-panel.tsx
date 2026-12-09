import { useState } from 'react';
import { Banner, Button, Field, Input, SidePanel, Stack, Textarea } from '../../kit/index.ts';
import type { ApiClient } from '../../lib/api.ts';
import { ApiError } from '../../lib/api.ts';
import { useT } from '../../shell/use-t.ts';
import { addRegistry, type PreviewAnswer, previewRegistry } from './api.ts';
import { canAdd, fingerprintGroups, fingerprintMatches, isRegistryAddress, stripKeyWhitespace } from './model.ts';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  api: ApiClient;
  signal: AbortSignal;
  onAdded: (name: string) => void;
};

export function AddRegistryPanel({ open, onOpenChange, api, signal, onAdded }: Props) {
  const t = useT();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [rootKeyId, setRootKeyId] = useState('');
  const [rootPublicKey, setRootPublicKey] = useState('');
  const [preview, setPreview] = useState<PreviewAnswer | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function resetCheck() {
    setPreview(null);
    setTyped('');
    setError(null);
  }

  function close() {
    onOpenChange(false);
    setName('');
    setUrl('');
    setRootKeyId('');
    setRootPublicKey('');
    resetCheck();
    setBusy(false);
  }

  async function onCheck() {
    setBusy(true);
    setError(null);
    try {
      const answer = await previewRegistry(
        api,
        {
          url: url.trim(),
          root_public_key: stripKeyWhitespace(rootPublicKey),
          root_key_id: rootKeyId.trim(),
        },
        signal,
      );
      setPreview(answer);
      setTyped('');
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : t('ui.pluginsRegistries.error.bad_input'));
    } finally {
      setBusy(false);
    }
  }

  async function onSubmit() {
    if (!preview?.ok || !fingerprintMatches(typed, preview.fingerprint)) return;
    setBusy(true);
    setError(null);
    try {
      await addRegistry(
        api,
        {
          name: name.trim(),
          url: url.trim(),
          root_public_key: stripKeyWhitespace(rootPublicKey),
          root_key_id: rootKeyId.trim(),
          confirm_fingerprint: typed.trim(),
        },
        signal,
      );
      onAdded(name.trim());
      close();
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.details as { reason?: string } | undefined)?.reason === 'fingerprint_mismatch'
      ) {
        setError(t('ui.pluginsRegistries.error.fingerprint_mismatch'));
      } else {
        setError(err instanceof Error ? err.message : t('ui.pluginsRegistries.error.bad_input'));
      }
    } finally {
      setBusy(false);
    }
  }

  const shown = preview?.ok === true ? preview.fingerprint : null;
  const ready = canAdd({
    name,
    url,
    rootKeyId,
    rootPublicKey,
    typedFingerprint: typed,
    shownFingerprint: shown,
  });

  return (
    <SidePanel
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={t('ui.pluginsRegistries.add.title')}
    >
      <Stack gap="4">
        <Banner title={t('plugins.plugins_from_this_registry_can_ask_for_any_permi')} tone="warning" />
        <Field name="registry-name" label={t('ui.pluginsRegistries.add.name')}>
          <Input
            name="registry-name"
            value={name}
            onChange={(value) => {
              setName(value);
              resetCheck();
            }}
          />
        </Field>
        <Field
          name="registry-url"
          label={t('ui.pluginsRegistries.add.url')}
          description={t('ui.pluginsRegistries.add.url_hint')}
          error={url !== '' && !isRegistryAddress(url.trim()) ? t('ui.pluginsRegistries.add.url_hint') : undefined}
        >
          <Input
            name="registry-url"
            value={url}
            onChange={(value) => {
              setUrl(value);
              resetCheck();
            }}
          />
        </Field>
        <Field name="registry-root-key-id" label={t('ui.pluginsRegistries.add.root_key_id')}>
          <Input
            name="registry-root-key-id"
            value={rootKeyId}
            onChange={(value) => {
              setRootKeyId(value);
              resetCheck();
            }}
          />
        </Field>
        <Field name="registry-root-key" label={t('ui.pluginsRegistries.add.root_public_key')}>
          <Textarea
            name="registry-root-key"
            value={rootPublicKey}
            rows={4}
            onChange={(value) => {
              setRootPublicKey(value);
              resetCheck();
            }}
          />
        </Field>
        <Button
          variant="secondary"
          disabled={
            busy ||
            !isRegistryAddress(url.trim()) ||
            rootKeyId.trim() === '' ||
            stripKeyWhitespace(rootPublicKey) === ''
          }
          onClick={() => void onCheck()}
        >
          {t('ui.pluginsRegistries.add.check')}
        </Button>
        {preview?.ok === true ? (
          <Stack gap="2">
            <p>{fingerprintGroups(preview.fingerprint).join(' ')}</p>
            <p>
              {t('ui.pluginsRegistries.add.preview_ok', {
                version: preview.index_version ?? 0,
                count: preview.plugin_count ?? 0,
              })}
            </p>
            <Field name="registry-fingerprint" label={t('ui.pluginsRegistries.add.confirm_fingerprint')}>
              <Input
                name="registry-fingerprint"
                value={typed}
                onChange={setTyped}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          </Stack>
        ) : null}
        {preview && preview.ok === false ? (
          <p>{t('ui.pluginsRegistries.add.preview_fail', { reason: preview.reason ?? '' })}</p>
        ) : null}
        {error ? <p>{error}</p> : null}
        <Button variant="primary" disabled={busy || !ready} onClick={() => void onSubmit()}>
          {t('ui.pluginsRegistries.add.submit')}
        </Button>
      </Stack>
    </SidePanel>
  );
}
