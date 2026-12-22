import { createHash, randomUUID } from 'node:crypto';
import { TMS, idempotencyKey } from './tms.js';
import { is, language, when, address } from './nlu.js';
import { say } from './text.js';
import {
  appendTimelineEvent, loadConversations, loadOptOutHashes, saveConversation,
  findConversationIdByNdrId, saveIdempotencyKey, saveOptOutHash, updateIdempotencyStatus
} from './store.js';
import { safeErrorSummary, sanitizeLogData } from './safety.js';

export const conversations = new Map();
const optedOut = new Set(loadOptOutHashes());
const hash = s => createHash('sha256').update(String(s)).digest('hex');
const persist = c => {
  const { tms, timer, queue, timeline, ...data } = c;
  saveConversation(c.id, c.ndr.ndr_id, data);
};
const log = (c, type, data = {}) => {
  const event = {
    at: new Date().toISOString(),
    type,
    ...sanitizeLogData(data)
  };
  c.timeline.push(event);
  appendTimelineEvent(c.id, event);
};

function send(c, ...texts) {
  texts.forEach(text => c.messages.push({ from: 'agent', text }));
  return texts.map(text => ({ text }));
}
function arm(c, reminded = false) {
  clearTimeout(c.timer);
  if (c.state !== 'open') return;
  c.timer = setTimeout(() => {
    if (reminded) {
      c.state = 'handoff';
      log(c, 'handoff', { why: 'no reply' });
      persist(c);
      return;
    }
    send(c, say(c.lang, 'reminder')); log(c, 'reminder'); arm(c, true);
    persist(c);
  }, +process.env.REMINDER_MS || 30 * 60_000).unref();
}
export async function start(awb, key) {
  const ndr = await new TMS(key).ndr(awb);
  if (!ndr) throw Object.assign(new Error('NDR not found'), { status: 404 });
  return startNdr(ndr, key);
}
export function startNdr(ndr, key) {
  if (!ndr?.ndr_id || !ndr?.awb || !ndr?.customer) {
    throw Object.assign(new Error('Invalid NDR'), { status: 400 });
  }
  const existingId = findConversationIdByNdrId(ndr.ndr_id);
  if (existingId) return { conversation_id: existingId, messages: [] };
  const tms = new TMS(key);
  const lang = ['hi', 'ta'].includes(ndr.customer.preferred_language) ? ndr.customer.preferred_language : 'en';
  const c = {
    id: randomUUID(), tms, tmsKey: key, ndr, lang, state: 'open',
    draft: {}, misses: 0, messages: [], timeline: []
  };
  try {
    persist(c);
  } catch (e) {
    const duplicateId = findConversationIdByNdrId(ndr.ndr_id);
    if (duplicateId) return { conversation_id: duplicateId, messages: [] };
    throw e;
  }
  conversations.set(c.id, c);
  if (optedOut.has(hash(ndr.customer.phone))) {
    c.state = 'optout';
    persist(c);
    return { conversation_id: c.id, messages: [] };
  }
  log(c, 'started', { reason: ndr.reason_code });
  const messages = send(c, `${say(lang, 'hi', { brand: ndr.brand })} ${say(lang, ndr.reason_code)}`);
  persist(c);
  arm(c);
  return { conversation_id: c.id, messages };
}
async function commit(c, action, body, state = 'done') {
  const key = idempotencyKey(c.ndr, action, body);
  saveIdempotencyKey(key, c.ndr.ndr_id, action, body);
  try {
    await c.tms.write(c.ndr, action, body);
    updateIdempotencyStatus(key, 'succeeded');
    c.state = state; log(c, 'write', { action });
    return say(c.lang, state === 'optout' ? 'optout' : 'done');
  } catch (e) {
    updateIdempotencyStatus(key, 'failed');
    c.state = 'handoff'; log(c, 'write_failed', { action, error: safeErrorSummary(e) });
    return say(c.lang, 'team');
  }
}
function propose(c, action, body, summary) {
  c.pending = { action, body };
  return say(c.lang, 'confirm', { x: summary });
}
function slotReply(c) {
  const { day, slot } = c.draft;
  if (day === undefined || !slot) return say(c.lang, 'FUTURE_DELIVERY_REQUESTED');
  const date = deliveryDate(day);
  if (!date) { c.draft = { slot }; c.pending = null; return say(c.lang, 'date'); }
  return propose(c, 'reattempt', { date, slot, note: 'Confirmed by customer on chat' }, `${date} ${slot}`);
}
export function deliveryDate(day, now = Date.now()) {
  const d = new Date(now + 5.5 * 3600_000); // IST
  d.setUTCDate(d.getUTCDate() + day);
  if (d.getUTCDay() === 0) return null;
  return d.toISOString().slice(0, 10);
}
async function addressReply(c) {
  const { line1, landmark, pincode } = c.draft;
  if (pincode) {
    let ok = pincode.length === 6;
    if (ok) try { ok = (await c.tms.request('GET', `/v1/pincodes/${pincode}`)).serviceable !== false; }
    catch (e) { if (e.status !== 404 && e.status !== 400) throw e; ok = false; }
    if (!ok) { delete c.draft.pincode; c.pending = null; return say(c.lang, 'pin'); }
  }
  if (!line1 || !landmark || !pincode) return say(c.lang, 'address');
  const body = { line1, landmark, city: c.ndr.address.city, pincode };
  return propose(c, 'address', body, `${line1}, ${landmark}, ${body.city} ${pincode}`);
}
async function decide(c, text) {
  if (is('optout', text)) {
    const phoneHash = hash(c.ndr.customer.phone);
    optedOut.add(phoneHash);
    saveOptOutHash(phoneHash);
    return commit(c, 'opt-out', {}, 'optout');
  }
  if (c.state !== 'open') return say(c.lang, 'team');
  if (is('abuse', text)) { c.state = 'closed'; return say(c.lang, 'bye'); }
  if (is('promise', text)) return say(c.lang, 'promise');
  if (is('offtopic', text)) return say(c.lang, 'offtopic');

  const addr = address(text), time = when(text);
  if (addr) {
    for (const [k, v] of Object.entries(addr)) if (v) c.draft[k] = v;
    return addressReply(c);
  }
  if (time.day !== undefined || time.slot) {
    if (time.day !== undefined) c.draft.day = time.day;
    if (time.slot) c.draft.slot = time.slot;
    return slotReply(c);
  }
  if (is('prepaid', text)) return propose(c, 'payment-mode', { mode: 'prepaid' }, 'prepaid (UPI)');
  if (is('rto', text)) return propose(c, 'rto', { reason: 'Customer declined on chat' }, 'RETURN / CANCEL');
  if (c.pending && is('yes', text)) return commit(c, c.pending.action, c.pending.body);
  if (c.pending && is('no', text)) { c.pending = null; c.draft = {}; return say(c.lang, c.ndr.reason_code); }
  if (++c.misses >= 3) { c.state = 'handoff'; return say(c.lang, 'team'); }
  return say(c.lang, c.ndr.reason_code);
}
export function receive(c, text) {
  const run = async () => {
    if (c.state === 'optout') return [];
    clearTimeout(c.timer);
    c.messages.push({ from: 'customer', text });
    c.lang = language(text, c.lang);
    if (c.state === 'human') {
      log(c, 'customer_message');
      persist(c);
      return [];
    }
    const reply = await decide(c, text);
    log(c, 'turn', { state: c.state, proposed: c.pending?.action });
    arm(c);
    const messages = send(c, reply);
    persist(c);
    return messages;
  };
  return (c.queue = (c.queue || Promise.resolve()).catch(() => {}).then(run));
}

export function takeOver(c) {
  clearTimeout(c.timer);
  c.state = 'human';
  log(c, 'takeover');
  persist(c);
}

export function humanReply(c, text) {
  if (c.state !== 'human') {
    throw Object.assign(new Error('Conversation is not assigned to a human'), { status: 409 });
  }
  const message = { from: 'human', text };
  c.messages.push(message);
  log(c, 'human_reply');
  persist(c);
  return message;
}

for (const record of loadConversations()) {
  const c = { ...record.data, tms: new TMS(record.data.tmsKey), timeline: record.timeline };
  conversations.set(c.id, c);
  if (c.state === 'open') arm(c);
}
