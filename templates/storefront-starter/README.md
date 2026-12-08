# Storefront starter

Private template folder the CLI copies out. A Next.js storefront that talks to the Stallforge API through `@stallforge/storefront-client`. It is the documented exception to the no-framework rule for the core runtime: Next.js and React stay inside this folder only.

## Environment

Copy `.env.example` and set every variable. Missing or malformed values stop the server with a message that names the variable. No key has a default.

| Variable                 | Meaning                                                           |
| ------------------------ | ----------------------------------------------------------------- |
| `STORE_API_URL`          | API base URL (https, or http for localhost)                       |
| `STORE_PUBLISHABLE_KEY`  | Publishable key sent as `X-Publishable-Key`                       |
| `STORE_SITE_URL`         | Site origin (no path); sent as `Origin` on server-side calls      |
| `STORE_NAME`             | Shop name shown in the shell and titles                           |
| `STORE_TAGLINE`          | One-line tagline on Home (may be empty)                           |
| `STORE_CURRENCY`         | Three-letter currency code (for example `INR`)                    |
| `STORE_PAYMENT_PROVIDER` | Lower-case payment provider id (for example `manual`); no default |

## Checkout payment (manual provider)

The starter names the payment provider in `STORE_PAYMENT_PROVIDER`. With `manual`, the checkout form asks for a payment token used only in tests and local development: `fail` declines, `pending` leaves the attempt open, and any other non-empty string authorizes. Declared payment origins from the API join the content security policy on `/checkout` only; a failed origins load blocks placing an order.

## Develop

From the monorepo root:

```bash
npm run dev -w @stallforge/storefront-starter
```

Build and start:

```bash
npm run build -w @stallforge/storefront-starter
npm run start -w @stallforge/storefront-starter
```

Read the [Starter Storefront guide](../../docs/storefront.md) for configuration, payment, accounts and the accessibility checks.

## About the name

Stallforge is a placeholder product name until the owner confirms it is final. In this template the literal appears only in `src/brand/` and in this README.
