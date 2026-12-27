import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { db, transaction } from '../db.js';
import { AppError } from '../errors.js';
import { allow } from '../auth.js';
import { enqueueDispatch } from '../queue.js';
import { orderChanged } from '../events.js';
import { addEvent, assertParticipant, changeStatus, toOrder, type Status } from '../orders.js';

interface Item { name: string; qty: number; price: number }
interface CreateBody { restaurant_id: string; items?: Item[]; total?: number }

const uuid = { type: 'string', format: 'uuid' };
const params = { type: 'object', properties: { id: uuid } };
const security = [{ bearerAuth: [] }];

export async function orderRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateBody }>('/api/orders', {
    onRequest: allow('customer'),
    schema: {
      security,
      headers: { type: 'object', required: ['idempotency-key'],
        properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 200 } } },
      body: { type: 'object', required: ['restaurant_id'], anyOf: [{ required: ['items'] }, { required: ['total'] }],
        properties: {
          restaurant_id: uuid,
          total: { type: 'integer', minimum: 1, maximum: 10_000_000 },
          items: { type: 'array', minItems: 1, maxItems: 50, items: {
            type: 'object', required: ['name', 'qty', 'price'], properties: {
              name: { type: 'string', minLength: 1, maxLength: 100 },
              qty: { type: 'integer', minimum: 1, maximum: 100 },
              price: { type: 'integer', minimum: 1, maximum: 100_000 },
            } } },
        } },
    },
  }, async (req, reply) => {
    const { restaurant_id, items = [] } = req.body;
    const sum = items.reduce((n, i) => n + i.qty * i.price, 0);
    const total = req.body.total ?? sum;
    if (items.length && total !== sum) throw new AppError(400, 'TOTAL_MISMATCH', 'total does not match items');

    const found = await db.query(`SELECT 1 FROM users WHERE id=$1 AND role='restaurant'`, [restaurant_id]);
    if (!found.rowCount) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');

    const key = req.headers['idempotency-key'] as string;
    const hash = createHash('sha256').update(JSON.stringify([restaurant_id, total,
      items.map((i) => [i.name, i.qty, i.price])])).digest('hex');

    // the unique constraint decides the winner, so parallel retries create one order
    const created = await transaction(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO orders (customer_id, restaurant_id, total, items, idempotency_key, request_hash)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (customer_id, idempotency_key) DO NOTHING RETURNING *`,
        [req.user.sub, restaurant_id, total, JSON.stringify(items), key, hash]);
      if (rows[0]) await addEvent(tx, rows[0].id, 'PLACED');
      return rows[0];
    });
    if (created) return reply.status(201).send(toOrder(created));

    const { rows } = await db.query(
      'SELECT * FROM orders WHERE customer_id=$1 AND idempotency_key=$2', [req.user.sub, key]);
    if (rows[0].request_hash !== hash) {
      throw new AppError(422, 'IDEMPOTENCY_CONFLICT', 'Key was already used with a different request');
    }
    return reply.status(201).header('idempotent-replay', 'true').send(toOrder(rows[0]));
  });

  app.get<{ Params: { id: string } }>('/api/orders/:id', {
    onRequest: allow('customer', 'restaurant', 'rider', 'admin'),
    schema: { security, params },
  }, async (req) => {
    const { rows } = await db.query('SELECT * FROM orders WHERE id=$1', [req.params.id]);
    assertParticipant(rows[0], req.user);
    return toOrder(rows[0]);
  });

  app.post<{ Params: { id: string }; Body: { status: Status } }>('/api/orders/:id/status', {
    onRequest: allow('customer', 'restaurant', 'rider', 'admin'),
    schema: { security, params, body: { type: 'object', required: ['status'], properties: {
      status: { type: 'string', enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] } } } },
  }, async (req) => {
    const order = await changeStatus(req.params.id, req.body.status, req.user);
    await orderChanged(order.id).catch((err) => req.log.error(err));
    // queued after commit; if this fails the sweeper still finds the order
    if (order.status === 'READY') await enqueueDispatch(order.id).catch((err) => req.log.error(err));
    return order;
  });
}
