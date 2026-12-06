---
title: Concepts
section: Start
order: 10
---

# Concepts

## Own Only Your Plugin Tables

You own only the tables your plugin declares in its manifest. Another plugin never gains columns on your tables, and the host keeps tenant and store scope on every data call. When you need data from another domain, store its id and ask the owning plugin through a service or slot call. See [Testing and Verification](testing.md) for how multi-tenant isolation is proven across all plugin and core tables, and see [Database Slot](slots/database.md) for the brokered data operations.

## Compose Through Services and Slots

You reach another plugin only through a service it declares under `services`, and only when your manifest declares the `plugins:call` capability and lists that plugin in `dependencies`. Call another plugin with `sdk.plugins.call`, and call a slot provider with `sdk.slots.call` after declaring `slots:call`. Host-mediated calls nest at most 8 deep, and deeper chains fail with `unavailable`.

There is no transaction that spans plugins. Each plugin commits its own `data.batch`, so multi-plugin workflows keep an attempt row and finish with idempotent steps. See [Checkout Under Retries, Webhooks and Crashes](checkout-races.md) for how checkout uses attempt rows, preconditions, and `Idempotency-Key`, and see [Public API](api.md) for route policies and publishable access rules.

## Compute Money in Minor Units

Every monetary amount uses integer minor units as digit strings alongside a currency code, and the server computes every total. Import the helpers from the SDK `money` subpath instead of writing custom arithmetic.

The accepted design record for plugin composition is `packages/contracts/rfc/0001-plugin-composition.md`.
