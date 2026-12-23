# Dellivery NDR rescue (core)

Install dependencies with `npm install`. For development, run the API in one terminal with `EVAL_HOOKS=1 npm start` and Vite in another with `npm run dev`; Vite proxies API requests to port 3000.

For production, run `npm run build` and then start the Express server with `npm start`. The server serves the built React frontend from `dist/`.
Env: PORT, TMS_URL, TMS_API_KEY, REMINDER_MS, DB_PATH (defaults to `data/rescue.sqlite`).
Conversations, timeline events, hashed opt-outs and TMS idempotency keys are stored in SQLite.
With `TMS_API_KEY` set, open NDRs are polled every 60 seconds; `POST /webhook` accepts `ndr.created` events.
The ops API is under `/api/ops`; `rescued_percent` is resolved conversations divided by contacted conversations.
React/Vite pages: `/` is the chat demo (requires `EVAL_HOOKS=1`), including `POST /api/dev/ndr` to create a sandbox shipment with the provided TMS API key; `/ops.html` is the live operations console.
Run `npm run eval -- /path/to/sample_conversations.jsonl` for the 300-record local TMS evaluation.
Run `npm test` for the agent safety and idempotency tests.
Agent replies use fixed templates in `src/text.js`; no customer text is sent to an LLM or written to timeline logs.
