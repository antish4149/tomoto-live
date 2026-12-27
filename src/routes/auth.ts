import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { AppError } from '../errors.js';
import type { Role } from '../auth.js';

const derive = promisify(scrypt) as (p: string, s: string, n: number) => Promise<Buffer>;

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await derive(password, salt, 32)).toString('hex')}`;
}
async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await derive(password, salt, 32), Buffer.from(hash, 'hex'));
}

const email = { type: 'string', format: 'email', maxLength: 200 };
const password = { type: 'string', minLength: 8, maxLength: 100 };

export async function authRoutes(app: FastifyInstance) {
  const sign = (id: string, role: Role) => app.jwt.sign({ sub: id, role }, { expiresIn: '12h' });

  app.post<{ Body: { email: string; password: string; role: Role; lat?: number; lng?: number } }>(
    '/api/auth/register', {
      schema: { body: { type: 'object', required: ['email', 'password', 'role'], properties: {
        email, password,
        role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] },
        lat: { type: 'number', minimum: -85, maximum: 85 },
        lng: { type: 'number', minimum: -180, maximum: 180 },
      } } },
    }, async (req, reply) => {
      const { role, lat, lng } = req.body;
      const { rows } = await db.query(
        `INSERT INTO users (email, password_hash, role, lat, lng, capacity)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (email) DO NOTHING RETURNING id`,
        [req.body.email.toLowerCase(), await hashPassword(req.body.password), role,
         lat ?? null, lng ?? null, role === 'rider' ? 2 : null]);
      if (!rows[0]) throw new AppError(409, 'EMAIL_TAKEN', 'Email is already registered');
      return reply.status(201).send({ id: rows[0].id, role, token: sign(rows[0].id, role) });
    });

  app.post<{ Body: { email: string; password: string } }>('/api/auth/login', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', required: ['email', 'password'], properties: { email, password } } },
  }, async (req) => {
    const { rows } = await db.query('SELECT id, role, password_hash FROM users WHERE email=$1',
      [req.body.email.toLowerCase()]);
    if (!rows[0] || !(await verifyPassword(req.body.password, rows[0].password_hash))) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong email or password');
    }
    return { id: rows[0].id, role: rows[0].role, token: sign(rows[0].id, rows[0].role) };
  });
}

/** Admins cannot self-register; one is created from env variables if set. */
export async function seedAdmin() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) return;
  await db.query(
    `INSERT INTO users (email, password_hash, role) VALUES ($1,$2,'admin') ON CONFLICT (email) DO NOTHING`,
    [ADMIN_EMAIL.toLowerCase(), await hashPassword(ADMIN_PASSWORD)]);
}
