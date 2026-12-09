import { useEffect, useState } from 'react';
import { Button, SidePanel, Skeleton, Stack } from '../../kit/index.ts';
import type { ApiClient } from '../../lib/api.ts';
import { useT } from '../../shell/use-t.ts';
import { getReview } from '../plugins-review/api.ts';
import { type Review, viewOf } from '../plugins-review/model.ts';
import { ReviewSections } from '../plugins-review/sections.tsx';
import type { DirectoryRow } from './model.ts';

type Props = {
  row: DirectoryRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  api: ApiClient;
  signal: AbortSignal;
  go: (route: string) => void;
  canInstall: boolean;
};

export function DirectoryDetailPanel({ row, open, onOpenChange, api, signal, go, canInstall }: Props) {
  const t = useT();
  const [review, setReview] = useState<Review | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!open || row === null) {
      setReview(null);
      setStatus('idle');
      setShowAll(false);
      return;
    }
    let cancelled = false;
    setStatus('loading');
    setShowAll(false);
    void getReview(api, row.registry_id, row.name, row.version, signal)
      .then((answer) => {
        if (!cancelled) {
          setReview(answer);
          setStatus('ready');
        }
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [open, row, api, signal]);

  if (row === null) return null;

  const view = review ? viewOf(review) : null;

  return (
    <SidePanel open={open} onOpenChange={onOpenChange} title={row.display_name}>
      <Stack gap="4">
        {status === 'loading' ? <Skeleton label={t('ui.pluginsDirectory.notice.checking')} /> : null}
        {status === 'error' ? <p>{t('ui.pluginsDirectory.load_error')}</p> : null}
        {status === 'ready' && view ? (
          <>
            <ReviewSections
              view={view}
              showAllCapabilities={showAll}
              onToggleCapabilities={() => setShowAll((value) => !value)}
              onCopyHash={() => {
                if (view.fullHash) void navigator.clipboard?.writeText(view.fullHash);
              }}
              readOnly
            />
            {canInstall ? (
              <Button variant="secondary" onClick={() => go(row.installPath)}>
                {t('ui.pluginsDirectory.panel.install_link', { name: row.display_name })}
              </Button>
            ) : null}
          </>
        ) : null}
      </Stack>
    </SidePanel>
  );
}
