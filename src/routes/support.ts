import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { allow } from '../auth.js';
import { AppError } from '../errors.js';
import { answer, classifyDelay } from '../support.js';
import { snapshot } from '../tracking.js';

const security = [{ bearerAuth: [] }];

export async function supportRoutes(app: FastifyInstance) {
  app.post<{ Body: { question: string; order_id?: string } }>('/api/support/ask', {
    onRequest: allow('customer'),
    config: { rateLimit: { max: 10, timeWindow: '1 minute',
      keyGenerator: (req) => req.headers.authorization ?? req.ip } },
    schema: { security, body: { type: 'object', required: ['question'], properties: {
      question: { type: 'string', minLength: 1, maxLength: 500 },
      order_id: { type: 'string', format: 'uuid' } } } },
  }, async (req) => {
    const result = await answer(req.body.question, req.user.sub, req.body.order_id, (e) => req.log.warn(e));
    if (!result) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    return result;
  });

  app.get('/api/admin/delays', { onRequest: allow('admin'), schema: { security } }, async () => {
    const { rows } = await db.query(
      `SELECT id FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') ORDER BY created_at LIMIT 200`);
    const all = await Promise.all(rows.map(async (r) => {
      const o = await snapshot(r.id);
      return { order_id: r.id, status: o!.status, delay_reason: classifyDelay(o!) };
    }));
    const delayed = all.filter((o) => o.delay_reason !== 'NONE');
    const summary: Record<string, number> = {};
    for (const o of delayed) summary[o.delay_reason] = (summary[o.delay_reason] ?? 0) + 1;
    return { summary, delayed };
  });
}
