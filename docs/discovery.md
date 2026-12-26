# Discovery note: Dellivery NDR rescue pilot

## 1. Problem
About 18% of cash-on-delivery (COD) shipments fail on the first attempt (NDR). Each failure that becomes a return-to-origin (RTO) costs the brand INR 150-200 in two-way freight, and brands are leaving Dellivery over RTO rates. On pilot brands the RTO rate is 31%.

## 2. Users
| User | Need |
|---|---|
| **Customers** (Hinglish, Hindi script, Tamil, English; some angry or abusive) | Fix the delivery in one short chat, never be spammed, be able to say STOP |
| **NDR desk** (40 people in Gurugram, lead: Fatima) | See every conversation, jump in, trust that the agent never promises anything |
| **Ops head** (Ritu) | Rescued count, time to resolve, cost per rescued shipment |
| **Brands** | Fewer RTOs, no unauthorised discounts |
| **Couriers** | Correct slots and addresses in the app, never the same shipment twice |
| **TMS team** (Karan) | A client that doesn't hammer a legacy, rate-limited, flaky API |

## 3. Today's process
Agents call customers from a spreadsheet. They reach about 35%, usually after the courier has already marked the shipment for return. Corrections are made by hand in the TMS. There is no shared view, no consistent language handling, and no cost-per-save figure.

## 4. Success metrics
Targets from the client brief, measured over a 4-week pilot:

| Metric | Baseline | Target |
|---|---|---|
| RTO rate, pilot brands | 31% | below 24% |
| Re-attempt success (rescued shipments delivered on the new attempt) | not tracked | above 70% |
| Median time to resolve | days (often after return is booked) | under 2 hours |
| Customers contacted within 30 minutes of failure | about 35% reached, late | every NDR contacted |
| Cost per rescued shipment (messaging plus any model cost) | not tracked | at or under INR 10 |

Definition used in the console: **contacted** = first message sent; **resolved** = an outcome written to the TMS (re-attempt, address, prepaid, RTO confirmed) or a polite close; **rescued** = resolved with a re-attempt, address fix or prepaid switch (not RTO). Whether a rescued shipment is finally delivered comes from TMS status after the new attempt, so it is only available after the pilot window.

## 5. Scope
**In scope (built)**
- NDR intake by polling plus webhook, de-duplicated; rate-limited TMS client with retries, backoff, pagination.
- Conversation agent per failure reason, in English, Hinglish, Hindi script and Tamil script, with fixed reply templates.
- Outcomes: new slot (today to +3 days, no Sundays), corrected address (house number, landmark, pincode checked against the TMS), switch to prepaid, RTO on insistence.
- Confirm back to the customer before writing; one reminder after no reply, then handoff to the desk; polite close on refusal or abuse.
- Idempotent write-backs (deterministic key per NDR, action and payload) so a lost response never double-books.
- Per-brand configuration (tone, allowed actions, languages) in `config/brands.json`; an action a brand does not allow goes to the team with no TMS write.
- Cost per rescued shipment in the ops console (messages, model calls and TMS writes, with an estimated RTO cost avoided).
- Ops console: live list and filters, "needs attention" flag, conversation view, human takeover and hand-back, metrics. Per-shipment timeline.
- One active conversation per customer: other open NDRs for the same phone are queued, not sent in parallel (see `docs/behavior.md`).
- Safety: no customer text sent to any model; phone numbers, pincodes and addresses masked in logs; STOP opts out in the TMS and locally (scope per shipment by default, per customer in production, set by `OPTOUT_SCOPE`); no refund or discount language.

**Non-scope (and why)**
- Real WhatsApp Business API: needs template approval and a business account; a WhatsApp-style web chat proves the flow.
- Merging several orders of one customer into a single chat; repeat-failure policy (second or third failed attempt): not asked for in the pilot; to be designed with the desk after week 1 data.
- Outbound voice calls: a later phase.
- Refunds, discounts, free delivery: never, by design.
- Authentication and roles for the console: pilot runs behind the client's network.

## 6. Key decisions and trade-offs
- **Templates over generated replies.** The agent classifies intent and fills fixed text. This removes the risk of invented promises and keeps customer data off third-party models, at the cost of less natural phrasing.
- **Confirm before writing.** One extra turn, but a wrong reschedule penalises couriers, so write only after "yes". STOP is the exception and acts immediately.
- **Poll as the source of truth.** The webhook drops events, so polling runs regardless.
- **Idempotency key derived from content,** saved before the call and reused on every retry, because the TMS may succeed but lose the response.

## 7. Risks
| Risk | Mitigation |
|---|---|
| Wrong reschedule or double booking | Confirmation turn, idempotency keys, Sunday and 3-day checks in code |
| Customer misunderstood (mixed languages, typos) | Typo-tolerant matching, sticky language, unknown input goes to a human after 2 misses |
| PII leakage | No third-party model sees customer text; masking in logs; address parsed locally |
| TMS limits (30 requests per minute) and 500s | Per-key throttle, backoff, write calls prioritised over polling |
| Messaging at bad hours or too often | One reminder only; quiet-hours rule to be added before real traffic |
| Abuse, or "I never ordered this" | Close politely; RTO only after the customer confirms |
| Customer opted out, then re-imported | Opt-out stored as a hash and checked before any message |
| Cost above INR 10 per rescue | Rule-based path costs nothing per message; track messaging cost in the console |

## 8. First week of a real rollout: what to measure
1. Share of NDRs contacted within 30 minutes, and reply rate by language.
2. Outcome mix: re-attempt, address, prepaid, RTO, no reply, handoff.
3. Wrong-outcome rate from desk review of a sample of conversations, plus courier complaints.
4. Handoff and takeover rate (a proxy for where the agent fails).
5. Cost per rescued shipment, and re-attempt success on the new attempt.