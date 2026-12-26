import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { config } from './config.js';
import { db, migrate } from './db.js';
import { redis } from './redis.js';
import { registerErrors } from './errors.js';
import { evalRoutes } from './routes/eval.js';

const app = Fastify({ logger: true });
registerErrors(app);
await app.register(jwt, { secret: config.jwtSecret });
await app.register(swagger, { openapi: { info: { title: 'Tomato Live', version: '0.1.0' } } });
await app.register(swaggerUi, { routePrefix: '/docs' });

app.get('/health', async () => {
  await db.query('SELECT 1');
  await redis.ping();
  return { ok: true };
});
if (config.evalHooks) await app.register(evalRoutes);

await migrate();
await app.listen({ port: config.port, host: '0.0.0.0' });
