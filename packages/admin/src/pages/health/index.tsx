import { useEffect, useRef, useState } from 'react';
import { formatDate } from '../../i18n/format.ts';
import { Badge, Banner, Button, EmptyState, PageHeader, Skeleton, Stack } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';
import { PERMISSIONS } from '../permissions.ts';
import { checkText, type Doctor, overall, runUrl, sortChecks } from './model.ts';

type State =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error' }
  | { status: 'ready'; doctor: Doctor };

export default function HealthPage({ signal, api, can, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [running, setRunning] = useState(false);
  const run = useRef(0);

  async function load(fresh: boolean) {
    setState({ status: 'loading' });
    try {
      const doctor = await api.get<Doctor>(runUrl(fresh), { signal });
      setState({ status: 'ready', doctor });
      const banner = overall(doctor);
      announce(
        banner === 'all_good'
          ? t('health.all_checks_passed')
          : t('health.checks_finished_n_need_attention', {
              n: doctor.summary.failed + doctor.summary.warnings,
            }),
      );
    } catch (error) {
      if (signal.aborted) return;
      setState(error instanceof ApiError && error.status === 403 ? { status: 'forbidden' } : { status: 'error' });
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: initial doctor load runs once; Run again calls load(true)
  useEffect(() => {
    void load(false);
  }, []);

  async function runAgain() {
    if (running) return;
    setRunning(true);
    const id = ++run.current;
    try {
      await load(true);
    } finally {
      if (id === run.current) setRunning(false);
    }
  }

  if (state.status === 'loading')
    return <Skeleton label={t('generic.loading', { thing: label('nav.platform.health') })} />;
  if (state.status === 'forbidden' || !can(PERMISSIONS.healthRead)) {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: PERMISSIONS.healthRead })}
      </Banner>
    );
  }
  if (state.status === 'error') {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('generic.region_failed_title')}
        </h1>
        <Button variant="primary" onClick={() => void load(true)}>
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }

  const doctor = state.doctor;
  const banner = overall(doctor);
  const lookup = (key: string): string | null => {
    const value = t(key); // i18n-dynamic: health.
    return value === key || value.startsWith('[[') ? null : value;
  };

  return (
    <Stack gap="4">
      <div data-page-heading tabIndex={-1}>
        <PageHeader
          title={label('nav.platform.health')}
          actions={
            <Button variant="primary" busy={running} disabled={running} onClick={() => void runAgain()}>
              {t('health.run_again')}
            </Button>
          }
        />
      </div>
      <p>{t('health.refresh_note')}</p>
      <p>{t('health.generated_at', { at: formatDate(doctor.generated_at, 'datetime') })}</p>
      {doctor.cached ? <p>{t('health.cached')}</p> : null}
      <Banner
        title={
          banner === 'all_good'
            ? t('health.all_checks_passed')
            : banner === 'failing'
              ? t('health.n_checks_need_attention', { n: doctor.summary.failed })
              : t('health.n_checks_need_attention', { n: doctor.summary.failed + doctor.summary.warnings })
        }
        tone={banner === 'all_good' ? 'success' : banner === 'failing' ? 'danger' : 'warning'}
      />
      {doctor.groups.every((g) => g.checks.length === 0) ? (
        <EmptyState title={t('health.empty_title')} description={t('health.empty_body')} />
      ) : null}
      {doctor.groups.map((group) => (
        <section key={group.id}>
          <h2>{t(group.title_key) /* i18n-dynamic: health.group. */}</h2>
          <ul>
            {sortChecks(group.checks).map((check) => {
              const text = checkText(check, lookup);
              return (
                <li key={check.id}>
                  <Badge
                    tone={
                      check.status === 'passed'
                        ? 'success'
                        : check.status === 'failed'
                          ? 'danger'
                          : check.status === 'warning'
                            ? 'warning'
                            : 'neutral'
                    }
                  >
                    {check.status === 'passed'
                      ? t('health.status_passed')
                      : check.status === 'failed'
                        ? t('health.status_failed')
                        : check.status === 'warning'
                          ? t('health.status_warning')
                          : t('health.status_not_checked')}
                  </Badge>{' '}
                  {text.detail}
                  {text.nextStep ? <p>{text.nextStep}</p> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </Stack>
  );
}
