import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { transaction } from '../db.js';
import { AppError } from '../errors.js';

const TOLERANCE_SECONDS = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function verify(header: string | undefined, raw: Buffer) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(header ?? '');
  if (!match) throw new AppError(401, 'INVALID_SIGNATURE', 'Missing or malformed signature');
  const [, t, signature] = match;
  const expected = createHmac('sha256', config.webhookSecret).update(`${t}.`).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Signature does not match');
  }
  if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SECONDS) {
    throw new AppError(401, 'STALE_SIGNATURE', 'Signature timestamp is too old');
  }
}

export async function paymentRoutes(app: FastifyInstance) {
  // keep the raw bytes: the signature covers the body exactly as sent
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.post<{ Body: Buffer }>('/api/payments/webhook', async (req) => {
    verify(req.headers['x-signature'] as string | undefined, req.body);

    let event: any;
    try { event = JSON.parse(req.body.toString('utf8')); }
    catch { throw new AppError(400, 'INVALID_PAYLOAD', 'Body is not valid JSON'); }
    const { id, type, data } = event ?? {};
    if (typeof id !== 'string' || type !== 'payment.succeeded'
        || !UUID.test(data?.order_id) || !Number.isInteger(data?.amount)) {
      throw new AppError(400, 'INVALID_PAYLOAD', 'Unexpected event shape');
    }

    return transaction(async (tx) => {
      const { rows } = await tx.query('SELECT total FROM orders WHERE id=$1 FOR UPDATE', [data.order_id]);
      if (!rows[0]) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (rows[0].total !== data.amount) {
        throw new AppError(422, 'AMOUNT_MISMATCH', 'Amount does not match the order total');
      }
      const first = await tx.query(
        'INSERT INTO payment_events (id, order_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, data.order_id]);
      if (!first.rowCount) return { received: true, duplicate: true };
      await tx.query('UPDATE orders SET paid_at = COALESCE(paid_at, now()) WHERE id=$1', [data.order_id]);
      return { received: true, duplicate: false };
    });
  });
}
