# Architecture

## Overview

NDR events come from the Dellivery TMS. An agent talks to the customer on a WhatsApp-style web chat, collects a structured outcome, confirms it, and writes it back to the TMS. An ops console shows every conversation and lets staff take over.

```mermaid
flowchart LR
  TMS[(Dellivery TMS)] -- "poll + webhook" --> Intake
  Intake -- "dedupe, queue per customer" --> Agent
  Chat["Customer chat (web)"] <--> Agent
  Eval["/api/eval hooks"] <--> Agent
  Agent -- "idempotent write-back" --> Client[TMS client]
  Client -- "rate limit, retry, backoff" --> TMS
  Agent --> DB[(SQLite)]
  DB --> Ops[Ops console]
  Ops -- "takeover, reply, hand back" --> Agent
```

## Components

| Component | Responsibility |
| --- | --- |
| `src/tms.js` | TMS client: 30 requests per minute per key, retries with backoff on 5xx, timeouts and 429, pagination, deterministic `Idempotency-Key` on every write |
| `src/intake.js` | Polls open NDRs and accepts `POST /webhook`; de-duplicates by NDR id; queues a second NDR for a customer who already has an active conversation |
| `src/nlu.js` | Local, rule-based understanding: language, day and slot (with typo tolerance), address parts, pincode, yes/no, STOP, abuse, off-topic, promise requests |
| `src/agent.js` | Conversation state machine per NDR: opening by failure reason, collection, confirmation, write-back, reminder, handoff |
| `src/text.js` | Fixed reply templates in English, Hinglish, Hindi script and Tamil script (friendly and formal tones) |
| `config/brands.json` | Per-brand tone, allowed actions and languages |
| `src/store.js` | SQLite persistence (WAL mode) and reload on startup |
| `src/safety.js` | Masks phone numbers, pincodes and addresses in logs and error summaries |
| `src/server.js` | Express API: eval hooks, chat history, ops API, webhook, health |
| `frontend/` | React (Vite) customer chat (`/`) and ops console (`/ops.html`) |

## Data model

Stored in SQLite. Check names against `src/store.js`.

- **Conversation:** id, AWB, NDR id, brand, failure reason, language, state (`open`, `queued`, `done`, `closed`, `handoff`, `human`, `optout`), unclear-reply count, pending proposal, cost counters, timestamps.
- **Message:** conversation id, sender (`customer`, `agent`, `human`), text, time.
- **Timeline event:** conversation id, type (started, turn, write, takeover, handback, reminder, opt-out and so on), time. Event data holds no raw customer text.
- **Opt-out:** salted hash of the tenant key and the shipment (or phone, in customer scope). The API key is never stored.
- **Idempotency record:** the key used for each write-back and its result.

## Write-back flow

1. The customer gives a day and slot, an address, "online payment" or a refusal.
2. The agent validates it: date within today to 3 days, not Sunday; pincode is 6 digits and served (TMS pincode lookup).
3. The agent reads the outcome back and waits for "yes".
4. The client sends the write with a key derived from AWB, NDR id, action and payload. The key is stored before the call and reused on every retry, so a lost response cannot double-book.
5. The result is saved, the timeline is updated and the reply is sent after the write finishes.

STOP skips step 3 and calls the TMS opt-out immediately.

## Trade-offs

- **Rules and templates, not a model.** Predictable and cheap, no risk of invented promises, and no customer data leaves the server. The cost is that unusual phrasing can fail; after two unclear replies the conversation goes to a human. A model could be added later as a classifier behind the same masking layer.
- **Confirm before write.** One extra turn per outcome in exchange for far fewer wrong reschedules.
- **Poll as well as webhook.** The webhook drops events, so polling is the source of truth.
- **SQLite on a persistent disk.** Simple and enough for a pilot; a hosted database would be needed for several instances.
- **Opt-out scope setting.** The sandbox reuses phone numbers across unrelated fake customers, so the default is per shipment; production should use per customer.
- **No login on the ops console.** Out of scope for the pilot; it would sit behind the client's network or SSO.

## Safety

- Customer text never reaches a third-party model.
- Phone numbers, pincodes and addresses are masked in logs and error summaries.
- Replies are fixed templates, so the agent cannot promise refunds, discounts or free delivery.
- STOP opts out in the TMS and blocks later messages.