import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { say } from '../src/text.js';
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

before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'dellivery-tests-'));
  process.env.DB_PATH = join(directory, 'test.sqlite');
  process.env.REMINDER_MS = '60000';
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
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
  assert.equal(reply[0].text, say('ta', 'CUSTOMER_NOT_REACHABLE'));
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
