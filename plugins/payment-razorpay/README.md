# payment-razorpay

The reference payment provider. It opens Razorpay's hosted Checkout, so no card data reaches the platform, and
confirms every payment on the server: it checks the Checkout signature against the order id it stored, reads the
payment back from Razorpay, and accepts signed webhooks. It claims the `payment` slot in `multi` mode and is not
required; the built-in manual provider stays the default.

The Razorpay API facts it relies on, with their sources, and the setup steps are in
[docs/plugins/payment-razorpay.md](../../docs/plugins/payment-razorpay.md).

- `npm test` runs the unit tests against a fake Razorpay answering from `test/fixtures/razorpay-shapes.json`, then
  the payment slot suite.
- `npm run validate` checks the manifest, the SDK range, the bundle scan and capability use.
- `node tools/encode-credentials.mjs --env-file <path>` prints the `api_basic` value, and
  `node tools/live-run.mjs --env-file <path>` runs one real checkout against Razorpay test mode. Both read the
  credentials only from an env file kept outside every repository and never print them.

Settings: `key_id` (plain), and the secrets `key_secret`, `api_basic` (base64 of `key_id:key_secret`) and
`webhook_secret`. The plugin never reads a secret: the host fills `{{secret.api_basic}}` into the authorization
header and signs with the named secret through `crypto.hmac`.

The manifest declares `api.razorpay.com` as its only network host and as its `integer_amount_host`, because Razorpay
takes `amount` as a JSON integer. Every other money rule of the host still applies.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. It appears in source
code only through the brand module of the contracts package. Metadata files, such as this readme,
the package manifest and the changelog, may carry it.
