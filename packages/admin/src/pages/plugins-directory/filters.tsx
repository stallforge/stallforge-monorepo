import { Button, Field, Input } from '../../kit/index.ts';
import { useT } from '../../shell/use-t.ts';
import type { DirectoryFilters } from './model.ts';

type Props = {
  filters: DirectoryFilters;
  types: readonly string[];
  registries: readonly { id: string; name: string }[];
  onChange: (next: DirectoryFilters) => void;
  onClear: () => void;
};

export function DirectoryFiltersBar({ filters, types, registries, onChange, onClear }: Props) {
  const t = useT();
  return (
    <div className="ds-toolbar">
      <Field name="directory-search" label={t('ui.pluginsDirectory.search')}>
        <Input
          name="directory-search"
          value={filters.search}
          onChange={(value) => onChange({ ...filters, search: value })}
        />
      </Field>
      <label className="ds-field">
        <span className="ds-field-label">{t('ui.pluginsDirectory.filter.type')}</span>
        <select
          className="ds-input"
          value={filters.type}
          onChange={(event) => onChange({ ...filters, type: event.currentTarget.value })}
        >
          <option value="all">{t('ui.pluginsDirectory.filter.all')}</option>
          {types.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </label>
      <label className="ds-field">
        <span className="ds-field-label">{t('ui.pluginsDirectory.filter.trust')}</span>
        <select
          className="ds-input"
          value={filters.trust}
          onChange={(event) => onChange({ ...filters, trust: event.currentTarget.value as DirectoryFilters['trust'] })}
        >
          <option value="all">{t('ui.pluginsDirectory.filter.all')}</option>
          <option value="reviewed">{t('plugins.pl_01_text_3')}</option>
          <option value="unreviewed">{t('plugins.pl_01_text_5')}</option>
        </select>
      </label>
      <label className="ds-field">
        <span className="ds-field-label">{t('ui.pluginsDirectory.filter.compat')}</span>
        <select
          className="ds-input"
          value={filters.compat}
          onChange={(event) =>
            onChange({ ...filters, compat: event.currentTarget.value as DirectoryFilters['compat'] })
          }
        >
          <option value="all">{t('ui.pluginsDirectory.filter.all')}</option>
          <option value="compatible">{t('ui.pluginsDirectory.filter.compatible_only')}</option>
        </select>
      </label>
      {registries.length > 1 ? (
        <label className="ds-field">
          <span className="ds-field-label">{t('ui.pluginsDirectory.filter.registry')}</span>
          <select
            className="ds-input"
            value={filters.registryId}
            onChange={(event) => onChange({ ...filters, registryId: event.currentTarget.value })}
          >
            <option value="all">{t('ui.pluginsDirectory.filter.all')}</option>
            {registries.map((registry) => (
              <option key={registry.id} value={registry.id}>
                {registry.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <Button variant="secondary" onClick={onClear}>
        {t('generic.gn_11_button')}
      </Button>
    </div>
  );
}
