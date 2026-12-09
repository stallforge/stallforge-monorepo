// Collect exact https origins that active plugins declared for storefront content-security policy.

export const DIRECTIVES = Object.freeze(['script_src', 'frame_src', 'connect_src', 'img_src', 'style_src', 'font_src']);
export const MAX_PER_PLUGIN = 20;
export const MAX_COMBINED = 100;

const ORIGIN = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?$/;

/** Returns the origin unchanged when it is a lower-case https origin with no path, query, user info or wildcard; otherwise null. */
export function cleanOrigin(value) {
  if (typeof value !== 'string' || value.length > 255) return null;
  if (!ORIGIN.test(value)) return null;
  const port = /:([0-9]{1,5})$/.exec(value);
  if (port !== null && Number(port[1]) > 65535) return null;
  return value;
}

// Manifest key that fills each directive. The other three directives have no manifest field yet and stay empty.
const MANIFEST_KEY = Object.freeze({ script_src: 'script', frame_src: 'frame', connect_src: 'connect' });

const empty = () => Object.fromEntries(DIRECTIVES.map((name) => [name, []]));

/**
 * @param {Array<{ name: string, manifest: unknown }>} entries
 * @returns {{ items: object[], combined: Record<string, string[]> }}
 */
export function collectPaymentOrigins(entries) {
  const items = [];
  const combined = Object.fromEntries(DIRECTIVES.map((name) => [name, new Set()]));
  for (const { name, manifest } of entries ?? []) {
    const declared = manifest?.payment_origins;
    if (declared === null || typeof declared !== 'object' || Array.isArray(declared)) continue;
    const item = { plugin: name, ...empty() };
    let any = false;
    for (const directive of DIRECTIVES) {
      const declaredList = declared[MANIFEST_KEY[directive]];
      const list = Array.isArray(declaredList) ? declaredList : [];
      const kept = [...new Set(list.map(cleanOrigin).filter((value) => value !== null))]
        .sort()
        .slice(0, MAX_PER_PLUGIN);
      item[directive] = kept;
      if (kept.length > 0) any = true;
      for (const origin of kept) combined[directive].add(origin);
    }
    if (any) items.push(item);
  }
  items.sort((a, b) => (a.plugin < b.plugin ? -1 : a.plugin > b.plugin ? 1 : 0));
  return {
    items,
    combined: Object.fromEntries(DIRECTIVES.map((name) => [name, [...combined[name]].sort().slice(0, MAX_COMBINED)])),
  };
}
