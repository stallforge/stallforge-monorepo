---
title: Returns
section: Plugins
order: 75
---

# Returns

The optional returns plugin runs the customer return workflow: request, approve or reject, receive with restock, refund through the orders ledger, and a credit note from invoicing. It depends on the orders, inventory, and invoicing plugins and reaches them only through declared services.

## Open A Return

Staff `POST /orders/:order_id/returns` (or a signed-in customer `POST /store/returns`) opens one return for a shipped or delivered order. Only one return may be open per order. Line quantities cannot exceed what was ordered, including across successive returns after earlier ones finish. The return table is the source of truth; the order's `return_state` is mirrored through `orders.set_return_state`. A failed mirror sets `mirror_pending` on the return and the daily `retry-return-mirrors` job retries every pending row in pages of 100 until the order matches.

## Approve Or Reject

Staff approve with `POST /returns/:id/approve` or reject with `POST /returns/:id/reject`. Rejecting releases reserved quantities and the open-return key. Customers may cancel only while the return is still `requested`.

## Receive And Restock

`POST /returns/:id/receive` records received quantities and optional restock. Restock goes through `inventory.restock` with ref `return:<id>:<line>` and reason `return`, so a retry never doubles stock. A level that is not managed is skipped; a missing level marks the line failed and the receipt still succeeds so staff can retry restock alone.

## Refund And Credit Note

The operator enters the refund amount. The plugin stores two suggestions: the sum of received unit prices, and for a discounted order that sum minus a pro rata share of the order discount (the whole discount is treated as an item discount, so a free-shipping code needs a manual correction). Neither suggestion carries tax or shipping. Refunds call `orders.refund_order` with key `return:<id>`, so a retry never refunds twice and the ledger caps the amount at the captured balance. When credit notes are enabled, invoicing issues one from the credit-note series; a failure leaves the return refunded with `credit_note_status` failed and `POST /returns/:id/credit-note` retries without moving money again.

## Close Without A Refund

`POST /returns/:id/close` ends a received return without a refund or credit note and releases the open-return key.

## Customer Routes

Signed-in customers open, list, and cancel only their own returns. Ownership comes from the session actor, never from a body field. Responses are filtered to the allow-list in `public-fields.json`. The return window counts from the day the order was placed; staff are not limited by the window.

## Erase Notes On Request

On `privacy.erasure_requested` the plugin clears free-text notes and guest `buyer_hash` values on matching returns, keeps ids, quantities, amounts and status, and emits `privacy.erasure_completed` with plugin `returns`. Guest returns are found only when the order had an email at creation and the request carries a matching `email_hash`.

## Known Limits

Return screens are not part of this plugin. Eligibility uses the order's fulfillment state, so a partially shipped order becomes returnable once the whole order reads shipped; line-level shipped quantities are not checked. Installing returns requires invoicing even when credit notes are turned off.
