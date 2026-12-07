# @stallforge/notification-templates

Required core plugin that stores per-store notification templates, renders them
with always-on HTML escaping, queues finished messages in its own outbox, and
hands each message to whichever notification provider claims the `email`
channel. It ships no mail library and names no provider plugin.

## Behavior

- Seeds five default English templates on first use in each store.
- Exposes the `queue_notification` service for accounts and other callers.
- Subscribes to `order.placed` and `order.shipped` for order mail, and to
  `privacy.erasure_requested` for outbox anonymization.
- Delivers through `slots.call` on the `notification` slot with
  `channel: "email"` only; the host picks the claimant by channel.
- Redacts named token fields after a successful send and at `redact_after`,
  then prunes old rows by `prune_after`.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It
appears in source code only through the brand module of the contracts package.
Metadata files, such as this readme, the package manifest and the changelog, may
carry it.
