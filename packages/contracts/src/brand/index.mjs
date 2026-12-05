// The only place the product name appears in source code. Every other source file asks this module.
// The name is a placeholder until the owner confirms it. There is no domain: the project is open source.
export const brand = Object.freeze({
  displayName: 'Stallforge',
  slug: 'stallforge',
  packageScope: '@stallforge',
  cliName: 'stallforge',
});

// The distinct lowercase strings that must not appear outside the allowed files, longest first.
export function brandLiterals(value = brand) {
  const raw = [value.displayName, value.slug, value.packageScope.replace(/^@/, ''), value.cliName];
  return [...new Set(raw.map((item) => item.toLowerCase()))].sort((a, b) => b.length - a.length);
}
