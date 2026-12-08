const ACCENT = /^#[0-9a-fA-F]{6}$/;

const hasControl = (text) =>
  [...text].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127;
  });

export class BrandingInvalid extends Error {
  constructor(field, message) {
    super(message);
    this.field = field;
  }
}

export function validateAccent(value) {
  if (typeof value !== 'string' || !ACCENT.test(value))
    throw new BrandingInvalid('accent', 'The accent must be a color like #245b8a.');
  return value.toUpperCase();
}

export function validateProductName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name.length < 1 || name.length > 60)
    throw new BrandingInvalid('product_name', 'The name must have 1 to 60 characters.');
  // Markup and control characters are refused; the admin also renders the name as text only.
  if (/[<>]/.test(name) || hasControl(name))
    throw new BrandingInvalid('product_name', 'The name cannot contain markup or control characters.');
  return name;
}

export function validateLogoUrl(value) {
  if (value === null) return null;
  const bad = (why) => new BrandingInvalid('logo_url', `The logo address ${why}.`);
  if (typeof value !== 'string' || value.length === 0 || value.length > 500) throw bad('must have 1 to 500 characters');
  if (/[\s\\]/.test(value) || hasControl(value)) throw bad('cannot contain spaces, control characters or backslashes');
  if (value.startsWith('/')) {
    if (value.startsWith('//')) throw bad('cannot start with two slashes');
    let decoded;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      throw bad('is not valid');
    }
    if (decoded.split(/[/?#]/).includes('..')) throw bad('cannot use a parent path segment');
    return value;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw bad('must be an https address or a path that starts with /');
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '')
    throw bad('must use https without credentials');
  return value;
}

export function validateBranding(body) {
  return {
    product_name: validateProductName(body.product_name),
    accent: validateAccent(body.accent),
    logo_url: validateLogoUrl(body.logo_url ?? null),
  };
}
