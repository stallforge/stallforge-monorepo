# Contributing a plugin

## Add a pointer file

Create `entries/<plugin-name>.json` (lower-case name, digits and hyphens). Example:

```json
{
  "format": 1,
  "name": "payment-x",
  "repository": "https://github.com/acme/payment-x",
  "versions": [
    {
      "version": "1.2.0",
      "tag": "v1.2.0",
      "commit": "0123456789abcdef0123456789abcdef01234567"
    }
  ]
}
```

Rules:

- `repository` must be an https URL on github.com, gitlab.com, or codeberg.org
- `commit` is 40 lower-case hex characters and must match the tag
- optional `path` is a relative folder inside the repository (no `..`)
- do not edit `reviews/`, `reviewers.json`, `keys/`, workflows, or `package.json` in the same pull request

## What the pull request must pass

The `gate` workflow checks every version in every pointer file:

- source pin (tag resolves to the commit)
- manifest and capability rules
- two clean builds match byte for byte
- imports, license, dependency audit, slot suites and file policy
- a published version is never rebuilt with different bytes
- review check: entries that need a human review are blocked until a maintainer record exists

Read the gate report on the pull request checks tab. Fix failures in your plugin repository, retag if needed, then update the pointer commit.

## New versions

Append a new object to `versions`. Never change an existing version's tag or commit after it has been published.

## Review

A maintainer reads the code at the listed commit and adds a record under `reviews/<name>.json`. The reviewed label in the signed index comes only from those records.
