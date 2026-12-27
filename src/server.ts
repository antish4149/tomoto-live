import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import rateLimit from '@fastify/rate-limit';
import { config } from './config.js';
import { db, migrate } from './db.js';
import { redis } from './redis.js';
import { registerErrors } from './errors.js';
import { evalRoutes } from './routes/eval.js';
import { authRoutes, seedAdmin } from './routes/auth.js';
import { orderRoutes } from './routes/orders.js';
import { paymentRoutes } from './routes/payments.js';
import { riderRoutes } from './routes/riders.js';
import { startDispatch } from './dispatch.js';
import { trackRoutes } from './routes/track.js';
import { supportRoutes } from './routes/support.js';

// trustProxy: the host terminates TLS in front of us, so read the real client IP
const app = Fastify({ logger: true, trustProxy: true });
registerErrors(app);
await app.register(jwt, { secret: config.jwtSecret });
await app.register(swagger, { openapi: {
  info: { title: 'Tomato Live', version: '1.0.0' },
  components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
} });
await app.register(swaggerUi, { routePrefix: '/docs' });

app.get('/health', async () => {
  await db.query('SELECT 1');
  await redis.ping();
  return { ok: true };
});
// opt-in per route, so rider pings and load tests are never throttled
await app.register(rateLimit, { global: false, redis });
await app.register(authRoutes);
await app.register(orderRoutes);
await app.register(paymentRoutes);
await app.register(riderRoutes);
await app.register(trackRoutes);
await app.register(supportRoutes);
if (config.evalHooks) await app.register(evalRoutes);

await migrate();
await seedAdmin();
startDispatch((err) => app.log.error(err));
await app.listen({ port: config.port, host: '0.0.0.0' });
