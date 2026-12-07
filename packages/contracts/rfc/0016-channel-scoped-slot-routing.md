# Channel-scoped routing for slots.call

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: slot contract, host slot dispatch, test kit

## Summary

For a slot whose registry scope is `channel`, `slots.call` reads `input.channel` and selects the claimant whose claim `scope_value` equals it. A claimant whose claim carries no `scope_value` answers any channel that nobody claims exactly. A channel that nobody serves answers `not_found` and no plugin runs. A call that names a `provider` reaches that provider when it is one of the selected claimants. No schema, manifest field, capability or error code is added: a claim already carries `scope_value`, and `slots.json` already declares scope `channel` for `notification`.

## Motivation

`slots.json` declares `"scope": "channel"` for the `notification` slot, and the notification slot shape says a plugin "claims the slot once for each channel it serves". The loader already lets two exclusive claims on the same slot load side by side when their scope values differ, because its conflict key is `slot|scope_value` (`packages/runtime/src/loader/boot.mjs`). Dispatch, however, ignores the scope: `packages/runtime/src/host/dispatch.mjs` takes the first active claimant returned by `loader.claimants(slot)`, and the test-kit host takes the first claim whose key starts with `notification|`.

So an email provider and the built-in feed provider cannot coexist. Whichever loads first receives every message, and the feed provider can be handed an email. Senders know the channel of a message, not the name of the plugin that delivers it, so the host has to route on the channel.

## Detailed design

### Loader bridge

`claimants(slot, scopeValue)` in `packages/runtime/src/kernel/loader-adapter.mjs` gains an optional second argument.

- `scopeValue` undefined: every active plugin with a claim for the slot, in plugin list order, exactly as today.
- `scopeValue` a string: active plugins with a claim whose `scope_value` equals it come first (rank 0), then active plugins with a claim for the slot that has no `scope_value` (rank 1). A plugin whose only claims for the slot carry other scope values is left out. The order within a rank is plugin list order.

### Dispatch

In `createSlotsArea` (`packages/runtime/src/host/dispatch.mjs`):

- `scopeValue` is `input.channel` when the registry entry has `scope === 'channel'` and `input.channel` is a string; otherwise it is undefined. A slot with any other scope ignores `input.channel` entirely. Only `input.channel` is read; a `channel` key next to `slot` and `handler` stays ignored.
- `holders = loader.claimants(slot, scopeValue)`.
- Exclusive branch: when the call names a `provider` that is in `holders`, that provider answers; otherwise the first holder answers. A named `provider` that is not in `holders` still answers `not_found` (`plugin X does not claim slot Y`). An empty `holders` still answers `not_found` (`no plugin claims slot Y`). Input validation and the call depth limit are unchanged.
- When the input carries a channel, a named provider must also serve that channel: it has to be an exact claimant for it or an unscoped claimant.
- `describe` and `getStatus` inputs carry no channel, so they see every claimant. A caller that needs a particular provider for them names it with `provider`.
- The fan-out and multi branches are unchanged.

### Test kit

The fake host in `packages/plugin-sdk/src/host-fake.mjs` applies the same rule in the exclusive branch of its `slots` case. For a channel-scoped slot with a string `input.channel`, it looks up the claim key `slot|<channel>` first, then the unscoped key `slot|*`, and never falls through to a claim for another channel. A named provider is accepted when it holds one of those two claims, or, for a call with no channel, any claim for the slot.

### What changes for existing setups

- One unscoped claimant: it keeps answering every call.
- One claimant scoped to a channel: calls on that channel behave as today. A `send` on any other channel now answers `not_found` from the host. Today the call reaches the plugin, which answers `bad_input` itself.
- The built-in feed provider claims `scope_value: "feed"` and its callers send `channel: "feed"`, so the feed flow is unchanged.

### Files

- `packages/contracts/rfc/0016-channel-scoped-slot-routing.md`
- `packages/runtime/src/kernel/loader-adapter.mjs`
- `packages/runtime/src/host/dispatch.mjs`
- `packages/plugin-sdk/src/host-fake.mjs`
- `packages/runtime/docs/host-areas.md`

## Breaking change

No stable entry in `public-surface.json` changes, and no schema, manifest field or error code is added. Behavior changes in one case: a call on a channel-scoped slot whose channel no claimant serves answers `not_found` from the host instead of reaching the first claimant.

## Migration notes

- A plugin that serves one channel declares one claim per channel with `scope_value` (for example `{ "slot": "notification", "mode": "exclusive", "scope_value": "email" }`). A plugin that serves every channel leaves `scope_value` out.
- Senders put `channel` in the notification `send` input, as the slot shape already requires.
- Callers of `describe` or `getStatus` that run with more than one notification provider name the provider with `provider`.

## Alternatives

1. **Route by provider name only.** Rejected: senders know a channel, not a provider, and every sender would need to look up which plugin delivers which channel.
2. **One slot per channel (`notification-email`, `notification-sms`).** Rejected: it multiplies slots for one interface and still needs a registry change for every new channel.
3. **Fan-out to every claimant and let each plugin ignore other channels.** Rejected: `send` must reach exactly one provider, and the slot is exclusive.

## Discussion period

Draft, started 2026-12-07. Waiting for the owner decision. No public release exists yet, so no 14-day wait applies once the owner decides. Open questions:

1. **`getStatus` has no channel.** The slot shape gives `getStatus` only `message_id`, and `slots.call` does not tell the caller which provider answered `send`. With two providers a caller cannot route `getStatus` unless it already knows the provider name, and no host call lists claimants. Options: (a) accept as written, so `getStatus` without `provider` goes to the first claimant in plugin list order; (b) add an optional `channel` to the `getStatus` input in the notification slot shape (an additive slot shape change, so a contract version bump); (c) require `provider` on a channel-scoped slot when the input has no channel and more than one plugin claims the slot, answering `provider_required`. Which one?
2. **Calls without a channel and without a provider.** As written, `describe` and similar calls on a channel-scoped slot reach the first claimant in plugin list order, which depends on load order. Accept, or refuse with `provider_required` when more than one plugin claims the slot (this is option (c) above applied to every handler)?
3. **Unscoped fallback.** A claim with no `scope_value` answers any channel nobody claims exactly. Accept, or should an unscoped claim answer only calls that carry no channel?
4. **Unserved channel answers `not_found` from the host.** Today such a call reaches the plugin and comes back as the plugin's own `bad_input`. Accept the change in error code?
5. **Named provider with a channel.** When the input has a channel, a named provider must be an exact or unscoped claimant for it, so an unscoped provider can be picked by name even when an exact claimant exists. Accept, or should a named provider be refused when an exact claimant for the channel exists and it is not that claimant?

Accepted by the owner on 2026-12-07, exactly as drafted. Answers:

1. Option (a): a call with no channel and no named provider goes to the first claimant in plugin list order. The `getStatus` input is not changed.
2. Calls without a channel and without a provider reach the first claimant in plugin list order.
3. A claim with no `scope_value` answers any channel nobody claims exactly.
4. A channel no claimant serves answers `not_found` from the host.
5. With a channel in the input, a named provider is accepted when it is an exact or an unscoped claimant for that channel.
