// Run against a started server: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';

async function call(path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('tracking streams status changes and support stays grounded', async () => {
  const { body: a } = await call('/api/eval/actors', { body: {
    riders: 0, restaurants: 1, customers: 2, near: { lat: 31.22, lng: 75.77 } } });
  const [customer, stranger] = a.customers;
  const { body: order } = await call('/api/orders', { token: customer.token,
    headers: { 'idempotency-key': randomUUID() },
    body: { restaurant_id: a.restaurants[0].id, total: 100 } });

  const hidden = await call(`/api/orders/${order.id}/track`, { token: stranger.token });
  assert.equal(hidden.status, 404);

  const stream = await fetch(`${BASE}/api/orders/${order.id}/track`, {
    headers: { authorization: `Bearer ${customer.token}` }, signal: AbortSignal.timeout(8000) });
  const reader = stream.body.getReader();
  let text = '';
  const until = async (needle) => {
    while (!text.includes(needle)) text += new TextDecoder().decode((await reader.read()).value);
  };
  await until('"status":"PLACED"');
  assert.match(text, /"eta_minutes":\d+/);
  await call(`/api/orders/${order.id}/status`, { token: customer.token, body: { status: 'CANCELLED' } });
  await until('"status":"CANCELLED"');

  const help = await call('/api/support/ask', { token: customer.token,
    body: { question: 'Where is my order?', order_id: order.id } });
  assert.equal(help.body.order.status, 'CANCELLED');
  assert.match(help.body.answer, /CANCELLED/);
  const spy = await call('/api/support/ask', { token: stranger.token,
    body: { question: 'Where is it?', order_id: order.id } });
  assert.equal(spy.status, 404);
});
