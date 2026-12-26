import express from 'express';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  conversations, conversationMessages, start, startNdr, receive, takeOver, handBack, humanReply
} from './agent.js';
import { startPolling } from './intake.js';
import { logError } from './safety.js';
import { TMS } from './tms.js';
import {
  getLastIdempotencyWrite, loadConversationCosts, loadSuccessfulBusinessWriteNdrIds
} from './store.js';
import { needsAttention } from './ops.js';
import { isResolvedConversation, operationalCostMetrics } from './metrics.js';
import { brandConfigs, getBrandConfig } from './brands.js';
const app = express();
app.set('trust proxy', 1);
app.use(express.json());
const frontendDist = resolve(fileURLToPath(new URL('..', import.meta.url)), 'frontend', 'dist');
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  logError('request failed', e);
  res.status(e.status === 404 ? 404 : 502).json({ error: 'request failed' });
});
const getConversation = id => conversations.get(id);
const conversationSummary = c => {
  const lastWrite = getLastIdempotencyWrite(c.ndr.ndr_id);
  return {
    id: c.id,
    awb: c.ndr.awb,
    ndr_id: c.ndr.ndr_id,
    brand: c.ndr.brand,
    allowed_actions: getBrandConfig(c.ndr.brand).allowed_actions,
    reason: c.ndr.reason_code,
    language: c.lang,
    status: c.state,
    status_label: c.optoutBeforeContact ? 'optout (before contact)' : c.state,
    updated_at: c.timeline.at(-1)?.at || null,
    needs_attention: needsAttention(c, lastWrite?.status),
    misses: c.misses || 0,
    pending_proposal: c.pending?.summary || null,
    last_write: lastWrite,
    ...(process.env.EVAL_HOOKS === '1'
      ? { customer_chat_url: `/?conversation=${encodeURIComponent(c.id)}` }
      : {})
  };
};
const resolutionTime = c => {
  const started = c.timeline.find(event => event.type === 'started')?.at;
  const resolved = c.timeline.find(event =>
    event.type === 'turn' && ['done', 'closed', 'optout'].includes(event.state)
  )?.at;
  if (!started || !resolved) return null;
  return Math.max(0, new Date(resolved) - new Date(started));
};

app.get('/api/ops/conversations', (req, res) => {
  const { status, reason, language, needs_attention: needsAttentionFilter } = req.query;
  const items = [...conversations.values()]
    .filter(c => !status || c.state === status)
    .filter(c => !reason || c.ndr.reason_code === reason)
    .filter(c => !language || c.lang === language)
    .filter(c => needsAttentionFilter !== 'true'
      || needsAttention(c, getLastIdempotencyWrite(c.ndr.ndr_id)?.status))
    .map(conversationSummary)
    .sort((a, b) => Number(b.needs_attention) - Number(a.needs_attention)
      || (b.updated_at || '').localeCompare(a.updated_at || ''));
  res.json({ conversations: items });
});
app.get('/api/ops/conversations/:id', (req, res) => {
  const c = getConversation(req.params.id);
  if (!c) return res.status(404).json({ error: 'unknown conversation' });
  res.json({
    ...conversationSummary(c),
    messages: c.messages,
    timeline: c.timeline
  });
});
app.get('/api/ops/brands', (req, res) => {
  res.json(brandConfigs);
});
app.get('/api/ops/shipments/:awb/timeline', (req, res) => {
  const items = [...conversations.values()]
    .filter(c => c.ndr.awb === req.params.awb)
    .flatMap(c => c.timeline.map(event => ({ conversation_id: c.id, ...event })))
    .sort((a, b) => a.at.localeCompare(b.at));
  res.json({ timeline: items });
});
app.post('/api/ops/conversations/:id/takeover', (req, res) => {
  const c = getConversation(req.params.id);
  if (!c) return res.status(404).json({ error: 'unknown conversation' });
  takeOver(c);
  res.json({ conversation: conversationSummary(c) });
});
app.post('/api/ops/conversations/:id/handback', (req, res) => {
  const c = getConversation(req.params.id);
  if (!c) return res.status(404).json({ error: 'unknown conversation' });
  try {
    handBack(c);
  } catch (error) {
    if (error.status === 409) return res.status(409).json({ error: error.message });
    throw error;
  }
  res.json({ conversation: conversationSummary(c) });
});
app.post('/api/ops/conversations/:id/replies', (req, res) => {
  const c = getConversation(req.params.id);
  if (!c) return res.status(404).json({ error: 'unknown conversation' });
  if (c.state === 'optout' || c.state === 'closed') {
    return res.status(409).json({ error: 'conversation is closed' });
  }
  if (typeof req.body?.text !== 'string' || !req.body.text.trim()) {
    return res.status(400).json({ error: 'text required' });
  }
  if (c.state !== 'human') {
    return res.status(409).json({ error: 'conversation is not assigned to a human' });
  }
  const message = humanReply(c, req.body.text.trim());
  res.json({ message });
});
app.get('/api/ops/metrics', (req, res) => {
  const all = [...conversations.values()];
  const contactedConversations = all.filter(c =>
    c.timeline.some(event => event.type === 'started')
  );
  const contacted = contactedConversations.length;
  const successfulBusinessWrites = new Set(loadSuccessfulBusinessWriteNdrIds());
  const resolved = contactedConversations.filter(c =>
    isResolvedConversation(c, successfulBusinessWrites.has(c.ndr.ndr_id))
  ).length;
  const times = contactedConversations.map(resolutionTime).filter(time => time !== null);
  const costs = operationalCostMetrics(all, loadConversationCosts());
  res.json({
    contacted,
    resolved,
    rescued_percent: contacted ? Math.round((costs.rescued / contacted) * 10000) / 100 : 0,
    average_time_to_resolve_ms: times.length
      ? Math.round(times.reduce((sum, time) => sum + time, 0) / times.length)
      : null,
    ...costs
  });
});
if (process.env.EVAL_HOOKS === '1') {
  app.get('/api/chat/conversations/:id/messages', (req, res) => {
    const c = conversations.get(req.params.id);
    if (!c) return res.status(404).json({ error: 'unknown conversation' });
    res.json({ awb: c.ndr.awb, messages: conversationMessages(c) });
  });
  app.post('/api/dev/ndr', wrap(async (req, res) => {
    const { tms_api_key, reason_code, language } = req.body || {};
    if (![tms_api_key, reason_code, language].every(value =>
      typeof value === 'string' && value.trim()
    )) {
      return res.status(400).json({ error: 'tms_api_key, reason_code and language required' });
    }
    const result = await new TMS(tms_api_key).createSandboxNdr(reason_code, language);
    const awb = result?.awb || result?.data?.awb;
    if (typeof awb !== 'string' || !awb) {
      throw Object.assign(new Error('TMS sandbox response did not include an AWB'), { status: 502 });
    }
    res.json({ awb });
  }));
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
app.get('/health', (req, res) => res.json({ ok: true }));
app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  logError('request failed', error);
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500
    ? error.status
    : 500;
  res.status(status).json({ error: 'request failed' });
});
if (process.env.NODE_ENV === 'production') app.use(express.static(frontendDist));

process.on('unhandledRejection', error => logError('unhandled rejection', error));
process.on('uncaughtException', error => {
  logError('uncaught exception', error);
  process.exit(1);
});

if (process.env.TMS_API_KEY) startPolling(process.env.TMS_API_KEY);
app.listen(process.env.PORT || 3000, () => console.log('listening'));
