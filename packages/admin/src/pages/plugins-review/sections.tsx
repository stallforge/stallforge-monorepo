import { formatBytes } from '../../i18n/format.ts';
import { Badge, Button, Stack } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import { CAPABILITY_TOP_N, type ReviewView } from './model.ts';

type Props = {
  view: ReviewView;
  showAllCapabilities: boolean;
  onToggleCapabilities: () => void;
  onCopyHash: () => void;
  readOnly?: boolean;
};

export function ReviewSections({
  view,
  showAllCapabilities,
  onToggleCapabilities,
  onCopyHash,
  readOnly = false,
}: Props) {
  const t = useT();
  const shown =
    view.capabilitiesCollapsed && !showAllCapabilities
      ? view.capabilities.slice(0, CAPABILITY_TOP_N)
      : view.capabilities;

  return (
    <Stack gap="4">
      <section>
        <h2>{t('ui.plugins.panel.capabilities')}</h2>
        {view.none.capabilities ? (
          <p>{t('ui.pluginsReview.none')}</p>
        ) : (
          <ul>
            {shown.map((cap) => (
              <li key={cap.id}>
                {t(cap.labelKey) /* i18n-dynamic: ui.plugins.cap. */} <code>{cap.id}</code>
                {cap.isNew ? <Badge tone="accent">{t('plugins.pl_17_text_2')}</Badge> : null}
              </li>
            ))}
          </ul>
        )}
        {view.capabilitiesCollapsed ? (
          <Button variant="secondary" onClick={onToggleCapabilities} disabled={readOnly}>
            {showAllCapabilities
              ? t('ui.plugins.panel.show_less')
              : t('ui.plugins.panel.show_all', { n: view.capabilityTotal })}
          </Button>
        ) : null}
      </section>

      <section>
        <h2>{t('ui.plugins.panel.dependencies')}</h2>
        {view.none.dependencies ? (
          <p>{t('ui.pluginsReview.none')}</p>
        ) : (
          <ul>
            {view.dependencies.map((dep) => (
              <li key={`${dep.name}:${dep.version}`}>
                {dep.name} {dep.version || dep.range} ({t(dep.stateKey) /* i18n-dynamic: ui.pluginsReview.dep. */})
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2>{t('ui.plugins.panel.network')}</h2>
        {view.none.network ? (
          <p>{t('ui.pluginsReview.none')}</p>
        ) : (
          <ul>
            {view.networkDomains.map((domain) => (
              <li key={domain}>{domain}</li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2>{t('ui.plugins.panel.payment')}</h2>
        {view.none.payment ? (
          <p>{t('ui.pluginsReview.none')}</p>
        ) : (
          <Stack gap="2">
            <OriginList
              label={t('ui.plugins.panel.payment_script')}
              items={view.paymentOrigins.script}
              none={t('ui.pluginsReview.none')}
            />
            <OriginList
              label={t('ui.plugins.panel.payment_frame')}
              items={view.paymentOrigins.frame}
              none={t('ui.pluginsReview.none')}
            />
            <OriginList
              label={t('ui.plugins.panel.payment_connect')}
              items={view.paymentOrigins.connect}
              none={t('ui.pluginsReview.none')}
            />
          </Stack>
        )}
      </section>

      <section>
        <h2>{t('ui.pluginsReview.download')}</h2>
        <p>
          {view.downloadBytes === null ? t('ui.pluginsReview.none') : formatBytes(view.downloadBytes)}
          {view.shortHash ? (
            <>
              {' '}
              {t('ui.pluginsReview.sha256')} <code>{view.shortHash}</code>{' '}
              <Button variant="secondary" onClick={onCopyHash} disabled={readOnly || view.fullHash === ''}>
                {t('ui.pluginsReview.copy_hash')}
              </Button>
            </>
          ) : null}
        </p>
      </section>

      {view.removedCapabilities.length > 0 ? (
        <section>
          <h3>{t('ui.pluginsReview.removed_heading')}</h3>
          <ul>
            {view.removedCapabilities.map((id) => (
              <li key={id}>
                <code>{id}</code>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Stack>
  );
}

function OriginList({ label, items, none }: { label: string; items: readonly string[]; none: string }) {
  return (
    <div>
      <h3>{label}</h3>
      {items.length === 0 ? (
        <p>{none}</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
