import express from 'express';
import { conversations, start, startNdr, receive } from './agent.js';
import { startPolling } from './intake.js';
const app = express();
app.use(express.json());
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  console.error(e.message);
  res.status(e.status === 404 ? 404 : 502).json({ error: 'request failed' });
});
if (process.env.EVAL_HOOKS === '1') {
  app.post('/api/eval/conversations', wrap(async (req, res) => {
    const { awb, tms_api_key } = req.body || {};
    if (!awb || !tms_api_key) return res.status(400).json({ error: 'awb and tms_api_key required' });
    res.json(await start(awb, tms_api_key));
  }));
  app.post('/api/eval/conversations/:id/messages', wrap(async (req, res) => {
    const c = conversations.get(req.params.id);
    if (!c) return res.status(404).json({ error: 'unknown conversation' });
    if (typeof req.body?.text !== 'string') return res.status(400).json({ error: 'text required' });
    res.json({ messages: await receive(c, req.body.text) });
  }));
}
app.post('/webhook', wrap(async (req, res) => {
  const event = req.body?.event || req.body?.type;
  if (event !== 'ndr.created') return res.status(202).json({ ignored: true });
  if (!process.env.TMS_API_KEY) {
    return res.status(503).json({ error: 'TMS_API_KEY is required for webhook intake' });
  }
  const ndr = req.body?.ndr || req.body?.data?.ndr || req.body?.data || req.body;
  res.status(202).json(await startNdr(ndr, process.env.TMS_API_KEY));
}));
if (process.env.TMS_API_KEY) startPolling(process.env.TMS_API_KEY);
app.listen(process.env.PORT || 3000, () => console.log('listening'));
