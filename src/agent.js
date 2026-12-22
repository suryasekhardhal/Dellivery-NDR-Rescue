import { createHash, randomUUID } from 'node:crypto';
import { TMS } from './tms.js';
import { is, language, when, address } from './nlu.js';
import { say } from './text.js';

export const conversations = new Map();
const optedOut = new Set(); // hashed phone numbers
const hash = s => createHash('sha256').update(String(s)).digest('hex');
const log = (c, type, data) => c.timeline.push({ at: new Date().toISOString(), type, ...data });

function send(c, ...texts) {
  texts.forEach(text => c.messages.push({ from: 'agent', text }));
  return texts.map(text => ({ text }));
}
function arm(c, reminded = false) {
  clearTimeout(c.timer);
  if (c.state !== 'open') return;
  c.timer = setTimeout(() => {
    if (reminded) { c.state = 'handoff'; return log(c, 'handoff', { why: 'no reply' }); }
    send(c, say(c.lang, 'reminder')); log(c, 'reminder'); arm(c, true);
  }, +process.env.REMINDER_MS || 30 * 60_000).unref();
}
export async function start(awb, key) {
  const tms = new TMS(key), ndr = await tms.ndr(awb);
  if (!ndr) throw Object.assign(new Error('NDR not found'), { status: 404 });
  const lang = ['hi', 'ta'].includes(ndr.customer.preferred_language) ? ndr.customer.preferred_language : 'en';
  const c = { id: randomUUID(), tms, ndr, lang, state: 'open', draft: {}, misses: 0, messages: [], timeline: [] };
  conversations.set(c.id, c);
  if (optedOut.has(hash(ndr.customer.phone))) { c.state = 'optout'; return { conversation_id: c.id, messages: [] }; }
  log(c, 'started', { reason: ndr.reason_code });
  const messages = send(c, `${say(lang, 'hi', { brand: ndr.brand })} ${say(lang, ndr.reason_code)}`);
  arm(c);
  return { conversation_id: c.id, messages };
}
async function commit(c, action, body, state = 'done') {
  try {
    await c.tms.write(c.ndr, action, body);
    c.state = state; log(c, 'write', { action });
    return say(c.lang, state === 'optout' ? 'optout' : 'done');
  } catch (e) {
    c.state = 'handoff'; log(c, 'write_failed', { action, error: e.message });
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
  const d = new Date(Date.now() + 5.5 * 3600_000); // IST
  d.setUTCDate(d.getUTCDate() + day);
  if (d.getUTCDay() === 0) { c.draft = { slot }; c.pending = null; return say(c.lang, 'date'); }
  const date = d.toISOString().slice(0, 10);
  return propose(c, 'reattempt', { date, slot, note: 'Confirmed by customer on chat' }, `${date} ${slot}`);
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
    optedOut.add(hash(c.ndr.customer.phone));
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
    if (c.state === 'human') return [];
    const reply = await decide(c, text);
    log(c, 'turn', { state: c.state, proposed: c.pending?.action });
    arm(c);
    return send(c, reply);
  };
  return (c.queue = (c.queue || Promise.resolve()).catch(() => {}).then(run));
}
