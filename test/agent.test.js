import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { formatSchedule, say } from '../src/text.js';
import { is, language, when } from '../src/nlu.js';
import { maskSensitiveText, sanitizeLogData } from '../src/safety.js';
import { needsAttention } from '../src/ops.js';
import { brandConfigs, getBrandConfig, loadBrandConfig } from '../src/brands.js';

let agent;
let db;
let store;
let metrics;
let server;
let directory;
let sequence = 0;
let loseNextWrite = false;
let failNextWrite = false;
const writes = [];
const appliedKeys = new Set();
const writeAttempts = new Map();
const sandboxRequests = [];
const optedOutShipments = new Set();
const unserviceablePincodes = new Set();
const ndrsByAwb = new Map();
const optOutWrites = [];
let originalOptOutScope;
let TMS;

before(async () => {
  originalOptOutScope = process.env.OPTOUT_SCOPE;
  process.env.OPTOUT_SCOPE = 'shipment';
  directory = mkdtempSync(join(tmpdir(), 'dellivery-tests-'));
  process.env.DB_PATH = join(directory, 'test.sqlite');
  process.env.REMINDER_MS = '60000';
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/v1/sandbox/ndr') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      sandboxRequests.push({
        authorization: req.headers.authorization,
        idempotencyKey: req.headers['idempotency-key'],
        body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"awb":"sandbox-awb-1"}');
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/ndr') {
      const ndr = ndrsByAwb.get(url.searchParams.get('awb'));
      res.writeHead(ndr ? 200 : 404, { 'content-type': 'application/json' })
        .end(ndr ? JSON.stringify(ndr) : '{}');
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/v1/shipments/')) {
      const awb = decodeURIComponent(url.pathname.slice('/v1/shipments/'.length));
      res.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ opted_out: optedOutShipments.has(awb) }));
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/v1/shipments/')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const key = req.headers['idempotency-key'];
      writeAttempts.set(key, (writeAttempts.get(key) || 0) + 1);
      const awb = url.pathname.split('/')[3];
      const action = url.pathname.split('/')[4];
      if (failNextWrite) {
        failNextWrite = false;
        res.writeHead(400, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      if (action === 'opt-out') optOutWrites.push({ awb, key });
      if (!appliedKeys.has(key)) {
        appliedKeys.add(key);
        writes.push({
          action,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
          key
        });
        if (loseNextWrite) {
          loseNextWrite = false;
          req.socket.destroy();
          return;
        }
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/v1/pincodes/')) {
      const pincode = url.pathname.slice('/v1/pincodes/'.length);
      res.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ serviceable: !unserviceablePincodes.has(pincode) }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  process.env.TMS_URL = `http://127.0.0.1:${server.address().port}`;
  agent = await import('../src/agent.js');
  store = await import('../src/store.js');
  metrics = await import('../src/metrics.js');
  ({ TMS } = await import('../src/tms.js'));
  ({ db } = store);
});

after(async () => {
  for (const conversation of agent.conversations.values()) clearTimeout(conversation.timer);
  db.close();
  if (originalOptOutScope === undefined) delete process.env.OPTOUT_SCOPE;
  else process.env.OPTOUT_SCOPE = originalOptOutScope;
  const closed = new Promise(resolve => server.close(resolve));
  server.closeAllConnections?.();
  await closed;
  rmSync(directory, { recursive: true, force: true });
});

function createNdr(overrides = {}) {
  sequence++;
  const ndr = {
    ndr_id: `test-ndr-${sequence}`,
    awb: `test-awb-${sequence}`,
    brand: 'Test Shop',
    reason_code: 'CUSTOMER_NOT_REACHABLE',
    customer: {
      name: 'Test Customer',
      phone: `+91123456${String(sequence).padStart(4, '0')}`,
      preferred_language: 'en'
    },
    address: { line1: 'Flat 1', city: 'Pune', pincode: '411001' },
    ...overrides
  };
  ndrsByAwb.set(ndr.awb, ndr);
  return ndr;
}

function startTestNdr(ndr, now = Date.now()) {
  return agent.startNdr(ndr, `test-key-${ndr.ndr_id}`, now);
}

function costsFor(conversation) {
  return store.loadConversationCosts().find(row => row.conversation_id === conversation.id);
}

test('marks open conversations needing attention and clears the reminder flag after a reply', () => {
  const now = Date.now();
  const reminderAt = now - 60_001;
  const conversation = {
    state: 'open',
    misses: 0,
    timeline: [{ type: 'reminder', at: new Date(reminderAt).toISOString() }],
    messages: [],
    messageTimestamps: []
  };

  assert.equal(needsAttention(conversation, null, reminderAt + 60_000), false);
  assert.equal(needsAttention(conversation, null, reminderAt + 60_001), true);
  assert.equal(needsAttention(conversation, null, now), true);
  conversation.messages.push({ from: 'customer', text: 'reply' });
  conversation.messageTimestamps.push(new Date(now - 1).toISOString());
  assert.equal(needsAttention(conversation, null, now), false);

  conversation.misses = 2;
  assert.equal(needsAttention(conversation, null, now), true);
  conversation.misses = 0;
  assert.equal(needsAttention(conversation, 'failed', now), true);
  conversation.state = 'human';
  assert.equal(needsAttention(conversation, 'failed', now), false);
});

async function withOptOutScope(scope, run) {
  const previous = process.env.OPTOUT_SCOPE;
  process.env.OPTOUT_SCOPE = scope;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.OPTOUT_SCOPE;
    else process.env.OPTOUT_SCOPE = previous;
  }
}

test('creates a sandbox NDR with the selected reason and language', async () => {
  const result = await new TMS('sandbox-test-key').createSandboxNdr('ADDRESS_ISSUE', 'hi');
  assert.equal(result.awb, 'sandbox-awb-1');
  assert.match(sandboxRequests.at(-1).idempotencyKey, /^[0-9a-f-]{36}$/);
  assert.deepEqual(sandboxRequests.at(-1), {
    authorization: 'Bearer sandbox-test-key',
    idempotencyKey: sandboxRequests.at(-1).idempotencyKey,
    body: { reason_code: 'ADDRESS_ISSUE', language: 'hi' }
  });
});

test('a brand without prepaid hands off without a TMS write', async () => {
  const { conversation_id } = await startTestNdr(createNdr({ brand: 'wAkEfIt' }));
  const conversation = agent.conversations.get(conversation_id);
  const writesBefore = writes.length;

  const reply = await agent.receive(conversation, 'I want to pay online');

  assert.equal(reply[0].text, "I can't arrange that here; our team will contact you.");
  assert.equal(conversation.state, 'handoff');
  assert.equal(writes.length, writesBefore);
  assert.equal(conversation.timeline.at(-2).type, 'handoff');
  assert.equal(conversation.timeline.at(-2).action, 'prepaid');
});

test('an English-only brand keeps Hindi customer messages in English', async () => {
  const { conversation_id } = await startTestNdr(createNdr({
    brand: 'Urban Ladder',
    reason_code: 'ADDRESS_ISSUE',
    customer: { name: 'Test Customer', phone: '+919999999997', preferred_language: 'hi' }
  }));
  const conversation = agent.conversations.get(conversation_id);

  assert.equal(conversation.lang, 'en');
  const reply = await agent.receive(conversation, 'मुझे डिलीवरी चाहिए');

  assert.equal(conversation.lang, 'en');
  assert.doesNotMatch(reply[0].text, /[\u0900-\u097f]/u);
});

test('formal brands use formal opening, confirmation, and closing templates', async () => {
  const ndr = createNdr({
    brand: 'fAbInDiA',
    customer: { name: 'Test Customer', phone: '+919999999999', preferred_language: 'en' }
  });
  const { conversation_id } = await startTestNdr(ndr, dec23);
  const conversation = agent.conversations.get(conversation_id);
  assert.match(conversation.messages[0].text, /^Greetings\. This is FabIndia Support/);

  const confirmation = await agent.receive(conversation, 'tomorrow morning', dec23);
  assert.match(confirmation[0].text, /^Please confirm:/);
  const completed = await agent.receive(conversation, 'yes', dec23);
  assert.equal(completed[0].text, 'The update has been completed.');
});

test('unknown brands use the default configuration', async () => {
  assert.equal(getBrandConfig('unknown retailer'), brandConfigs.default);
  const { conversation_id } = await startTestNdr(createNdr({
    brand: 'Unknown Retailer',
    customer: { name: 'Test Customer', phone: '+919999999998', preferred_language: 'hi' }
  }));
  const conversation = agent.conversations.get(conversation_id);
  assert.equal(conversation.lang, 'hi');
  assert.match(conversation.messages[0].text, /^नमस्ते, आपके Unknown Retailer ऑर्डर के बारे में Dellivery से/u);
});

test('STOP remains available for every configured brand', async () => {
  for (const brand of Object.keys(brandConfigs)) {
    const { conversation_id } = await startTestNdr(createNdr({ brand }));
    const conversation = agent.conversations.get(conversation_id);
    const reply = await agent.receive(conversation, 'STOP');
    assert.equal(conversation.state, 'optout', brand);
    assert.equal(reply.length, 1, brand);
    assert.ok(optOutWrites.some(write => write.awb === conversation.ndr.awb), brand);
  }
});

test('invalid brand config reports unknown fields clearly', () => {
  const invalidConfig = join(directory, 'invalid-brands.json');
  writeFileSync(invalidConfig, JSON.stringify({
    default: {
      languages: ['en'],
      allowed_actions: ['reattempt'],
      tone: 'friendly',
      greeting_name: 'Dellivery',
      max_reminders: 1,
      unexpected: true
    }
  }));
  assert.throws(() => loadBrandConfig(invalidConfig), /"default" has unknown field "unexpected"/);
});

test('exposes chat history with timestamps and only public message fields', async () => {
  const { conversation_id } = await startTestNdr(createNdr({ reason_code: 'ADDRESS_ISSUE' }));
  const conversation = agent.conversations.get(conversation_id);
  await agent.receive(conversation, 'Hello');
  agent.takeOver(conversation);
  agent.humanReply(conversation, 'Dellivery team here');

  const messages = agent.conversationMessages(conversation);
  assert.deepEqual(messages.map(message => message.from), [
    'agent', 'agent', 'customer', 'agent', 'human'
  ]);
  for (const message of messages) {
    assert.deepEqual(Object.keys(message).sort(), ['at', 'from', 'text']);
    assert.ok(Number.isFinite(Date.parse(message.at)));
  }
});

test('hands a conversation back to the agent and restarts its reminder', async () => {
  const { conversation_id } = await startTestNdr(createNdr());
  const conversation = agent.conversations.get(conversation_id);
  agent.takeOver(conversation);
  const humanTimer = conversation.timer;
  conversation.pending = { action: 'reattempt', body: { date: '2026-12-24', slot: 'morning' } };

  agent.handBack(conversation);

  assert.equal(conversation.prev_state, null);
  assert.equal(conversation.state, 'open');
  assert.equal(conversation.pending, null);
  assert.notEqual(conversation.timer, humanTimer);
  assert.equal(conversation.timeline.at(-1).type, 'handback');
});

test('handback restores done and keeps the successful rescue resolved', async () => {
  const conversation = await startReattempt();
  await agent.receive(conversation, 'tomorrow morning', dec23);
  await agent.receive(conversation, 'yes', dec23);
  assert.equal(conversation.state, 'done');

  agent.takeOver(conversation);
  assert.equal(conversation.prev_state, 'done');
  agent.handBack(conversation);

  assert.equal(conversation.state, 'done');
  assert.equal(metrics.isResolvedConversation(conversation), true);
  assert.equal(metrics.operationalCostMetrics(
    [conversation], [costsFor(conversation)]
  ).rescued, 1);
});

test('handback does not reopen closed or handed-off conversations', async () => {
  for (const previousState of ['closed', 'handoff']) {
    const { conversation_id } = await startTestNdr(createNdr());
    const conversation = agent.conversations.get(conversation_id);
    conversation.state = previousState;

    agent.takeOver(conversation);
    assert.equal(conversation.prev_state, previousState);
    agent.handBack(conversation);

    assert.equal(conversation.state, previousState);
  }
});

test('refuses handback when not taken over, opted out, or closed', async () => {
  const notTakenOverId = (await startTestNdr(createNdr())).conversation_id;
  const notTakenOver = agent.conversations.get(notTakenOverId);
  assert.throws(() => agent.handBack(notTakenOver), error => error.status === 409);

  const optedOutId = (await startTestNdr(createNdr())).conversation_id;
  const optedOut = agent.conversations.get(optedOutId);
  agent.takeOver(optedOut);
  optedOut.state = 'optout';
  assert.throws(() => agent.handBack(optedOut), error => error.status === 409);

  const closedId = (await startTestNdr(createNdr())).conversation_id;
  const closed = agent.conversations.get(closedId);
  agent.takeOver(closed);
  closed.state = 'closed';
  assert.throws(() => agent.handBack(closed), error => error.status === 409);
});

test('refuses a human reply after opt-out', async () => {
  const { conversation_id } = await startTestNdr(createNdr());
  const conversation = agent.conversations.get(conversation_id);
  conversation.state = 'optout';
  assert.throws(() => agent.humanReply(conversation, 'Hello'), error => error.status === 409);
});

test('keeps the agent silent while a human has taken over', async () => {
  const { conversation_id } = await startTestNdr(createNdr());
  const conversation = agent.conversations.get(conversation_id);
  agent.takeOver(conversation);
  const timer = conversation.timer;
  const agentMessages = conversation.messages.filter(message => message.from === 'agent').length;

  assert.deepEqual(await agent.receive(conversation, 'Are you there?'), []);
  assert.equal(conversation.state, 'human');
  assert.equal(conversation.timer, timer);
  assert.equal(conversation.messages.filter(message => message.from === 'agent').length, agentMessages);
});

test('counts agent, reminder, and human outbound messages in per-conversation costs', async () => {
  const previousRates = [
    process.env.COST_PER_MESSAGE_INR,
    process.env.COST_PER_MODEL_CALL_INR,
    process.env.COST_PER_TMS_WRITE_INR
  ];
  process.env.COST_PER_MESSAGE_INR = '1';
  process.env.COST_PER_MODEL_CALL_INR = '0';
  process.env.COST_PER_TMS_WRITE_INR = '0';
  const { conversation_id } = await startTestNdr(createNdr({ reason_code: 'ADDRESS_ISSUE' }));
  const conversation = agent.conversations.get(conversation_id);

  try {
    const getMetrics = () => metrics.operationalCostMetrics([conversation], [costsFor(conversation)]);
    assert.equal(costsFor(conversation).outbound_messages, 2);
    assert.equal(getMetrics().total_cost_inr, 2);
    agent.takeOver(conversation);
    const originalSetTimeout = globalThis.setTimeout;
    let reminderCallback;
    try {
      globalThis.setTimeout = (callback, _delay, ...args) => {
        reminderCallback = () => callback(...args);
        return { unref() {} };
      };
      agent.handBack(conversation);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
    reminderCallback();
    assert.equal(conversation.timeline.at(-1).type, 'reminder');
    assert.equal(costsFor(conversation).outbound_messages, 3);
    assert.equal(getMetrics().total_cost_inr, 3);

    agent.takeOver(conversation);
    agent.humanReply(conversation, 'A team member here');
    assert.equal(costsFor(conversation).outbound_messages, 4);
    assert.equal(getMetrics().total_cost_inr, 4);
  } finally {
    clearTimeout(conversation.timer);
    for (const [key, value] of [
      ['COST_PER_MESSAGE_INR', previousRates[0]],
      ['COST_PER_MODEL_CALL_INR', previousRates[1]],
      ['COST_PER_TMS_WRITE_INR', previousRates[2]]
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('retries a lost reattempt response with one idempotent write', async () => {
  const previousRates = [
    process.env.COST_PER_MESSAGE_INR,
    process.env.COST_PER_MODEL_CALL_INR,
    process.env.COST_PER_TMS_WRITE_INR
  ];
  process.env.COST_PER_MESSAGE_INR = '0';
  process.env.COST_PER_MODEL_CALL_INR = '0';
  process.env.COST_PER_TMS_WRITE_INR = '1';
  const existingCosts = store.loadConversationCosts();
  const before = metrics.operationalCostMetrics(
    [...agent.conversations.values()],
    existingCosts
  ).total_cost_inr;
  const writeStart = writes.length;
  const { conversation_id } = await startTestNdr(createNdr());
  const conversation = agent.conversations.get(conversation_id);
  const offset = [1, 2, 0].find(day => agent.deliveryDate(day) !== null);
  const dayText = ['today', 'tomorrow', 'day after tomorrow'][offset];
  await agent.receive(conversation, `${dayText} morning`);
  loseNextWrite = true;
  await agent.receive(conversation, 'yes');
  const reattempts = writes.slice(writeStart).filter(write => write.action === 'reattempt');
  assert.equal(reattempts.length, 1);
  assert.equal(writeAttempts.get(reattempts[0].key), 2);
  assert.equal(conversation.state, 'done');
  assert.equal(costsFor(conversation).tms_writes, 1);
  store.recordTmsWrite(conversation.id, reattempts[0].key);
  assert.equal(costsFor(conversation).tms_writes, 1);
  assert.equal(metrics.operationalCostMetrics(
    [...agent.conversations.values()],
    store.loadConversationCosts()
  ).total_cost_inr - before, 1);
  for (const [key, value] of [
    ['COST_PER_MESSAGE_INR', previousRates[0]],
    ['COST_PER_MODEL_CALL_INR', previousRates[1]],
    ['COST_PER_TMS_WRITE_INR', previousRates[2]]
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('does not count a failed TMS write as a cost or successful write', async () => {
  const previousRates = [
    process.env.COST_PER_MESSAGE_INR,
    process.env.COST_PER_MODEL_CALL_INR,
    process.env.COST_PER_TMS_WRITE_INR
  ];
  process.env.COST_PER_MESSAGE_INR = '0';
  process.env.COST_PER_MODEL_CALL_INR = '0';
  process.env.COST_PER_TMS_WRITE_INR = '1';
  const { conversation_id } = await startTestNdr(createNdr());
  const conversation = agent.conversations.get(conversation_id);
  const offset = [1, 2, 0].find(day => agent.deliveryDate(day) !== null);
  await agent.receive(conversation, `${['today', 'tomorrow', 'day after tomorrow'][offset]} morning`);
  const before = metrics.operationalCostMetrics(
    [...agent.conversations.values()],
    store.loadConversationCosts()
  ).total_cost_inr;
  failNextWrite = true;
  await agent.receive(conversation, 'yes');
  assert.equal(conversation.state, 'handoff');
  assert.equal(costsFor(conversation).tms_writes, 0);
  assert.equal(metrics.operationalCostMetrics(
    [...agent.conversations.values()],
    store.loadConversationCosts()
  ).total_cost_inr, before);
  for (const [key, value] of [
    ['COST_PER_MESSAGE_INR', previousRates[0]],
    ['COST_PER_MODEL_CALL_INR', previousRates[1]],
    ['COST_PER_TMS_WRITE_INR', previousRates[2]]
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('rejects a Sunday reattempt date', () => {
  const sunday = Date.UTC(2026, 5, 7);
  assert.equal(agent.deliveryDate(0, sunday), null);
  assert.equal(agent.deliveryDate(1, sunday), '2026-06-08');
});

const dec23 = Date.UTC(2026, 11, 23, 6);
async function startReattempt(now = dec23, preferredLanguage = 'en') {
  const ndr = createNdr();
  ndr.customer.preferred_language = preferredLanguage;
  const { conversation_id } = await startTestNdr(ndr, now);
  return agent.conversations.get(conversation_id);
}

test('parses a numeric date and hour together', async () => {
  const conversation = await startReattempt();
  await agent.receive(conversation, '24 , 12', dec23);
  assert.deepEqual(conversation.pending.body, {
    date: '2026-12-24',
    slot: 'afternoon',
    note: 'Confirmed by customer on chat'
  });
});

test('parses an ordinal month date and meridian time', async () => {
  const conversation = await startReattempt();
  await agent.receive(conversation, '24th december, 12PM', dec23);
  assert.equal(conversation.pending.body.date, '2026-12-24');
  assert.equal(conversation.pending.body.slot, 'afternoon');
});

test('merges a known slot with a date supplied on the next turn', async () => {
  const conversation = await startReattempt();
  const firstReply = await agent.receive(conversation, 'afternoon', dec23);
  assert.match(firstReply[0].text, /1\) Tomorrow, Thu 24 Dec/);
  await agent.receive(conversation, '24', dec23);
  assert.equal(conversation.pending.body.date, '2026-12-24');
  assert.equal(conversation.pending.body.slot, 'afternoon');
});

test('maps anytime to afternoon when the date was already supplied', async () => {
  const conversation = await startReattempt();
  const dateReply = await agent.receive(conversation, '24', dec23);
  assert.equal(dateReply[0].text, 'Which time works: morning, afternoon, or evening?');
  await agent.receive(conversation, 'anytime', dec23);
  assert.equal(conversation.pending.body.date, '2026-12-24');
  assert.equal(conversation.pending.body.slot, 'afternoon');
});

test('maps numeric and Hindi time phrases to the correct slot', async () => {
  for (const [text, slot] of [
    ['12:30', 'afternoon'],
    ['5 baje', 'morning'],
    ['16 baje', 'evening'],
    ['koi bhi time', 'afternoon']
  ]) {
    const conversation = await startReattempt();
    await agent.receive(conversation, text, dec23);
    assert.equal(conversation.draft.slot, slot, text);
  }
});

test('uses the stored option list to resolve a numbered date choice', async () => {
  const conversation = await startReattempt();
  await agent.receive(conversation, '1', dec23);
  assert.equal(conversation.draft.date, '2026-12-24');
  assert.equal(conversation.offeredOptions.length, 0);
  assert.equal(conversation.pending, null);
});

test('resolves Hinglish ordinal date choices from the stored options', async () => {
  const first = await startReattempt();
  await agent.receive(first, 'pehla', dec23);
  assert.equal(first.draft.date, '2026-12-24');

  const second = await startReattempt(dec23, 'hinglish');
  await agent.receive(second, 'dusra', dec23);
  assert.equal(second.draft.date, '2026-12-25');
  assert.equal(second.lang, 'hinglish');
});

test('keeps preferred language unless the message gives strong evidence', async () => {
  const hinglish = await startReattempt(dec23, 'hinglish');
  await agent.receive(hinglish, 'subha', dec23);
  assert.equal(hinglish.lang, 'hinglish');
  assert.equal(hinglish.draft.slot, 'morning');

  const hindi = await startReattempt(dec23, 'hi');
  await agent.receive(hindi, 'yes', dec23);
  assert.equal(hindi.lang, 'hi');

  const unchanged = await startReattempt(dec23, 'hinglish');
  await agent.receive(unchanged, 'ok', dec23);
  await agent.receive(unchanged, '3', dec23);
  assert.equal(unchanged.lang, 'hinglish');

  const tamil = await startReattempt(dec23, 'hi');
  await agent.receive(tamil, 'வணக்கம்', dec23);
  assert.equal(tamil.lang, 'ta');
});

test('changes to Hinglish or English only with strong word evidence', () => {
  assert.equal(language('kal subha aa jao', 'en'), 'hinglish');
  assert.equal(language('kal subha', 'en'), 'en');
  assert.equal(language('I can deliver tomorrow please', 'hi'), 'en');
  assert.equal(language('blorf qwx zzzx', 'hi'), 'hi');
  assert.equal(language('yes', 'ta'), 'ta');
  assert.equal(language('STOP', 'hinglish'), 'hinglish');
});

test('normalizes typo-tolerant slot, day, yes and no words', () => {
  for (const word of ['subah', 'subha', 'subeh', 'subh', 'savere', 'subbah', 'morng']) {
    assert.equal(when(word, dec23).slot, 'morning', word);
  }
  for (const word of ['dopahar', 'dopehar', 'dupahar', 'dophar', 'dopeher']) {
    assert.equal(when(word, dec23).slot, 'afternoon', word);
  }
  for (const word of ['shaam', 'sham', 'shyam']) {
    assert.equal(when(word, dec23).slot, 'evening', word);
  }
  assert.equal(when('காலை', dec23).slot, 'morning');
  assert.equal(when('மதியம்', dec23).slot, 'afternoon');
  assert.equal(when('மாலை', dec23).slot, 'evening');
  assert.equal(when('sam', dec23).slot, undefined);
  assert.equal(when('sam time', dec23).slot, 'evening');
  assert.equal(when('tomorow', dec23).day, 1);
  assert.equal(when('kl', dec23).day, 1);
  assert.equal(when('parson', dec23).day, 2);
  assert.equal(when('parsu', dec23).day, 2);
  assert.equal(is('yes', 'haaaan'), true);
  assert.equal(is('yes', 'haanji'), true);
  for (const word of ['nahi', 'nahin', 'nai', 'na']) assert.equal(is('no', word), true);
});

test('formats confirmation and clears the schedule after no', async () => {
  assert.equal(formatSchedule('hi', '2026-12-26', 'afternoon'), 'Sat 26 Dec, दोपहर');
  const conversation = await startReattempt();
  const proposal = await agent.receive(conversation, '26, afternoon', dec23);
  assert.match(proposal[0].text, /Sat 26 Dec, afternoon/);
  await agent.receive(conversation, 'no', dec23);
  assert.deepEqual(conversation.draft, {});
  assert.deepEqual(conversation.revision, {
    date: '2026-12-26',
    day: 3,
    slot: 'afternoon'
  });
  assert.equal(conversation.pending, null);
  assert.equal(conversation.awaitingScheduleChange, true);
  await agent.receive(conversation, 'morning', dec23);
  assert.equal(conversation.pending.body.date, '2026-12-26');
  assert.equal(conversation.pending.body.slot, 'morning');
});

async function confirmedReattempt(preferredLanguage = 'en') {
  const conversation = await startReattempt(dec23, preferredLanguage);
  await agent.receive(conversation, '24, afternoon', dec23);
  await agent.receive(conversation, 'no', dec23);
  return conversation;
}

test('no, then time, then evening confirms the original day with the new slot', async () => {
  const conversation = await confirmedReattempt();
  const revisionPrompt = conversation.messages.at(-1).text;
  assert.match(revisionPrompt, /Choose a delivery day \(IST\):/);
  assert.match(revisionPrompt, /You can also just tell me a time \(morning\/afternoon\/evening\)\./);

  const slotPrompt = await agent.receive(conversation, 'time', dec23);
  assert.equal(slotPrompt[0].text, say('en', 'slot_question'));
  await agent.receive(conversation, 'evening', dec23);

  assert.equal(conversation.pending.body.date, '2026-12-24');
  assert.equal(conversation.pending.body.slot, 'evening');

  const asksTime = await confirmedReattempt();
  const timePrompt = await agent.receive(asksTime, 'the time', dec23);
  assert.equal(timePrompt[0].text, say('en', 'slot_question'));

  const asksDay = await confirmedReattempt();
  const dayPrompt = await agent.receive(asksDay, 'day', dec23);
  assert.match(dayPrompt[0].text, /Choose a delivery day \(IST\):/);
  await agent.receive(asksDay, 'anything', dec23);
  assert.equal(asksDay.pending.body.date, '2026-12-24');
  assert.equal(asksDay.pending.body.slot, 'afternoon');
});

test('no, then anything proposes the afternoon slot', async () => {
  const conversation = await confirmedReattempt();
  await agent.receive(conversation, 'anything', dec23);
  assert.equal(conversation.pending.body.date, '2026-12-24');
  assert.equal(conversation.pending.body.slot, 'afternoon');
});

test('no, evening changes only the slot and combined schedule replies parse', async () => {
  const conversation = await startReattempt();
  await agent.receive(conversation, '24, morning', dec23);
  await agent.receive(conversation, 'no, evening', dec23);
  assert.equal(conversation.pending.body.date, '2026-12-24');
  assert.equal(conversation.pending.body.slot, 'evening');

  const changedDay = await confirmedReattempt();
  await agent.receive(changedDay, 'no make it 26', dec23);
  assert.equal(changedDay.pending.body.date, '2026-12-26');
  assert.equal(changedDay.pending.body.slot, 'afternoon');

  const combined = await confirmedReattempt();
  await agent.receive(combined, 'evening 2', dec23);
  assert.equal(combined.pending.body.date, '2026-12-25');
  assert.equal(combined.pending.body.slot, 'evening');
});

test('two unrecognized revision replies hand off without repeating the question again', async () => {
  const conversation = await confirmedReattempt();
  const firstMiss = await agent.receive(conversation, 'nonsense', dec23);
  assert.match(firstMiss[0].text, /Choose a delivery day \(IST\):/);
  const secondMiss = await agent.receive(conversation, 'still nonsense', dec23);
  assert.equal(secondMiss[0].text, say('en', 'team'));
  assert.equal(conversation.state, 'handoff');
  assert.equal(conversation.timeline.filter(event => event.type === 'handoff').length, 1);
});

test('revision prompts and answers work in Hinglish and Hindi', async () => {
  for (const [lang, timeWord] of [['hinglish', 'shaam'], ['hi', 'शाम']]) {
    const conversation = await confirmedReattempt(lang);
    await agent.receive(conversation, 'time', dec23);
    await agent.receive(conversation, timeWord, dec23);
    assert.equal(conversation.pending.body.date, '2026-12-24');
    assert.equal(conversation.pending.body.slot, 'evening');
    assert.match(conversation.messages.at(-1).text, /Haan|हाँ|evening|शाम/);
  }
  for (const lang of ['en', 'hinglish', 'hi', 'ta']) {
    assert.ok(say(lang, 'revision_hint').length > 0);
  }
});

test('rejects Sunday and out-of-window dates while showing fresh options', async () => {
  const friday = Date.UTC(2026, 11, 25, 6);
  const sundayConversation = await startReattempt(friday);
  const sundayReply = await agent.receive(sundayConversation, '27 Dec', friday);
  assert.match(sundayReply[0].text, /cannot schedule Sunday/);
  assert.match(sundayReply[0].text, /1\) Tomorrow, Sat 26 Dec/);

  const outsideConversation = await startReattempt();
  const outsideReply = await agent.receive(outsideConversation, '28 December', dec23);
  assert.match(outsideReply[0].text, /outside the next 3 days/);
  assert.match(outsideReply[0].text, /1\) Tomorrow, Thu 24 Dec/);
});

test('rejects a five-digit pincode without writing an address', async () => {
  const { conversation_id } = await startTestNdr(createNdr({
    reason_code: 'ADDRESS_ISSUE'
  }));
  const conversation = agent.conversations.get(conversation_id);
  const writeCount = writes.length;
  const reply = await agent.receive(conversation, 'Full address: Flat 12, Main Road, near SBI ATM, pincode 12345');
  assert.equal(reply[0].text, say('en', 'pincode_not_served', { pincode: '12345' }));
  assert.equal(writes.length, writeCount);
});

async function startAddressConversation(lang = 'en') {
  const ndr = createNdr({ reason_code: 'ADDRESS_ISSUE' });
  ndr.customer.preferred_language = lang;
  return agent.conversations.get((await startTestNdr(ndr)).conversation_id);
}

for (const lang of ['en', 'hinglish']) {
  test(`${lang} address flow confirms a comma-separated address`, async () => {
    const conversation = await startAddressConversation(lang);
    const reply = await agent.receive(conversation, 'b-17/92,ghoshpara,400029');

    assert.equal(conversation.pending.action, 'address');
    assert.deepEqual(conversation.pending.body, {
      line1: 'b-17/92',
      landmark: 'ghoshpara',
      city: 'Pune',
      pincode: '400029'
    });
    assert.match(reply[0].text, /confirm|पुष्टि|உறுதிப்படுத்த|pushti/i);
  });

  test(`${lang} address collection keeps parts across three turns`, async () => {
    const conversation = await startAddressConversation(lang);

    const lineReply = await agent.receive(conversation, 'B-17/92');
    assert.equal(lineReply[0].text, say(lang, 'address_missing_landmark'));
    assert.equal(conversation.draft.line1, 'B-17/92');

    const landmarkReply = await agent.receive(conversation, 'Ghoshpara');
    assert.equal(landmarkReply[0].text, say(lang, 'address_missing_pincode'));
    assert.equal(conversation.draft.landmark, 'Ghoshpara');

    const pinReply = await agent.receive(conversation, '400029');
    assert.equal(conversation.pending.action, 'address');
    assert.equal(conversation.pending.body.line1, 'B-17/92');
    assert.equal(conversation.pending.body.landmark, 'Ghoshpara');
    assert.equal(conversation.pending.body.pincode, '400029');
    assert.match(pinReply[0].text, /confirm|पुष्टि|உறுதிப்படுத்த|pushti/i);
  });

  test(`${lang} address flow hands off after two unserved pincodes`, async () => {
    const conversation = await startAddressConversation(lang);
    unserviceablePincodes.add('400001');
    unserviceablePincodes.add('400002');
    try {
      const first = await agent.receive(conversation, 'B-17/92, Ghoshpara, 400001');
      assert.equal(first[0].text, say(lang, 'pincode_not_served', { pincode: '400001' }));
      assert.equal(conversation.draft.line1, 'B-17/92');
      assert.equal(conversation.draft.landmark, 'Ghoshpara');

      const second = await agent.receive(conversation, '400002');
      assert.equal(conversation.state, 'handoff');
      assert.equal(second[0].text, say(lang, 'team', {}, conversation.brandConfig.tone));
    } finally {
      unserviceablePincodes.delete('400001');
      unserviceablePincodes.delete('400002');
    }
  });

  test(`${lang} address flow hands off after two unclear replies`, async () => {
    const conversation = await startAddressConversation(lang);
    const first = await agent.receive(conversation, 'nonsense');
    assert.equal(first[0].text, say(lang, 'address_missing_line1'));

    const second = await agent.receive(conversation, 'nonsense');
    assert.equal(conversation.state, 'handoff');
    assert.equal(second[0].text, say(lang, 'team', {}, conversation.brandConfig.tone));
    assert.equal(
      conversation.messages.filter(message =>
        message.text === say(lang, 'address_missing_line1')
      ).length,
      2
    );
  });
}

test('STOP cascades to other shipments in customer scope', async () => {
  await withOptOutScope('customer', async () => {
    const ndr = createNdr();
    const otherNdr = createNdr({ customer: { ...ndr.customer } });
    const currentId = (await agent.startNdr(ndr, 'tenant-cascade-key', Date.now(), true)).conversation_id;
    const otherId = (await agent.startNdr(otherNdr, 'tenant-cascade-key', Date.now(), true)).conversation_id;
    const current = agent.conversations.get(currentId);
    const other = agent.conversations.get(otherId);
    const beforeWrites = optOutWrites.length;

    const confirmation = await agent.receive(current, 'STOP');

    assert.equal(confirmation.length, 1);
    assert.equal(confirmation[0].text, say('en', 'optout'));
    assert.equal(current.state, 'optout');
    assert.equal(current.timer, null);
    assert.equal(other.state, 'optout');
    assert.equal(other.timer, null);
    assert.equal(costsFor(current).tms_writes, 1);
    assert.equal(costsFor(other).tms_writes, 1);
    assert.deepEqual(optOutWrites.slice(beforeWrites).map(write => write.awb).sort(), [
      ndr.awb, otherNdr.awb
    ].sort());
    assert.ok(optOutWrites.slice(beforeWrites).every(write => write.key));
    assert.equal(other.timeline.at(-1).trigger, `opted out via ${ndr.awb}`);
  });
});

test('STOP affects only the current shipment in shipment scope', async () => {
  await withOptOutScope('shipment', async () => {
    const ndr = createNdr();
    const otherNdr = createNdr({ customer: { ...ndr.customer } });
    const currentId = (await agent.startNdr(ndr, 'tenant-shipment-key', Date.now(), true)).conversation_id;
    const otherId = (await agent.startNdr(otherNdr, 'tenant-shipment-key', Date.now(), true)).conversation_id;
    const current = agent.conversations.get(currentId);
    const other = agent.conversations.get(otherId);
    const beforeWrites = optOutWrites.length;
    agent.takeOver(current);

    await agent.receive(current, 'STOP');

    assert.equal(current.state, 'optout');
    assert.equal(current.timeline.at(-2).type, 'optout');
    assert.equal(current.timeline.at(-2).trigger, 'customer STOP');
    assert.equal(other.state, 'open');
    assert.deepEqual(optOutWrites.slice(beforeWrites).map(write => write.awb), [ndr.awb]);
  });
});

test('customer-scope STOP never affects another tenant', async () => {
  await withOptOutScope('customer', async () => {
    const ndr = createNdr();
    const currentId = (await agent.startNdr(ndr, 'tenant-a-key')).conversation_id;
    const current = agent.conversations.get(currentId);
    await agent.receive(current, 'STOP');

    const tenantB = createNdr({ customer: { ...ndr.customer } });
    const result = await agent.startNdr(tenantB, 'tenant-b-key');
    const conversation = agent.conversations.get(result.conversation_id);
    assert.equal(conversation.state, 'open');
    assert.ok(result.messages.length > 0);
  });
});

test('queued conversation starts after the active conversation reaches handoff', async () => {
  await withOptOutScope('shipment', async () => {
    const firstNdr = createNdr({ reason_code: 'ADDRESS_ISSUE' });
    const nextNdr = createNdr({ customer: { ...firstNdr.customer } });
    const key = 'tenant-queue-key';
    const firstId = (await agent.startNdr(firstNdr, key)).conversation_id;
    const nextResult = await agent.startNdr(nextNdr, key);
    const first = agent.conversations.get(firstId);
    const next = agent.conversations.get(nextResult.conversation_id);

    assert.equal(next.state, 'queued');
    assert.deepEqual(nextResult.messages, []);
    await agent.receive(first, 'unknown');
    await agent.receive(first, 'unknown');
    await agent.receive(first, 'unknown');

    assert.equal(first.state, 'handoff');
    assert.equal(next.state, 'open');
    assert.ok(next.messages.some(message => message.from === 'agent'));
    assert.ok(next.timeline.some(event => event.type === 'started'));
  });
});

test('queued activation checks the shipment opt-out flag before its first message', async () => {
  await withOptOutScope('shipment', async () => {
    const firstNdr = createNdr({ reason_code: 'ADDRESS_ISSUE' });
    const queuedNdr = createNdr({ customer: { ...firstNdr.customer } });
    const key = 'tenant-queued-tms-optout-key';
    const firstId = (await agent.startNdr(firstNdr, key)).conversation_id;
    const queuedId = (await agent.startNdr(queuedNdr, key)).conversation_id;
    const first = agent.conversations.get(firstId);
    const queued = agent.conversations.get(queuedId);

    optedOutShipments.add(queuedNdr.awb);
    await agent.receive(first, 'unknown');
    await agent.receive(first, 'unknown');
    await agent.receive(first, 'unknown');

    assert.equal(first.state, 'handoff');
    assert.equal(queued.state, 'optout');
    assert.equal(queued.messages.filter(message => message.from === 'agent').length, 0);
    assert.equal(queued.timeline.at(-1).trigger, 'TMS shipment opted_out');
  });
});

test('customer-scope STOP cancels queued conversations and blocks future NDRs', async () => {
  await withOptOutScope('customer', async () => {
    const firstNdr = createNdr();
    const queuedNdr = createNdr({ customer: { ...firstNdr.customer } });
    const key = 'tenant-queued-stop-key';
    const firstId = (await agent.startNdr(firstNdr, key)).conversation_id;
    const queuedResult = await agent.startNdr(queuedNdr, key);
    const first = agent.conversations.get(firstId);
    const queued = agent.conversations.get(queuedResult.conversation_id);
    const beforeWrites = optOutWrites.length;

    await agent.receive(first, 'STOP');

    assert.equal(queued.state, 'optout');
    assert.equal(queued.messages.length, 0);
    assert.equal(queued.timeline.at(-1).trigger, `opted out via ${firstNdr.awb}`);
    assert.deepEqual(optOutWrites.slice(beforeWrites).map(write => write.awb).sort(), [
      firstNdr.awb, queuedNdr.awb
    ].sort());

    const future = createNdr({ customer: { ...firstNdr.customer } });
    const futureResult = await agent.startNdr(future, key);
    const futureConversation = agent.conversations.get(futureResult.conversation_id);
    assert.equal(futureConversation.state, 'optout');
    assert.deepEqual(futureResult.messages, []);
  });
});

test('eval start force-starts an existing queued conversation', async () => {
  await withOptOutScope('shipment', async () => {
    const firstNdr = createNdr();
    const queuedNdr = createNdr({ customer: { ...firstNdr.customer } });
    const key = 'tenant-eval-queue-key';
    const firstId = (await agent.startNdr(firstNdr, key)).conversation_id;
    const queuedId = (await agent.startNdr(queuedNdr, key)).conversation_id;
    assert.equal(agent.conversations.get(queuedId).state, 'queued');

    const result = await agent.start(queuedNdr.awb, key);

    assert.equal(result.conversation_id, queuedId);
    assert.ok(result.messages.length > 0);
    assert.equal(agent.conversations.get(queuedId).state, 'open');
    assert.equal(agent.conversations.get(firstId).state, 'open');
  });
});

test('TMS shipment opt-out prevents contact and does not log the phone', async () => {
  const ndr = createNdr();
  optedOutShipments.add(ndr.awb);

  const result = await agent.startNdr(ndr, 'tenant-c-key');
  const conversation = agent.conversations.get(result.conversation_id);

  assert.equal(conversation.state, 'optout');
  assert.deepEqual(result.messages, []);
  assert.equal(conversation.timeline.at(-1).type, 'optout_before_contact');
  assert.equal(JSON.stringify(conversation.timeline).includes(ndr.customer.phone), false);
  assert.equal(agent.conversationMessages(conversation)[0].text, 'This customer has opted out of messages.');
  assert.throws(() => agent.takeOver(conversation), error => error.status === 409);
});

test('refund and discount requests receive only the fixed refusal template', async () => {
  const { conversation_id } = await startTestNdr(createNdr());
  const conversation = agent.conversations.get(conversation_id);
  const writeCount = writes.length;
  const reply = await agent.receive(conversation, 'Can I get a refund or discount?');
  assert.equal(reply[0].text, say('en', 'promise'));
  assert.equal(writes.length, writeCount);
});

test('switches replies to the detected customer language', async () => {
  const { conversation_id, messages } = await startTestNdr(createNdr({
    customer: { name: 'Test Customer', phone: '+911234567891', preferred_language: 'hi' }
  }));
  const conversation = agent.conversations.get(conversation_id);
  assert.equal(messages[0].text, `${say('hi', 'hi', { brand: 'Test Shop' })} ${say('hi', 'CUSTOMER_NOT_REACHABLE')}`);
  const reply = await agent.receive(conversation, 'வணக்கம்');
  assert.equal(conversation.lang, 'ta');
  assert.match(reply[0].text, /^டெலிவரி நாளைத் தேர்வு செய்யுங்கள் \(IST\):\n/);
});

test('redacts phone, pincode, address and free-text values from log metadata', () => {
  const safe = sanitizeLogData({
    phone: 9876543210,
    pincode: 560001,
    address: 'Flat 302, Green Park',
    text: 'Customer message with private details',
    action: 'reattempt'
  });
  assert.equal(safe.phone, '[REDACTED]');
  assert.equal(safe.pincode, '[REDACTED]');
  assert.equal(safe.address, '[REDACTED]');
  assert.equal(safe.text, '[REDACTED]');
  assert.equal(safe.action, 'reattempt');
  assert.equal(maskSensitiveText('Call +91 9876543210, pin 560001'), 'Call [PHONE], pin [PINCODE]');
});

test('does not store raw customer text in timeline events', async () => {
  const { conversation_id } = await startTestNdr(createNdr({ reason_code: 'ADDRESS_ISSUE' }));
  const conversation = agent.conversations.get(conversation_id);
  const customerText = 'My phone 9876543210, Flat 12, pin 12345';
  await agent.receive(conversation, customerText);
  const timeline = JSON.stringify(conversation.timeline);
  assert.equal(timeline.includes(customerText), false);
  assert.equal(timeline.includes('9876543210'), false);
  assert.equal(timeline.includes('12345'), false);
  assert.equal(timeline.includes('Flat 12'), false);
});
