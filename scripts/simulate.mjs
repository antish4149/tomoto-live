// Load simulator. Usage: BASE_URL=https://your-app npm run simulate
import { createHmac, randomUUID } from 'node:crypto';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';
const RIDERS = Number(process.env.RIDERS ?? 100);
const ORDERS = Number(process.env.ORDERS ?? 200);
const SPREAD_MS = Number(process.env.SPREAD_SECONDS ?? 120) * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let errors = 0;

async function call(path, { token, body, raw, method, headers = {} } = {}) {
  const payload = raw ?? (body && JSON.stringify(body));
  try {
    const res = await fetch(BASE + path, {
      method: method ?? (payload ? 'POST' : 'GET'),
      headers: { ...(payload ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: payload, signal: AbortSignal.timeout(20_000),
    });
    const json = await res.json();
    if (!res.ok) errors++;
    return res.ok ? json : null;
  } catch { errors++; return null; }
}

// a random area per run, so riders from earlier runs do not interfere
const near = { lat: Math.random() * 100 - 50, lng: Math.random() * 300 - 150 };
const actors = await call('/api/eval/actors', { body: {
  riders: RIDERS, restaurants: 10, customers: 50, near, rider_capacity: 2 } });
if (!actors) { console.error('Could not create actors. Is ENABLE_EVAL_HOOKS=true?'); process.exit(1); }

const readyAt = new Map(), assignedTo = new Map(), delivered = new Set();
const latencies = [];
let doubles = 0, overCapacity = 0, done = false;

async function rider(r) {
  const active = new Set();
  let lastPing = 0, pos = { ...near };
  const deliver = async (orderId) => {
    for (const status of ['PICKED_UP', 'DELIVERED']) {
      await sleep(3000 + Math.random() * 3000);
      // drop it from the local count before the server frees the slot
      if (status === 'DELIVERED') active.delete(orderId);
      const res = await call(`/api/orders/${orderId}/status`, { token: r.token, body: { status } });
      if (res && status === 'DELIVERED') delivered.add(orderId);
    }
  };
  await sleep(Math.random() * 2000);
  while (!done) {
    if (Date.now() - lastPing >= 5000) {
      lastPing = Date.now();
      pos = { lat: pos.lat + (Math.random() - 0.5) * 0.001, lng: pos.lng + (Math.random() - 0.5) * 0.001 };
      await call(`/api/riders/${r.id}/location`, { token: r.token, body: pos });
    }
    const res = await call(`/api/riders/${r.id}/offers`, { token: r.token });
    for (const offer of res?.offers ?? []) {
      const ok = await call(`/api/riders/${r.id}/offers/${offer.offer_id}/accept`,
        { token: r.token, method: 'POST' });
      if (!ok) continue;
      const other = assignedTo.get(offer.order_id);
      if (other && other !== r.id) doubles++;
      assignedTo.set(offer.order_id, r.id);
      if (readyAt.has(offer.order_id)) latencies.push(Date.now() - readyAt.get(offer.order_id));
      active.add(offer.order_id);
      if (active.size > 2) overCapacity++;
      void deliver(offer.order_id);
    }
    await sleep(2000);
  }
}

async function order(i) {
  await sleep((i / ORDERS) * SPREAD_MS);
  const customer = actors.customers[i % actors.customers.length];
  const restaurant = actors.restaurants[i % actors.restaurants.length];
  const o = await call('/api/orders', { token: customer.token,
    headers: { 'idempotency-key': randomUUID() }, body: { restaurant_id: restaurant.id, total: 200 } });
  if (!o) return;
  const raw = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded',
    data: { order_id: o.id, amount: 200 } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  await call('/api/payments/webhook', { raw, headers: { 'x-signature': `t=${t},v1=${v1}` } });
  for (const status of ['ACCEPTED', 'READY']) {
    if (status === 'READY') readyAt.set(o.id, Date.now());
    await call(`/api/orders/${o.id}/status`, { token: restaurant.token, body: { status } });
  }
}

const started = Date.now();
const riders = actors.riders.map(rider);
await Promise.all(Array.from({ length: ORDERS }, (_, i) => order(i)));
while (delivered.size < ORDERS && Date.now() - started < SPREAD_MS + 180_000) await sleep(1000);
done = true;
await Promise.all(riders);

latencies.sort((a, b) => a - b);
const pct = (p) => ((latencies[Math.floor((latencies.length - 1) * p)] ?? 0) / 1000).toFixed(1);
console.log({ orders: ORDERS, assigned: assignedTo.size, delivered: delivered.size,
  readyToAcceptSeconds: { p50: pct(0.5), p95: pct(0.95) },
  doubleAssignments: doubles, capacityViolations: overCapacity, requestErrors: errors,
  totalSeconds: Math.round((Date.now() - started) / 1000) });
process.exit(doubles || overCapacity || delivered.size < ORDERS ? 1 : 0);
