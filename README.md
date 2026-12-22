# Dellivery NDR rescue (core)
    npm install
    EVAL_HOOKS=1 npm start
Env: PORT, TMS_URL, TMS_API_KEY, REMINDER_MS, DB_PATH (defaults to `data/rescue.sqlite`).
Conversations, timeline events, hashed opt-outs and TMS idempotency keys are stored in SQLite.
With `TMS_API_KEY` set, open NDRs are polled every 60 seconds; `POST /webhook` accepts `ndr.created` events.
The ops API is under `/api/ops`; `rescued_percent` is resolved conversations divided by contacted conversations.
Static pages: `/` is the chat demo (requires `EVAL_HOOKS=1`), and `/ops.html` is the live operations console.
Run `npm run eval -- /path/to/sample_conversations.jsonl` for the 300-record local TMS evaluation.
Run `npm test` for the agent safety and idempotency tests.
Agent replies use fixed templates in `src/text.js`; no customer text is sent to an LLM or written to timeline logs.
