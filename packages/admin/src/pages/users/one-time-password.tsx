import { useState } from 'react';
import { Button, Dialog, Input, Stack } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';

/** Shows a server-generated password once. The parent clears the value when the dialog closes. */
export function OneTimePassword({ value, onClose }: { value: string; onClose: () => void }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('users.otp_title')}
      description={t('users.otp_body')}
      actions={
        <Stack gap="2">
          <Button
            variant="secondary"
            onClick={async () => {
              await navigator.clipboard.writeText(value);
              setCopied(true);
            }}
          >
            {copied ? t('users.otp_copied') : t('users.otp_copy')}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t('users.otp_done')}
          </Button>
        </Stack>
      }
    >
      <Input readOnly value={value} aria-label={t('users.otp_label')} spellCheck={false} autoComplete="off" />
    </Dialog>
  );
}
