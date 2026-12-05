# Login provider slot contract (version 0.2.0, experimental)

A login provider. It checks credentials and says who the person is; the host creates the session.

The slot has mode `exclusive`. Built-in default: built-in email and password login.
This file is generated from `slot-shapes/login-provider.json` by `tools/slot-shapes-sync.mjs`. Do not edit it by hand.

All values cross the SDK as plain data. Amounts are strings of integer minor units. Field names use snake_case. Handlers are exported by name from the plugin module and are called as `handler(input, ctx)`. Plugin cases assume the plugin is configured for its test or sandbox mode.

## Handlers

| Handler | What it does | Input | Output | Errors |
| --- | --- | --- | --- | --- |
| `describe` | List the login methods the provider offers. | none | `methods: [{"id":"id","label":"string","kind":"enum:password,redirect,code"}]` | none |
| `authenticate` | Check the credentials of one method. | `method: id`, `credentials: map` | `outcome: enum:authenticated,challenge,rejected`, `subject: string\|null`, `email: string\|null`, `display_name: string\|null`, `email_verified: bool`, `challenge_url: string\|null` | `bad_input`, `not_configured`, `rate_limited`, `unavailable` |

## Examples

- `describe`: input `{}`, output `{}`
- `authenticate`: input `{"method":"password","credentials":{"email":"ada@example.test","password":"fixture-pass"}}`, output `{"outcome":"authenticated","email":"ada@example.test"}`

## Rules

- authenticate verifies credentials only; the host creates the session. A wrong password is a result (outcome rejected), not an error.
- outcome authenticated carries a stable subject; email_verified is true only when the provider proved the address, and the host links accounts by email only then.
- A method id that describe did not list fails with bad_input. Credentials are never logged or returned.
- Plugin cases use the method password with the test account ada@example.test and the password fixture-pass; a plugin under test is configured with that account.

## Plugin cases

- `password-sign-in`: The test account signs in with the password method.
- `a-wrong-password-is-rejected`: A wrong password is a rejected result with no subject.
- `an-unknown-method-is-refused`: A method the provider does not offer fails with bad_input.
