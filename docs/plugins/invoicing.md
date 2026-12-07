---
title: Invoicing plugin
section: Plugins
order: 70
---

# Invoicing Plugin

The optional invoicing plugin records numbered invoices and credit notes. Each record freezes the order totals, lines, addresses and tax lines the orders plugin already stored. The plugin computes no tax, discount or total, and it renders no PDF or template. Numbering rules, retention periods and tax invoice content stay the merchant's responsibility.

## Define The Number Series

Define the `invoice` and `credit_note` series before issuing documents:

```bash
admin series define invoice --prefix INV- --pad 6 --start 1
admin series define credit_note --prefix CN- --pad 6 --start 1
```

The same definitions are available through the number-series staff routes. An issue call before the series exists answers `conflict` with reason `series_not_defined` and allocates nothing. The plugin never defines a series itself. Settings `invoice_series` and `credit_note_series` name which series to use (defaults `invoice` and `credit_note`).

## Issue An Invoice

`POST /orders/:order_id/invoice` (policy `invoices:write`, Idempotency-Key required) issues an invoice for an `open` or `completed` order. The record carries the next number from the invoice series and copies `subtotal`, `shipping_total`, `tax_total`, `discount_total`, `discount_code`, `total`, lines with tax lines, ship-to and billing address from the orders document view.

When `discount_total` is present, the plugin checks that subtotal plus shipping plus tax minus discount equals total on those copied values and refuses with reason `order_totals_do_not_reconcile` when it fails. An order placed before discounts were stored shows null discount fields and skips that check. Test orders answer `test_order`. Issuing twice for one order returns the same document.

## Issue A Credit Note

`POST /orders/:order_id/credit-notes` takes `{ amount, reason, refund_ref, lines? }`. Credit notes draw from the credit-note series, reference the issued invoice when one exists, carry the caller-supplied amount and lines, and leave subtotal, shipping, tax and discount null. The sum of live credit notes never exceeds the invoice total (or the order total when `credit_note_requires_invoice` is false). A repeat with the same `refund_ref` replays.

## Void A Document

`POST /documents/:id/void` with `{ reason }` records the void, calls the numbers area so the number stays reserved, and never frees it. An invoice with live credit notes answers `has_credit_notes`. After a void, a re-issued invoice is revision n+1 with a new number. Documents have no PUT, PATCH or DELETE routes; amounts and lines stay immutable after issue.

## Erase Personal Data On Documents

On `privacy.erasure_requested`, the plugin redacts `email`, `billing_address`, `buyer_hash` and `ship_to` (country kept) for the customer id and for documents whose stored `buyer_hash` equals the event's `email_hash` (guest orders). Numbers, amounts, lines and status stay. Completion is always reported with plugin `invoicing`. Setting `retain_on_erasure` to true leaves documents unchanged and still reports completion. A guest invoice is found only when the request carries `email_hash` and the order had an email.

## Known Limits

- No automatic invoice on order placement, no PDF, no email template.
- Credit notes carry no tax split; callers supply lines as needed.
- Guest invoices without an email cannot be matched by hash.
- Legal numbering and retention stay with the merchant.
