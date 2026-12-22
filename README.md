# Dellivery NDR rescue (core)
    npm install
    EVAL_HOOKS=1 npm start
Env: PORT, TMS_URL, REMINDER_MS, DB_PATH (defaults to `data/rescue.sqlite`).
Conversations, timeline events, hashed opt-outs and TMS idempotency keys are stored in SQLite.
