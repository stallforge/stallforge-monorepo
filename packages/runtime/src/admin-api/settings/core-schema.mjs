// Platform settings group: core declarations that opt into the generated settings form.
import { CORE_SETTINGS } from '../../settings/declared.mjs';
import { synthesizeSchema } from './synthesize.mjs';

export function coreFormEntries() {
  return CORE_SETTINGS.filter((entry) => entry.form === true);
}

export function buildCoreForm() {
  const settings = coreFormEntries();
  const { schema, ui_schema } = synthesizeSchema(settings, { owner: 'core' });
  return {
    owner: 'core',
    title_key: 'settings.group.platform',
    source: settings.length > 0 ? 'core' : 'none',
    schema,
    ui_schema,
    settings,
  };
}
