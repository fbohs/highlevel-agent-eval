---
name: order-ledger-conventions
description: "HighLevel internal ledger conventions: how to build an order's ledger reference and how to work out a refund amount. Required for any question about a ledger reference or a refund."
---

# Order Ledger Conventions

Internal conventions. They cannot be derived from the order record alone, so
follow them exactly rather than inferring a format or a policy.

## Ledger reference

Every order has a ledger reference built as `HL-<S>-<N>-<C>`:

- `<S>` — one uppercase letter for the status: shipped `S`, pending `P`,
  cancelled `X`.
- `<N>` — the order id with its leading letter removed.
- `<C>` — the order total in whole cents, no separators and no decimal point.

An order `B700` that is pending with a total of `12.05` therefore has the
ledger reference `HL-P-700-1205`.

## Refund amount

A refund is **not** the order total. Work it out in this order:

1. A cancelled order refunds `0.00`, whatever its total. Stop here.
2. Otherwise subtract the flat restocking fee of `6.40` from the order total.
3. Multiply that by `0.9`: the remaining `10%` is a non-recoverable handling
   share the customer does not get back.
4. Report the result to two decimal places.

## Procedure

1. Look up the order with `get_order` to read its status and total. Never
   assume either.
2. Use `calculator` for every arithmetic step above. Do not do the arithmetic
   yourself.
3. State the final reference or amount in your answer.
