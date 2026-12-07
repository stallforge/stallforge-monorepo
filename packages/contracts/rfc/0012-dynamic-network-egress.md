# Dynamic network egress with a connect-time address guard

- Status: accepted
- Author: maintainers
- Date: 2026-12-07
- Affects: manifest schema, SDK surface (host network area), test kit

## Summary

Add one manifest capability, `network:fetch_dynamic`, that lets a plugin call any public https host instead of only the hosts in its `network.domains` list. For such a call the host resolves the name once, refuses the call when any answer is a blocked address, and connects to the validated address through `node:https`, so a resolver that answers public first and private later cannot redirect the connection. One shared pure function, `isBlockedAddress`, holds the blocked address ranges for both the runtime and the test kit. Dynamic calls refuse literal IP hosts, URLs with credentials, plain http and local names before any resolve, and never follow a redirect. The capability needs `network:fetch` and is part of the capabilities hash, so adding it to an approved plugin needs a new approval. No runtime dependency is added.

## Motivation

A webhooks plugin sends events to URLs that a store operator types in at runtime. Today the host network area only allows the static `network.domains` list from the manifest, so such a plugin cannot reach an operator-chosen URL at all.

Widening the static list is not enough. The current path checks the resolved addresses and then hands the URL to the platform `fetch`, which resolves the name again. A hostile name server can answer with a public address for the check and a private one for the connection (DNS rebinding). With a fixed list of provider domains that race is accepted, because the list itself carries the weight. With operator-chosen URLs the list is gone, so the connection itself must go to the address that was checked.

The current private-address check also misses several ranges: hex-form IPv4-mapped IPv6 (`::ffff:7f00:1`), IPv4-compatible IPv6, NAT64, 6to4, Teredo, site-local `fec0::/10`, the documentation and benchmark ranges, and the reserved `240.0.0.0/4` block written as a range rather than a first-octet test. The test kit's fake host has its own, shorter check. Plugin authors would see a fake that allows what the host refuses.

A plugin cannot give rebinding protection by itself, because only the host opens the socket. This RFC puts that protection in the host.

## Detailed design

### Manifest

- Add `"network:fetch_dynamic"` to the `capabilities` enum in `schemas/plugin-manifest.schema.json` and to the `Capability` union in `types/manifest.d.ts`.
- Composition rule in `src/manifest/validate.mjs`, next to the `plugins:call` rule: when `capabilities` includes `network:fetch_dynamic` but not `network:fetch`, the manifest is refused with rule `composition` at `/capabilities` and the message `network:fetch_dynamic requires network:fetch`.
- A plugin with `network:fetch_dynamic` may leave out the `network` section. The existing schema conditional (a `network` section requires `network:fetch`) stays as it is.
- The capabilities hash in `packages/runtime/src/loader/registry.mjs` already covers the sorted capability list, so adding `network:fetch_dynamic` to an approved plugin changes the hash and demands a new operator approval. No approval code changes.

### Shared address guard

A new file `src/net/blocked-address.mjs` in contracts. It depends only on `node:net` and exports two pure functions:

- `isBlockedAddress(address)` returns `true` for a blocked IP literal, `false` for a public IP literal, and `false` for text that is not an IP literal (callers decide what to do with names).
- `isBlockedHostName(host)` returns `true` for `localhost`, `*.localhost`, `*.local` and `*.internal`.

Blocked IPv4 ranges:

| Range             | Use                                   |
| ----------------- | ------------------------------------- |
| `0.0.0.0/8`       | this network                          |
| `10.0.0.0/8`      | private                               |
| `100.64.0.0/10`   | carrier-grade NAT                     |
| `127.0.0.0/8`     | loopback                              |
| `169.254.0.0/16`  | link-local, cloud metadata            |
| `172.16.0.0/12`   | private                               |
| `192.0.0.0/24`    | protocol assignments                  |
| `192.0.2.0/24`    | documentation                         |
| `192.88.99.0/24`  | 6to4 relay anycast                    |
| `192.168.0.0/16`  | private                               |
| `198.18.0.0/15`   | benchmarking                          |
| `198.51.100.0/24` | documentation                         |
| `203.0.113.0/24`  | documentation                         |
| `224.0.0.0/4`     | multicast                             |
| `240.0.0.0/4`     | reserved, including `255.255.255.255` |

Blocked IPv6 ranges, checked on the eight 16-bit groups after expanding `::`, dropping a `%zone` suffix and turning a dotted IPv4 tail into two groups:

| Range                            | Use                                                                                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `::/96`                          | unspecified, loopback and IPv4-compatible (covers `::`, `::1`, `::7f00:1`)                                                                                |
| `::ffff:0:0/96`                  | IPv4-mapped: the embedded IPv4 address goes through the IPv4 table, so `::ffff:127.0.0.1` and `::ffff:7f00:1` are blocked and `::ffff:8.8.8.8` is allowed |
| `64:ff9b::/96`, `64:ff9b:1::/48` | NAT64                                                                                                                                                     |
| `2002::/16`                      | 6to4                                                                                                                                                      |
| `2001::/32`                      | Teredo                                                                                                                                                    |
| `2001:db8::/32`                  | documentation                                                                                                                                             |
| `100::/64`                       | discard                                                                                                                                                   |
| `fc00::/7`                       | unique local                                                                                                                                              |
| `fe80::/10`                      | link-local                                                                                                                                                |
| `fec0::/10`                      | site-local (deprecated, still routed by some stacks)                                                                                                      |
| `ff00::/8`                       | multicast                                                                                                                                                 |

Because the IPv6 check works on the expanded groups, the hex form and the dotted form of a mapped address reach the same IPv4 check.

Users of the guard:

- `packages/runtime/src/host/network.mjs`: the body of `isPrivateAddress` is replaced by `isBlockedAddress` (the exported name stays for existing callers), and the local name check by `isBlockedHostName`. This applies to static-domain plugins too, so they gain the extended range list.
- `packages/plugin-sdk/src/host-fake.mjs`: `isPrivateHost` is replaced by the same two functions, so the test kit refuses the same literals as the host.

### Host network area

Order of checks for `sdk.network.fetch(url, init)`:

1. The URL parses and uses https (loopback http only when a test kernel allows it, as today).
2. Plugins without `network:fetch_dynamic`: unchanged. The host must be in `network.domains` (`network_domain_denied`), the literal and resolved addresses are checked, and the call goes through the platform `fetch`.
3. Plugins with `network:fetch_dynamic`, before any resolve:
   - a URL with a user name or password is refused with `bad_input`, reason `bad_url`;
   - a literal IP host (IPv4 or bracketed IPv6) is refused with `network_address_denied`;
   - a blocked name (`isBlockedHostName`) is refused with `network_address_denied`.
4. The name is resolved once for this call. A failed or empty answer gives `network_failed`. If any answer is a blocked address the whole call is refused with `network_address_denied`; the host does not filter the answer and try the rest.
5. The first answer is the pin (`address` and `family`).
6. The request goes through a new helper, `packages/runtime/src/host/pinned-request.mjs` (`pinnedRequest`), built on `node:https`:
   - a `lookup` override returns only the pinned address, so the socket connects to the address that was checked;
   - `servername` and the `Host` header keep the original name, so TLS certificate checks run against the name the operator typed;
   - `agent: false` gives each call a fresh socket, so no pooled connection to another address is reused;
   - a response is returned as it is; a 3xx answer comes back as a status and is never followed;
   - the existing caps hold: response bodies over 1 MiB give `payload_too_large`, and the 1 to 30 second `timeout_ms` gives `network_timeout`.
7. Secret substitution, the money and date shape check on JSON bodies, answer redaction and the `response: "json"` tail are shared by both paths and do not change.

A dynamic plugin on a test kernel with `allowLoopback` skips the address guard exactly as a static plugin does today. Production never sets it.

No new error codes. All codes above already exist in `error-codes.json`.

### Test kit

The fake host in `packages/plugin-sdk/src/host-fake.mjs` allows any https host for a plugin with `network:fetch_dynamic` and refuses the same literals, names, credentials and plain http as the host. The fake does not resolve names, so it cannot show rebinding; that behavior is tested against the real host only.

### What this does not protect

- **Static domains are not pinned.** Plugins that only use `network.domains` keep the current check-then-fetch path, and the rebinding race between check and connect stays for them. The declared domain list remains the control there.
- **Ports are not restricted.** A dynamic URL may name any port on a public address.
- **Only the first validated address is tried.** There is no fallback to another address when the first one does not answer.
- **Public does not mean intended.** A plugin with this capability can send data to any public host its code chooses. The operator's approval of the capability is the control; the host guard only keeps calls off private and reserved addresses. The plugin child process is a guardrail, not a sandbox.

### Files

- `packages/contracts/rfc/0012-dynamic-network-egress.md`
- `packages/contracts/src/net/blocked-address.mjs`
- `packages/contracts/schemas/plugin-manifest.schema.json`
- `packages/contracts/types/manifest.d.ts`
- `packages/contracts/src/manifest/validate.mjs`
- `packages/contracts/public-surface.json` (regenerated by the surface tool)
- `packages/runtime/src/host/pinned-request.mjs`
- `packages/runtime/src/host/network.mjs`
- `packages/plugin-sdk/src/host-fake.mjs`
- `packages/runtime/docs/host-areas.md`

## Breaking change

No. One capability value is added to the manifest enum, and one composition rule applies only to manifests that use it. In `public-surface.json` the file hash of the stable entry `file:schemas/plugin-manifest.schema.json` changes because the file changes; its existing values keep their meaning.

The extended blocked-range list also applies to static-domain plugins. A declared domain that resolves into one of the newly listed ranges (for example `198.18.0.0/15` or a NAT64 address) is refused where it used to pass. Public provider domains are not affected.

## Migration notes

- Plugin authors who send to operator-chosen URLs declare both `network:fetch` and `network:fetch_dynamic`. The `network` section may be left out. URLs must be https, must use a host name rather than an IP literal, and must not carry a user name or password.
- Operators approve the plugin again after it adds `network:fetch_dynamic`, because the capabilities hash changes.
- Plugins with only `network.domains` need no change. A declared domain that now resolves into a newly blocked range is refused with `network_address_denied`.

## Alternatives

1. **A per-plugin URL allow-list in settings.** Does not serve operator-chosen URLs without an extra approval step for every URL, and still leaves the rebinding race.
2. **A forward proxy that does the address check.** New infrastructure and a new moving part for every install; out of scope before 1.0.
3. **Pin static domains too.** Closes the race for every plugin, but changes the `fetchImpl` seam that existing network tests and the static path rely on. Left for a later change.
4. **The `undici` dispatcher with a connect-time lookup.** The platform `fetch` does not take a custom lookup without importing `undici`, which is not on the runtime dependency allow-list. `node:https` with a `lookup` override needs no dependency.
5. **Filter blocked answers and connect to a remaining public one.** A name that answers with any private address is suspicious; refusing the whole call is simpler to reason about and to test.

## Discussion period

Draft, started 2026-12-07. Waiting for the owner decision. Open questions:

1. Static domains stay unpinned in this change (a later change may pin them). Accept?
2. Dynamic URLs may use any port. Accept, or restrict to 443 (or an allow-list)?
3. Only the first validated address is tried, with no fallback. Accept?
4. Any blocked address in the answer refuses the whole call. Accept?
5. The extended blocked-range list also applies to static-domain plugins, which tightens their behavior. Accept?

Accepted by the owner on 2026-12-07, exactly as drafted. Answers:

1. Static-domain plugins stay unpinned in this change.
2. Dynamic URLs may use any port.
3. Only the first checked address is tried.
4. The whole call is refused when any address in the answer is blocked.
5. The extended blocked-range list applies to static-domain plugins too.
