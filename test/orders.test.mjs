// Run against a started server: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';

async function call(path, { token, body, raw, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method: body || raw ? 'POST' : 'GET',
    headers: { ...(body || raw ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw ?? (body && JSON.stringify(body)),
  });
  return { status: res.status, body: await res.json() };
}
function pay(orderId, amount, { id = randomUUID(), secret = SECRET, t = Math.floor(Date.now() / 1000) } = {}) {
  const raw = JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: orderId, amount } });
  const v1 = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return call('/api/payments/webhook', { raw, headers: { 'x-signature': `t=${t},v1=${v1}` } });
}

test('orders, payments and state machine', async () => {
  const { body: actors } = await call('/api/eval/actors', { body: {
    riders: 0, restaurants: 1, customers: 1, near: { lat: 31.22, lng: 75.77 } } });
  const customer = actors.customers[0].token, restaurant = actors.restaurants[0].token;
  const create = (total, key) => call('/api/orders', { token: customer,
    headers: { 'idempotency-key': key }, body: { restaurant_id: actors.restaurants[0].id, total } });

  const key = randomUUID();
  const results = await Promise.all(Array.from({ length: 10 }, () => create(250, key)));
  assert.equal(new Set(results.map((r) => r.body.id)).size, 1, 'parallel retries make one order');
  assert.equal((await create(999, key)).status, 422);

  const id = results[0].body.id;
  const set = (status) => call(`/api/orders/${id}/status`, { token: restaurant, body: { status } });
  assert.equal((await set('ACCEPTED')).body.error.code, 'PAYMENT_REQUIRED');
  assert.equal((await set('READY')).status, 409);

  assert.equal((await pay(id, 250, { secret: 'forged' })).status, 401);
  assert.equal((await pay(id, 250, { t: 1000 })).status, 401);
  assert.equal((await pay(id, 1)).status, 422);
  const eventId = randomUUID();
  assert.equal((await pay(id, 250, { id: eventId })).body.duplicate, false);
  assert.equal((await pay(id, 250, { id: eventId })).body.duplicate, true);

  assert.equal((await set('ACCEPTED')).body.status, 'ACCEPTED');
  assert.equal((await set('READY')).body.status, 'READY');
  assert.equal((await call(`/api/orders/${id}`, { token: customer })).body.total, 250);
});
