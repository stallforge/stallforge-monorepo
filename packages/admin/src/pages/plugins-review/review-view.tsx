import { useEffect, useRef, useState } from 'react';
import { Badge, Banner, Button, Checkbox, Skeleton, Stack, ToastRegion } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useT } from '../../shell/use-t.ts';
import { trustLabelKey, trustMeaningKey, UPLOAD_REVIEW_PATH } from '../plugins/model.ts';
import {
  checkUpload,
  getReview,
  getUpgradeReview,
  type InstallAnswer,
  idempotencyKey,
  install,
  installUpload,
  upgrade,
} from './api.ts';
import {
  canSubmit,
  confirmFrom,
  errorKeyFor,
  gateOf,
  modeFromQuery,
  type Review,
  registryIdFromQuery,
  stepsFor,
  viewOf,
} from './model.ts';
import { ProgressSteps } from './progress.tsx';
import { ReviewSections } from './sections.tsx';
import { clearUploadSession, getUploadSession } from './upload-session.ts';

export type ReviewMode = 'install' | 'upgrade' | 'upload';

type Props = PageProps & {
  mode?: ReviewMode;
};

type Phase = 'idle' | 'working' | 'done' | 'failed';

type ToastItem = { id: string; tone: 'info' | 'success' | 'danger'; text: string };

function reasonOf(error: unknown): { reason: string | null; code: string | null; message: string } {
  if (error instanceof ApiError) {
    const details = error.details as { reason?: string } | null;
    return {
      reason: details?.reason ?? null,
      code: error.code,
      message: error.message,
    };
  }
  return { reason: null, code: null, message: error instanceof Error ? error.message : '' };
}

export function ReviewView({ signal, params, query, api, href, go, announce, mode: modeProp }: Props) {
  const t = useT();
  const successRef = useRef<HTMLHeadingElement>(null);
  const mode: ReviewMode = modeProp ?? (modeFromQuery(query) === 'upgrade' ? 'upgrade' : 'install');
  const [review, setReview] = useState<Review | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'not_found' | 'reload' | 'error'>('loading');
  const [ticked, setTicked] = useState(false);
  const [showAllCaps, setShowAllCaps] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [failedReason, setFailedReason] = useState<string | null>(null);
  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const [liveMessage, setLiveMessage] = useState('');
  const [result, setResult] = useState<InstallAnswer | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [uploadFileName, setUploadFileName] = useState<string | null>(null);
  const [uploadBase64, setUploadBase64] = useState<string | null>(null);

  const name = params.name ?? '';
  const version = params.version ?? '';

  useEffect(() => {
    if (phase === 'done') successRef.current?.focus();
  }, [phase]);

  useEffect(() => {
    let cancelled = false;
    setTicked(false);
    setPhase('idle');
    setFailedReason(null);
    setFailureMessage(null);
    setResult(null);
    setLiveMessage('');
    setShowAllCaps(false);

    async function load() {
      setStatus('loading');
      try {
        if (mode === 'upload') {
          const session = getUploadSession();
          if (!session) {
            if (!cancelled) {
              setReview(null);
              setStatus('reload');
            }
            return;
          }
          if (!cancelled) {
            setReview(session.review);
            setUploadFileName(session.fileName);
            setUploadBase64(session.fileBase64);
            setStatus('ready');
          }
          return;
        }

        if (mode === 'upgrade') {
          if (!name) {
            if (!cancelled) setStatus('not_found');
            return;
          }
          const answer = await getUpgradeReview(api, name, signal);
          if (!cancelled) {
            setReview(answer);
            setStatus('ready');
          }
          return;
        }

        const registryId = registryIdFromQuery(query);
        if (!registryId || !name || !version) {
          if (!cancelled) setStatus('not_found');
          return;
        }
        const answer = await getReview(api, registryId, name, version, signal);
        if (!cancelled) {
          setReview(answer);
          setStatus('ready');
        }
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && (error.status === 404 || error.code === 'not_found')) {
          setStatus('not_found');
          return;
        }
        setStatus('error');
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [api, mode, name, version, query, signal]);

  function pushToast(tone: ToastItem['tone'], text: string) {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, tone, text }]);
  }

  async function copyHash(full: string) {
    try {
      await navigator.clipboard.writeText(full);
      pushToast('success', t('ui.pluginsReview.hash_copied'));
      announce(t('ui.pluginsReview.hash_copied'));
    } catch {
      pushToast('danger', t('ui.pluginsReview.hash_copy_failed'));
    }
  }

  async function onInstall() {
    if (!review || !canSubmit(review, ticked, phase === 'working')) return;
    const confirm = confirmFrom(review, ticked);
    setPhase('working');
    setFailedReason(null);
    setFailureMessage(null);
    const downloading = t('plugins.downloading_name', { name: review.plugin.name });
    setLiveMessage(downloading);
    announce(downloading);
    try {
      let answer: InstallAnswer;
      if (mode === 'upload') {
        if (!uploadBase64) throw new Error('missing upload');
        answer = await installUpload(api, { file_base64: uploadBase64, confirm }, idempotencyKey(), signal);
        clearUploadSession();
      } else if (mode === 'upgrade') {
        const registryId = review.registry?.id ?? review.upgrade?.registry_id;
        if (!registryId) throw new Error('missing registry');
        answer = await upgrade(
          api,
          {
            name: review.plugin.name,
            version: review.plugin.version,
            registry_id: registryId,
            confirm,
          },
          idempotencyKey(),
          signal,
        );
      } else {
        const registryId = review.registry?.id ?? registryIdFromQuery(query);
        if (!registryId) throw new Error('missing registry');
        answer = await install(
          api,
          {
            registry_id: registryId,
            name: review.plugin.name,
            version: review.plugin.version,
            confirm,
          },
          idempotencyKey(),
          signal,
        );
      }
      setResult(answer);
      setPhase('done');
      const doneText =
        mode === 'upgrade'
          ? t('ui.pluginsReview.updated', { name: answer.plugin })
          : t('plugins.pl_11', { name: answer.plugin });
      setLiveMessage(doneText);
      announce(doneText);
    } catch (error) {
      const info = reasonOf(error);
      setFailedReason(info.reason ?? info.code);
      setFailureMessage(info.message);
      setPhase('failed');
      const key = errorKeyFor(info.reason, info.code);
      const translated = t(key); // i18n-dynamic: ui.pluginsReview.error.
      const text = translated === key && info.message ? info.message : translated;
      setLiveMessage(text);
      announce(text);
    }
  }

  async function retryAfterMismatch() {
    setPhase('idle');
    setFailedReason(null);
    setFailureMessage(null);
    setLiveMessage('');
    setStatus('loading');
    try {
      if (mode === 'upload') {
        if (!uploadBase64) {
          setStatus('reload');
          return;
        }
        const answer = await checkUpload(api, uploadBase64, signal);
        setReview(answer);
        setStatus('ready');
        return;
      }
      if (mode === 'upgrade') {
        const answer = await getUpgradeReview(api, name, signal);
        setReview(answer);
        setStatus('ready');
        return;
      }
      const registryId = registryIdFromQuery(query);
      if (!registryId) {
        setStatus('not_found');
        return;
      }
      const answer = await getReview(api, registryId, name, version, signal);
      setReview(answer);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }

  const backHref = href('/platform/plugins');

  if (status === 'loading') {
    return <Skeleton label={t('generic.loading', { thing: t('nav.platform.plugins') })} />;
  }

  if (status === 'reload') {
    return (
      <div className="ds-prose-measure">
        <Stack gap="4">
          <h1 data-page-heading tabIndex={-1}>
            {t('ui.pluginsReview.upload.reload')}
          </h1>
          <a
            href={href(UPLOAD_REVIEW_PATH)}
            onClick={(event) => {
              event.preventDefault();
              go('/platform/plugins');
            }}
          >
            {t('ui.pluginsReview.upload.open_panel')}
          </a>
        </Stack>
      </div>
    );
  }

  if (status === 'not_found' || status === 'error' || review === null) {
    return (
      <div className="ds-prose-measure">
        <Stack gap="4">
          <h1 data-page-heading tabIndex={-1}>
            {t('ui.pluginsReview.notFound')}
          </h1>
          <a
            href={backHref}
            onClick={(event) => {
              event.preventDefault();
              go('/platform/plugins');
            }}
          >
            {t('ui.pluginsReview.back')}
          </a>
        </Stack>
      </div>
    );
  }

  const view = viewOf(review);
  const gate = gateOf(review);
  const busy = phase === 'working';
  const steps = stepsFor(phase === 'failed' ? 'failed' : phase, failedReason ?? undefined);
  const title =
    mode === 'upgrade'
      ? t('ui.pluginsReview.update_title', { name: view.name, version: view.version })
      : t('plugins.pl_02_title', { name: view.name, version: view.version });

  if (phase === 'done' && result) {
    const others = result.installed.filter((item) => item.name !== result.plugin);
    return (
      <div className="ds-prose-measure">
        <Stack gap="4">
          <h1 ref={successRef} data-page-heading tabIndex={-1}>
            {mode === 'upgrade'
              ? t('ui.pluginsReview.updated', { name: result.plugin })
              : t('plugins.pl_11', { name: result.plugin })}
          </h1>
          {others.length > 0 ? (
            <p>
              {t('ui.pluginsReview.also_installed', {
                list: others.map((item) => `${item.name} ${item.version}`).join(', '),
              })}
            </p>
          ) : null}
          <Stack gap="2">
            <a
              href={backHref}
              onClick={(event) => {
                event.preventDefault();
                go('/platform/plugins');
              }}
            >
              {t('ui.pluginsReview.back')}
            </a>
            {result.configure.has_settings ? (
              <Button
                variant="primary"
                onClick={() => go(`/platform/settings/${encodeURIComponent(result.configure.plugin)}`)}
              >
                {t('plugins.open_settings')}
              </Button>
            ) : null}
          </Stack>
        </Stack>
      </div>
    );
  }

  const hashMismatch =
    phase === 'failed' &&
    (failedReason === 'bundle_hash_mismatch' ||
      failedReason === 'entry_mismatch' ||
      failedReason === 'bad_author_signature');

  return (
    <>
      <div className="ds-prose-measure">
        <Stack gap="4">
          <h1 data-page-heading tabIndex={-1}>
            {title}
          </h1>

          <p>
            <Badge tone={view.trust === 'unreviewed' ? 'warning' : 'neutral'}>
              {t(trustLabelKey(view.trust)) /* i18n-dynamic: plugins.pl_01 */}
            </Badge>{' '}
            {t(trustMeaningKey(view.trust)) /* i18n-dynamic: plugins.pl_01 */}
          </p>

          {mode === 'upload' && uploadFileName ? (
            <p>{t('ui.pluginsReview.source_upload', { file: uploadFileName })}</p>
          ) : null}

          {review.confirm_required.unreviewed ? (
            <Banner title={t('plugins.pl_03_title')} tone="warning">
              <p>{t('plugins.pl_03_body')}</p>
              <Checkbox
                name="unreviewed-confirm"
                checked={ticked}
                onChange={setTicked}
                label={t('plugins.pl_03_checkbox')}
                disabled={busy}
              />
            </Banner>
          ) : null}

          {mode === 'upgrade' && view.newCapabilityCount > 0 ? (
            <p>{t('plugins.pl_17_text', { n: view.newCapabilityCount })}</p>
          ) : null}

          {mode === 'upgrade' && review.old_code_stays_in_memory ? (
            <Banner title={t('plugins.the_old_version_stays_in_memory_until_you_restar')} tone="info">
              <a href="/docs/runtime/hot-activation">{t('plugins.how_to_restart')}</a>
            </Banner>
          ) : null}

          {mode === 'upgrade' &&
          review.trust_change &&
          review.trust_change.from === 'reviewed' &&
          review.trust_change.to === 'unreviewed' ? (
            <Banner title={t('ui.pluginsReview.trust_drop')} tone="warning" />
          ) : null}

          <ReviewSections
            view={view}
            showAllCapabilities={showAllCaps}
            onToggleCapabilities={() => setShowAllCaps((value) => !value)}
            onCopyHash={() => void copyHash(view.fullHash)}
            readOnly={busy}
          />

          {phase !== 'idle' ? <ProgressSteps name={view.name} steps={steps} liveMessage={liveMessage} /> : null}

          {hashMismatch ? (
            <Banner title={t('plugins.pl_20')} tone="danger">
              <Button variant="primary" onClick={() => void retryAfterMismatch()}>
                {t('plugins.try_again')}
              </Button>
            </Banner>
          ) : null}

          {phase === 'failed' && !hashMismatch ? (
            <Banner title={refusalTitle(t, failedReason, failureMessage)} tone="danger">
              {failedReason === 'activation_failed' ? <p>{t('ui.pluginsReview.rolled_back')}</p> : null}
            </Banner>
          ) : null}

          <div className="ds-toolbar">
            <a
              href={backHref}
              onClick={(event) => {
                event.preventDefault();
                if (mode === 'upload') clearUploadSession();
                go('/platform/plugins');
              }}
            >
              {t('ui.pluginsReview.back')}
            </a>
            {gate.kind === 'blocked' ? (
              <GateMessage gate={gate} href={href} go={go} />
            ) : !hashMismatch ? (
              <Button
                variant="primary"
                busy={busy}
                disabled={!canSubmit(review, ticked, busy)}
                onClick={() => void onInstall()}
              >
                {mode === 'upgrade'
                  ? t('plugins.pl_07_button', { version: view.version })
                  : t('plugins.pl_02_buttons', { name: view.name })}
              </Button>
            ) : null}
          </div>
        </Stack>
      </div>
      <ToastRegion
        items={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
        dismissLabel={t('ui.plugins.cancel')}
      />
    </>
  );
}

function refusalTitle(
  t: (key: string, params?: Record<string, string | number>) => string,
  failedReason: string | null,
  failureMessage: string | null,
): string {
  const key = errorKeyFor(failedReason);
  const translated = t(key); // i18n-dynamic: ui.pluginsReview.error.
  return translated === key && failureMessage ? failureMessage : translated;
}

function GateMessage({
  gate,
  href,
  go,
}: {
  gate: Extract<ReturnType<typeof gateOf>, { kind: 'blocked' }>;
  href: (route: string) => string;
  go: (route: string) => void;
}) {
  const t = useT();
  if (gate.reason === 'setting_off') {
    return (
      <Banner title={t('ui.plugins.unreviewed_off')} tone="warning">
        <a
          href={href('/platform/settings')}
          onClick={(event) => {
            event.preventDefault();
            go('/platform/settings');
          }}
        >
          {t('plugins.open_settings')}
        </a>
      </Banner>
    );
  }
  if (gate.reason === 'node_old') {
    return (
      <Banner
        title={t('plugins.unreviewed_plugins_need_node_25_or_later_this_in', {
          version: gate.params.version ?? '',
        })}
        tone="warning"
      />
    );
  }
  if (gate.reason === 'sdk') {
    return (
      <Banner
        title={t('plugins.pl_06_status', {
          range: gate.params.range ?? '',
          version: gate.params.version ?? '',
        })}
        tone="warning"
      >
        <a
          href={href('/platform/plugins/directory')}
          onClick={(event) => {
            event.preventDefault();
            go('/platform/plugins/directory');
          }}
        >
          {t('plugins.pl_06_link')}
        </a>
      </Banner>
    );
  }
  const key = errorKeyFor(gate.code);
  const translated = t(key); // i18n-dynamic: ui.pluginsReview.error.
  return <Banner title={gate.message || translated} tone="warning" />;
}
