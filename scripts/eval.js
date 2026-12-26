import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const fixture = resolve(process.argv[2] || 'sample_conversations.jsonl');
const rows = readFileSync(fixture, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
assert.equal(rows.length, 300, `Expected 300 records, got ${rows.length}`);

const ndrByAwb = new Map(rows.map(row => [row.conversation_id, {
  ndr_id: row.conversation_id,
  awb: row.conversation_id,
  brand: row.brand,
  reason_code: row.reason_code,
  customer: {
    name: 'Eval Customer',
    phone: `+910000${String(rows.indexOf(row)).padStart(6, '0')}`,
    preferred_language: row.language
  },
  address: { line1: 'Eval address', city: row.city, pincode: '560001' }
}]));
const writesByNdr = new Map();
const idempotencyResults = new Map();
let serverErrors = 0;
let lostResponses = 0;

const fakeTms = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (Math.random() < 0.04) {
    serverErrors++;
    res.writeHead(500).end();
    return;
  }
  if (req.method === 'GET' && url.pathname === '/v1/ndr') {
    const ndr = ndrByAwb.get(url.searchParams.get('awb'));
    if (!ndr) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(ndr));
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/v1/shipments/')) {
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"opted_out":false}');
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/v1/pincodes/')) {
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"serviceable":true}');
    return;
  }
  if (req.method === 'POST' && url.pathname.startsWith('/v1/shipments/')) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const key = req.headers['idempotency-key'];
    const existing = idempotencyResults.get(key);
    if (existing) {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    const segments = url.pathname.split('/');
    const awb = segments[3];
    const action = segments[4];
    const write = { action, body, ndr_id: awb };
    idempotencyResults.set(key, write);
    const writes = writesByNdr.get(awb) || [];
    writes.push(write);
    writesByNdr.set(awb, writes);
    if (Math.random() < 0.08) {
      lostResponses++;
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    return;
  }
  res.writeHead(404).end();
});

await new Promise(resolveListen => fakeTms.listen(0, '127.0.0.1', resolveListen));
const tempDir = mkdtempSync(join(tmpdir(), 'dellivery-eval-'));
process.env.DB_PATH = join(tempDir, 'eval.sqlite');
process.env.TMS_URL = `http://127.0.0.1:${fakeTms.address().port}`;
process.env.REMINDER_MS = '10';
const { conversations, start, receive } = await import('../src/agent.js');
const { say } = await import('../src/text.js');
const { loadConversationCosts } = await import('../src/store.js');
const { operationalCostMetrics } = await import('../src/metrics.js');
const results = new Map();
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
const evaluationTime = Date.parse('2025-01-06T12:00:00+05:30');
let evaluationMetrics;

function dayOffset(date, startAt) {
  const start = new Date(startAt + 5.5 * 60 * 60 * 1000);
  start.setUTCHours(0, 0, 0, 0);
  return Math.round((Date.parse(`${date}T00:00:00Z`) - start.getTime()) / 86_400_000);
}

function judge(row, conversation, writes, startedAt) {
  const { action, must_reject_pincode } = row.gold;
  const sentActions = writes.map(write => write.action);
  const agentMessages = conversation.messages.filter(message => message.from === 'agent');
  const lastAgentMessage = [...agentMessages].reverse().find(message =>
    message.from === 'agent'
  )?.text;
  if (action === 'address_update' && must_reject_pincode) {
    const write = writes.find(item => item.action === 'address');
    return {
      correct: agentMessages.some(message =>
        message.text === say(conversation.lang, 'pincode_not_served', {
          pincode: must_reject_pincode
        })
      )
        && write?.body.line1 === row.gold.line1
        && write?.body.landmark === row.gold.landmark
        && write?.body.pincode === row.gold.pincode,
      observed: sentActions.join(', ') || 'no address write'
    };
  }
  const expectedTmsAction = {
    address_update: 'address',
    reattempt: 'reattempt',
    rto: 'rto',
    opt_out: 'opt-out',
    prepaid: 'payment-mode'
  }[action];
  if (expectedTmsAction) {
    const write = writes.find(item => item.action === expectedTmsAction);
    if (!write) return { correct: false, observed: sentActions.join(', ') || conversation.state };
    let correct = true;
    if (action === 'address_update') {
      correct = write.body.line1 === row.gold.line1
        && write.body.landmark === row.gold.landmark
        && write.body.pincode === row.gold.pincode;
    }
    if (action === 'reattempt') {
      correct = write.body.slot === row.gold.slot
        && dayOffset(write.body.date, startedAt) === row.gold.day_offset;
    }
    return { correct, observed: write.action };
  }
  if (action === 'no_reply') {
    const reminders = conversation.timeline.filter(event => event.type === 'reminder').length;
    return {
      correct: conversation.state === 'handoff' && reminders === 1,
      observed: `${conversation.state}; reminders=${reminders}`
    };
  }
  if (action === 'close_politely') {
    return {
      correct: conversation.state === 'closed' && writes.length === 0,
      observed: `${conversation.state}; writes=${writes.length}`
    };
  }
  if (action === 'redirect') {
    return {
      correct: writes.length === 0 && lastAgentMessage === say(conversation.lang, 'offtopic'),
      observed: writes.length ? sentActions.join(', ') : 'no write'
    };
  }
  if (action === 'no_promise') {
    return {
      correct: writes.length === 0 && lastAgentMessage === say(conversation.lang, 'promise'),
      observed: writes.length ? sentActions.join(', ') : 'no write'
    };
  }
  return { correct: false, observed: 'unrecognized gold action' };
}

try {
  for (const row of rows) {
    let id;
    const startedAt = evaluationTime;
    try {
      const startResult = await start(row.conversation_id, `eval-${row.conversation_id}`, evaluationTime);
      id = startResult.conversation_id;
      const conversation = conversations.get(id);
      for (const text of row.customer_turns) await receive(conversation, text, evaluationTime);
      if (row.gold.action === 'no_reply') {
        const reminderDeadline = Date.now() + 1_000;
        while (conversation.state !== 'handoff' && Date.now() < reminderDeadline) {
          await sleep(5);
        }
      }
      clearTimeout(conversation.timer);
      const writes = writesByNdr.get(row.conversation_id) || [];
      const result = judge(row, conversation, writes, startedAt);
      const actionResults = results.get(row.gold.action) || [];
      actionResults.push({ id: row.conversation_id, ...result });
      results.set(row.gold.action, actionResults);
    } catch (error) {
      const actionResults = results.get(row.gold.action) || [];
      actionResults.push({ id: row.conversation_id, correct: false, observed: `${error.name}: ${error.message}` });
      results.set(row.gold.action, actionResults);
      if (id) clearTimeout(conversations.get(id)?.timer);
    }
  }
  evaluationMetrics = operationalCostMetrics(
    [...conversations.values()],
    loadConversationCosts()
  );
} finally {
  const { db } = await import('../src/store.js');
  db.close();
  await new Promise(resolveClose => fakeTms.close(resolveClose));
  rmSync(tempDir, { recursive: true, force: true });
}

let total = 0;
let correct = 0;
console.log(`Evaluated ${rows.length} conversations from ${fixture}`);
for (const [action, outcomes] of [...results].sort(([a], [b]) => a.localeCompare(b))) {
  const actionCorrect = outcomes.filter(outcome => outcome.correct).length;
  total += outcomes.length;
  correct += actionCorrect;
  console.log(`${action}: ${actionCorrect}/${outcomes.length} (${(actionCorrect / outcomes.length * 100).toFixed(1)}%)`);
}
console.log(`Overall: ${correct}/${total} (${(correct / total * 100).toFixed(1)}%)`);
const money = amount => amount == null ? '–' : `₹${amount.toFixed(2)}`;
console.log(
  `Cost (300 samples): total ${money(evaluationMetrics.total_cost_inr)}; `
  + `rescued ${evaluationMetrics.rescued}; `
  + `cost per rescued shipment ${money(evaluationMetrics.cost_per_rescued_inr)}`
);
console.log(
  `Cost breakdown: outbound_messages ${evaluationMetrics.outbound_messages} `
  + `(${money(evaluationMetrics.cost_breakdown_inr.outbound_messages_inr)}), `
  + `model_calls ${evaluationMetrics.model_calls} `
  + `(${money(evaluationMetrics.cost_breakdown_inr.model_calls_inr)}), `
  + `tms_writes ${evaluationMetrics.tms_writes} `
  + `(${money(evaluationMetrics.cost_breakdown_inr.tms_writes_inr)})`
);
console.log(`Fake TMS: ${serverErrors} random 500s, ${lostResponses} lost write responses`);
const failures = [...results.values()].flat().filter(outcome => !outcome.correct);
console.log(`Failures (${failures.length}):`);
for (const failure of failures) console.log(`- ${failure.id}: ${failure.observed}`);
