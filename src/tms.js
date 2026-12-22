import { createHash } from 'node:crypto';
const BASE = process.env.TMS_URL || 'https://d2fx6o52qv8n2b.cloudfront.net';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const windows = new Map(); // api key -> recent request times

async function throttle(key) {
  const w = windows.get(key) || windows.set(key, []).get(key);
  for (;;) {
    while (w.length && Date.now() - w[0] > 60_000) w.shift();
    if (w.length < 30) return w.push(Date.now());
    await sleep(60_050 - (Date.now() - w[0]));
  }
}

export class TMS {
  constructor(key) { this.key = key; }
  async request(method, path, body, idem) {
    let last;
    for (let i = 0; i < 6; i++) {
      await throttle(this.key);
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
    return this.request('POST', `/v1/shipments/${ndr.awb}/${action}`, body, idem);
  }
  async ndr(awb) {
    const r = await this.request('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    const list = Array.isArray(r) ? r : r.data || r.items || r.events || r.ndrs || [r];
    return list.find(n => n.awb === awb);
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
