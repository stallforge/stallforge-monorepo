import { useState } from 'react';
import { Banner, Button, Field, SidePanel, Stack } from '../../kit/index.ts';
import type { ApiClient } from '../../lib/api.ts';
import { ApiError } from '../../lib/api.ts';
import { useT } from '../../shell/use-t.ts';
import { UPLOAD_REVIEW_PATH } from '../plugins/model.ts';
import { checkUpload } from './api.ts';
import { BUNDLE_MAX_BYTES, BundleTooLargeError, bundleToBase64 } from './model.ts';
import { setUploadSession } from './upload-session.ts';

type Props = {
  open: boolean;
  onClose: () => void;
  api: ApiClient;
  signal: AbortSignal;
  go: (route: string) => void;
};

function uploadReasonText(
  t: (key: string, params?: Record<string, string | number>) => string,
  reason: string,
  fallback: string,
): string {
  if (!reason) return fallback;
  const key = `ui.pluginsReview.upload.reason.${reason}`;
  const translated = t(key); // i18n-dynamic: ui.pluginsReview.upload.reason.
  return translated === key ? fallback : translated;
}

export function UploadPanel({ open, onClose, api, signal, go }: Props) {
  const t = useT();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onCheck() {
    setError(null);
    if (!file) {
      setError(t('ui.pluginsReview.upload.empty'));
      return;
    }
    if (file.size === 0) {
      setError(t('ui.pluginsReview.upload.empty'));
      return;
    }
    if (file.size > BUNDLE_MAX_BYTES) {
      setError(t('ui.pluginsReview.upload.too_large'));
      return;
    }
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const fileBase64 = bundleToBase64(bytes);
      const review = await checkUpload(api, fileBase64, signal);
      if (!review.plugin?.name) {
        const reason = review.blocked?.reason ?? review.blocked?.code ?? '';
        const reasonText = uploadReasonText(t, reason, review.blocked?.message ?? '');
        setError(t('plugins.we_could_not_use_this_bundle_reason_nothing_was_', { reason: reasonText }));
        setBusy(false);
        return;
      }
      setUploadSession({ fileName: file.name, fileBase64, review });
      onClose();
      go(UPLOAD_REVIEW_PATH);
    } catch (err) {
      if (err instanceof BundleTooLargeError) {
        setError(t('ui.pluginsReview.upload.too_large'));
      } else if (err instanceof ApiError) {
        const details = err.details as { reason?: string } | null;
        const reason = details?.reason ?? err.code;
        const reasonText = uploadReasonText(t, reason, err.message);
        setError(t('plugins.we_could_not_use_this_bundle_reason_nothing_was_', { reason: reasonText }));
      } else {
        setError(t('plugins.we_could_not_use_this_bundle_reason_nothing_was_', { reason: '' }));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t('plugins.pl_09_panel_title')}
    >
      <Stack gap="4">
        <p>{t('plugins.pl_09_body')}</p>
        {error ? <Banner title={error} tone="danger" /> : null}
        <Field name="bundle-file" label={t('plugins.pl_09_label')}>
          <input
            id="bundle-file"
            name="bundle-file"
            type="file"
            accept=".sfb,application/gzip,.gz"
            disabled={busy}
            onChange={(event) => {
              const next = event.target.files?.[0] ?? null;
              setFile(next);
              setError(null);
            }}
          />
        </Field>
        <Button variant="primary" busy={busy} onClick={() => void onCheck()}>
          {t('plugins.pl_09_button')}
        </Button>
      </Stack>
    </SidePanel>
  );
}
