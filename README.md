# Dellivery NDR rescue

The app provides a customer chat demo and an operations console backed by an
Express API and a persistent SQLite database.

## Run locally

Use Node.js 20 or newer. Install the server dependencies and start the server:

```sh
npm install
cp .env.example .env
npm start
```

For frontend development, run `npm run dev` in another terminal. Vite proxies
`/api` and `/webhook` to the server. Set `EVAL_HOOKS=1` to enable the chat demo
and evaluation endpoints. The eval start endpoint accepts a TMS key per request;
it does not require a server-side key.

Run the tests and the 300-conversation evaluation with:

```sh
npm test
npm run eval -- sample_conversations.jsonl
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
| `NODE_VERSION` | — | Render runtime version; set to `20` in Render configuration |
| `VITE_API_TARGET` | `http://127.0.0.1:3000` | Vite development proxy target |

The SQLite database uses WAL mode. Conversations, messages, timeline events,
hashed opt-outs and TMS idempotency keys are reloaded or retained in the
database across restarts.

## Deploy on Render

Create a Render Blueprint from `render.yaml`. It builds both frontend pages,
starts the Express service, checks `/health`, and mounts a 1 GB persistent disk
at `/var/data`. Configure `TMS_API_KEY` in the Render dashboard if polling or
webhook intake is required. Do not enable polling without a key.

After deployment, smoke-test the public service (replace the URL):

```sh
curl -fsS https://YOUR-SERVICE.onrender.com/health
curl -fsS https://YOUR-SERVICE.onrender.com/
curl -fsS https://YOUR-SERVICE.onrender.com/ops.html
```

The health response is `{"ok":true}`. Both frontend entry pages are served from
`frontend/dist`; all unknown `/api/*` requests return JSON 404 responses.

## Application behavior

`OPTOUT_SCOPE=shipment` applies STOP to the current shipment; `customer`
additionally opts out other open, human-owned, handed-off or queued
conversations for that tenant and phone, and blocks future NDRs for that
customer. See [docs/discovery.md](docs/discovery.md) for sequencing, customer
preview and ops attention behavior.

With `TMS_API_KEY` set, open NDRs are polled at `POLL_INTERVAL_MS`; `POST
/webhook` accepts `ndr.created` events. The ops API is under `/api/ops`.
Conversation replies use fixed templates in `src/text.js`; customer text is not
sent to an LLM or written to timeline logs.
