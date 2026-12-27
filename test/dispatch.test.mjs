// Run against a started server: npm test (takes about 40 seconds)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { token, body, raw, method, headers = {} } = {}) {
  const payload = raw ?? (body && JSON.stringify(body));
  const res = await fetch(BASE + path, {
    method: method ?? (payload ? 'POST' : 'GET'),
    headers: { ...(payload ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: payload,
  });
  return { status: res.status, body: await res.json() };
}
// a random spot per run, so riders from earlier runs are not nearby
const spot = () => ({ lat: Math.random() * 100 - 50, lng: Math.random() * 300 - 150 });
const actors = async (riders) => (await call('/api/eval/actors', { body: {
  riders, restaurants: 1, customers: 1, near: spot(), rider_capacity: 2 } })).body;

async function readyOrder(a) {
  const customer = a.customers[0].token, restaurant = a.restaurants[0];
  const { body: order } = await call('/api/orders', { token: customer,
    headers: { 'idempotency-key': randomUUID() }, body: { restaurant_id: restaurant.id, total: 100 } });
  const raw = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded',
    data: { order_id: order.id, amount: 100 } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  await call('/api/payments/webhook', { raw, headers: { 'x-signature': `t=${t},v1=${v1}` } });
  for (const status of ['ACCEPTED', 'READY']) {
    const res = await call(`/api/orders/${order.id}/status`, { token: restaurant.token, body: { status } });
    assert.equal(res.status, 200);
  }
  return order.id;
}
const offersOf = async (rider) =>
  (await call(`/api/riders/${rider.id}/offers`, { token: rider.token })).body.offers;
const accept = (rider, offerId) =>
  call(`/api/riders/${rider.id}/offers/${offerId}/accept`, { token: rider.token, method: 'POST' });

test('parallel dispatch never double assigns or exceeds capacity', async () => {
  const a = await actors(10);
  const orders = await Promise.all(Array.from({ length: 30 }, () => readyOrder(a)));
  await sleep(4000);

  const offers = await Promise.all(a.riders.map(offersOf));
  offers.forEach((list) => assert.ok(list.length <= 2, 'capacity respected'));
  const offered = offers.flat().map((o) => o.order_id);
  assert.equal(offered.length, 20, '10 riders x 2 slots');
  assert.equal(new Set(offered).size, 20, 'no order offered twice');
  assert.ok(offered.every((id) => orders.includes(id)));

  // every accept is sent twice at once
  const results = await Promise.all(a.riders.flatMap((r, i) =>
    offers[i].flatMap((o) => [accept(r, o.offer_id), accept(r, o.offer_id)])));
  assert.ok(results.every((r) => r.status === 200));
});

test('late accept is rejected and the order moves on', async () => {
  const a = await actors(2);
  const orderId = await readyOrder(a);
  await sleep(2000);
  const lists = await Promise.all(a.riders.map(offersOf));
  const first = lists[0].length ? 0 : 1, second = 1 - first;
  const offer = lists[first][0];
  assert.equal(offer.order_id, orderId);

  await sleep(31000);
  const late = await accept(a.riders[first], offer.offer_id);
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, 'OFFER_EXPIRED');
  const next = await offersOf(a.riders[second]);
  assert.equal(next[0]?.order_id, orderId);
});
