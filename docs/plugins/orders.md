---
title: Orders
section: Plugins
order: 20
---

# Orders

The orders plugin owns the order record, payment and fulfillment dimensions, and the transition log. Later sections on this page cover those surfaces. This page starts with how any plugin extends the declared state machines.

## Adding States and Transitions From a Plugin

Every plugin may declare a `states` object in its manifest. Each key is a dimension name (for example `order` or `payment`). Under a dimension, `add` lists extra state names and `transitions` lists allowed `{ from, to }` pairs. The host validates those fields when the manifest loads.

At runtime, plugins do not keep a private copy of the graph. They ask the host:

- `sdk.states.list(dimension)` returns the sorted union of every `add` name and the sorted unique `{ from, to }` pairs declared for that dimension by **active** plugins.
- `sdk.states.check({ dimension, from, to })` returns `{ allowed: true }` when both names are in that union and some active manifest declares the pair. Otherwise it fails with `conflict` and includes the states allowed from `from`.

Neither call needs a capability. There is no write method: plugins cannot change declarations through the host area. An inactive or unloaded plugin contributes nothing to the union, so its states and transitions disappear from both calls until it is active again.
