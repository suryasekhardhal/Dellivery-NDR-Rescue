import { createHmac, randomUUID } from 'node:crypto';
import { TMS, idempotencyKey } from './tms.js';
import {
  is, isAnyChoice, isAnyTime, scheduleQuestion, language, when, address, dateOptions, istToday,
  validateDeliveryDate
} from './nlu.js';
import { say, formatSchedule } from './text.js';
import { getBrandConfig } from './brands.js';
import {
  appendTimelineEvent, loadConversations, loadOptOutHashes, saveConversation,
  findConversationIdByNdrId, recordOutboundMessage, recordTmsWrite, saveIdempotencyKey,
  saveOptOutHash, updateIdempotencyStatus
} from './store.js';
import { safeErrorSummary, sanitizeLogData } from './safety.js';

export const conversations = new Map();
const optedOut = new Set(loadOptOutHashes());
const startingCustomers = new Map();
const optOutScope = () => process.env.OPTOUT_SCOPE || 'shipment';
const reminderMs = Number(process.env.REMINDER_MS) || 30 * 60_000;
const optOutHash = (key, phone) => createHmac('sha256', String(key))
  .update(String(phone))
  .digest('hex');
const customerHash = c => optOutHash(c.tmsKey, c.ndr.customer.phone);
const terminalStates = new Set(['done', 'closed', 'handoff', 'optout']);
const activeStates = new Set(['open', 'human']);
const reattemptReasons = new Set([
  'CUSTOMER_NOT_REACHABLE',
  'COD_NOT_READY',
  'FUTURE_DELIVERY_REQUESTED'
]);
const needsReattempt = c => reattemptReasons.has(c.ndr.reason_code);
const persist = c => {
  const { tms, timer, queue, timeline, brandConfig, ...data } = c;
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

function markRecognized(c) {
  c.misses = 0;
  c.questionRepeatCount = 0;
}

function handoff(c) {
  c.state = 'handoff';
  c.pending = null;
  c.awaitingScheduleChange = false;
  log(c, 'handoff', { why: 'no reply' });
  return say(c.lang, 'team', {}, c.brandConfig.tone);
}

function rejectDisallowedAction(c, action) {
  const configuredAction = action === 'payment-mode' ? 'prepaid' : action;
  if (c.brandConfig.allowed_actions.includes(configuredAction)) return null;
  clearTimeout(c.timer);
  c.timer = null;
  c.state = 'handoff';
  c.pending = null;
  c.awaitingScheduleChange = false;
  log(c, 'handoff', { why: 'brand action not allowed', action: configuredAction });
  return say(c.lang, 'action_unavailable');
}

function askQuestion(c, state, message) {
  const count = c.lastQuestionState === state ? (c.questionRepeatCount || 0) + 1 : 1;
  if (count > 2) return handoff(c);
  c.lastQuestionState = state;
  c.questionState = state;
  c.questionRepeatCount = count;
  return message;
}

function unrecognizedAnswer(c, now) {
  if (++c.misses >= 2) return handoff(c);
  if (c.awaitingScheduleChange) {
    if (c.questionState === 'revision_day') return revisionDayReply(c, now);
    if (c.questionState === 'revision_time') return revisionTimeReply(c);
    return revisionReply(c, now);
  }
  if (c.pending) {
    return askQuestion(
      c,
      'confirmation',
      say(c.lang, 'confirm', { x: c.pending.summary }, c.brandConfig.tone)
    );
  }
  if (c.questionState === 'slot') {
    return askQuestion(c, 'slot', say(c.lang, 'slot_question'));
  }
  if (c.questionState === 'day') return dateOptionsReply(c, now);
  return say(c.lang, c.ndr.reason_code);
}

function send(c, ...texts) {
  texts.forEach(text => {
    c.messages.push({ from: 'agent', text });
    c.messageTimestamps.push(new Date().toISOString());
    recordOutboundMessage(c.id);
  });
  return texts.map(text => ({ text }));
}
export function conversationMessages(c) {
  const fallbackAt = c.timeline.find(event => event.type === 'started')?.at
    || c.timeline.find(event => event.type === 'optout_before_contact')?.at
    || new Date().toISOString();
  if (c.optoutBeforeContact && c.messages.length === 0) {
    return [{ from: 'system', text: 'This customer has opted out of messages.', at: fallbackAt }];
  }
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
function dateOptionsText(c, now, template = 'date_options') {
  return `${say(c.lang, template)}\n${optionList(c, now)}`;
}
function dateOptionsReply(c, now, template = 'date_options') {
  return askQuestion(c, 'day', dateOptionsText(c, now, template));
}
function revisionReply(c, now, template = 'date_options') {
  return askQuestion(
    c, 'revision',
    `${dateOptionsText(c, now, template)}\n${say(c.lang, 'revision_hint')}`
  );
}
function revisionDayReply(c, now) {
  return askQuestion(c, 'revision_day', dateOptionsText(c, now));
}
function revisionTimeReply(c) {
  return askQuestion(c, 'revision_time', say(c.lang, 'slot_question'));
}
function invalidDateReply(c, error, now) {
  delete c.draft.date;
  delete c.draft.day;
  c.pending = null;
  const template = error === 'sunday' ? 'date_invalid_sunday'
    : error === 'outside' ? 'date_invalid_range' : 'date_invalid';
  return dateOptionsReply(c, now, template);
}
function arm(c) {
  clearTimeout(c.timer);
  c.timer = null;
  if (c.state !== 'open') return;
  c.timer = setTimeout(() => {
    c.timer = null;
    if ((c.remindersSent || 0) >= c.brandConfig.max_reminders) {
      c.state = 'handoff';
      log(c, 'handoff', { why: 'no reply' });
      persist(c);
      void advanceQueue(customerHash(c));
      return;
    }
    c.remindersSent = (c.remindersSent || 0) + 1;
    send(c, say(c.lang, 'reminder'));
    log(c, 'reminder');
    persist(c);
    arm(c);
  }, reminderMs).unref();
}

function startConversation(c, now = Date.now()) {
  c.state = 'open';
  delete c.queuedAt;
  log(c, 'started', { reason: c.ndr.reason_code });
  const greeting = say(c.lang, 'hi', {
    brand: c.ndr.brand,
    greeting_name: c.brandConfig.greeting_name
  }, c.brandConfig.tone);
  const opening = `${greeting} ${say(c.lang, c.ndr.reason_code)}`;
  const messages = c.addressCollecting
    ? send(c, greeting, askAddressField(c, 'line1'))
    : needsReattempt(c)
      ? send(c, opening, dateOptionsReply(c, now))
      : send(c, opening);
  persist(c);
  arm(c);
  return messages;
}

function isSameCustomer(c, hash) {
  return customerHash(c) === hash;
}

async function startQueued(c) {
  const hash = customerHash(c);
  if (c.state !== 'queued') return [];
  const inProgress = startingCustomers.get(hash);
  if (inProgress) return inProgress;
  let shouldAdvance = false;
  const opening = (async () => {
    const shipment = await c.tms.shipment(c.ndr.awb);
    if (c.state !== 'queued') {
      shouldAdvance = c.state === 'optout';
      return [];
    }
    if (shipment.opted_out === true
      || (optOutScope() === 'customer' && optedOut.has(hash))) {
      c.state = 'optout';
      c.optoutBeforeContact = true;
      log(c, 'optout_before_contact', {
        trigger: shipment.opted_out === true ? 'TMS shipment opted_out' : 'customer opt-out record'
      });
      persist(c);
      shouldAdvance = true;
      return [];
    }
    return startConversation(c);
  })();
  startingCustomers.set(hash, opening);
  try {
    return await opening;
  } finally {
    if (startingCustomers.get(hash) === opening) startingCustomers.delete(hash);
    if (shouldAdvance) void advanceQueue(hash);
  }
}

async function advanceQueue(hash) {
  const customerConversations = [...conversations.values()].filter(c => isSameCustomer(c, hash));
  if (optOutScope() === 'customer' && optedOut.has(hash)) {
    for (const queued of customerConversations.filter(c => c.state === 'queued')) {
      clearTimeout(queued.timer);
      queued.timer = null;
      queued.state = 'optout';
      queued.optoutBeforeContact = true;
      log(queued, 'optout', { trigger: 'customer opt-out record' });
      persist(queued);
    }
    return;
  }
  if (customerConversations.some(c => activeStates.has(c.state))) return;
  if (startingCustomers.has(hash)) return;
  const next = customerConversations
    .filter(c => c.state === 'queued')
    .sort((a, b) => (a.queuedAt || '').localeCompare(b.queuedAt || ''))[0];
  if (next) {
    try {
      await startQueued(next);
    } catch (error) {
      log(next, 'queue_start_failed', { error: safeErrorSummary(error) });
      persist(next);
    }
  }
}

async function writeTmsOptOut(c) {
  const action = 'opt-out';
  const body = {};
  const key = idempotencyKey(c.ndr, action, body);
  saveIdempotencyKey(key, c.ndr.ndr_id, action, body);
  try {
    await c.tms.write(c.ndr, action, body);
  } catch (error) {
    updateIdempotencyStatus(key, 'failed');
    log(c, 'optout_write_failed', { error: safeErrorSummary(error) });
    return;
  }
  recordTmsWrite(c.id, key);
}

async function optOut(c) {
  const hash = customerHash(c);
  const customerScope = optOutScope() === 'customer';
  if (customerScope) {
    optedOut.add(hash);
    saveOptOutHash(hash);
  }

  const affected = customerScope
    ? [...conversations.values()].filter(other =>
      other.id !== c.id
      && isSameCustomer(other, hash)
      && ['open', 'human', 'handoff', 'queued'].includes(other.state)
    )
    : [];
  for (const [conversation, trigger] of [
    [c, 'customer STOP'],
    ...affected.map(other => [other, `opted out via ${c.ndr.awb}`])
  ]) {
    clearTimeout(conversation.timer);
    conversation.timer = null;
    conversation.state = 'optout';
    conversation.pending = null;
    conversation.optoutBeforeContact ||= !conversation.messages.some(message => message.from === 'agent');
    log(conversation, 'optout', { trigger });
    persist(conversation);
  }
  for (const conversation of [c, ...affected]) await writeTmsOptOut(conversation);
}

export async function start(awb, key, now = Date.now()) {
  const ndr = await new TMS(key).ndr(awb);
  if (!ndr) throw Object.assign(new Error('NDR not found'), { status: 404 });
  return startNdr(ndr, key, now, true);
}
export async function startNdr(ndr, key, now = Date.now(), forceStart = false) {
  if (!ndr?.ndr_id || !ndr?.awb || !ndr?.customer) {
    throw Object.assign(new Error('Invalid NDR'), { status: 400 });
  }
  const existingId = findConversationIdByNdrId(ndr.ndr_id);
  if (existingId) {
    const existing = conversations.get(existingId);
    if (forceStart && existing?.state === 'queued') {
      const hash = customerHash(existing);
      if (optOutScope() === 'customer' && optedOut.has(hash)) {
        existing.state = 'optout';
        existing.optoutBeforeContact = true;
        log(existing, 'optout', { trigger: 'customer opt-out record' });
        persist(existing);
        return { conversation_id: existingId, messages: [] };
      }
      return { conversation_id: existingId, messages: await startQueued(existing) };
    }
    return { conversation_id: existingId, messages: [] };
  }
  const tms = new TMS(key);
  const shipment = await tms.shipment(ndr.awb);
  const hash = optOutHash(key, ndr.customer.phone);
  const customerBlocked = optOutScope() === 'customer' && optedOut.has(hash);
  const isOptedOut = shipment.opted_out === true || customerBlocked;
  const queuedBehind = !forceStart && !isOptedOut && [...conversations.values()].some(c =>
    isSameCustomer(c, hash) && (activeStates.has(c.state) || c.state === 'queued')
  );
  const brandConfig = getBrandConfig(ndr.brand);
  const requestedLanguage = ['hi', 'ta', 'hinglish'].includes(ndr.customer.preferred_language)
    ? ndr.customer.preferred_language
    : 'en';
  const lang = brandConfig.languages.includes(requestedLanguage)
    ? requestedLanguage
    : brandConfig.languages[0];
  const c = {
    id: randomUUID(), tms, tmsKey: key, ndr, lang, brandConfig, remindersSent: 0,
    state: isOptedOut ? 'optout' : queuedBehind ? 'queued' : 'open',
    optoutBeforeContact: isOptedOut,
    ...(queuedBehind && { queuedAt: new Date().toISOString() }),
    draft: {},
    misses: 0,
    messages: [],
    messageTimestamps: [],
    timeline: [],
    addressCollecting: ndr.reason_code === 'ADDRESS_ISSUE',
    addressQuestionCounts: {}
  };
  try {
    persist(c);
  } catch (e) {
    const duplicateId = findConversationIdByNdrId(ndr.ndr_id);
    if (duplicateId) return { conversation_id: duplicateId, messages: [] };
    throw e;
  }
  conversations.set(c.id, c);
  if (isOptedOut) {
    log(c, 'optout_before_contact', {
      trigger: shipment.opted_out === true ? 'TMS shipment opted_out' : 'customer opt-out record'
    });
    persist(c);
    return { conversation_id: c.id, messages: [] };
  }
  if (queuedBehind) {
    log(c, 'queued');
    persist(c);
    return { conversation_id: c.id, messages: [] };
  }
  return { conversation_id: c.id, messages: startConversation(c, now) };
}
async function commit(c, action, body, state = 'done') {
  const unavailable = rejectDisallowedAction(c, action);
  if (unavailable) return unavailable;
  const key = idempotencyKey(c.ndr, action, body);
  saveIdempotencyKey(key, c.ndr.ndr_id, action, body);
  try {
    await c.tms.write(c.ndr, action, body);
  } catch (e) {
    updateIdempotencyStatus(key, 'failed');
    c.state = 'handoff'; log(c, 'write_failed', { action, error: safeErrorSummary(e) });
    return say(c.lang, 'team', {}, c.brandConfig.tone);
  }
  recordTmsWrite(c.id, key);
  c.state = state; log(c, 'write', { action });
  return say(c.lang, state === 'optout' ? 'optout' : 'done', {}, c.brandConfig.tone);
}
function propose(c, action, body, summary) {
  const unavailable = rejectDisallowedAction(c, action);
  if (unavailable) return unavailable;
  c.pending = { action, body, summary };
  markRecognized(c);
  return askQuestion(
    c,
    'confirmation',
    say(c.lang, 'confirm', { x: summary }, c.brandConfig.tone)
  );
}
function slotReply(c, now) {
  const date = c.draft.date || (c.draft.day === undefined ? undefined : deliveryDate(c.draft.day, now));
  if (!date) return dateOptionsReply(c, now);
  const dateError = validateDeliveryDate(date, now);
  if (dateError) return invalidDateReply(c, dateError, now);
  c.draft.date = date;
  if (!c.draft.slot) return askQuestion(c, 'slot', say(c.lang, 'slot_question'));
  const { slot } = c.draft;
  c.awaitingScheduleChange = false;
  return propose(
    c,
    'reattempt',
    { date, slot, note: 'Confirmed by customer on chat' },
    formatSchedule(c.lang, date, slot)
  );
}
function reviseSchedule(c, text, now) {
  const requested = scheduleQuestion(text);
  if (requested) {
    c.misses = 0;
    c.revisionAsk = requested;
    return requested === 'day' ? revisionDayReply(c, now) : revisionTimeReply(c);
  }

  const baseline = c.revision || {
    date: c.draft.date,
    day: c.draft.day,
    slot: c.draft.slot
  };
  let answer;
  if (isAnyChoice(text) && c.revisionAsk === 'day') {
    const firstOption = c.offeredOptions?.[0];
    answer = firstOption ? { option: 1 } : {};
  } else {
    answer = when(text, now, c.offeredOptions);
  }
  if (answer.dateError) {
    return revisionReply(
      c,
      now,
      answer.dateError === 'sunday' ? 'date_invalid_sunday'
        : answer.dateError === 'outside' ? 'date_invalid_range' : 'date_invalid'
    );
  }
  const option = answer.option ? c.offeredOptions[answer.option - 1] : undefined;
  const newDate = option?.date || answer.date;
  const newDay = option?.day ?? answer.day;
  const newSlot = isAnyChoice(text) && c.revisionAsk !== 'day'
    ? 'afternoon'
    : answer.slot;
  if (!newDate && !newSlot) return unrecognizedAnswer(c, now);

  markRecognized(c);
  c.draft = {
    date: newDate || baseline.date,
    day: newDate ? newDay : baseline.day,
    slot: newSlot || baseline.slot
  };
  c.pending = null;
  c.awaitingScheduleChange = false;
  c.revision = null;
  c.revisionAsk = null;
  c.offeredOptions = [];
  return slotReply(c, now);
}
export function deliveryDate(day, now = Date.now()) {
  const today = istToday(now);
  const date = new Date(`${today}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + day);
  const result = date.toISOString().slice(0, 10);
  return validateDeliveryDate(result, now) ? null : result;
}
function missingAddressField(c) {
  if (!/\d/.test(c.draft.line1 || '')) return 'line1';
  if (!c.draft.landmark) return 'landmark';
  if (!c.draft.pincode) return 'pincode';
  return null;
}

function countAddressQuestion(c, field) {
  c.addressQuestionCounts ||= {};
  c.addressQuestionCounts[field] = (c.addressQuestionCounts[field] || 0) + 1;
  return c.addressQuestionCounts[field] <= 2;
}

function askAddressField(c, field) {
  if (!countAddressQuestion(c, field)) return handoff(c);
  c.addressField = field;
  return say(c.lang, `address_missing_${field}`);
}

function isUnclearAddressText(text) {
  const normalized = String(text).normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return !normalized
    || /^(?:nonsense|blah+(?: blah+)*|idk|i don t know|dont know|no idea|not sure|nothing|pata nahi|kuch nahi|पता नहीं|समझ नहीं|தெரியாது)$/iu.test(normalized);
}

async function addressReply(c) {
  if (c.draft.pincode && !c.addressPincodeValidated) {
    let served = c.draft.pincode.length === 6;
    if (served) {
      try {
        served = (await c.tms.request('GET', `/v1/pincodes/${c.draft.pincode}`))
          .serviceable !== false;
      } catch (error) {
        if (error.status !== 404 && error.status !== 400) throw error;
        served = false;
      }
    }
    if (!served) {
      const rejectedPincode = c.draft.pincode;
      delete c.draft.pincode;
      c.addressPincodeValidated = false;
      c.addressPincodeFailures = (c.addressPincodeFailures || 0) + 1;
      if (c.addressPincodeFailures >= 2 || !countAddressQuestion(c, 'pincode')) {
        return handoff(c);
      }
      c.addressField = 'pincode';
      return say(c.lang, 'pincode_not_served', { pincode: rejectedPincode });
    }
    c.addressPincodeValidated = true;
  }

  const missing = missingAddressField(c);
  if (missing) return askAddressField(c, missing);

  c.addressCollecting = false;
  c.addressField = null;
  c.addressUnclearCount = 0;
  const { line1, landmark, pincode } = c.draft;
  const body = { line1, landmark, city: c.ndr.address.city, pincode };
  return propose(c, 'address', body, `${line1}, ${landmark}, ${body.city} ${pincode}`);
}

async function collectAddress(c, text, parsed) {
  if (isUnclearAddressText(text)) parsed = null;
  let acceptedPart = false;
  if (parsed?.line1) {
    c.draft.line1 = parsed.line1;
    acceptedPart = true;
  }
  if (parsed?.landmark) {
    c.draft.landmark = parsed.landmark;
    acceptedPart = true;
  }
  if (parsed?.pincode) {
    c.draft.pincode = parsed.pincode;
    c.addressPincodeValidated = false;
    acceptedPart = true;
  }
  if (!acceptedPart) {
    c.addressUnclearCount = (c.addressUnclearCount || 0) + 1;
    if (c.addressUnclearCount >= 2) return handoff(c);
    return askAddressField(c, c.addressField || missingAddressField(c) || 'line1');
  }
  c.addressUnclearCount = 0;
  markRecognized(c);
  return addressReply(c);
}
async function decide(c, text, now) {
  if (c.state !== 'open') return say(c.lang, 'team', {}, c.brandConfig.tone);
  if (c.awaitingScheduleChange) return reviseSchedule(c, text, now);
  const requestedQuestion = scheduleQuestion(text);
  if (!c.pending && needsReattempt(c) && requestedQuestion) {
    c.misses = 0;
    return requestedQuestion === 'day'
      ? dateOptionsReply(c, now)
      : askQuestion(c, 'slot', say(c.lang, 'slot_question'));
  }
  if (c.questionState === 'day' && isAnyChoice(text) && !isAnyTime(text)
    && c.offeredOptions?.length) {
    const firstOption = c.offeredOptions[0];
    c.draft.date = firstOption.date;
    c.draft.day = firstOption.day;
    c.offeredOptions = [];
    markRecognized(c);
    return slotReply(c, now);
  }
  if (is('abuse', text)) {
    markRecognized(c);
    c.state = 'closed';
    return say(c.lang, 'bye', {}, c.brandConfig.tone);
  }
  if (is('promise', text)) { markRecognized(c); return say(c.lang, 'promise'); }
  if (is('offtopic', text)) { markRecognized(c); return say(c.lang, 'offtopic'); }
  const parsedAddress = address(text, c.addressField);
  const addressIntent = /\b(?:address|house|flat|plot|street|road|landmark|pincode|pin\s*code|near)\b|ke paas|के पास|அருகில்/i.test(text)
    || Boolean(parsedAddress?.line1 && parsedAddress?.landmark && parsedAddress?.pincode);
  if (c.addressCollecting || (addressIntent && parsedAddress)) {
    c.addressCollecting = true;
    return collectAddress(c, text, parsedAddress);
  }
  const time = when(text, now, c.offeredOptions);
  if (time.dateError) {
    c.misses = 0;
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
    markRecognized(c);
    return slotReply(c, now);
  }
  if (time.date || time.slot) {
    markRecognized(c);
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
  if (c.pending && is('yes', text)) {
    markRecognized(c);
    return commit(c, c.pending.action, c.pending.body);
  }
  if (c.pending && is('no', text)) {
    markRecognized(c);
    if (c.pending.action === 'reattempt') {
      c.revision = {
        date: c.pending.body.date || c.draft.date,
        day: c.draft.day,
        slot: c.pending.body.slot || c.draft.slot
      };
      c.draft = {};
      c.pending = null;
      c.awaitingScheduleChange = true;
      c.revisionAsk = 'time';
      return revisionReply(c, now);
    }
    c.pending = null;
    c.draft = {};
    return needsReattempt(c) ? dateOptionsReply(c, now) : say(c.lang, c.ndr.reason_code);
  }
  if (c.pending || ['day', 'slot'].includes(c.questionState)) {
    return unrecognizedAnswer(c, now);
  }
  if (needsReattempt(c)) return unrecognizedAnswer(c, now);
  if (++c.misses >= 2) return handoff(c);
  return askQuestion(c, 'reason', say(c.lang, c.ndr.reason_code));
}
export function receive(c, text, now = Date.now()) {
  const run = async () => {
    if (c.state === 'optout') return [];
    if (c.state === 'queued' && !is('optout', text)) return [];
    clearTimeout(c.timer);
    c.messages.push({ from: 'customer', text });
    c.messageTimestamps.push(new Date().toISOString());
    const detectedLanguage = language(text, c.lang);
    c.lang = c.brandConfig.languages.includes(detectedLanguage)
      ? detectedLanguage
      : c.brandConfig.languages[0];
    if (is('optout', text)) {
      await optOut(c);
      log(c, 'turn', { state: c.state });
      const messages = send(c, say(c.lang, 'optout', {}, c.brandConfig.tone));
      persist(c);
      await advanceQueue(customerHash(c));
      return messages;
    }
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
    if (terminalStates.has(c.state)) await advanceQueue(customerHash(c));
    return messages;
  };
  return (c.queue = (c.queue || Promise.resolve()).catch(() => {}).then(run));
}

export function takeOver(c) {
  if (c.state === 'optout' || c.state === 'queued') {
    throw Object.assign(new Error('conversation cannot be assigned in its current state'), { status: 409 });
  }
  clearTimeout(c.timer);
  if (c.state !== 'human') c.prev_state = c.state;
  c.state = 'human';
  log(c, 'takeover');
  persist(c);
}

export function handBack(c) {
  if (c.state === 'optout' || c.prev_state === 'optout') {
    throw Object.assign(new Error('conversation cannot be handed back'), { status: 409 });
  }
  if (c.state !== 'human' || !c.prev_state) {
    throw Object.assign(new Error('conversation was not taken over'), { status: 409 });
  }
  c.state = c.prev_state;
  c.prev_state = null;
  c.pending = null;
  log(c, 'handback');
  if (c.state === 'open') arm(c);
  persist(c);
}

export function humanReply(c, text) {
  if (c.optoutBeforeContact || c.state === 'optout' || c.state === 'closed' || c.state !== 'human') {
    throw Object.assign(new Error('Conversation is not assigned to a human'), { status: 409 });
  }
  const message = { from: 'human', text };
  c.messages.push(message);
  c.messageTimestamps.push(new Date().toISOString());
  recordOutboundMessage(c.id);
  log(c, 'human_reply');
  persist(c);
  return message;
}

const queuedCustomerHashes = new Set();
for (const record of loadConversations()) {
  const brandConfig = getBrandConfig(record.data.ndr.brand);
  const startedAt = record.timeline.find(event => event.type === 'started')?.at
    || new Date().toISOString();
  const messageTimestamps = Array.isArray(record.data.messageTimestamps)
    ? record.data.messageTimestamps
    : Array.from({ length: record.data.messages?.length || 0 }, () => startedAt);
  const c = {
    ...record.data,
    messageTimestamps,
    brandConfig,
    lang: brandConfig.languages.includes(record.data.lang)
      ? record.data.lang
      : brandConfig.languages[0],
    remindersSent: record.data.remindersSent
      ?? record.timeline.filter(event => event.type === 'reminder').length,
    tms: new TMS(record.data.tmsKey),
    timeline: record.timeline
  };
  conversations.set(c.id, c);
  if (c.state === 'open') arm(c);
  if (c.state === 'queued') queuedCustomerHashes.add(customerHash(c));
}
for (const hash of queuedCustomerHashes) void advanceQueue(hash);
