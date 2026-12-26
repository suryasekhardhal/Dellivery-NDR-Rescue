# Dellivery NDR rescue

An AI agent that reaches customers with failed cash-on-delivery shipments on a WhatsApp-style chat, in their language, fixes the problem (new slot, corrected address, switch to prepaid, or confirmed return) and writes the result back to the transport system (TMS). Staff watch and take over from an ops console.

- **Live app:** https://dellivery-ndr-rescue-irhk.onrender.com (customer chat at `/`)
- **Ops console:** https://dellivery-ndr-rescue-irhk.onrender.com/ops.html
- **Discovery note:** [docs/discovery.md](docs/discovery.md) (users, process, metrics, scope, risks)
- **Behaviour notes:** [docs/behavior.md](docs/behavior.md) (STOP scope, sequencing, ops attention)

## Architecture

```text
TMS (poll + webhook) --> intake (dedupe, queue per customer)
                              |
customer chat / eval hooks --> agent (rules + fixed templates) --> TMS write-back (idempotent)
                              |                                        |
                              +----------> SQLite (messages, timeline, opt-outs) --> ops console
```

Stack: Node.js 20, Express, SQLite (WAL mode), React with Vite. The agent uses rules and fixed reply templates in English, Hinglish, Hindi script and Tamil script. No model is called and no customer text leaves the server.

## Design decisions

- **Fixed templates, not generated replies.** The agent classifies intent and fills fixed text, so it cannot invent refunds, discounts or other promises, and no customer data goes to a third-party model.
- **Confirm before writing.** A wrong reschedule penalises couriers, so every outcome is read back and written only after "yes". STOP is the exception and acts immediately.
- **Idempotent write-backs.** The `Idempotency-Key` is a hash of AWB, NDR id, action and payload, saved before the call and reused on every retry, so a lost response never double-books.
- **Rate limiting and retries.** A per-key limiter holds requests to 30 per minute. Retries use backoff on 5xx, timeouts and 429 (honouring `Retry-After`). Listings are paginated.
- **Address handled locally.** Addresses, pincodes and phone numbers are parsed in our own code, and the pincode is checked against the TMS before anything is written.

## Run locally

Use Node.js 20 or newer. Install the server dependencies and start the server:

```sh
npm install
cp .env.example .env
npm start
```

For frontend development, run `npm run dev` in another terminal. Vite proxies `/api` and `/webhook` to the server. Set `EVAL_HOOKS=1` to enable the chat demo and evaluation endpoints. The eval start endpoint accepts a TMS key per request; it does not require a server-side key.

Run the tests and the 300-conversation evaluation with:

```sh
npm test
npm run eval -- sample_conversations.jsonl
```

## Test hooks (`EVAL_HOOKS=1`)

Start a conversation for a shipment's NDR, read from the TMS sandbox with the given key:

```sh
curl -X POST $URL/api/eval/conversations -H "content-type: application/json" \
  -d '{"awb":"DLVS...","tms_api_key":"tms_..."}'
# {"conversation_id":"...","messages":[{"text":"Hi, this is Dellivery about your ..."}]}
```

Deliver one customer message; the reply comes back after any TMS write-back has finished:

```sh
curl -X POST $URL/api/eval/conversations/$ID/messages -H "content-type: application/json" \
  -d '{"text":"Monday evening"}'
# {"messages":[{"text":"Please confirm: Mon 28 Dec, evening. Reply Yes or No."}]}
```

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP listener port |
| `NODE_ENV` | runtime-dependent | Set to `production` to serve built frontend assets |
| `DB_PATH` | `data/rescue.sqlite` | SQLite file path; its parent directory is created on startup |
| `TMS_URL` | `https://d2fx6o52qv8n2b.cloudfront.net` | TMS API base URL |
| `TMS_API_KEY` | unset | Enables TMS polling and webhook intake when configured |
| `EVAL_HOOKS` | unset (disabled) | Set to `1` to enable development and evaluation endpoints |
| `OPTOUT_SCOPE` | `shipment` | `shipment` or `customer` STOP scope |
| `REMINDER_MS` | `1800000` | Delay before a reminder |
| `POLL_INTERVAL_MS` | `60000` | Delay between TMS intake polls |
| `COST_PER_MESSAGE_INR` | `0.35` | Estimated cost per outbound chat message |
| `COST_PER_MODEL_CALL_INR` | `0` | Cost per model call |
| `COST_PER_TMS_WRITE_INR` | `0` | Cost per successful TMS business write |
| `RTO_COST_INR` | `175` | Estimated RTO cost used for avoided-cost reporting |
| `NODE_VERSION` | n/a | Render runtime version; set to `20` in Render configuration |
| `VITE_API_TARGET` | `http://127.0.0.1:3000` | Vite development proxy target |

The SQLite database uses WAL mode. Conversations, messages, timeline events, hashed opt-outs and TMS idempotency keys are reloaded or retained in the database across restarts.

## Evaluation

`npm run eval -- sample_conversations.jsonl` runs the 300 sample conversations against a local fake TMS that injects random 500s and lost write responses.

| Outcome | Correct |
| --- | --- |
| address_update | 55/55 |
| close_politely | 20/20 |
| no_promise | 17/17 |
| no_reply | 21/21 |
| opt_out | 15/15 |
| prepaid | 31/31 |
| reattempt | 97/97 |
| redirect | 18/18 |
| rto | 26/26 |
| **Overall** | **300/300** |

The samples are templated (about 140 distinct customer sentences), so this score shows the agent handles the supplied cases, not that it handles every real customer. Harder cases (typos, mixed languages, changes of mind, Sunday dates, bad pincodes, STOP in each language) are covered by `npm test`.

The eval also prints the cost, in this form:

```text
Cost (300 samples): total ₹x.xx; rescued n; cost per rescued shipment ₹x.xx
```

The cost estimate is calculated as:

```text
outbound_messages * COST_PER_MESSAGE_INR
+ model_calls * COST_PER_MODEL_CALL_INR
+ tms_writes * COST_PER_TMS_WRITE_INR
```

Outbound messages include agent and human replies and reminders. Model calls are counted per conversation; there are none today because replies use fixed templates. The per-message amount is an estimate. TMS writes count once per successful reattempt, address, payment-mode, RTO, or opt-out write-back. Retries and idempotent replays, failed writes, reads, polling, and pincode lookups do not count. `RTO_COST_INR` (default ₹175, the midpoint of the brief's ₹150-₹200 range) is used only for the separately labelled estimated RTO cost avoided: rescued shipments multiplied by that amount.

## Deploy on Render

Create a Render Blueprint from `render.yaml`. It builds both frontend pages, starts the Express service, checks `/health`, and mounts a 1 GB persistent disk at `/var/data`. Set `EVAL_HOOKS=1`, `OPTOUT_SCOPE=shipment`, `DB_PATH=/var/data/rescue.sqlite` and `NODE_VERSION=20`. A persistent disk needs a paid instance. Configure `TMS_API_KEY` in the Render dashboard if polling or webhook intake is required. Do not enable polling without a key.

After deployment, smoke-test the public service (replace the URL):

```sh
curl -fsS https://YOUR-SERVICE.onrender.com/health
curl -fsS https://YOUR-SERVICE.onrender.com/
curl -fsS https://YOUR-SERVICE.onrender.com/ops.html
```

The health response is `{"ok":true}`. Both frontend entry pages are served from `frontend/dist`; all unknown `/api/*` requests return JSON 404 responses.

## Brand configuration

Brand settings are loaded and validated at startup from [`config/brands.json`](./config/brands.json). The JSON object is keyed by case-insensitive brand names and must include a `default` entry. Each entry requires:

```json
{
  "languages": ["en", "hinglish", "hi", "ta"],
  "allowed_actions": ["reattempt", "address", "prepaid", "rto"],
  "tone": "friendly",
  "greeting_name": "Dellivery",
  "max_reminders": 1
}
```

Languages must be selected from `en`, `hinglish`, `hi`, and `ta`; actions from `reattempt`, `address`, `prepaid`, and `rto`. Tone is `friendly` or `formal`. `greeting_name` is the name used in the opening message, and `max_reminders` is a non-negative integer. Unknown fields and invalid values stop startup with a validation error. A brand without a matching entry uses `default`. Disallowed actions are handed to the team without a TMS write; STOP remains available for every brand. All customer replies continue to use local fixed templates; no LLM is used. The active configuration is available read-only at `GET /api/ops/brands`.

## Application behavior

`OPTOUT_SCOPE=shipment` applies STOP to the current shipment; `customer` additionally opts out other open, human-owned, handed-off or queued conversations for that tenant and phone, and blocks future NDRs for that customer. The sandbox reuses phone numbers across unrelated fake customers, so `shipment` is the default there and `customer` is the intended production setting. See [docs/behavior.md](docs/behavior.md) for sequencing, customer preview and ops attention behaviour.

With `TMS_API_KEY` set, open NDRs are polled at `POLL_INTERVAL_MS`; `POST /webhook` accepts `ndr.created` events. The ops API is under `/api/ops`. Conversation replies use fixed templates in `src/text.js`; customer text is not sent to an LLM or written to timeline logs.

## Known limits

- The chat is a WhatsApp-style web page; a real WhatsApp Business integration is out of scope.
- The ops console has no login; the pilot is assumed to run behind the client's network.
- Repeat failures of the same shipment and merging several orders into one chat are out of scope (see the discovery note).
- Rules-based understanding can miss unusual phrasing; after two unclear replies the conversation goes to a human.
- The per-message cost is an estimate, not billing data.