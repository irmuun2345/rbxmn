# TODO

Goal: once Bonum is live, every paid order delivers with no admin click.

## Automatic Game Pass delivery after payment

Today: Bonum's webhook approves the order (`services/payments.js` →
`applyConfirmedPayment`), but a gamepass order then waits in
`fulfillment_pending` until an admin presses «Хүргэх»
(`controllers/admin/orders.js` → `markOrderPurchased` → `purchaseGamePassForOrder`).
This was manual only because the bot's purchase call was broken — fixed
2026-11-21 (the purchase URL takes the pass's *product* id).

Plan:
- Move the gamepass branch of `markOrderPurchased` (claim → verify ownership →
  `purchaseGamePassForOrder` → verify ownership → `markCompleted` → audit) into a
  service, e.g. `services/gamepass-delivery.js` → `attemptGamepassDelivery(dbHelpers, orderId)`.
- Call it from `PaymentController.deliverIfApproved` (next to `attemptGroupDelivery`)
  for `delivery_method = 'gamepass'`.
- One automatic attempt per payment. On failure, release the claim with the reason
  in `fulfillment_error` and leave it for «Хүргэх» — never loop.
- Safe against double charges: ownership is checked before buying, and the
  idempotency key is fixed per order.
- Make "not enough Robux" obvious in admin (bot needs a top-up).

## Automatic Robux Send

Robux Send orders are still completed by hand (admin sends from the bot, then
confirms — `completeManualOrder`). Automate the send itself.

## Group payouts between cron runs

The cron (`vercel.json`, `/api/cron/group-orders`) runs once a day at 03:00.
An order that isn't eligible at payment time can wait up to a day after the
buyer's 14 days are up. Consider a more frequent schedule if the plan allows.
