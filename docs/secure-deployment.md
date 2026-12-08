---
title: Secure deployment
section: Guides
order: 58
---

# Secure Deployment

## The Goal Is An Origin Nobody Can Find From Your Domain

You want the machine that runs the kernel to be hard to find from the public domain. That lowers the chance of a direct attack. It does not make a server invisible, and it does not replace patching, authentication, or review of plugins.

## Prefer An Outbound-Only Tunnel

Prefer a setup where the instance connects out to the edge and no inbound port is open on the origin. Listen on `127.0.0.1`, publish nothing on a public interface, and let the edge reach you through the tunnel. The doctor checks for direct traffic on the origin port; they cannot configure the tunnel for you.

## Or Put A Proxy In Front And Close The Firewall

If you keep a reverse proxy in front of the origin, close the firewall so only the proxy ranges can reach the listen port. Authenticate origin pulls at the host or edge with a client certificate or a secret header checked before traffic reaches the runtime. The runtime does not check those credentials for you.

## Close The Usual Leaks

| Leak | Why it leaks | What to do |
| --- | --- | --- |
| Old DNS records and DNS history | A past A or AAAA record still names the origin | Remove stale records; treat history services as public |
| Certificate transparency logs | A certificate for a name that still points at the origin | Issue certificates only for names the edge terminates |
| Direct mail from the server | SMTP or mail headers show the origin address | Send mail through a relay that does not reveal the origin |
| Outgoing webhooks and plugin network calls | The receiver sees the server address | Set the outbound proxy (below); see also [Outbound Webhooks](plugins/outbound-webhooks.md) |
| Error pages and response headers | A product or address appears in the answer | Strip server-naming headers at the proxy; keep error pages generic |
| Other names that share the address | A second hostname still resolves to the origin | Stop publishing those names, or move them off the origin |

## Set The Trusted Proxy Range

Set `<PREFIX>_TRUSTED_PROXIES` to the addresses or ranges of your proxy, comma separated, at most 32 entries. Example:

```text
<PREFIX>_TRUSTED_PROXIES=203.0.113.0/24,2001:db8::/32
```

When the socket address is inside that list, the runtime takes the rightmost forwarded hop that is not trusted from `x-forwarded-for` as the client address. When the socket is outside the list, the forwarded header is ignored and the socket address is used. A wide range lets anyone choose their address and so defeats the rate limit and the admin address allow-list. A range that matches every address (`0.0.0.0/0` or `::/0`) is refused at start.

## Send Outbound Calls Through A Proxy

Set the Outbound proxy address through the settings API (owner `core`, key `network.outbound_proxy`) or the admin settings form. Use a plain address such as `http://10.0.0.5:3128` with an explicit port and no credentials, path, or query. An empty string turns the setting off.

Registry fetches and plugin network calls then open a CONNECT tunnel to the already checked destination address. TLS runs from the server to the destination, so the proxy sees only the destination address and port. A failing proxy fails the call and never sends it direct. No environment variable sets, changes, or disables this setting. The doctor warns when a Node environment proxy switch (`NODE_USE_ENV_PROXY` or `--use-env-proxy`) would route fetch calls around it. Authenticate the server to the proxy by source address at the proxy; the settings value cannot carry credentials.

## Read The Doctor Rows

| Row | Meaning | Fix |
| --- | --- | --- |
| `deployment_trusted_proxies` | The trusted proxy list is empty, narrow, or wider than a proxy would need | Limit the list to the proxy ranges |
| `deployment_bind_address` | The process listens on every interface with a public URL and no trusted proxy list | Bind to loopback or set trusted proxy ranges |
| `deployment_direct_traffic` | The public name points at this machine or answers on the origin port | Prefer an outbound-only tunnel, or put a proxy in front and close the firewall |
| `deployment_server_header` | A response header names the server | Remove the header at the proxy or the server |
| `deployment_outbound_proxy` | Whether the outbound proxy is set and reachable | Fix the proxy or clear the setting |
| `deployment_env_proxy` | A Node environment proxy switch is on | Turn `NODE_USE_ENV_PROXY` and `--use-env-proxy` off |
