---
title: Public API
section: API
order: 10
---

# Public API

## Publishable Routes

A browser storefront reaches selected plugin routes through the `publishable` route policy. Those routes are authorized by a publishable key and an exact Origin match, not by a staff session.

### Declaring a publishable route

In the plugin manifest, set `policy` to `publishable` and name a response allow-list:

```json
{
  "method": "GET",
  "path": "/store/products",
  "handler": "listProducts",
  "policy": "publishable",
  "public_fields": "public-fields/products.json",
  "rate_limit": 60
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `public_fields` | yes | Relative path of a JSON allow-list file inside the plugin folder |
| `embed` | no | `true` only on GET: resolved by host for file serving, with no Origin check |
| `rate_limit` | no | Integer requests per second per client, from 1 to 10000 |

`public_fields`, `embed` and `rate_limit` are refused on any route whose policy is not `publishable`. Screen permissions never accept `publishable`.

### Allow-list file format

The file is a JSON object with an `allow` list of dotted paths. An empty list is refused at load.

```json
{
  "allow": ["id", "title", "items[].id", "items[].price.amount"]
}
```

- A dotted name keeps that field.
- `[]` after a name means each element of that array.
- Naming an object or array keeps its whole subtree.
- Every field not named is removed from the handler response, including fields nested inside arrays.

Manifest validation stays pure: it checks the shape only. The loader and the plugin validate command call `checkPublicFieldFiles` to confirm each allow-list path is a regular file inside the plugin folder.
