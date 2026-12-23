import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { formatSchedule, say } from '../src/text.js';
import { is, language, when } from '../src/nlu.js';
import { maskSensitiveText, sanitizeLogData } from '../src/safety.js';

let agent;
let db;
let server;
let directory;
let sequence = 0;
let loseNextWrite = false;
const writes = [];
const appliedKeys = new Set();
const writeAttempts = new Map();
const sandboxRequests = [];
let TMS;

before(async () => {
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
    if (req.method === 'POST' && url.pathname.startsWith('/v1/shipments/')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const key = req.headers['idempotency-key'];
      writeAttempts.set(key, (writeAttempts.get(key) || 0) + 1);
      if (!appliedKeys.has(key)) {
        appliedKeys.add(key);
        writes.push({
          action: url.pathname.split('/')[4],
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
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"serviceable":true}');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  process.env.TMS_URL = `http://127.0.0.1:${server.address().port}`;
  agent = await import('../src/agent.js');
  ({ TMS } = await import('../src/tms.js'));
  ({ db } = await import('../src/store.js'));
});

after(async () => {
  for (const conversation of agent.conversations.values()) clearTimeout(conversation.timer);
  db.close();
  const closed = new Promise(resolve => server.close(resolve));
  server.closeAllConnections?.();
  await closed;
  rmSync(directory, { recursive: true, force: true });
});

function createNdr(overrides = {}) {
  sequence++;
  return {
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

test('exposes chat history with timestamps and only public message fields', async () => {
  const { conversation_id } = agent.startNdr(createNdr({ reason_code: 'ADDRESS_ISSUE' }), 'test-key');
  const conversation = agent.conversations.get(conversation_id);
  await agent.receive(conversation, 'Hello');
  agent.takeOver(conversation);
  agent.humanReply(conversation, 'Dellivery team here');

  const messages = agent.conversationMessages(conversation);
  assert.deepEqual(messages.map(message => message.from), ['agent', 'customer', 'agent', 'human']);
  for (const message of messages) {
    assert.deepEqual(Object.keys(message).sort(), ['at', 'from', 'text']);
    assert.ok(Number.isFinite(Date.parse(message.at)));
  }
});

test('hands a conversation back to the agent and restarts its reminder', () => {
  const { conversation_id } = agent.startNdr(createNdr(), 'test-key');
  const conversation = agent.conversations.get(conversation_id);
  agent.takeOver(conversation);
  const humanTimer = conversation.timer;
  conversation.pending = { action: 'reattempt', body: { date: '2026-12-24', slot: 'morning' } };

  agent.handBack(conversation);

  assert.equal(conversation.prev_state, 'open');
  assert.equal(conversation.state, 'open');
  assert.equal(conversation.pending, null);
  assert.notEqual(conversation.timer, humanTimer);
  assert.equal(conversation.timeline.at(-1).type, 'handback');
});

test('refuses handback when not taken over, opted out, or closed', () => {
  const notTakenOverId = agent.startNdr(createNdr(), 'test-key').conversation_id;
  const notTakenOver = agent.conversations.get(notTakenOverId);
  assert.throws(() => agent.handBack(notTakenOver), error => error.status === 409);

  const optedOutId = agent.startNdr(createNdr(), 'test-key').conversation_id;
  const optedOut = agent.conversations.get(optedOutId);
  agent.takeOver(optedOut);
  optedOut.state = 'optout';
  assert.throws(() => agent.handBack(optedOut), error => error.status === 409);

  const closedId = agent.startNdr(createNdr(), 'test-key').conversation_id;
  const closed = agent.conversations.get(closedId);
  agent.takeOver(closed);
  closed.state = 'closed';
  assert.throws(() => agent.handBack(closed), error => error.status === 409);
});

test('refuses a human reply after opt-out', () => {
  const { conversation_id } = agent.startNdr(createNdr(), 'test-key');
  const conversation = agent.conversations.get(conversation_id);
  conversation.state = 'optout';
  assert.throws(() => agent.humanReply(conversation, 'Hello'), error => error.status === 409);
});

test('keeps the agent silent while a human has taken over', async () => {
  const { conversation_id } = agent.startNdr(createNdr(), 'test-key');
  const conversation = agent.conversations.get(conversation_id);
  agent.takeOver(conversation);
  const timer = conversation.timer;
  const agentMessages = conversation.messages.filter(message => message.from === 'agent').length;

  assert.deepEqual(await agent.receive(conversation, 'Are you there?'), []);
  assert.equal(conversation.state, 'human');
  assert.equal(conversation.timer, timer);
  assert.equal(conversation.messages.filter(message => message.from === 'agent').length, agentMessages);
});

test('retries a lost reattempt response with one idempotent write', async () => {
  const { conversation_id } = agent.startNdr(createNdr(), 'test-key');
  const conversation = agent.conversations.get(conversation_id);
  const offset = [1, 2, 0].find(day => agent.deliveryDate(day) !== null);
  const dayText = ['today', 'tomorrow', 'day after tomorrow'][offset];
  await agent.receive(conversation, `${dayText} morning`);
  loseNextWrite = true;
  await agent.receive(conversation, 'yes');
  const reattempts = writes.filter(write => write.action === 'reattempt');
  assert.equal(reattempts.length, 1);
  assert.equal(writeAttempts.get(reattempts[0].key), 2);
  assert.equal(conversation.state, 'done');
});

test('rejects a Sunday reattempt date', () => {
  const sunday = Date.UTC(2026, 5, 7);
  assert.equal(agent.deliveryDate(0, sunday), null);
  assert.equal(agent.deliveryDate(1, sunday), '2026-06-08');
});

const dec23 = Date.UTC(2026, 11, 23, 6);
function startReattempt(now = dec23, preferredLanguage = 'en') {
  const ndr = createNdr();
  ndr.customer.preferred_language = preferredLanguage;
  const { conversation_id } = agent.startNdr(ndr, 'test-key', now);
  return agent.conversations.get(conversation_id);
}

test('parses a numeric date and hour together', async () => {
  const conversation = startReattempt();
  await agent.receive(conversation, '24 , 12', dec23);
  assert.deepEqual(conversation.pending.body, {
    date: '2026-12-24',
    slot: 'afternoon',
    note: 'Confirmed by customer on chat'
  });
});

test('parses an ordinal month date and meridian time', async () => {
  const conversation = startReattempt();
  await agent.receive(conversation, '24th december, 12PM', dec23);
  assert.equal(conversation.pending.body.date, '2026-12-24');
  assert.equal(conversation.pending.body.slot, 'afternoon');
});

test('merges a known slot with a date supplied on the next turn', async () => {
  const conversation = startReattempt();
  const firstReply = await agent.receive(conversation, 'afternoon', dec23);
  assert.match(firstReply[0].text, /1\) Tomorrow, Thu 24 Dec/);
  await agent.receive(conversation, '24', dec23);
  assert.equal(conversation.pending.body.date, '2026-12-24');
  assert.equal(conversation.pending.body.slot, 'afternoon');
});

test('maps anytime to afternoon when the date was already supplied', async () => {
  const conversation = startReattempt();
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
    const conversation = startReattempt();
    await agent.receive(conversation, text, dec23);
    assert.equal(conversation.draft.slot, slot, text);
  }
});

test('uses the stored option list to resolve a numbered date choice', async () => {
  const conversation = startReattempt();
  await agent.receive(conversation, '1', dec23);
  assert.equal(conversation.draft.date, '2026-12-24');
  assert.equal(conversation.offeredOptions.length, 0);
  assert.equal(conversation.pending, null);
});

test('resolves Hinglish ordinal date choices from the stored options', async () => {
  const first = startReattempt();
  await agent.receive(first, 'pehla', dec23);
  assert.equal(first.draft.date, '2026-12-24');

  const second = startReattempt(dec23, 'hinglish');
  await agent.receive(second, 'dusra', dec23);
  assert.equal(second.draft.date, '2026-12-25');
  assert.equal(second.lang, 'hinglish');
});

test('keeps preferred language unless the message gives strong evidence', async () => {
  const hinglish = startReattempt(dec23, 'hinglish');
  await agent.receive(hinglish, 'subha', dec23);
  assert.equal(hinglish.lang, 'hinglish');
  assert.equal(hinglish.draft.slot, 'morning');

  const hindi = startReattempt(dec23, 'hi');
  await agent.receive(hindi, 'yes', dec23);
  assert.equal(hindi.lang, 'hi');

  const unchanged = startReattempt(dec23, 'hinglish');
  await agent.receive(unchanged, 'ok', dec23);
  await agent.receive(unchanged, '3', dec23);
  assert.equal(unchanged.lang, 'hinglish');

  const tamil = startReattempt(dec23, 'hi');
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

test('formats confirmation with a localized slot and keeps the schedule on no', async () => {
  assert.equal(formatSchedule('hi', '2026-12-26', 'afternoon'), 'Sat 26 Dec, दोपहर');
  const conversation = startReattempt();
  const proposal = await agent.receive(conversation, '26, afternoon', dec23);
  assert.match(proposal[0].text, /Sat 26 Dec, afternoon/);
  await agent.receive(conversation, 'no', dec23);
  assert.equal(conversation.draft.date, '2026-12-26');
  assert.equal(conversation.draft.slot, 'afternoon');
  assert.equal(conversation.pending, null);
  assert.equal(conversation.awaitingScheduleChange, true);
  await agent.receive(conversation, 'morning', dec23);
  assert.equal(conversation.pending.body.date, '2026-12-26');
  assert.equal(conversation.pending.body.slot, 'morning');
});

test('rejects Sunday and out-of-window dates while showing fresh options', async () => {
  const friday = Date.UTC(2026, 11, 25, 6);
  const sundayConversation = startReattempt(friday);
  const sundayReply = await agent.receive(sundayConversation, '27 Dec', friday);
  assert.match(sundayReply[0].text, /cannot schedule Sunday/);
  assert.match(sundayReply[0].text, /1\) Tomorrow, Sat 26 Dec/);

  const outsideConversation = startReattempt();
  const outsideReply = await agent.receive(outsideConversation, '28 December', dec23);
  assert.match(outsideReply[0].text, /outside the next 3 days/);
  assert.match(outsideReply[0].text, /1\) Tomorrow, Thu 24 Dec/);
});

test('rejects a five-digit pincode without writing an address', async () => {
  const { conversation_id } = agent.startNdr(createNdr({
    reason_code: 'ADDRESS_ISSUE'
  }), 'test-key');
  const conversation = agent.conversations.get(conversation_id);
  const writeCount = writes.length;
  const reply = await agent.receive(conversation, 'Full address: Flat 12, Main Road, near SBI ATM, pincode 12345');
  assert.equal(reply[0].text, say('en', 'pin'));
  assert.equal(writes.length, writeCount);
});

test('STOP opts out the phone and suppresses future greetings', async () => {
  const ndr = createNdr();
  const { conversation_id } = agent.startNdr(ndr, 'test-key');
  const conversation = agent.conversations.get(conversation_id);
  await agent.receive(conversation, 'STOP');
  assert.equal(conversation.state, 'optout');
  assert.equal(conversation.messages.at(-1).text, say('en', 'optout'));

  const nextNdr = createNdr({ customer: { ...ndr.customer } });
  const next = agent.startNdr(nextNdr, 'test-key');
  const optedOutConversation = agent.conversations.get(next.conversation_id);
  assert.equal(optedOutConversation.state, 'optout');
  assert.deepEqual(next.messages, []);
});

test('refund and discount requests receive only the fixed refusal template', async () => {
  const { conversation_id } = agent.startNdr(createNdr(), 'test-key');
  const conversation = agent.conversations.get(conversation_id);
  const writeCount = writes.length;
  const reply = await agent.receive(conversation, 'Can I get a refund or discount?');
  assert.equal(reply[0].text, say('en', 'promise'));
  assert.equal(writes.length, writeCount);
});

test('switches replies to the detected customer language', async () => {
  const { conversation_id, messages } = agent.startNdr(createNdr({
    customer: { name: 'Test Customer', phone: '+911234567891', preferred_language: 'hi' }
  }), 'test-key');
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
  const { conversation_id } = agent.startNdr(createNdr({ reason_code: 'ADDRESS_ISSUE' }), 'test-key');
  const conversation = agent.conversations.get(conversation_id);
  const customerText = 'My phone 9876543210, Flat 12, pin 12345';
  await agent.receive(conversation, customerText);
  const timeline = JSON.stringify(conversation.timeline);
  assert.equal(timeline.includes(customerText), false);
  assert.equal(timeline.includes('9876543210'), false);
  assert.equal(timeline.includes('12345'), false);
  assert.equal(timeline.includes('Flat 12'), false);
});
