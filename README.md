# Dellivery NDR rescue (core)

Install dependencies with `npm install`. For development, run the API in one terminal with `EVAL_HOOKS=1 npm start` and Vite in another with `npm run dev`; Vite proxies API requests to port 3000.

For production, run `npm run build` and then start the Express server with `npm start`. The server serves the built React frontend from `dist/`.
Env: PORT, TMS_URL, TMS_API_KEY, REMINDER_MS, DB_PATH (defaults to `data/rescue.sqlite`).
`OPTOUT_SCOPE` defaults to `shipment`; STOP always posts an opt-out for the current AWB, and `customer` additionally opts out other active/queued AWBs for the same tenant and phone and blocks future NDRs for that customer. New NDRs for a customer with an open or human-owned conversation are queued; they start when that conversation reaches done, closed, handoff, or optout. The eval start endpoint deliberately bypasses sequencing so evaluations start immediately. See [docs/discovery.md](docs/discovery.md) for the behavior and operational details.
Conversations, timeline events, hashed opt-outs and TMS idempotency keys are stored in SQLite.
With `TMS_API_KEY` set, open NDRs are polled every 60 seconds; `POST /webhook` accepts `ndr.created` events.
The ops API is under `/api/ops`; `rescued_percent` is resolved conversations divided by contacted conversations. Open conversations needing attention (two misses, a stale reminder without a customer reply, or a failed latest TMS write) sort first and can be filtered in the console.
React/Vite pages: `/` is the chat demo (requires `EVAL_HOOKS=1`), including `POST /api/dev/ndr` to create a sandbox shipment with the provided TMS API key; `/ops.html` is the live operations console.
With `EVAL_HOOKS=1`, ops detail includes an “Open as customer” link to `/?conversation=<id>`; unknown IDs return to the setup form.
Run `npm run eval -- /path/to/sample_conversations.jsonl` for the 300-record local TMS evaluation.
Run `npm test` for the agent safety and idempotency tests.
Agent replies use fixed templates in `src/text.js`; no customer text is sent to an LLM or written to timeline logs.
