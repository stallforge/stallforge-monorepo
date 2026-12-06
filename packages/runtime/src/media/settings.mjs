// Core media settings and their defaults. A missing stored value uses the default.
export const MEDIA_SETTINGS = Object.freeze({
  'media.allowed_types': Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  'media.allow_svg': false,
  'media.max_bytes': 10_485_760,
});

export const MEDIA_PROVIDER_MAX_BYTES = 104_857_600;

/**
 * @param {(key: string) => Promise<unknown>} get
 */
export async function readMediaPolicy(get) {
  const allowed = await get('media.allowed_types');
  const allowSvg = await get('media.allow_svg');
  const maxBytes = await get('media.max_bytes');
  const allowedTypes = Array.isArray(allowed) ? allowed.map(String) : [...MEDIA_SETTINGS['media.allowed_types']];
  const allow = allowSvg === true;
  const limit =
    typeof maxBytes === 'number' && Number.isInteger(maxBytes) && maxBytes > 0
      ? maxBytes
      : MEDIA_SETTINGS['media.max_bytes'];
  return {
    allowedTypes,
    allowSvg: allow,
    maxBytes: Math.min(limit, MEDIA_PROVIDER_MAX_BYTES),
  };
}
