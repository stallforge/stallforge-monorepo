---

title: Concepts
section: Concepts
order: 10
---

# Concepts

## How plugins work together

You own only the tables your plugin declares. Another plugin never gains columns on those tables. When you need a row from another domain, you store its id and call the owning plugin.

You reach another plugin only through a service it lists under `services`, and only when your manifest declares the `plugins:call` capability and lists that plugin under `dependencies`. You call it with `sdk.plugins.call`. You reach a slot provider with `sdk.slots.call` when you declare `slots:call`.

There is no transaction that spans plugins. Each plugin commits its own `data.batch`. Multi-plugin work keeps an attempt row and finishes with an idempotent step so a retry converges on one outcome.

Host-mediated calls nest at most 8 deep. Deeper chains fail with `unavailable`.

Money math uses integer minor units. Import the helpers from the SDK `money` subpath instead of writing your own arithmetic.

The accepted record of this seam is [RFC 0001: Plugin composition](../packages/contracts/rfc/0001-plugin-composition.md).
