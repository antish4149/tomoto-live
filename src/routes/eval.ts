import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { redis, GEO_KEY, SEEN_KEY } from '../redis.js';
import type { Role } from '../auth.js';

interface Body {
  riders: number; restaurants: number; customers: number;
  near: { lat: number; lng: number }; rider_capacity: number;
}
const count = { type: 'integer', minimum: 0, maximum: 1000 };

export async function evalRoutes(app: FastifyInstance) {
  app.post<{ Body: Body }>('/api/eval/actors', {
    schema: {
      body: {
        type: 'object',
        required: ['riders', 'restaurants', 'customers', 'near'],
        properties: {
          riders: count, restaurants: count, customers: count,
          rider_capacity: { type: 'integer', minimum: 1, maximum: 10, default: 2 },
          near: {
            type: 'object', required: ['lat', 'lng'],
            properties: {
              lat: { type: 'number', minimum: -85, maximum: 85 },
              lng: { type: 'number', minimum: -180, maximum: 180 },
            },
          },
        },
      },
    },
  }, async (req) => {
    const { near, rider_capacity: capacity } = req.body;

    const create = async (role: Role, n: number) => {
      const out: { id: string; token: string; capacity?: number }[] = [];
      for (let i = 0; i < n; i++) {
        // scatter within roughly 1 km of the requested point
        const lat = near.lat + (Math.random() - 0.5) * 0.018;
        const lng = near.lng + (Math.random() - 0.5) * 0.018;
        const cap = role === 'rider' ? capacity : null;
        const { rows } = await db.query(
          'INSERT INTO users (role, lat, lng, capacity) VALUES ($1,$2,$3,$4) RETURNING id',
          [role, lat, lng, cap]);
        const id: string = rows[0].id;
        if (role === 'rider') {
          await redis.multi().geoadd(GEO_KEY, lng, lat, id).zadd(SEEN_KEY, Date.now(), id).exec();
        }
        const token = app.jwt.sign({ sub: id, role }, { expiresIn: '12h' });
        out.push({ id, token, ...(cap ? { capacity: cap } : {}) });
      }
      return out;
    };

    return {
      riders: await create('rider', req.body.riders),
      restaurants: await create('restaurant', req.body.restaurants),
      customers: await create('customer', req.body.customers),
    };
  });
}
