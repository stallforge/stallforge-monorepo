# Admin modules

A plugin can ship its own admin page as one ES module. The admin loads it on demand from the API address; the admin is not rebuilt.

## What a module looks like

The default export is an object with `mount(container, host)`. It may return nothing or `{ unmount() }`, and `mount` may be asynchronous. Ship one ES file. Do not import from the network; resolve everything at build time into that file.

```js
export default {
  async mount(container, host) {
    const el = container.ownerDocument.createElement('p');
    el.textContent = host.t('hello.title');
    container.append(el);
    return {
      unmount() {
        el.remove();
      },
    };
  },
};
```

## The host

The host is a frozen object. Its methods take and return plain data so a later frame runner can carry the same surface.

- `version`, `plugin`, `locale`, `theme`
- `session`: `{ identityId, permissions }` (a copy; never a token)
- `api.fetch(path, init)`: path must start with `/api/`; body at most 1 MB; at most 4 calls at once; the host adds credentials and returns only status, a short header allow-list and a text or JSON body
- `t(key, params)`, `navigate(path)`, `announce(text)`, `setDirty(flag)`

`t` is synchronous today: the module receives already loaded strings. That choice keeps the first contract simple and means a frame bridge cannot call `t` across a message channel without a later change.

## Author checklist

- Build to one ES file under 256 KB
- Put user-facing text in the plugin translation pack, not in the module source
- Own keyboard, focus and labels for anything you render
- Do not use `eval` or inline script tags; the page policy blocks them
- Call the API only through `host.api.fetch`

## How a module is served

The address is `/api/admin/modules/:plugin/:hash`. The server answers only when the plugin is enabled and official or reviewed (or unreviewed while the instance setting that allows unreviewed plugins is on), the hash matches the declared file, and the file is still under the size cap. Anything else is 404. The response is public content-addressed JavaScript with a long immutable cache and a cross-origin allow header so a static admin host can import it.

## What the admin does when a module fails

The admin gives the load and mount ten seconds, wraps the mount in an error boundary, shows a failure state with retry, and calls `unmount` when the member navigates away. A module that throws or hangs leaves the rest of the admin usable. Every module page shows a Plugin code badge.

## What this is not

A module runs in the admin page with the signed-in member's privileges. The size cap, the hash address and the review gate are guardrails. They are not a sandbox, and a module you do not trust can do anything the member can do. A later frame-isolated runner is a compatible direction for the same host surface, not a promise of this release.
