# Conversation sequencing and opt-outs

## STOP behavior

Every STOP sends an idempotent `POST /v1/shipments/{awb}/opt-out` for the
current shipment, changes the conversation to `optout`, cancels its reminder,
records the trigger in the timeline, and sends one confirmation.

`OPTOUT_SCOPE` controls how far the STOP applies:

- `shipment` (default): only the current shipment is opted out in the TMS.
- `customer`: in addition to the current shipment, every other open, human-owned,
  handed-off, or queued conversation for the same tenant and phone is opted out.
  Each affected AWB receives its own idempotent TMS request. A salted tenant +
  phone hash blocks future NDRs for that customer without storing the API key in
  the opt-out table.

An opted-out conversation cannot receive automated or human replies. The ops
timeline identifies the STOP source or the AWB that caused a cascade.

The sandbox reuses phone numbers across unrelated fake customers, so `shipment`
is the default there; `customer` is the intended production setting.

## Per-customer sequencing

Webhook and polling intake queue a new NDR when the same tenant and phone already
has an open or human-owned conversation. Queued records have no greeting or
reminder until activated. When the active conversation reaches `done`, `closed`,
`handoff`, or `optout`, the next queued conversation is started, unless the
customer has been opted out in customer scope. A customer-scope STOP cancels all
queued conversations for that customer.

The eval start path intentionally bypasses the queue, including when its AWB
already has a queued conversation. This preserves immediate, deterministic
evaluation behavior.

## Ops attention and customer preview

The ops inbox flags open conversations that have at least two misses, have not
received a customer reply within `REMINDER_MS` after a reminder, or have a
failed latest TMS write. These conversations sort first and can be filtered
with "Needs attention". The detail view includes misses, the pending proposal,
and the latest write status.

When `EVAL_HOOKS=1`, ops detail provides an "Open as customer" link. The
customer chat accepts `?conversation=<id>`, stores the session, and polls its
message history; an unknown ID returns to the setup form. The customer preview
is read-only in ops, and customer messages can be sent only from the chat view.