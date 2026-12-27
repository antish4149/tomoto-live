import type { FastifyInstance } from 'fastify';
import { allow } from '../auth.js';
import { AppError } from '../errors.js';
import { listen } from '../events.js';
import { snapshot } from '../tracking.js';

export async function trackRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/api/orders/:id/track', {
    onRequest: allow('customer', 'admin'),
    schema: {
      security: [{ bearerAuth: [] }],
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
      description: 'Server-Sent Events: "status" (order, rider location, ETA) and "location" events',
    },
  }, async (req, reply) => {
    const first = await snapshot(req.params.id);
    if (!first || (req.user.role === 'customer' && first.customer_id !== req.user.sub)) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache',
      connection: 'keep-alive', 'x-accel-buffering': 'no' });

    const cleanups: (() => void)[] = [];
    let closed = false;
    let rider: string | null = null;
    const close = () => {
      if (closed) return;
      closed = true;
      cleanups.forEach((fn) => fn());
      res.end();
    };
    res.on('close', close);

    // updates run one at a time so events never arrive out of order
    let queue = Promise.resolve();
    const push = (event: 'status' | 'location') => {
      queue = queue.then(async () => {
        const state = await snapshot(req.params.id);
        if (!state || closed) return;
        if (state.rider_id && state.rider_id !== rider) {
          rider = state.rider_id;
          const stop = await listen(`rider:${rider}`, () => push('location'));
          closed ? stop() : cleanups.push(stop);
        }
        const { customer_id, timeline, ...data } = state;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        if (state.status === 'DELIVERED' || state.status === 'CANCELLED') close();
      }).catch((err) => req.log.error(err));
    };

    const stop = await listen(`order:${req.params.id}`, () => push('status'));
    closed ? stop() : cleanups.push(stop);
    push('status');
    const resync = setInterval(() => push('status'), 10_000); // covers any missed message
    cleanups.push(() => clearInterval(resync));
    if (closed) clearInterval(resync);
  });
}
