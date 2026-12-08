import { useState } from 'react';
import { formatDate } from '../../i18n/format.ts';
import { Badge, Banner, Button, KeyValueList, SidePanel, Stack } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import { describeCapability, sortByRisk, topRisk } from './capabilities.ts';
import { type Row, safeLink, statusOf, trustLabelKey, trustMeaningKey } from './model.ts';

type Props = {
  row: Row | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  go: (route: string) => void;
};

const COLLAPSE_AT = 12;
const TOP_N = 5;

export function RowPanel({ row, open, onOpenChange, go }: Props) {
  const t = useT();
  const [showAll, setShowAll] = useState(false);
  if (row === null) return null;

  const caps = sortByRisk(row.capabilities);
  const shown = caps.length > COLLAPSE_AT && !showAll ? topRisk(caps, TOP_N) : caps;
  const status = statusOf(row);
  const repo = safeLink(row.repository);

  const warning =
    status === 'revoked_critical' || status === 'revoked'
      ? t('plugins.pl_07_revoked', { date: row.revoked?.at ?? '' })
      : status === 'incompatible'
        ? t('plugins.pl_06_status', { range: row.reason ?? '', version: '' })
        : null;

  const notice = row.notices[0];

  return (
    <SidePanel open={open} onOpenChange={onOpenChange} title={row.display_name}>
      <Stack gap="4">
        {warning ? (
          <Banner title={warning} tone="danger">
            {notice?.message ? <span>{notice.message}</span> : null}
            {status === 'revoked_critical' ? <p>{t('plugins.pl_07_critical')}</p> : null}
            {status === 'incompatible' ? <p>{t('plugins.pl_06_body')}</p> : null}
          </Banner>
        ) : null}

        <KeyValueList
          items={[
            {
              key: 'trust',
              label: t('ui.plugins.panel.trust'),
              value: (
                <span>
                  <Badge tone={row.trust === 'unreviewed' ? 'warning' : 'neutral'}>
                    {t(trustLabelKey(row.trust)) /* i18n-dynamic: plugins.pl_01 */}
                  </Badge>
                  <span> - {t(trustMeaningKey(row.trust)) /* i18n-dynamic: plugins.pl_01 */}</span>
                </span>
              ),
            },
            { key: 'version', label: t('ui.plugins.panel.version'), value: row.version },
            {
              key: 'license',
              label: t('ui.plugins.panel.license'),
              value: row.license ?? '—',
            },
            {
              key: 'installed',
              label: t('ui.plugins.panel.installed'),
              value: row.installed_at ? formatDate(row.installed_at) : '—',
            },
            {
              key: 'installer',
              label: t('ui.plugins.panel.installer'),
              value: row.installed_by ?? '—',
            },
          ]}
        />

        <section>
          <h3>{t('ui.plugins.panel.capabilities')}</h3>
          <ul>
            {shown.map((id) => {
              const info = describeCapability(id);
              return (
                <li key={id}>
                  {t(info.labelKey) /* i18n-dynamic: ui.plugins.cap. */} <code>{id}</code>
                </li>
              );
            })}
          </ul>
          {caps.length > COLLAPSE_AT ? (
            <Button variant="secondary" onClick={() => setShowAll((value) => !value)}>
              {showAll ? t('ui.plugins.panel.show_less') : t('ui.plugins.panel.show_all', { n: caps.length })}
            </Button>
          ) : null}
        </section>

        {row.dependencies.length > 0 ? (
          <section>
            <h3>{t('ui.plugins.panel.dependencies')}</h3>
            <ul>
              {row.dependencies.map((dep) => (
                <li key={dep.name}>
                  {dep.name}
                  {dep.range ? ` ${dep.range}` : ''}
                  {dep.state ? ` (${dep.state})` : ''}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {row.network_domains.length > 0 ? (
          <section>
            <h3>{t('ui.plugins.panel.network')}</h3>
            <ul>
              {row.network_domains.map((domain) => (
                <li key={domain}>{domain}</li>
              ))}
            </ul>
          </section>
        ) : null}

        {(row.payment_origins.script.length > 0 ||
          row.payment_origins.frame.length > 0 ||
          row.payment_origins.connect.length > 0) && (
          <section>
            <h3>{t('ui.plugins.panel.payment')}</h3>
            <KeyValueList
              items={[
                {
                  key: 'script',
                  label: t('ui.plugins.panel.payment_script'),
                  value: row.payment_origins.script.join(', ') || '—',
                },
                {
                  key: 'frame',
                  label: t('ui.plugins.panel.payment_frame'),
                  value: row.payment_origins.frame.join(', ') || '—',
                },
                {
                  key: 'connect',
                  label: t('ui.plugins.panel.payment_connect'),
                  value: row.payment_origins.connect.join(', ') || '—',
                },
              ]}
            />
          </section>
        )}

        {repo ? (
          <section>
            <h3>{t('ui.plugins.panel.repository')}</h3>
            {repo.kind === 'link' ? (
              <a href={repo.href} rel="noopener noreferrer" target="_blank">
                {repo.host}
              </a>
            ) : (
              <span>{repo.value}</span>
            )}
          </section>
        ) : null}

        {row.has_settings ? (
          <Button variant="primary" onClick={() => go(`/platform/settings/${encodeURIComponent(row.name)}`)}>
            {t('plugins.pl_11')}
          </Button>
        ) : null}
      </Stack>
    </SidePanel>
  );
}
