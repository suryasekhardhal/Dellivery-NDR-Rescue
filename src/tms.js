import { createHash, randomUUID } from 'node:crypto';
const BASE = process.env.TMS_URL || 'https://d2fx6o52qv8n2b.cloudfront.net';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const windows = new Map();

function throttle(key, priority = 0) {
  const state = windows.get(key) || {
    times: [], waiters: [], sequence: 0, timer: null
  };
  windows.set(key, state);
  return new Promise(resolve => {
    state.waiters.push({ resolve, priority, sequence: state.sequence++ });
    state.waiters.sort((a, b) => b.priority - a.priority || a.sequence - b.sequence);
    drain(key, state);
  });
}

function drain(key, state) {
  while (state.times.length && Date.now() - state.times[0] > 60_000) state.times.shift();
  while (state.waiters.length && state.times.length < 30) {
    state.times.push(Date.now());
    state.waiters.shift().resolve();
  }
  if (state.waiters.length && !state.timer) {
    state.timer = setTimeout(() => {
      state.timer = null;
      drain(key, state);
    }, Math.max(1, 60_001 - (Date.now() - state.times[0])));
  }
}

export class TMS {
  constructor(key) { this.key = key; }
  async request(method, path, body, idem, priority = 'normal') {
    let last;
    for (let i = 0; i < 6; i++) {
      await throttle(this.key, priority === 'high' ? 1 : 0);
      try {
        const res = await fetch(BASE + path, {
          method,
          headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json',
            ...(idem && { 'idempotency-key': idem }) },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(8000)
        });
        if (res.ok) return await res.json();
        last = Object.assign(new Error(`TMS ${res.status}`), { status: res.status });
        if (res.status === 429) { await sleep((+res.headers.get('retry-after') || 2) * 1000); continue; }
        if (res.status < 500) throw last;
      } catch (e) {
        if (e.status && e.status < 500) throw e;
        last = e; // timeout or lost response: retry with the SAME idempotency key
      }
      await sleep(300 * 2 ** i + Math.random() * 200);
    }
    throw last;
  }
  write(ndr, action, body) {
    const idem = idempotencyKey(ndr, action, body);
    return this.request('POST', `/v1/shipments/${ndr.awb}/${action}`, body, idem, 'high');
  }
  createSandboxNdr(reason_code, language) {
    return this.request(
      'POST',
      '/v1/sandbox/ndr',
      { reason_code, language },
      randomUUID()
    );
  }
  async ndr(awb) {
    const r = await this.request('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    const list = Array.isArray(r) ? r : r.data || r.items || r.events || r.ndrs || [r];
    return list.find(n => n.awb === awb);
  }
  async shipment(awb) {
    const result = await this.request('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
    return result.data?.shipment || result.shipment || result.data || result;
  }
  async *openNdrs() {
    for (let page = 1; page; ) {
      const r = await this.request('GET', `/v1/ndr?status=open&page=${page}&per_page=50`);
      yield* r.data || r.items || r.events || r.ndrs || [];
      page = r.next_page;
    }
  }
}

export function idempotencyKey(ndr, action, body) {
  return createHash('sha256')
    .update(JSON.stringify([ndr.awb, ndr.ndr_id, action, body]))
    .digest('hex');
}
