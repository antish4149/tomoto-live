import type { FastifyInstance, FastifyRequest } from 'fastify';
import { db } from '../db.js';
import { AppError } from '../errors.js';
import { allow } from '../auth.js';
import { saveLocation } from '../locations.js';
import { acceptOffer } from '../dispatch.js';
import { orderChanged } from '../events.js';

const uuid = { type: 'string', format: 'uuid' };
const params = { type: 'object', properties: { id: uuid, offerId: uuid } };
const security = [{ bearerAuth: [] }];

const self = async (req: FastifyRequest) => {
  if ((req.params as { id: string }).id !== req.user.sub) {
    throw new AppError(403, 'FORBIDDEN', 'Riders can only act for themselves');
  }
};
const guard = { onRequest: allow('rider'), preHandler: self };

export async function riderRoutes(app: FastifyInstance) {
  app.post<{ Params: { id: string }; Body: { lat: number; lng: number } }>('/api/riders/:id/location', {
    ...guard,
    schema: { security, params, body: { type: 'object', required: ['lat', 'lng'], properties: {
      lat: { type: 'number', minimum: -85, maximum: 85 },
      lng: { type: 'number', minimum: -180, maximum: 180 } } } },
  }, async (req) => {
    await saveLocation(req.user.sub, req.body.lat, req.body.lng);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/riders/:id/offers', {
    ...guard, schema: { security, params },
  }, async (req) => {
    const { rows } = await db.query(
      `SELECT id AS offer_id, order_id FROM offers
       WHERE rider_id=$1 AND status='PENDING' AND expires_at > now() ORDER BY created_at`,
      [req.user.sub]);
    return { offers: rows };
  });

  app.post<{ Params: { id: string; offerId: string } }>('/api/riders/:id/offers/:offerId/accept', {
    ...guard, schema: { security, params },
  }, async (req) => {
    const result = await acceptOffer(req.params.offerId, req.user.sub);
    await orderChanged(result.order_id).catch((err) => req.log.error(err));
    return result;
  });
}
