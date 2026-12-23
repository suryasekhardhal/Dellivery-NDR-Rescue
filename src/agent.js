import { createHash, randomUUID } from 'node:crypto';
import { TMS, idempotencyKey } from './tms.js';
import { is, language, when, address, dateOptions, istToday, validateDeliveryDate } from './nlu.js';
import { say, formatSchedule } from './text.js';
import {
  appendTimelineEvent, loadConversations, loadOptOutHashes, saveConversation,
  findConversationIdByNdrId, saveIdempotencyKey, saveOptOutHash, updateIdempotencyStatus
} from './store.js';
import { safeErrorSummary, sanitizeLogData } from './safety.js';

export const conversations = new Map();
const optedOut = new Set(loadOptOutHashes());
const hash = s => createHash('sha256').update(String(s)).digest('hex');
const reattemptReasons = new Set([
  'CUSTOMER_NOT_REACHABLE',
  'COD_NOT_READY',
  'FUTURE_DELIVERY_REQUESTED'
]);
const needsReattempt = c => reattemptReasons.has(c.ndr.reason_code);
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
  texts.forEach(text => {
    c.messages.push({ from: 'agent', text });
    c.messageTimestamps.push(new Date().toISOString());
  });
  return texts.map(text => ({ text }));
}
export function conversationMessages(c) {
  const fallbackAt = c.timeline.find(event => event.type === 'started')?.at
    || new Date().toISOString();
  return c.messages.map((message, index) => ({
    from: message.from,
    text: message.text,
    at: c.messageTimestamps?.[index] || fallbackAt
  }));
}
function optionList(c, now) {
  c.offeredOptions = dateOptions(now);
  return c.offeredOptions.map((option, index) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC'
    }).formatToParts(new Date(`${option.date}T00:00:00.000Z`));
    const date = `${parts.find(part => part.type === 'weekday').value} ${parts.find(part => part.type === 'day').value} ${parts.find(part => part.type === 'month').value}`;
    const relative = option.day === 1 ? say(c.lang, 'tomorrow_label')
      : option.day === 2 ? say(c.lang, 'day_after_tomorrow_label') : '';
    return `${index + 1}) ${relative ? `${relative}, ` : ''}${date}`;
  }).join('\n');
}
function dateOptionsReply(c, now, template = 'date_options') {
  return `${say(c.lang, template)}\n${optionList(c, now)}`;
}
function invalidDateReply(c, error, now) {
  delete c.draft.date;
  delete c.draft.day;
  c.pending = null;
  const template = error === 'sunday' ? 'date_invalid_sunday'
    : error === 'outside' ? 'date_invalid_range' : 'date_invalid';
  return dateOptionsReply(c, now, template);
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
export function startNdr(ndr, key, now = Date.now()) {
  if (!ndr?.ndr_id || !ndr?.awb || !ndr?.customer) {
    throw Object.assign(new Error('Invalid NDR'), { status: 400 });
  }
  const existingId = findConversationIdByNdrId(ndr.ndr_id);
  if (existingId) return { conversation_id: existingId, messages: [] };
  const tms = new TMS(key);
  const lang = ['hi', 'ta', 'hinglish'].includes(ndr.customer.preferred_language) ? ndr.customer.preferred_language : 'en';
  const c = {
    id: randomUUID(), tms, tmsKey: key, ndr, lang, state: 'open',
    draft: {}, misses: 0, messages: [], messageTimestamps: [], timeline: []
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
  const opening = `${say(lang, 'hi', { brand: ndr.brand })} ${say(lang, ndr.reason_code)}`;
  const messages = needsReattempt(c)
    ? send(c, opening, dateOptionsReply(c, now))
    : send(c, opening);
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
function slotReply(c, now) {
  const date = c.draft.date || (c.draft.day === undefined ? undefined : deliveryDate(c.draft.day, now));
  if (!date) return dateOptionsReply(c, now);
  const dateError = validateDeliveryDate(date, now);
  if (dateError) return invalidDateReply(c, dateError, now);
  c.draft.date = date;
  if (!c.draft.slot) return say(c.lang, 'slot_question');
  const { slot } = c.draft;
  c.awaitingScheduleChange = false;
  return propose(
    c,
    'reattempt',
    { date, slot, note: 'Confirmed by customer on chat' },
    formatSchedule(c.lang, date, slot)
  );
}
export function deliveryDate(day, now = Date.now()) {
  const today = istToday(now);
  const date = new Date(`${today}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + day);
  const result = date.toISOString().slice(0, 10);
  return validateDeliveryDate(result, now) ? null : result;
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
async function decide(c, text, now) {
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

  const addr = address(text);
  if (addr) {
    for (const [k, v] of Object.entries(addr)) if (v) c.draft[k] = v;
    return addressReply(c);
  }
  const time = when(text, now, c.offeredOptions);
  if (time.dateError) {
    if (time.slot) c.draft.slot = time.slot;
    return invalidDateReply(c, time.dateError, now);
  }
  if (time.option) {
    const selected = c.offeredOptions[time.option - 1];
    c.draft.date = selected.date;
    c.draft.day = selected.day;
    c.offeredOptions = [];
    c.pending = null;
    c.awaitingScheduleChange = false;
    return slotReply(c, now);
  }
  if (time.date || time.slot) {
    if (time.date) {
      c.draft.date = time.date;
      c.draft.day = time.day;
      c.offeredOptions = [];
      c.pending = null;
      c.awaitingScheduleChange = false;
    }
    if (time.slot) {
      c.draft.slot = time.slot;
      c.pending = null;
      c.awaitingScheduleChange = false;
    }
    return slotReply(c, now);
  }
  if (is('prepaid', text)) return propose(c, 'payment-mode', { mode: 'prepaid' }, 'prepaid (UPI)');
  if (is('rto', text)) return propose(c, 'rto', { reason: 'Customer declined on chat' }, 'RETURN / CANCEL');
  if (c.pending && is('yes', text)) return commit(c, c.pending.action, c.pending.body);
  if (c.pending && is('no', text)) {
    if (c.pending.action === 'reattempt') {
      c.pending = null;
      c.awaitingScheduleChange = true;
      return say(c.lang, 'change_question');
    }
    c.pending = null;
    c.draft = {};
    return needsReattempt(c) ? dateOptionsReply(c, now) : say(c.lang, c.ndr.reason_code);
  }
  if (c.awaitingScheduleChange) return say(c.lang, 'change_question');
  if (needsReattempt(c)) return slotReply(c, now);
  if (++c.misses >= 3) { c.state = 'handoff'; return say(c.lang, 'team'); }
  return say(c.lang, c.ndr.reason_code);
}
export function receive(c, text, now = Date.now()) {
  const run = async () => {
    if (c.state === 'optout') return [];
    clearTimeout(c.timer);
    c.messages.push({ from: 'customer', text });
    c.messageTimestamps.push(new Date().toISOString());
    c.lang = language(text, c.lang);
    if (c.state === 'human') {
      log(c, 'customer_message');
      persist(c);
      return [];
    }
    const reply = await decide(c, text, now);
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
  if (c.state !== 'human') c.prev_state = c.state;
  c.state = 'human';
  log(c, 'takeover');
  persist(c);
}

export function handBack(c) {
  if (c.state === 'optout' || c.state === 'closed') {
    throw Object.assign(new Error('conversation cannot be handed back'), { status: 409 });
  }
  if (c.state !== 'human' || !c.prev_state) {
    throw Object.assign(new Error('conversation was not taken over'), { status: 409 });
  }
  c.state = 'open';
  c.pending = null;
  log(c, 'handback');
  arm(c);
  persist(c);
}

export function humanReply(c, text) {
  if (c.state === 'optout' || c.state === 'closed' || c.state !== 'human') {
    throw Object.assign(new Error('Conversation is not assigned to a human'), { status: 409 });
  }
  const message = { from: 'human', text };
  c.messages.push(message);
  c.messageTimestamps.push(new Date().toISOString());
  log(c, 'human_reply');
  persist(c);
  return message;
}

for (const record of loadConversations()) {
  const startedAt = record.timeline.find(event => event.type === 'started')?.at
    || new Date().toISOString();
  const messageTimestamps = Array.isArray(record.data.messageTimestamps)
    ? record.data.messageTimestamps
    : Array.from({ length: record.data.messages?.length || 0 }, () => startedAt);
  const c = {
    ...record.data, messageTimestamps, tms: new TMS(record.data.tmsKey), timeline: record.timeline
  };
  conversations.set(c.id, c);
  if (c.state === 'open') arm(c);
}
