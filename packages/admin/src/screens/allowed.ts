/** Allowed screen components (keep in step with contracts COMPONENTS, minus CORE_OWNED). */
export const ALLOWED_COMPONENTS = Object.freeze([
  'Page',
  'Section',
  'Stack',
  'Columns',
  'Tabs',
  'Divider',
  'Heading',
  'Text',
  'Badge',
  'Banner',
  'Link',
  'Image',
  'Icon',
  'Money',
  'DateTime',
  'Number',
  'KeyValueList',
  'EmptyState',
  'DataTable',
  'RecordView',
  'List',
  'Form',
  'ActionButton',
  'ActionMenu',
] as const);

export const ALLOWED_SET: ReadonlySet<string> = new Set(ALLOWED_COMPONENTS);
